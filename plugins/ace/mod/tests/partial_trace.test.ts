// 8.4.21 C516: a task that was DEFERRED (its turn ended while a background task ran) and is then dropped by a new human prompt is learned ONCE as a partial trace
// (`partial_deferred: true`, outcome unknown: result.success is left out, never invented), everything since the task's start. Real sequences (LifeOS: 107 of 128
// deferred tasks never learned; plugin: 16 of 74). The correcting prompt goes along as a user_messages entry (source follow_up_that_dropped_the_deferral) and is flagged
// in the next task's trace (user_messages_double_booked_with). Gate: the server's `supports` "partial_traces"; no opt-in (partialTraces: false in the user or a repo file switches it off); until then today's behaviour (the deferral is dropped, nothing learned) stays byte-identical.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { both, answerNow } from './both.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, HUMAN, PRJ, ROOT, SDIR, SID, done, host, mainTask, submit } from './helpers.ts'
import { PARTIAL_TRACES_FILE, USER_MESSAGES_FILE, switchFileFor } from '../lib/cohort.ts'

const T0S = 1_800_000_000
const sw = (f: string) => `${ROOT}/${switchFileFor(f, 'org_t', PRJ)}`
const ANN = (f: string, on = true) => ({ [sw(f)]: JSON.stringify({ on, at: T0S, org: 'org_t', project: PRJ }) })
const GC = '/home/u/.config/ace/config.json'
const FOLLOW = 'GitHub CI is no gate for server releases'
const DEFER = `${SDIR}/learn-deferred`
const mk = (o: any = {}) => ({ search: () => ({ stdout: S8 }), env: o.env ?? {},
  files: { ...(o.partial === false ? {} : ANN(PARTIAL_TRACES_FILE)), ...(o.um === false ? {} : ANN(USER_MESSAGES_FILE)),
    [GC]: JSON.stringify(o.cfg ?? { userMessages: true, partialTraces: true }), ...(o.files ?? {}) } })
const bg = ($: any, running = true) => $.classic.Stop({ session_id: SID, background_tasks: running ? [{ type: 'subagent', status: 'running' }] : [] })
const turn = ($: any, id: string, tool = 'work') => $.tool.call({ tool: 'Bash', command: `${tool} ${id}` } as any)
const complete = ($: any, id: string) => $.turn.complete({ answer: 'still waiting', durationMs: 5, isAborted: false, turnId: id, reason: 'answer' } as any)
// the typed task, its turn ends while a background task runs: deferred
async function deferOnce($: any, h: any) { await mainTask($, h); await bg($); await done($, 'waiting for the agent') }
// a machine turn (notification or peer) of the deferred task that defers it again
async function deferAgain($: any, h: any, i: number, kind = 'task-notification') {
  const text = kind === 'peer' ? `peer message number ${i}: please carry on with the work` : `<task-notification>job ${i} finished</task-notification>`
  await submit($, text, kind)
  await $.turn.start({ text, turnId: `m${i}` } as any)
  await turn($, `m${i}`)
  await bg($); await complete($, `m${i}`)
}
const rowsOf = (h: any, ...ev: string[]) => h.rows().filter((r: any) => ev.includes(r.event))
const tsidOf = (h: any) => h.state()!.task_session_id

both('(1) a new human prompt BEFORE the notification: the deferred task is learned once as a partial trace, outcome unknown, its text marked, the deferral gone', async ($, on) => {
  const h = host(on, mk())
  await deferOnce($, h)
  const tsid = tsidOf(h)
  expect(h.learns().length).toBe(0)
  await submit($, FOLLOW); await answerNow()
  expect(h.learns().length).toBe(1)
  const t = h.trace(h.learns()[0]!)
  expect([t.partial_deferred, t.session_id, t.task, 'success' in t.result, t.trajectory.length]).toEqual([true, tsid, 'User request: ' + HUMAN, false, 2])
  expect(t.trajectory.map((s: any) => s.step)).toEqual([1, 2])
  expect(h.files.has(DEFER)).toBe(false)
  expect(tsidOf(h)).not.toBe(tsid)                       // the new prompt is its own task now
  const um = t.user_messages
  expect(um.length).toBe(1)
  expect([um[0].text, um[0].source, um[0].after_step, um[0].truncated]).toEqual([FOLLOW, 'follow_up_that_dropped_the_deferral', 2, false])
  expect(typeof um[0].ts).toBe('string')
  const row = rowsOf(h, 'partial_trace_taken')
  expect(row.length).toBe(1)
  expect([row[0].task_session_id, row[0].steps, row[0].follow_up]).toEqual([tsid, 2, true])
})
both('(1b) the next task\'s own trace names the double booking, and is a normal trace otherwise', async ($, on) => {
  const h = host(on, mk())
  await deferOnce($, h)
  const tsid = tsidOf(h)
  await submit($, FOLLOW); await answerNow()
  await $.turn.start({ text: FOLLOW, turnId: 't2' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/z.py', old_string: 'a', new_string: 'b' } as any)
  await $.turn.complete({ answer: 'done', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any); await answerNow()
  expect(h.learns().length).toBe(2)
  const t2 = h.trace(h.learns()[1]!)
  expect([t2.task, t2.user_messages_double_booked_with, t2.partial_deferred]).toEqual(['User request: ' + FOLLOW, tsid, undefined])
  expect('success' in t2.result).toBe(true)
  expect(rowsOf(h, 'double_booked').map((r: any) => r.with_task_session_id)).toEqual([tsid])
})
both('(2) the notification arrives BEFORE the new prompt: a normal learn (with its outcome), no partial trace, nothing double', async ($, on) => {
  const h = host(on, mk())
  await deferOnce($, h)
  const text = '<task-notification>agent finished</task-notification>'
  await submit($, text, 'task-notification'); await $.turn.start({ text, turnId: 't2' } as any)
  await turn($, 't2'); await bg($, false)
  await $.turn.complete({ answer: 'all merged', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any); await answerNow()
  expect(h.learns().length).toBe(1)
  const t = h.trace(h.learns()[0]!)
  expect([t.partial_deferred, 'success' in t.result, t.trajectory.length]).toEqual([undefined, true, 3])
  await submit($, FOLLOW); await answerNow()
  expect([h.learns().length, rowsOf(h, 'partial_trace_taken').length]).toEqual([1, 0])
})
both('(3a) the notification arrives AFTER the partial trace was taken: nothing is learned for the deferred task again', async ($, on) => {
  const h = host(on, mk())
  await deferOnce($, h)
  const tsid = tsidOf(h)
  await submit($, FOLLOW); await answerNow()
  const text = '<task-notification>agent finished</task-notification>'
  await submit($, text, 'task-notification'); await $.turn.start({ text, turnId: 't3' } as any)
  await turn($, 't3'); await bg($, false)
  await $.turn.complete({ answer: 'merged', durationMs: 5, isAborted: false, turnId: 't3', reason: 'answer' } as any); await answerNow()
  expect(h.learns().map((l: any) => h.trace(l)).filter((t: any) => t.session_id === tsid).length).toBe(1)
})
both('(3b) the notification arrives DURING the partial learn (two prompts at once): the deferred task is learned exactly once overall', async ($, on) => {
  const h = host(on, mk())
  await deferOnce($, h)
  const tsid = tsidOf(h)
  const text = '<task-notification>agent finished</task-notification>'
  const a = submit($, FOLLOW), b = submit($, text, 'task-notification')
  await Promise.all([a, b])
  await $.turn.start({ text, turnId: 't3' } as any)
  await turn($, 't3'); await bg($, false)
  await $.turn.complete({ answer: 'merged', durationMs: 5, isAborted: false, turnId: 't3', reason: 'answer' } as any); await answerNow()
  expect(h.learns().map((l: any) => h.trace(l)).filter((t: any) => t.session_id === tsid).length).toBe(1)
})
both('(4) one typed task, ten machine turns (notifications and peers, each deferring again), then the human: ONE partial trace of the TYPED task; no replace, no partial per machine turn', async ($, on) => {
  const h = host(on, mk())
  await deferOnce($, h)
  const tsid = tsidOf(h)
  for (let i = 1; i <= 10; i++) await deferAgain($, h, i, i % 2 ? 'task-notification' : 'peer')
  expect(h.learns().length).toBe(0)
  expect(tsidOf(h)).toBe(tsid)
  await submit($, FOLLOW); await answerNow()
  expect(h.learns().length).toBe(1)
  const t = h.trace(h.learns()[0]!)
  expect([t.partial_deferred, t.session_id, t.task, t.trajectory.length]).toEqual([true, tsid, 'User request: ' + HUMAN, 12])
  expect(rowsOf(h, 'task_replaced').length).toBe(0)
  expect(rowsOf(h, 'partial_trace_taken').length).toBe(1)
})
both('(4b) a peer or machine prompt alone never triggers the partial trace and never drops the deferral', async ($, on) => {
  const h = host(on, mk())
  await deferOnce($, h)
  await submit($, 'peer message: please carry on with the work now', 'peer')
  await submit($, '<task-notification>x</task-notification>', 'task-notification')
  expect([h.learns().length, h.files.has(DEFER)]).toEqual([0, true])
})
both('(5) a task deferred FIVE times then dropped: one partial trace with every tool since the start', async ($, on) => {
  const h = host(on, mk())
  await deferOnce($, h)
  for (let i = 1; i <= 4; i++) await deferAgain($, h, i)
  await submit($, FOLLOW); await answerNow()
  expect(h.learns().length).toBe(1)
  const t = h.trace(h.learns()[0]!)
  expect(t.trajectory.map((s: any) => s.step)).toEqual([1, 2, 3, 4, 5, 6])
  expect(rowsOf(h, 'learn_deferred').length).toBe(5)
})
// gate off: today's behaviour, byte-identical (the deferral is dropped, nothing learned, no partial row)
const OFF: [string, any][] = [
  ['no partial_traces announcement', { partial: false }],
  ['the announcement withdrawn', { files: ANN(PARTIAL_TRACES_FILE, false) }],
  ['the user config says false', { cfg: { userMessages: true, partialTraces: false } }],
  ['the user config is not readable JSON', { files: { [GC]: '{broken' } }],
  ['the repo says false', { files: { [`${CWD}/.ace/config.json`]: JSON.stringify({ orgId: 'org_t', projectId: PRJ, partialTraces: false }) } }],
]
for (const [name, o] of OFF)
  both(`(6) gate off (${name}): today's behaviour: the deferral is dropped, nothing is learned, no partial row`, async ($, on) => {
    const h = host(on, mk(o))
    await deferOnce($, h)
    const tsid = tsidOf(h)
    await submit($, FOLLOW); await answerNow()
    expect([h.learns().length, h.files.has(DEFER), tsidOf(h) !== tsid]).toEqual([0, false, true])
    expect(h.rows().some((r: any) => /^partial_|double_booked/.test(r.event))).toBe(false)
  })
both('(6b) the user_messages gate closed but partial open: the partial trace goes, the follow-up text does NOT, and the next task is not flagged', async ($, on) => {
  const h = host(on, mk({ um: false }))
  await deferOnce($, h)
  await submit($, FOLLOW); await answerNow()
  const t = h.trace(h.learns()[0]!)
  expect([t.partial_deferred, t.user_messages]).toEqual([true, undefined])
  await $.turn.start({ text: FOLLOW, turnId: 't2' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/z.py', old_string: 'a', new_string: 'b' } as any)
  await $.turn.complete({ answer: 'done', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any); await answerNow()
  expect(h.trace(h.learns()[1]!).user_messages_double_booked_with).toBe(undefined)
})
both('(8) the log rows carry counts only, never the text of either prompt', async ($, on) => {
  const h = host(on, mk())
  await deferOnce($, h)
  await submit($, FOLLOW); await answerNow()
  const mine = JSON.stringify(rowsOf(h, 'partial_trace_taken', 'double_booked', 'user_messages_attached'))
  expect(mine.length > 10).toBe(true)
  expect([mine.includes('GitHub'), mine.includes('gate for server'), mine.includes('domain shift hook')]).toEqual([false, false, false])
})
both('(9) a deferred task without substantial work is not learned (learn_skipped), the deferral is still taken, no double-booking flag', async ($, on) => {
  const h = host(on, mk())
  await submit($); await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await bg($); await done($, 'waiting')
  await submit($, FOLLOW); await answerNow()
  expect([h.learns().length, h.files.has(DEFER), rowsOf(h, 'learn_skipped').length > 0]).toEqual([0, false, true])
  expect(h.files.has(`${SDIR}/double-booked.json`)).toBe(false)
})

// ---------- commit 5: no opt-in for the partial trace (same data as a normal trace); session end with a deferred task ----------
both('(10) announced and no user config at all: the partial trace goes, WITHOUT the typed follow-up and without any user_messages field', async ($, on) => {
  const h = host(on, mk({ cfg: {} }))
  await deferOnce($, h); await submit($, FOLLOW); await answerNow(); await answerNow()
  expect(h.learns().length).toBe(1)
  const t = h.trace(h.learns()[0]!)
  expect([t.partial_deferred, t.user_messages, t.user_messages_double_booked_with]).toEqual([true, undefined, undefined])
  expect(JSON.stringify(t).includes(FOLLOW)).toBe(false)
})
both('(11) a repo can not switch it back on against the user\'s false', async ($, on) => {
  const h = host(on, mk({ cfg: { partialTraces: false }, files: { [`${CWD}/.ace/config.json`]: JSON.stringify({ orgId: 'org_t', projectId: PRJ, partialTraces: true }) } }))
  await deferOnce($, h); await submit($, FOLLOW); await answerNow(); await answerNow()
  expect(h.learns().length).toBe(0)
})
const PEND = `${ROOT}/projects/${PRJ}/deferred-partial`
const stored = (h: any) => [...h.files.keys()].filter((k: string) => k.startsWith(PEND + '/'))
const end = ($: any, sid = SID) => $.session.end({ reason: 'other', sessionId: sid, resume: {} } as any)
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
both('(12) a session that ends with a deferred task: ONE partial trace at the end, nothing left on disk, nothing sent again at the next start', async ($, on) => {
  const h = host(on, mk())
  await deferOnce($, h)
  const tsid = tsidOf(h)
  await end($)
  expect(h.learns().length).toBe(1)
  const t = h.trace(h.learns()[0]!)
  expect([t.partial_deferred, t.session_id, t.trajectory.length]).toEqual([true, tsid, 2])
  expect(stored(h)).toEqual([])
  await start($)
  expect(h.learns().length).toBe(1)
})
let fail = false
const failing = (o: any = {}) => ({ ...mk(o), beforeWrite: async (p: string) => { if (fail && p.includes('/tmp/ace-trace-')) throw new Error('disk full') } })
both('(13) the learn fails at session end: the task is stored (private write) and sent exactly once at the next start of the SAME project', async ($, on) => {
  let sid = SID
  const h = host(on, { ...failing(), sid: () => sid })
  await deferOnce($, h)
  const tsid = tsidOf(h)
  fail = true; await end($); fail = false
  expect([h.learns().length, stored(h).length]).toEqual([0, 1])
  sid = 'sess-2'; await start($)
  expect(h.learns().length).toBe(1)
  expect([h.trace(h.learns()[0]!).session_id, h.trace(h.learns()[0]!).partial_deferred, stored(h).length]).toEqual([tsid, true, 0])
  sid = 'sess-3'; await start($)
  expect(h.learns().length).toBe(1)
})
both('(14) a stored file of ANOTHER binding in this dir is not sent and stays; a corrupt one is dropped and counted', async ($, on) => {
  const other = `${PEND}/x.json`
  const h = host(on, mk({ files: { [other]: JSON.stringify({ org: 'org_t', project: 'prj_other', task: 'x', at: T0S * 1000, state: { task_session_id: 'x', user_prompt: HUMAN }, tools: [] }), [`${PEND}/bad.json`]: '{broken' } }))
  await start($)
  expect([h.learns().length, h.files.has(other), h.files.has(`${PEND}/bad.json`)]).toEqual([0, true, false])
  expect(rowsOf(h, 'deferred_partial_dropped').map((r: any) => [r.reason, r.count])).toEqual([['corrupt', 1]])
})
both('(15) gate off at session end: today\'s behaviour, counted (session_end_pending with count), nothing stored', async ($, on) => {
  const h = host(on, mk({ partial: false }))
  await deferOnce($, h); await end($)
  expect([h.learns().length, stored(h).length]).toEqual([0, 0])
  expect(rowsOf(h, 'session_end_pending').map((r: any) => [r.deferred, r.count])).toEqual([[true, 1]])
})

// real run 2026-12-21: the most frequent complaint shape (task in the background, he sees an answer, complains) carried no answer_end
both('a complaint that dropped the deferral carries answer_end: the last visible assistant text before it was typed', async ($, on) => {
  const msgs = [{ role: 'assistant', text: 'earlier paragraph\n\nStarted it in the background.' }, { role: 'user', text: 'verarscht du mich ... wann habe ich dir das geschrieben' }]
  const judge = () => ({ isAnswered: true, text: JSON.stringify({ label: 'reject', confidence: 0.97 }) })
  const h = host(on, { ...mk(), model: judge, messages: () => msgs } as any)
  await deferOnce($, h)
  await submit($, 'verarscht du mich ... wann habe ich dir das geschrieben'); await answerNow()
  const m = h.trace(h.learns()[0]!).user_messages[0]
  expect([m.source, m.kind, m.answer_end]).toEqual(['follow_up_that_dropped_the_deferral', 'complaint', 'earlier paragraph\n\nStarted it in the background.'])  // 8.4.22: the last paragraphs up to 400
})
