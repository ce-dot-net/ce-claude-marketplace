// 8.4.21 commit 4: typed texts of turns that are NOT learned (and texts with no delivery proof) travel with the NEXT learned trace; every user_messages entry has a
// kind: always 'note' (attached texts are not judged; no complaint label). answer_end on a note only while the server announces task_answer_end.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { both, answerNow } from './both.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, HUMAN, PRJ, ROOT, SDIR, SID, done, host, mainTask, submit } from './helpers.ts'
import { PARTIAL_TRACES_FILE, TASK_ANSWER_END_FILE, USER_MESSAGES_FILE, switchFileFor } from '../lib/cohort.ts'
import { userMessagesField } from '../lib/trace.ts'
import { REJECTION_SYSTEM } from '../lib/rejection.ts'

const T0S = 1_800_000_000
const sw = (f: string) => ({ [`${ROOT}/${switchFileFor(f, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: T0S, org: 'org_t', project: PRJ }) })
const GC = '/home/u/.config/ace/config.json'
const QUEUE = `${SDIR}/user-messages-queue.json`
const CI = 'GitHub CI is no gate for server releases'
const VERARSCHT = 'verarscht du mich ... wann habe ich dir das geschrieben'
const SCHEISSE = 'was soll so ne scheisse'
const WETTER = 'scheiss Wetter heute, ganz schlimm'
const OPUS = 'nicht Opus'   // 10 characters: below the 12-character prompt minimum (prompt_too_short)
const NEIN = 'nein, nicht Opus'
const ANSWER = 'I changed the release gate.\n\nIt now waits for the GitHub CI run before the server release.'
const END = ANSWER  // 8.4.22: the last paragraphs up to 400 code points
// the rejection judge (for the typed prompts that are reaction chances): reject for two angry texts, neutral for everything else
const judge = (e: any) => {
  if (e.system !== REJECTION_SYSTEM) return { isAnswered: false, reason: 'api-error' }
  const reject = [VERARSCHT, SCHEISSE].some(t => String(e.prompt).includes('<user_message>\n' + t))
  return { isAnswered: true, text: JSON.stringify({ label: reject ? 'reject' : 'neutral', confidence: 0.97 }) }
}
const mk = (o: any = {}) => ({ search: () => ({ stdout: S8 }), model: judge, env: o.env ?? {},
  files: { ...(o.announce === false ? {} : sw(USER_MESSAGES_FILE)), ...(o.partial ? sw(PARTIAL_TRACES_FILE) : {}),
    [GC]: JSON.stringify(o.cfg ?? { userMessages: true, partialTraces: true }), ...(o.files ?? {}) } })
const complete = ($: any, id: string, answer = ANSWER, reason = 'answer') => $.turn.complete({ answer, durationMs: 5, isAborted: reason !== 'answer', turnId: id, reason } as any)
// an answer-only turn: the agent only answers, so it is skipped as no_substantial_work
async function answerOnly($: any, text: string, id: string, answer = ANSWER) { await submit($, text); await $.turn.start({ text, turnId: id } as any); await complete($, id, answer) }
async function learned($: any, h: any) { await mainTask($, h); await done($); await answerNow(); return h.trace(h.learns()[h.learns().length - 1]!) }
const typed = ($: any, text: string, kind: string = 'composer', extra: any = {}) => $.prompt.submit({ text, wait: false, ...(kind ? { origin: { kind } } : {}), turnId: 't1', ...extra } as any)
const rows = (h: any, ...ev: string[]) => h.rows().filter((r: any) => ev.includes(r.event))
const summary = (t: any) => (t.user_messages ?? []).map((m: any) => [m.text, m.source ?? null, m.kind, m.after_step ?? null])

both('(a) an answer-only typed turn is skipped as no_substantial_work and reaches the next learned trace, once', async ($, on) => {
  const h = host(on, mk())
  await answerOnly($, CI, 't0')
  expect(h.learns().length).toBe(0)
  expect(rows(h, 'learn_skipped').map((r: any) => r.reason)).toEqual(['no_substantial_work'])
  const t = await learned($, h)
  expect(summary(t)).toEqual([[CI, 'own_turn_unlearned', 'note', 0]])
  expect(t.user_messages[0].ts).toMatch(/Z$/)
  expect(t.task).toBe('User request: ' + HUMAN)
  expect((await learned($, h)).user_messages).toBe(undefined)
})
both('(b) the same text typed into a running turn is in that turn\'s trace, kind note', async ($, on) => {
  const h = host(on, mk())
  await mainTask($, h); h.advance(10); await typed($, CI); h.advance(10); await $.tool.call({ tool: 'Bash', command: 'x' } as any); await done($); await answerNow()
  expect(summary(h.trace(h.learns()[0]!))).toEqual([[CI, null, 'note', 3]])
})
both('(c) typed as the start of real work: it is the task text (prompt_origin composer) and is never queued a second time', async ($, on) => {
  const h = host(on, mk())
  await submit($, CI); await $.turn.start({ text: CI, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any); await done($); await answerNow()
  const t = h.trace(h.learns()[0]!)
  expect([t.task, t.prompt_origin, t.user_messages]).toEqual(['User request: ' + CI, 'composer', undefined])
  expect((await learned($, h)).user_messages).toBe(undefined)
})
both('(d) an angry text typed into a running turn is a note (no complaint label); without task_answer_end it carries no answer_end', async ($, on) => {
  const h = host(on, mk())
  await answerOnly($, 'please look at the release gate for me', 't0')
  await mainTask($, h); h.advance(10); await typed($, VERARSCHT); h.advance(10); await $.tool.call({ tool: 'Bash', command: 'x' } as any); await done($); await answerNow()
  const m = h.trace(h.learns()[0]!).user_messages.find((x: any) => x.text === VERARSCHT)
  expect([m.kind, 'answer_end' in m, m.after_step]).toEqual(['note', false, 3])
  expect(h.modelCalls.filter((c: any) => String(c.prompt).includes('<user_message>\n' + VERARSCHT)).length).toBe(0)  // an attached text is never judged
})
both('(e) an angry text as its own turn (the agent only answers) is not dropped: next trace, kind note, with answer_end while task_answer_end is announced', async ($, on) => {
  const h = host(on, mk({ files: sw(TASK_ANSWER_END_FILE) }))
  await learned($, h)                                   // the answer it complains about
  await $.turn.start({ text: 'x', turnId: 'z' } as any); await complete($, 'z')
  await answerOnly($, SCHEISSE, 't5', 'Sorry, let me explain.')
  const t = await learned($, h)
  const m = t.user_messages.find((x: any) => x.text === SCHEISSE)
  expect([m.kind, m.source, typeof m.answer_end]).toEqual(['note', 'own_turn_unlearned', 'string'])
  expect(m.answer_end.includes('Sorry')).toBe(false)     // the answer it HITS, not the reply to it
})
both('(f) counter-case: anger about something else is a note (no answer before it: no answer_end)', async ($, on) => {
  const h = host(on, mk())
  await answerOnly($, WETTER, 't0')
  const m = (await learned($, h)).user_messages[0]
  expect([m.kind, 'answer_end' in m]).toEqual(['note', false])
})
both('(g) a short decision (prompt_too_short, skipped for search) reaches the next learned trace', async ($, on) => {
  const h = host(on, mk())
  await submit($, OPUS)
  expect(h.rows().some((r: any) => r.reason === 'prompt_too_short')).toBe(true)
  expect(h.searches().length).toBe(0)
  expect(summary(await learned($, h))).toEqual([[OPUS, 'own_turn_unlearned', 'note', 0]])
})
both('(g2) the 16-character decision as an answer-only turn is queued the same way', async ($, on) => {
  const h = host(on, mk())
  await answerOnly($, NEIN, 't0')
  expect(summary(await learned($, h))).toEqual([[NEIN, 'own_turn_unlearned', 'note', 0]])
})
both('(h) the last thing in the session: counted as unsent at end, no text anywhere in the rows', async ($, on) => {
  const h = host(on, mk())
  await submit($, OPUS)
  await $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)
  const r = rows(h, 'user_messages_unsent_at_end')
  expect(r.map((x: any) => x.count)).toEqual([1])
  expect(JSON.stringify(r).includes('Opus')).toBe(false)
})
both('(i) peer, task-notification, bridge and unknown origins are never queued', async ($, on) => {
  const h = host(on, mk())
  await submit($, 'peer says please keep the gate as it is now', 'peer')
  await submit($, '<task-notification>done</task-notification>', 'task-notification')
  await submit($, 'short one', 'bridge')
  await $.prompt.submit({ text: 'no origin', wait: false } as any)
  expect(h.files.has(QUEUE)).toBe(false)
  expect((await learned($, h)).user_messages).toBe(undefined)
})
for (const [name, o] of [['no announcement', { announce: false }], ['no consent', { cfg: {} }]] as [string, any][])
  both(`(j) gate off (${name}): nothing is queued or sent`, async ($, on) => {
    const h = host(on, mk(o))
    await answerOnly($, CI, 't0'); await submit($, OPUS)
    expect(h.files.has(QUEUE)).toBe(false)
    expect((await learned($, h)).user_messages).toBe(undefined)
  })
both('(k) an aborted turn: its typed text is queued', async ($, on) => {
  const h = host(on, mk())
  await submit($, CI); await $.turn.start({ text: CI, turnId: 't0' } as any); await $.tool.call({ tool: 'Bash', command: 'x' } as any)
  await complete($, 't0', '', 'aborted')
  expect(summary(await learned($, h))).toEqual([[CI, 'own_turn_unlearned', 'note', 0]])
})
both('(l) a mid-turn text with no tool after it (undelivered / after a reload) is not lost: next trace, position_unknown, no after_step', async ($, on) => {
  const h = host(on, mk())
  await mainTask($, h); h.advance(10); await typed($, CI); await done($); await answerNow()
  expect(h.trace(h.learns()[0]!).user_messages).toBe(undefined)
  expect(rows(h, 'user_messages_queued_position_unknown').map((r: any) => r.count)).toEqual([1])
  const m = (await learned($, h)).user_messages[0]
  expect([m.text, m.source, m.position_unknown, 'after_step' in m, m.kind]).toEqual([CI, 'midturn_undelivered', true, false, 'note'])
})
both('(m) an undelivered text that starts its own (learned) turn is taken out of the queue: no double booking', async ($, on) => {
  const h = host(on, mk())
  await mainTask($, h); h.advance(10); await typed($, CI); await done($)
  await $.turn.start({ text: CI, turnId: 't2' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/z.py', old_string: 'a', new_string: 'b' } as any); await complete($, 't2')
  expect(h.trace(h.learns()[1]!).user_messages).toBe(undefined)
  expect((await learned($, h)).user_messages).toBe(undefined)
})
both('(m2) ... and if that own turn is NOT learned, the text is queued once as own_turn_unlearned', async ($, on) => {
  const h = host(on, mk())
  await mainTask($, h); h.advance(10); await typed($, CI); await done($)
  await $.turn.start({ text: CI, turnId: 't2' } as any); await complete($, 't2')
  expect(summary(await learned($, h))).toEqual([[CI, 'own_turn_unlearned', 'note', 0]])
})
both('(o) the queue is bounded: 12 short texts, the newest 10 travel, the rest is counted', async ($, on) => {
  const h = host(on, mk())
  for (let i = 10; i < 22; i++) { h.advance(2); await submit($, `no ${i}`) }
  const t = await learned($, h)
  expect(t.user_messages.map((m: any) => m.text)).toEqual(Array.from({ length: 10 }, (_, i) => `no ${i + 12}`))
  expect(t.user_messages_omitted).toBe(2)
})
both('(p) log rows carry counts only', async ($, on) => {
  const h = host(on, mk())
  await submit($, OPUS); await learned($, h)
  const mine = JSON.stringify(h.rows().filter((r: any) => /^user_message/.test(r.event)))
  expect(mine.length > 10).toBe(true)
  expect(mine.includes('Opus')).toBe(false)
})
both('(q) a partial trace carries the queue too', async ($, on) => {
  const h = host(on, mk({ partial: true }))
  await submit($, OPUS)
  await mainTask($, h); await $.classic.Stop({ session_id: SID, background_tasks: [{ type: 'subagent', status: 'running' }] } as any); await done($, 'waiting')
  await submit($, CI); await answerNow()  // 8.4.25: the partial trace now self-evals
  const t = h.trace(h.learns()[0]!)
  expect([t.partial_deferred, t.user_messages.map((m: any) => m.text)]).toEqual([true, [OPUS, CI]])
})
const UM = (extra: any = {}) => ({ text: 'x', truncated: false, ts: '2026-12-21T10:00:00.000Z', ...extra })
test('userMessagesField: position_unknown needs no after_step; kind (note only) and answer_end are validated; answer_end counts in the total cap and is dropped first', () => {
  const ok = [UM({ position_unknown: true, source: 'midturn_undelivered', kind: 'note' }), UM({ after_step: 0, kind: 'note', answer_end: 'end', turn_id: 't1' })]
  expect(userMessagesField(ok).user_messages).toEqual(ok)
  expect(userMessagesField([UM(), UM({ after_step: 1, position_unknown: true }), UM({ after_step: 1, kind: 'other' }), UM({ after_step: 1, kind: 'complaint' }), UM({ after_step: 1, kind: 'note', answer_end: 'a'.repeat(1001) })]).user_messages_omitted).toBe(5)
  const big = (i: number) => UM({ after_step: i, kind: 'note', text: 'y'.repeat(7500), answer_end: 'z'.repeat(1000) })
  expect(userMessagesField([big(1), big(2), big(3)]).user_messages!.length).toBe(3)  // 8.4.22: answer_end goes first, never a text
})

// ---------- security: redact the WHOLE answer before it is split; the notice names everything that travels ----------
const BODY1 = 'MIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun', BODY2 = 'VTLwFiyn7Ci2NPWb9ZlPz8Ek8ZxTGvD6yqQXr5rR1LzXo9OeKbqTn2gqYk3WcVt'
const PEM = `-----BEGIN RSA PRIVATE KEY-----\n${BODY1}\n\n${BODY2}\n-----END RSA PRIVATE KEY-----`
both('a PEM key with a blank line at the end of the answer: nothing of it reaches the last-answer file or answer_end', async ($, on) => {
  const h = host(on, mk())
  await answerOnly($, 'show me the deploy key please', 't0', 'Here is the key you asked for:\n\n' + PEM)
  const file = h.files.get(`${SDIR}/last-answer.json`) ?? ''
  expect([file.includes(BODY1.slice(0, 20)), file.includes(BODY2.slice(0, 20)), file.includes('PRIVATE KEY')]).toEqual([false, false, false])
  await answerOnly($, SCHEISSE, 't1')
  const t = await learned($, h)
  const all = JSON.stringify(t.user_messages)
  expect([all.includes(BODY1.slice(0, 20)), all.includes(BODY2.slice(0, 20))]).toEqual([false, false])
})
both('the notice v3 names what travels; a user who saw the old line sees it once more; no typed text in it', async ($, on) => {
  const h = host(on, mk({ files: { [`${ROOT}/user-messages-notice`]: '1', [`${ROOT}/user-messages-notice-v2`]: '1' } }))
  await submit($, OPUS); await submit($, 'nicht so.')
  const lines = h.logs.filter((l: string) => l.startsWith('ACE: '))
    .filter((l: string) => l.includes('userMessages'))
  expect(lines.length).toBe(1)
  expect(['not learned', 'short', 'with each of your messages', 'last paragraphs', 'answer before it', '400 characters', 'config.json'].filter(w => !lines[0]!.includes(w))).toEqual([])
  expect(lines[0]!.includes('nicht Opus')).toBe(false)
  expect(h.files.has(`${ROOT}/user-messages-notice-v3`)).toBe(true)
})
