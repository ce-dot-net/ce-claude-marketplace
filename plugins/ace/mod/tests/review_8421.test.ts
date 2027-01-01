// The independent review of f9a752c6..41ddc8dd (VERDICT NO) and the follow-up decisions: B1 / B2 double booking, answer_end = the last visible assistant text,
// typed texts stored with a deferred task, partialTraces exact-true, mv -n / stale claims / maximum age, log counts, launcher-failed partial.
import { expect } from 'claude-code/testing'
import { both, answerNow } from './both.ts'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, HUMAN, PRJ, ROOT, SDIR, SID, done, host, mainTask, settle, submit, drain as wait } from './helpers.ts'
import { PARTIAL_TRACES_FILE, TASK_ANSWER_END_FILE, USER_MESSAGES_FILE, sha256Hex, switchFileFor } from '../lib/cohort.ts'
import { REJECTION_SYSTEM } from '../lib/rejection.ts'
import { pyDumps } from '../lib/pyjson.ts'

const T0S = 1_800_000_000
const sw = (f: string, on = true) => ({ [`${ROOT}/${switchFileFor(f, 'org_t', PRJ)}`]: JSON.stringify({ on, at: T0S, org: 'org_t', project: PRJ }) })
const GC = '/home/u/.config/ace/config.json', CFG = JSON.stringify({ userMessages: true })
const CI = 'GitHub CI is no gate for server releases'
const PEND = `${ROOT}/projects/${PRJ}/deferred-partial`
const mk = (o: any = {}) => ({ search: () => ({ stdout: S8 }), env: {}, ...(o.opts ?? {}),
  files: { ...sw(USER_MESSAGES_FILE), ...(o.partial === false ? {} : sw(PARTIAL_TRACES_FILE)), [GC]: o.cfg ?? CFG, ...(o.files ?? {}) } })
const typed = ($: any, text = CI) => $.prompt.submit({ text, wait: false, origin: { kind: 'composer' }, turnId: 't1' } as any)
const complete = ($: any, id: string, answer = 'ok', reason = 'answer') => $.turn.complete({ answer, durationMs: 5, isAborted: false, turnId: id, reason } as any)
const edit = ($: any) => $.tool.call({ tool: 'Edit', file_path: '/proj/z.py', old_string: 'a', new_string: 'b' } as any)
const traces = (h: any) => h.learns().map((l: any) => h.trace(l))
const rowsOf = (h: any, ...ev: string[]) => h.rows().filter((r: any) => ev.includes(r.event))
const stored = (h: any) => [...h.files.keys()].filter((k: string) => k.startsWith(PEND + '/'))
const end = ($: any) => $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
async function deferOnce($: any, h: any) { await mainTask($, h); await $.classic.Stop({ session_id: SID, background_tasks: [{ type: 'subagent', status: 'running' }] } as any); await done($, 'waiting') }

// ---------- B1: a late self-eval (the default) must not send the typed text twice ----------
test('B1: the text starts its own turn while the ended task\'s self-eval is still running: it is that task\'s text only', async ($, on) => {
  let release!: () => void
  const gate = new Promise<void>(r => { release = r })
  const h = host(on, { ...mk(), selfEval: true, model: async (e: any) => { if (e.system !== REJECTION_SYSTEM) await gate; return { isAnswered: false, reason: 'api-error' } } } as any)
  await mainTask($, h); h.advance(10); await typed($); await done($)
  await $.turn.start({ text: CI, turnId: 't2' } as any); await edit($)
  release(); await settle(h, 1); await wait()
  await complete($, 't2'); await settle(h, 2); await wait()
  const [a, b] = traces(h)
  expect([a.user_messages, b.task, b.user_messages]).toEqual([undefined, 'User request: ' + CI, undefined])
})
test('B1b: with a late self-eval an undelivered text is in NO trace of its own task, and once in the next one', async ($, on) => {
  let release!: () => void
  const gate = new Promise<void>(r => { release = r })
  const h = host(on, { ...mk(), selfEval: true, model: async (e: any) => { if (e.system !== REJECTION_SYSTEM) await gate; return { isAnswered: false, reason: 'api-error' } } } as any)
  await mainTask($, h); h.advance(10); await typed($); await done($)
  release(); await settle(h, 1); await wait()
  await mainTask($, h); await done($); await answerNow(); await settle(h, 2); await wait()
  const [a, b] = traces(h)
  expect([a.user_messages, (b.user_messages ?? []).map((m: any) => m.text)]).toEqual([undefined, [CI]])
})
// ---------- B2: a parked (auth-held) learn must not send the task's own prompt again ----------
both('B2: a task learned while auth is held (parked) never travels later as own_turn_unlearned', async ($, on) => {
  const h = host(on, mk())
  await mainTask($, h)
  h.advance(1000); h.put(`${ROOT}/auth-rejected`, sha256Hex(CFG))
  await done($); await wait()
  h.advance(1000); h.put(`${ROOT}/auth-rejected`, 'ok')
  await submit($, 'second task with real work please'); await $.turn.start({ text: 'second task with real work please', turnId: 't9' } as any)
  await edit($); await complete($, 't9'); await wait()
  expect(traces(h).some((t: any) => (t.user_messages ?? []).some((m: any) => m.text === HUMAN))).toBe(false)
})
// ---------- (a) answer_end = the last VISIBLE assistant text before the typing ----------
const COMPLAINT = 'verarscht du mich ... wann habe ich dir das geschrieben'  // a note like every attached text: answer_end while task_answer_end is announced
for (const [name, msgs, want] of [
  ['the running turn already showed text: that one', [{ role: 'assistant', text: 'Old answer.' }, { role: 'user', text: HUMAN }, { role: 'assistant', text: 'Intro.\n\nI am now deleting the gate.' }], 'Intro.\n\nI am now deleting the gate.'],
  ['the running turn showed none: the previous answer', [{ role: 'assistant', text: 'The previous answer.' }, { role: 'user', text: HUMAN }, { role: 'assistant', text: '', toolUses: [{}] }], 'The previous answer.'],
] as [string, any[], string][])
  both(`(a) answer_end, ${name}`, async ($, on) => {
    const h = host(on, { ...mk({ files: sw(TASK_ANSWER_END_FILE) }), messages: () => msgs } as any)
    await mainTask($, h); h.advance(10); await typed($, COMPLAINT); h.advance(10); await edit($); await done($); await answerNow(); await wait()
    expect(traces(h)[0].user_messages[0].answer_end).toBe(want)
  })
// ---------- (b) a stored deferred task keeps the typed texts while consent is on ----------
let fail = false
const failing = (o: any = {}) => ({ ...mk(o), beforeWrite: async (p: string) => { if (fail && p.includes('/tmp/ace-trace-')) throw new Error('disk full') } })
for (const [name, cfg, on_] of [['consent on: the texts are stored redacted and sent with the recovered task', CFG, true], ['consent off: no text is stored', '{}', false]] as [string, string, boolean][])
  both(`(b) session end, the learn fails, ${name}`, async ($, on) => {
    let sid = SID
    const h = host(on, { ...failing({ cfg }), sid: () => sid } as any)
    await mainTask($, h); h.advance(10); await typed($); h.advance(10); await edit($)
    await $.classic.Stop({ session_id: SID, background_tasks: [{ type: 'subagent', status: 'running' }] } as any); await done($, 'waiting')
    fail = true; await end($); fail = false
    expect(stored(h).length).toBe(1)
    expect(h.files.get(stored(h)[0]!)!.includes(CI)).toBe(on_)
    sid = 'sess-2'; await start($); await wait()
    expect(traces(h).length).toBe(1)
    expect((traces(h)[0].user_messages ?? []).some((m: any) => m.text === CI)).toBe(on_)
    expect(stored(h)).toEqual([])
  })
// ---------- (d) partialTraces: present = only exact true is on ----------
for (const [name, o] of [['user "false" (a string)', { cfg: '{"partialTraces":"false"}' }], ['user 0', { cfg: '{"partialTraces":0}' }],
  ['repo "false" (a string)', { files: { [`${CWD}/.ace/config.json`]: JSON.stringify({ orgId: 'org_t', projectId: PRJ, partialTraces: 'false' }) } }]] as [string, any][])
  both(`(d) partialTraces ${name}: off`, async ($, on) => {
    const h = host(on, mk(o))
    await deferOnce($, h); await submit($, CI); await answerNow(); await wait()  // 8.4.25: the partial trace now self-evals: answerNow first
    expect(traces(h).length).toBe(0)
  })
both('(d) partialTraces true (user and repo) and absent: on', async ($, on) => {
  const h = host(on, mk({ cfg: '{"partialTraces":true}', files: { [`${CWD}/.ace/config.json`]: JSON.stringify({ orgId: 'org_t', projectId: PRJ, partialTraces: true }) } }))
  await deferOnce($, h); await submit($, CI); await answerNow(); await wait()  // 8.4.25: the partial trace now self-evals: answerNow first
  expect(traces(h).length).toBe(1)
})
// ---------- (e) mv -n exit 0 without a move; stale claims. (f) maximum age ----------
const rec = (at: number) => JSON.stringify({ org: 'org_t', project: PRJ, task: 'task-x', at, state: { task_session_id: 'task-x', user_prompt: HUMAN, pattern_ids: [] }, tools: [{ tool: 'Edit', action: 'Edited a', result: 'Success', failed: false, start_ms: 1, end_ms: 2 }] })
both('(e) mv -n that exits 0 but moved nothing: the file is not sent (no claim), no orphan claim', async ($, on) => {
  const h = host(on, mk({ opts: { mvNoop: true }, files: { [`${PEND}/task-x.json`]: rec(T0S * 1000) } }))
  await start($); await wait()
  expect([traces(h).length, stored(h).map((k: string) => k.slice(PEND.length + 1))]).toEqual([0, ['task-x.json']])
})
both('(e) a claim file left behind for more than an hour is counted and deleted', async ($, on) => {
  const h = host(on, mk({ files: { [`${PEND}/task-x.json.claim`]: rec(T0S * 1000) } }))
  h.advance(2 * 3600 * 1000); await start($); await wait()
  expect([stored(h), rowsOf(h, 'deferred_partial_dropped').map((r: any) => r.reason)]).toEqual([[], ['stale_claim']])
})
both('(f) a stored task older than 7 days is deleted and counted even while the gate is closed', async ($, on) => {
  const h = host(on, mk({ partial: false, files: { [`${PEND}/task-x.json`]: rec((T0S - 8 * 86400) * 1000) } }))
  await start($); await wait()
  expect([traces(h).length, stored(h), rowsOf(h, 'deferred_partial_dropped').map((r: any) => r.reason)]).toEqual([0, [], ['expired']])
})
// ---------- (h) the log counts cover the same entries as total_chars ----------
both('(h) pasted_chars in the row counts only the entries that were sent', async ($, on) => {
  const h = host(on, mk())
  await mainTask($, h)
  for (let i = 0; i < 11; i++) { h.advance(2); await typed($, `number ${i}\n<pasted_content id="1">code ${i}</pasted_content id="1">`) }
  h.advance(5); await edit($); await done($); await answerNow(); await wait()
  const t = traces(h)[0], row = rowsOf(h, 'user_messages_attached')[0]
  expect([row.sent, row.pasted_chars]).toEqual([10, t.user_messages.reduce((n: number, m: any) => n + m.pasted_chars, 0)])
})
// ---------- note 6: a partial trace the launcher failed to send is queued: its follow-up is not sent a second time ----------
both('(6) launcher failed, partial trace queued: the next task is flagged double-booked and its text is not queued again', async ($, on) => {
  const h = host(on, mk({ opts: { learnExit: 1 } }))
  await deferOnce($, h)
  const tsid = h.state()!.task_session_id
  await submit($, CI); await $.turn.start({ text: CI, turnId: 't2' } as any); await edit($); await complete($, 't2'); await wait()
  const t2 = JSON.parse(h.enqueued.at(-1)!.body!)   // the launcher failed: the finished traces are in the queue
  expect([t2.user_messages_double_booked_with, (t2.user_messages ?? []).length]).toEqual([tsid, 0])
})
// 8.4.38 (reading b1): a stored deferred task written before the home masking is cleaned again before it leaves
both('b1: a stored deferred record is cleaned again: a home folder in its step input, action or result leaves as <HOME>', async ($, on) => {
  const raw = JSON.stringify({ org: 'org_t', project: PRJ, task: 'task-h', at: T0S * 1000, state: { task_session_id: 'task-h', user_prompt: HUMAN, pattern_ids: [] },
    tools: [{ tool: 'Edit', action: 'Edited /Users/jdoe/src/file.ts', result: 'Success in /Users/jdoe/src', failed: false, start_ms: 1, end_ms: 2,
      input: { file_path: '/Users/jdoe/src/file.ts', old_string: 'a', new_string: 'b' }, output: { filePath: '/Users/jdoe/src/file.ts' } }] })
  const h = host(on, mk({ files: { [`${PEND}/task-h.json`]: raw } }))
  await start($); await wait()
  expect(traces(h).length).toBe(1)
  const t = JSON.stringify(traces(h)[0])
  expect([t.includes('jdoe'), t.includes('<HOME>/src/file.ts')]).toEqual([false, true])
})
both('b1 (reading c): the stored typed texts and the stored prompt and answer end are cleaned again too', async ($, on) => {
  const H = 'see /Users/jdoe/notes/a.md please'
  const raw = JSON.stringify({ org: 'org_t', project: PRJ, task: 'task-t', at: T0S * 1000,
    state: { task_session_id: 'task-t', user_prompt: 'fix /Users/jdoe/app/x.ts now', task_answer_end: 'done in /Users/jdoe/app', pattern_ids: [] },
    tools: [{ tool: 'Edit', action: 'Edited a', result: 'Success', failed: false, start_ms: 1, end_ms: 2 }],
    typed: { entries: [{ task: 'task-t', turn: 't9', ts: T0S * 1000, text: H, truncated: false, head: H, n: 1, answer_end: 'look at /Users/jdoe/b.md' }], records: [], dropped: 0 } })
  const h = host(on, mk({ files: { [`${PEND}/task-t.json`]: raw } }))
  await start($); await wait()
  expect(traces(h).length).toBe(1)
  const t = JSON.stringify(traces(h)[0])
  expect([t.includes('jdoe'), t.includes('<HOME>/app/x.ts')]).toEqual([false, true])
})
// 8.4.38 (reading e): the re-cleaning of a stored record keeps its numbers as stored: a fraction, a whole float, an integer, null and nested lists leave
// byte for byte as 8.4.37 sends them when nothing is to be hidden (a parsed fraction is a PyFloat box, never walked into)
both('b1 (reading e): numbers of a stored record leave byte for byte as stored (fraction, 1.0, integer, null, nested lists)', async ($, on) => {
  const INPUT = '{"lat": 52.52, "w": 1.0, "n": 3, "z": null, "l": [[1.5, 2], [null, "a"]], "e": 1e-07}'
  const raw = `{"org": "org_t", "project": "${PRJ}", "task": "task-n", "at": ${T0S * 1000}, "state": {"task_session_id": "task-n", "user_prompt": "${HUMAN}", "pattern_ids": []}, `
    + `"tools": [{"tool": "mcp__geo__lookup", "action": "Called lookup", "result": "Success", "failed": false, "start_ms": 1, "end_ms": 2, "input": ${INPUT}}]}`
  const h = host(on, mk({ files: { [`${PEND}/task-n.json`]: raw } }))
  await start($); await wait()
  expect(h.learns().length).toBe(1)
  const text: string = h.files.get(h.flag(h.learnArgv(h.learns()[0]), '--transcript'))
  // 8.4.37 writes the record with pyDumps and reads its tool records back with JSON.parse (io/state.ts parseToolRecs): 1.0 leaves as 1 there too
  expect([text.includes('"v"'), text.includes(pyDumps(JSON.parse(INPUT)))]).toEqual([false, true])
})
