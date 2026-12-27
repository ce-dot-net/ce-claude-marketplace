// 8.4.22: answer_end goes with EVERY typed text (note too), it is dropped before any of his texts when the total is over the limit, and the new top-level
// task_answer_end = the last visible paragraph of the agent's answer BEFORE the task's own first prompt (taken at typing, redacted, at most 1,000 code points).
// Gate: the userMessages consent and privacy switches (userMessagesGate) AND the search answer's supports "task_answer_end", stored and checked again at learn.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { both, answerNow } from './both.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, HUMAN, PRJ, ROOT, SDIR, SID, done, host, mainTask, submit } from './helpers.ts'
import { PARTIAL_TRACES_FILE, TASK_ANSWER_END_FILE, USER_MESSAGES_FILE, serverTaskAnswerEnd, sha256Hex, switchFileFor } from '../lib/cohort.ts'
import { buildTrace, userMessagesField, ANSWER_END_MAX, USER_MESSAGES_TOTAL_MAX } from '../lib/trace.ts'
import { REJECTION_SYSTEM } from '../lib/rejection.ts'
import { ANSWER_END_PICK, lastParagraphs } from '../io/usermsg.ts'

const T0S = 1_800_000_000
const swf = (f: string, on = true) => `${ROOT}/${switchFileFor(f, 'org_t', PRJ)}`
const sw = (f: string, on = true) => ({ [swf(f)]: JSON.stringify({ on, at: T0S, org: 'org_t', project: PRJ }) })
const GC = '/home/u/.config/ace/config.json', CFG = JSON.stringify({ userMessages: true, partialTraces: true })
const QUEUE = `${SDIR}/user-messages-queue.json`
const PREV = 'I looked at the gate.\n\nThe gate now waits for CI.'
const PREV_END = PREV  // 8.4.22: both paragraphs fit into 400
const WETTER = 'scheiss Wetter heute, ganz schlimm'
const neutral = (e: any) => e.system !== REJECTION_SYSTEM ? { isAnswered: false, reason: 'api-error' } : { isAnswered: true, text: JSON.stringify({ label: 'neutral', confidence: 0.97 }) }
const mk = (o: any = {}) => ({ search: () => ({ stdout: S8 }), model: neutral, env: o.env ?? {}, ...(o.opts ?? {}),
  files: { ...(o.um === false ? {} : sw(USER_MESSAGES_FILE)), ...(o.tae === false ? {} : sw(TASK_ANSWER_END_FILE)), ...(o.partial ? sw(PARTIAL_TRACES_FILE) : {}),
    [GC]: o.cfg ?? CFG, ...(o.files ?? {}) } })
const complete = ($: any, id: string, answer: string, reason = 'answer') => $.turn.complete({ answer, durationMs: 5, isAborted: reason !== 'answer', turnId: id, reason } as any)
async function answerOnly($: any, text: string, id: string, answer = PREV) { await submit($, text); await $.turn.start({ text, turnId: id } as any); await complete($, id, answer) }
const edit = ($: any) => $.tool.call({ tool: 'Edit', file_path: '/proj/z.py', old_string: 'a', new_string: 'b' } as any)
const wait = () => new Promise(r => setTimeout(r, 60))
const traces = (h: any) => h.learns().map((l: any) => h.trace(l))
async function learned($: any, h: any) { await mainTask($, h); await done($); await answerNow(); await wait(); return h.trace(h.learns()[h.learns().length - 1]!) }

// ---------- 1. answer_end with every typed text ----------
both('1: a note carries answer_end', async ($, on) => {
  const h = host(on, mk())
  await answerOnly($, 'please look at the release gate for me', 't0')
  await answerOnly($, WETTER, 't1', 'Sorry to hear.')
  const m = (await learned($, h)).user_messages.find((x: any) => x.text === WETTER)
  expect([m.kind, m.answer_end]).toEqual(['note', PREV_END])
})
const UM = (extra: any = {}) => ({ text: 'x', truncated: false, ts: '2026-12-21T10:00:00.000Z', after_step: 1, ...extra })
test('1: the validator takes answer_end with kind note and with no kind', () => {
  const ok = [UM({ kind: 'note', answer_end: 'a' }), UM({ answer_end: 'b' })]
  expect(userMessagesField(ok).user_messages).toEqual(ok)
})

// ---------- 3. the size limits drop answer_end first, never a text ----------
test('3: over the total, answer_end goes first (oldest first), every text stays', () => {
  const big = (i: number) => UM({ after_step: i, kind: 'note', text: 'y'.repeat(7500), answer_end: 'z'.repeat(1000) })
  const r = userMessagesField([big(1), big(2), big(3)])
  expect(r.user_messages!.map(m => [m.after_step, 'answer_end' in m])).toEqual([[1, false], [2, false], [3, true]])
  expect([r.user_messages_omitted, r.user_messages_omitted_chars]).toEqual([undefined, 2000])
})
test('3: texts alone over the total: still the newest texts, as before', () => {
  const r = userMessagesField([UM({ after_step: 1, text: 'a'.repeat(8000) }), UM({ after_step: 2, text: 'b'.repeat(8000) }), UM({ after_step: 3, text: 'c'.repeat(8000) }), UM({ after_step: 4, text: 'd'.repeat(8000) })])
  expect([r.user_messages!.map(m => m.after_step), r.user_messages_omitted]).toEqual([[2, 3, 4], 1])
})
both('3: the queue drops answer_end before it drops a text', async ($, on) => {
  const h = host(on, mk())
  await answerOnly($, 'please look at the release gate for me', 't0', 'x'.repeat(5) + '\n\n' + 'E'.repeat(1000))
  // four texts of 7,800 typed after that answer: the newest (its task still open) is not counted; the three before it plus their answer ends are over 24,000
  for (let i = 0; i < 4; i++) { h.advance(2); await submit($, String.fromCharCode(65 + i) + 'y'.repeat(7799)) }  // 8.4.22: answer_end is now at most 400
  const q = JSON.parse(h.files.get(QUEUE)!)
  const mine = q.records.filter((r: any) => r.text.length === 7800)
  expect([mine.length, q.dropped, mine.map((r: any) => 'answer_end' in r)]).toEqual([4, 0, [false, false, true, true]])
})

// ---------- 2. task_answer_end ----------
test('2: serverTaskAnswerEnd reads supports', () => {
  expect([serverTaskAnswerEnd({ supports: ['task_answer_end'] }), serverTaskAnswerEnd({ supports: ['user_messages'] }), serverTaskAnswerEnd({})]).toEqual([true, false, undefined])
})
both('2: the trace carries the last paragraph of the answer before the task prompt', async ($, on) => {
  const h = host(on, mk())
  await answerOnly($, 'please look at the release gate for me', 't0')
  const t = await learned($, h)
  expect(t.task_answer_end).toBe(PREV_END)
  expect(JSON.stringify(h.rows()).includes(PREV_END)).toBe(false)
})
both('2: the first task of a session (no answer before it): absent', async ($, on) => {
  const h = host(on, mk())
  expect('task_answer_end' in (await learned($, h))).toBe(false)
})
for (const [name, o] of [['no task_answer_end announcement', { tae: false }], ['no user_messages announcement', { um: false }], ['no consent', { cfg: '{}' }],
  ['ACE_REJECTION_MODEL=0', { env: { ACE_REJECTION_MODEL: '0' } }]] as [string, any][])
  both(`2: gate closed (${name}): absent, and not in the state`, async ($, on) => {
    const h = host(on, mk(o))
    await answerOnly($, 'please look at the release gate for me', 't0')
    await mainTask($, h)
    expect(JSON.stringify(h.state() ?? {}).includes(PREV_END)).toBe(false)
    await done($); await answerNow(); await wait()
    expect('task_answer_end' in traces(h)[0]).toBe(false)
  })
both('2: the announcement withdrawn between typing and learn: absent', async ($, on) => {
  const h = host(on, mk())
  await answerOnly($, 'please look at the release gate for me', 't0')
  await mainTask($, h)
  h.put(swf(TASK_ANSWER_END_FILE), JSON.stringify({ on: false, at: T0S, org: 'org_t', project: PRJ }))
  await done($); await answerNow(); await wait()
  expect('task_answer_end' in traces(h)[0]).toBe(false)
})
both('2: an answer that is only a secret: absent', async ($, on) => {
  const h = host(on, mk())
  await answerOnly($, 'please look at the release gate for me', 't0', 'sk-ant-api03-' + 'A1b2C3d4E5'.repeat(9))
  expect('task_answer_end' in (await learned($, h))).toBe(false)
})
both('2: at most 400 code points (the tail of a long last paragraph)', async ($, on) => {
  const h = host(on, mk())
  await answerOnly($, 'please look at the release gate for me', 't0', 'ä'.repeat(1500) + ' Schluss.')
  const t = await learned($, h)
  expect([[...t.task_answer_end].length, t.task_answer_end.endsWith(' Schluss.')]).toEqual([ANSWER_END_PICK, true])
})
both('2: the running turn already showed text: the visible text at typing (host transcript)', async ($, on) => {
  const h = host(on, mk({ opts: { messages: () => [{ role: 'assistant', text: 'Old.\n\nOn screen now.' }] } }))
  expect((await learned($, h)).task_answer_end).toBe('Old.\n\nOn screen now.')
})
both('2: a machine-originated turn has none', async ($, on) => {
  const h = host(on, mk())
  await answerOnly($, 'please look at the release gate for me', 't0')
  const W = '<cross-session-message from="bridge:x" from-name="Peer">please probe the nuc over ssh and fix the unit file</cross-session-message>'
  await submit($, W, 'peer'); await $.turn.start({ text: W, turnId: 't1' } as any); await edit($); await done($, 'finished'); await answerNow(); await wait()
  const t = traces(h)[0]
  expect([t.task_origin, 'task_answer_end' in t]).toEqual(['peer', false])
})
both('2: a prompt typed into a running turn and run later: the answer before ITS typing, not a later one', async ($, on) => {
  const h = host(on, mk())
  await answerOnly($, 'please look at the release gate for me', 't0')
  await mainTask($, h)
  const Q = 'and afterwards rename the helper module please'
  await $.prompt.submit({ text: Q, wait: false, origin: { kind: 'composer' }, turnId: 't1' } as any)
  await done($, 'First.\n\nA LATER ANSWER.'); await answerNow(); await wait()
  await $.turn.start({ text: Q, turnId: 't2' } as any); await edit($); await complete($, 't2', 'renamed'); await answerNow(); await wait()
  const t = traces(h).find((x: any) => x.task === 'User request: ' + Q)
  expect(t.task_answer_end).toBe(PREV_END)
})
both('2: a partial trace carries the answer before the deferred task\'s own prompt, not the later one', async ($, on) => {
  const h = host(on, mk({ partial: true }))
  await answerOnly($, 'please look at the release gate for me', 't0')
  await mainTask($, h); await $.classic.Stop({ session_id: SID, background_tasks: [{ type: 'subagent', status: 'running' }] } as any); await done($, 'Waiting.\n\nA LATER ANSWER.')
  await submit($, 'GitHub CI is no gate for server releases'); await wait()
  const t = traces(h)[0]
  expect([t.partial_deferred, t.task_answer_end]).toEqual([true, PREV_END])
})
both('2: a parked trace (held token) carries it', async ($, on) => {
  const h = host(on, mk())
  await answerOnly($, 'please look at the release gate for me', 't0')
  await mainTask($, h)
  h.advance(1000); h.put(`${ROOT}/auth-rejected`, sha256Hex(CFG))
  await done($); await wait()
  expect(JSON.parse(h.enqueued.at(-1)!.body!).task_answer_end).toBe(PREV_END)
})
both('2: a stored deferred task resumed at the next session start carries its own', async ($, on) => {
  const PEND = `${ROOT}/projects/${PRJ}/deferred-partial`
  const rec = JSON.stringify({ org: 'org_t', project: PRJ, task: 'task-x', at: T0S * 1000, state: { task_session_id: 'task-x', user_prompt: HUMAN, pattern_ids: [], task_answer_end: PREV_END },
    tools: [{ tool: 'Edit', action: 'Edited a', result: 'Success', failed: false, start_ms: 1, end_ms: 2 }] })
  const h = host(on, mk({ partial: true, files: { [`${PEND}/task-x.json`]: rec } }))
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any); await wait()
  expect(traces(h)[0].task_answer_end).toBe(PREV_END)
})
test('2: buildTrace: task_answer_end is its own field, it never pushes out a typed text', () => {
  const um = [1, 2, 3].map(i => UM({ after_step: i, text: 'y'.repeat(USER_MESSAGES_TOTAL_MAX / 3) }))
  const a = { userPrompt: HUMAN, tools: [], answer: '', playbookUsed: [], agentType: 'main', appliedLogIds: [], effort: 'normal', userMessages: um }
  const { trace } = buildTrace({ ...a, taskAnswerEnd: 'end' } as any)
  expect([trace.user_messages.length, trace.task_answer_end]).toEqual([3, 'end'])
  for (const bad of ['', '  ', 'x'.repeat(ANSWER_END_MAX + 1), 5]) expect('task_answer_end' in buildTrace({ ...a, taskAnswerEnd: bad } as any).trace).toBe(false)
})

// ---------- 8.4.22 follow-up: answer_end on a note only with the task_answer_end announcement (a 5.15.182/183 server never sees it); every attached text is a note ----------
const SCHEISSE = 'was soll so ne scheisse'
const judging = (e: any) => e.system !== REJECTION_SYSTEM ? { isAnswered: false, reason: 'api-error' }
  : { isAnswered: true, text: JSON.stringify({ label: String(e.prompt).includes('<user_message>\n' + SCHEISSE) ? 'reject' : 'neutral', confidence: 0.97 }) }
for (const [name, tae, want] of [['user_messages only', false, [false, false]], ['user_messages and task_answer_end', true, [true, true]]] as [string, boolean, boolean[]][])
  both(`note gating, ${name}: answer_end ${want[0]} on every note, also on a text the judge would call reject`, async ($, on) => {
    const h = host(on, { ...mk({ tae }), model: judging })
    await answerOnly($, 'please look at the release gate for me', 't0')
    await answerOnly($, WETTER, 't1', 'Sorry to hear.\n\nThe gate waits.')
    await answerOnly($, SCHEISSE, 't2')
    const um = (await learned($, h)).user_messages
    const note = um.find((x: any) => x.text === WETTER), comp = um.find((x: any) => x.text === SCHEISSE)
    expect([note.kind, comp.kind, 'answer_end' in note, 'answer_end' in comp]).toEqual(['note', 'note', ...want])
  })
both('note gating: the announcement withdrawn between typing and learn: the note loses answer_end', async ($, on) => {
  const h = host(on, mk())
  await answerOnly($, 'please look at the release gate for me', 't0')
  await answerOnly($, WETTER, 't1')
  h.put(swf(TASK_ANSWER_END_FILE), JSON.stringify({ on: false, at: T0S, org: 'org_t', project: PRJ }))
  const m = (await learned($, h)).user_messages.find((x: any) => x.text === WETTER)
  expect([m.kind, 'answer_end' in m]).toEqual(['note', false])
})

// ---------- latency: only the last 8,000 characters are read; the key word before a cut is kept ----------
test('lastParagraphs: an 800 KB answer gives its last paragraph when a whole paragraph precedes it in the window', () => {
  expect(lastParagraphs('word '.repeat(160_000) + '\n\nA short paragraph.\n\nFinal words here.\n\n')).toBe('Final words here.')
  expect(lastParagraphs('word '.repeat(160_000) + '\n\nFinal words here.')).toBe(undefined)  // no whole paragraph before the last one in the window: fail-closed
})
test('lastParagraphs: a key word before the 8,000 cut still hides its value (blank lines between)', () => {
  expect(lastParagraphs('x'.repeat(800_000) + '\nPasswort lautet:\n' + '\n'.repeat(9000) + 'Hund7Katze')).toBe(undefined)
  expect(lastParagraphs('x'.repeat(800_000) + '\nPasswort lautet:\n' + 'a\n'.repeat(4000) + '\nHund7Katze')).toBe(undefined)  // the last paragraph would start the window
})

// ---------- review of d43bc3d3 (B1): never cut inside a block that began before the 8,000-character window ----------
const HEX = (i: number) => (i.toString(16).padStart(4, '0') + 'a3f9c2e17b4d').repeat(4).slice(0, 64)
for (const n of [121, 124, 200])
  test(`lastParagraphs: an answer ending in a YAML private_key block of ${n} hex lines leaks no hex line`, () => {
    const body = Array.from({ length: n }, (_, i) => '  ' + HEX(i)).join('\n')
    const out = lastParagraphs('Here is the config you asked for.\n\n```yaml\nprivate_key: |\n' + body + '\n```') ?? ''
    expect(Array.from({ length: n }, (_, i) => HEX(i)).filter(h => out.includes(h.slice(0, 24)))).toEqual([])
  })
test('lastParagraphs: the exact review input (124 lines, no blank line inside) gives no answer_end', () => {
  const body = Array.from({ length: 124 }, (_, i) => '  ' + HEX(i)).join('\n')
  expect(lastParagraphs('intro\n\nprivate_key: |\n' + body)).toBe(undefined)
})
test('lastParagraphs: a PEM key with a blank line inside, its header before the window: nothing of it', () => {
  const b = (k: number) => Array.from({ length: k }, (_, i) => HEX(i)).join('\n')
  const out = lastParagraphs('Key:\n\n-----BEGIN RSA PRIVATE KEY-----\n' + b(140) + '\n\n' + b(3) + '\n-----END RSA PRIVATE KEY-----') ?? ''
  expect([0, 1, 2].filter(i => out.includes(HEX(i).slice(0, 24)))).toEqual([])
})
test('lastParagraphs: an odd code fence before the window (the cut inside a code block): no answer_end', () => {
  expect(lastParagraphs('```\n' + 'line\n\n'.repeat(3000) + 'token: abc\n\nlast line')).toBe(undefined)
})
test('lastParagraphs: a long answer of many short paragraphs keeps its last paragraphs', () => {
  const out = lastParagraphs('Short paragraph here.\n\n'.repeat(40_000) + 'The very end.')!
  expect([out.startsWith('Short paragraph here.'), out.endsWith('\n\nThe very end.'), [...out].length <= 400]).toEqual([true, true, true])
})

// ---------- review of c55f6f55: a long last paragraph that ENDS in blank lines / whitespace / CRLF; the value never travels ----------
const VAL = 'Zx9QvLmK2pRt'
const FILL = 'filler line with plain words\n'.repeat(320)   // ~9 KB, no blank line inside
const PASS = Array.from({ length: 36 }, (_, i) => `w${i}ord${VAL.slice(0, 3)}`).join(' ').slice(0, 360)
const BODIES: [string, string][] = [['Zugangsdaten:\nuser admin\n' + VAL, VAL], ['password:\n' + VAL, VAL], ['export DB_PASSWORD=\n' + VAL, VAL],
  ['password:\n' + PASS, 'w0ord'], ['private_key: |\n  ' + 'ab'.repeat(32) + '\n  ' + VAL, VAL],
  ['private_key: |\n' + Array.from({ length: 130 }, (_, i) => '  ' + HEX(i)).join('\n'), HEX(129).slice(0, 24)]]
for (const end of ['\n\n', '\n  \n', '\r\n\r\n', '\n\n\n  ', '\r\n \r\n', ''])
  for (const [body, secret] of BODIES)
    test(`lastParagraphs: long last paragraph ending ${JSON.stringify(end)}: ${JSON.stringify(body.slice(0, 24))} leaks nothing`, () => {
      const out = lastParagraphs('intro\n\n' + FILL + body + end) ?? ''
      expect(out.includes(secret)).toBe(false)
    })

// ---------- 8.4.22: as many WHOLE paragraphs from the end as fit into 400 code points (at least the last; a last one over 400 keeps its tail) ----------
const P = (n: number, c = 'a') => c.repeat(n)
for (const [name, text, want] of [
  ['a short sign-off after a question: both', 'Intro text here.\n\nShall I also rename the helper module?\n\nSay the word.', 'Intro text here.\n\nShall I also rename the helper module?\n\nSay the word.'],
  ['3 short paragraphs', 'One.\n\nTwo.\n\nThree.', 'One.\n\nTwo.\n\nThree.'],
  ['the last one alone over 400: its tail', 'Before.\n\n' + P(300, 'x') + P(300, 'y'), P(100, 'x') + P(300, 'y')],
  ['boundary at exactly 400 (two paragraphs of 199 + the blank line)', 'Before it.\n\n' + P(199, 'b') + '\n\n' + P(199, 'c'), P(199, 'b') + '\n\n' + P(199, 'c')],
  ['one code point over 400: only the last', 'Before it.\n\n' + P(200, 'b') + '\n\n' + P(199, 'c'), P(199, 'c')],
  ['markdown stays', 'Text.\n\n- **a** `x`\n- b\n\n| a | b |', 'Text.\n\n- **a** `x`\n- b\n\n| a | b |'],
] as [string, string, string][])
  test(`lastParagraphs: ${name}`, () => { expect(lastParagraphs(text)).toBe(want) })
test('lastParagraphs: many tiny paragraphs: the newest 67 fit exactly, one more would not', () => {
  const ps = Array.from({ length: 200 }, (_, i) => `p${i}`), out = lastParagraphs(ps.join('\n\n'))!
  const k = out.split('\n\n').length
  expect([out, k, [...ps.slice(-(k + 1)).join('\n\n')].length > 400]).toEqual([ps.slice(-67).join('\n\n'), 67, true])  // 67 x 4 + 66 x 2 = 400
})
test('lastParagraphs: a long answer keeps one whole window paragraph before the picked ones as context', () => {
  expect(lastParagraphs('word '.repeat(160_000) + '\n\nContext.\n\nShort question?\n\nOk.')).toBe('Short question?\n\nOk.')
  const tail = Array.from({ length: 300 }, (_, i) => `q${i}`).join('\n\n')
  expect(lastParagraphs('word '.repeat(160_000) + '\n\n' + tail)!.endsWith('q299')).toBe(true)
})
