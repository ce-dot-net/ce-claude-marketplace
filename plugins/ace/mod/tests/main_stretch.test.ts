// ACE mod suite, stage 2: a MAIN turn opened by a task notification (M) or a sub-agent's hand-back (P2) is a machine stretch: its own fresh task id,
// a machine task_origin, no prompt-time search, a short task text from the job / the report, continuation_of only when the launch record resolves the
// job to the task that launched it, the machine-stretch gate (>= 3 calls, one state-changing). The launch record (io/continuation.ts): tool_use_id /
// agent id -> launching task, an entry removed only when its job is final. P1 / P3 (a peer message as a task): ./peer_task.test.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, HUMAN, PRJ, ROOT, SDIR, SID, UUID4, done, host, settle, spawn, submit, until } from './helpers.ts'
import { USER_MESSAGES_FILE, switchFileFor } from '../lib/cohort.ts'
import { agentFrom, jobText, notificationIds } from '../io/continuation.ts'
import { expectLinear } from './timing.ts'

const LAUNCH = `${SDIR}/launches.json`
const launches = (h: any) => JSON.parse(h.files.get(LAUNCH) ?? '{}')
const note = (o: { tu?: string; task?: string; agent?: string; status?: string; summary?: string } = {}) => '<task-notification>\n'
  + `<task-id>${o.task ?? 'b7x2k9q1'}</task-id>\n` + (o.tu ? `<tool-use-id>${o.tu}</tool-use-id>\n` : '') + (o.agent ? `<agent-id>${o.agent}</agent-id>\n` : '')
  + '<output-file>/tmp/b7x2k9q1.output</output-file>\n' + `<status>${o.status ?? 'completed'}</status>\n`
  + `<summary>${o.summary ?? 'Background command "npm test" completed (exit code 0)'}</summary>\n</task-notification>`
const JOB = 'Woken by: a notification (completed)'  // a closed word, never the summary (was the summary + status)
const INNER = 'please probe the nuc over ssh and fix the broken unit file there'
const PEER = `<cross-session-message from="bridge:session_x" from-name="Peer">${INNER}</cross-session-message>`
const REPORT = (from = 'agent-1') => `<agent-message from="${from}">Done: ported the matcher to TypeScript.\nDetails follow on the next lines.</agent-message>`
const CORR = 'no, use the other file instead please'
const UM_ON = { [`${ROOT}/${switchFileFor(USER_MESSAGES_FILE, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }), '/home/u/.config/ace/config.json': JSON.stringify({ userMessages: true }) }
const rowsOf = (h: any, ...ev: string[]) => h.rows().filter((r: any) => ev.includes(r.event))
const turnEnds = (h: any) => rowsOf(h, 'turn_end').filter((r: any) => r.agent_id === null)
const traces = (h: any) => h.learns().map((l: any) => h.trace(l))
const mk = (on: any, o: any = {}) => host(on, { search: () => ({ stdout: S8 }), ...o })
const meta = ($: any, text: string, kind: string, extra: any = {}) => $.prompt.submit({ text, wait: false, origin: { kind }, isMeta: true, ...extra } as any)
const bash = ($: any, command: string, extra: any = {}) => $.tool.call({ tool: 'Bash', command, ...extra } as any)
const read = ($: any, file = '/proj/README.md') => $.tool.call({ tool: 'Read', file_path: file } as any)
const work = async ($: any, tag = 's') => { for (let i = 0; i < 3; i++) await bash($, `${tag} step ${i}`) }
const complete = ($: any, turnId: string, o: any = {}) => $.turn.complete({ answer: 'checked', durationMs: 5, isAborted: false, turnId, reason: 'answer', ...o } as any)
// a typed main task that launches a background Bash (tool_use_id toolu_bg1) and is learned
// side: where the host is expected to send the launching task's trace: 'sent' (a learn) or 'sinked' (the sink dir), never either
async function launched($: any, h: any, tu = 'toolu_bg1', side: 'sent' | 'sinked' = 'sent') {
  await submit($)
  const id = h.state()!.task_session_id
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await bash($, 'npm test', { tool_use_id: tu, run_in_background: true })
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($)
  await until(`the launching task's trace is ${side}`, () => side === 'sent' ? h.learns().length >= 1 : [...h.files.keys()].some((k: string) => k.startsWith('/sink/ace-trace-')))
  return id
}
// a second background job of the SAME (already learned) task: its launch entry as a call of that task would have written it
function launchAgain(h: any, first: string, tu: string) {
  const d = launches(h)
  d.tools[tu] = { task_session_id: first, key: 'main', tool: 'Bash' }
  h.put(LAUNCH, JSON.stringify(d))
}
// a notification turn: opened, worked, completed
async function stretch($: any, text: string, turnId: string, w: ($: any) => Promise<unknown> = work, kind = 'task-notification') {
  await $.prompt.submit({ text, wait: false, origin: { kind } } as any)
  await $.turn.start({ text, turnId } as any)
  await w($)
  await complete($, turnId)
}

// ---------- the launch record ----------
test('L1 the launch record: a background-capable call stores tool_use_id -> launching task; a spawn stores agent id -> launching task; it survives reap', async ($, on) => {
  const h = mk(on)
  await submit($)
  const id = h.state()!.task_session_id
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await bash($, 'npm test', { tool_use_id: 'toolu_bg1', run_in_background: true })
  await bash($, 'ls', { tool_use_id: 'toolu_fg1' })  // a foreground Bash launches nothing
  await read($)  // a Read launches nothing
  await spawn($, 'review the domain shift python port for parity bugs')
  const r = launches(h)
  expect(r.tools.toolu_bg1).toMatchObject({ task_session_id: id, key: 'main', tool: 'Bash' })
  expect(Object.keys(r.tools)).toEqual(['toolu_bg1'])
  expect(r.agents['agent-1']).toBe(id)
  await done($); await settle(h)
  expect(launches(h).tools.toolu_bg1.task_session_id).toBe(id)  // after the task's reap
  expect(JSON.stringify(r)).not.toContain('npm test')
})

test('L2 no cap: a job launched before 300 others still resolves', async ($, on) => {
  const h = mk(on)
  const first = await launched($, h)
  await submit($, HUMAN + ' and many more jobs'); await $.turn.start({ text: 'x', turnId: 't2' } as any)
  for (let i = 0; i < 300; i++) await bash($, 'x', { tool_use_id: `toolu_${i}`, run_in_background: true })
  await done($, 'ok'); await settle(h)
  await stretch($, note({ tu: 'toolu_bg1' }), 'n1')
  expect(traces(h).at(-1).continuation_of).toEqual({ task_session_id: first, seq: 1 })
})

test('L3 a background shell\'s final notification (a status) removes its entry once consumed: a second one resolves to nothing', async ($, on) => {
  const h = mk(on)
  await launched($, h)
  await stretch($, note({ tu: 'toolu_bg1' }), 'n1')
  expect('toolu_bg1' in launches(h).tools).toBe(false)
  await stretch($, note({ tu: 'toolu_bg1' }), 'n2')
  expect(traces(h).at(-1).continuation_of).toBe(undefined)
})

test('L4 an agent that notifies twice (waiting on its own work, then finished) resolves both times; its entry stays', async ($, on) => {
  const h = mk(on)
  await submit($); const id = h.state()!.task_session_id
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await spawn($, 'review the domain shift python port for parity bugs')
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($); await settle(h)
  await stretch($, note({ task: 'agent-1', summary: 'Agent "review" is waiting on its own background work' }), 'n1')
  await stretch($, note({ task: 'agent-1', summary: 'Agent "review" finished' }), 'n2')
  expect(traces(h).slice(1).map((t: any) => t.continuation_of)).toEqual([{ task_session_id: id, seq: 1 }, { task_session_id: id, seq: 2 }])
  expect(launches(h).agents['agent-1']).toBe(id)
})

// ---------- the notification parser, pinned on the SHAPES of real notifications (every id, path and free text synthetic) ----------
const PRE = '[SYSTEM NOTIFICATION - NOT USER INPUT]\nThis is an automated background-task event, NOT a message from the user.\n\n'
const SHAPES: [string, string, ReturnType<typeof notificationIds>][] = [
  ['agent result (preamble, task-id, tool-use-id, status, summary, result)', PRE + '<task-notification>\n<task-id>a0f1e2d3c4b5a6978</task-id>\n<tool-use-id>toolu_01SYNTHAGENT</tool-use-id>\n<output-file>/tmp/syn/agent.output</output-file>\n<status>completed</status>\n<summary>Agent "synthetic review" finished</summary>\n<result>synthetic result</result>\n</task-notification>',
    { toolUseId: 'toolu_01SYNTHAGENT', taskId: 'a0f1e2d3c4b5a6978', agentId: undefined, status: 'completed' }],
  ['agent waiting on its own background work (no tool-use id)', '<task-notification>\n<task-id>a0f1e2d3c4b5a6978</task-id>\n<output-file>/tmp/syn/agent.output</output-file>\n<status>completed</status>\n<summary>Agent "synthetic review" is waiting on its own background work</summary>\n</task-notification>',
    { toolUseId: undefined, taskId: 'a0f1e2d3c4b5a6978', agentId: undefined, status: 'completed' }],
  ['background shell completed with exit code', '<task-notification>\n<task-id>bsyn0001</task-id>\n<tool-use-id>toolu_01SYNTHSHELL</tool-use-id>\n<output-file>/tmp/syn/shell.output</output-file>\n<status>failed</status>\n<summary>Background command "synthetic cmd" failed with exit code 2</summary>\n</task-notification>',
    { toolUseId: 'toolu_01SYNTHSHELL', taskId: 'bsyn0001', agentId: undefined, status: 'failed' }],
  ['monitor event (no status)', '<task-notification>\n<task-id>bmon0001</task-id>\n<summary>Monitor event: "synthetic watch"</summary>\n<event>synthetic line</event>\n</task-notification>',
    { toolUseId: undefined, taskId: 'bmon0001', agentId: undefined, status: undefined }],
  ['an agent id tag', '<task-notification>\n<task-id>zz1</task-id>\n<agent-id>a0f1e2d3c4b5a6978</agent-id>\n<status>killed</status>\n<summary>synthetic</summary>\n</task-notification>',
    { toolUseId: undefined, taskId: 'zz1', agentId: 'a0f1e2d3c4b5a6978', status: 'killed' }],
  ['a hand-back wrapper (no notification ids)', '<agent-message from="a0f1e2d3c4b5a6978">synthetic report line\nmore</agent-message>', { toolUseId: undefined, taskId: undefined, agentId: undefined, status: undefined }],
]
test('parser: the ids and status of each real notification shape', () => {
  for (const [name, text, want] of SHAPES) expect([name, notificationIds(text)]).toEqual([name, want])
  expect(agentFrom(SHAPES[5]![1])).toBe('a0f1e2d3c4b5a6978')
  expect(jobText(SHAPES[0]![1])).toBe('Woken by: a notification (completed)')  // was the summary + status
  expect(jobText(SHAPES[3]![1])).toBe('Woken by: a notification')  // no status: the word alone (was the summary)
})
test('parser: garbage, an empty block and a huge text are an unresolved stretch, never a throw, in linear time', () => {
  for (const t of ['', '<<<task-id>>>', '<task-notification></task-notification>', '<task-id></task-id><tool-use-id> </tool-use-id>', '<summary>' + 'x'.repeat(10)])
    expect(notificationIds(t)).toEqual({ toolUseId: undefined, taskId: undefined, agentId: undefined, status: undefined })
  expect(typeof jobText('<summary>' + 'x'.repeat(10))).toBe('string')
  expectLinear((f: number) => ('<summary><status><task-id><tool-use-id ' + 'y'.repeat(40)).repeat(Math.round(20000 * f)), (t: string) => { notificationIds(t); jobText(t); agentFrom(t) }, 'notification parser')
})

// ---------- M1 / M2 ----------
test('M1 a turn opened by a task notification after the last task ended: its OWN machine task (fresh id, no search, the job as text); continuation_of via the tool-use id', async ($, on) => {
  const h = mk(on, { files: UM_ON })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  const first = await launched($, h)
  const searched = h.searches().length
  const t1 = traces(h)[0]
  await $.prompt.submit({ text: note({ tu: 'toolu_bg1' }), wait: false, origin: { kind: 'task-notification' } } as any)
  const st = h.state()!
  expect(UUID4.test(st.task_session_id) && st.task_session_id !== first).toBe(true)
  expect([st.task_origin, st.user_prompt, st.continuation_of, st.continuation_seq, st.retrieval_id, st.pattern_ids]).toEqual(['task-notification', JOB, first, 1, null, []])
  expect(h.searches().length).toBe(searched)  // no prompt-time search
  await $.turn.start({ text: note({ tu: 'toolu_bg1' }), turnId: 't2' } as any)
  h.advance(100)
  await $.prompt.submit({ text: CORR, wait: false, origin: { kind: 'composer' }, turnId: 't2' } as any)  // a person types into the stretch's turn
  h.advance(100)
  await work($)
  await complete($, 't2')
  await settle(h, 2)
  const t = traces(h)[1]
  expect([t.session_id, t.task, t.task_origin, t.continuation_of]).toEqual([st.task_session_id, 'User request: ' + JOB, 'task-notification', { task_session_id: first, seq: 1 }])
  expect([t.playbook_used, t.applied_log_ids, t.trajectory.length]).toEqual([[], [], 3])
  expect([t.interactive, t.human_prompt_count, t.conversation_id, t.agent_type]).toEqual([true, t1.human_prompt_count + 1, SID, 'main'])  // the session's own values (the typed text counted)
  for (const k of ['retrieval_id', 'shown_by_retrieval', 'applied_evidence', 'timestamp', 'feedback', 'followup', 'fork_of', 'user_messages', 'task_answer_end']) expect([k, k in t]).toEqual([k, false])
  expect(h.files.get(`${SDIR}/user-messages-queue.json`) ?? '').toContain(CORR)  // the typed text is queued for the person's own next task, as for any machine task
  expect(turnEnds(h).map((r: any) => [r.attached, r.task_session_id, r.continuation_seq])).toEqual([['own', first, undefined], ['machine_stretch', st.task_session_id, 1]])
})

test('M2 continuation_of only when the job resolves; seq counts per launching task; an agent result resolves by its agent id', async ($, on) => {
  const h = mk(on)
  const first = await launched($, h)
  await stretch($, note({ tu: 'toolu_unknown' }), 'n1')                  // not resolvable: no key
  await stretch($, note({ tu: 'toolu_bg1', status: 'failed' }), 'n2')    // seq 1 (the shell's final notification)
  launchAgain(h, first, 'toolu_bg2')
  await stretch($, note({ tu: 'toolu_bg2' }), 'n3')                      // seq 2: the same launching task
  await submit($, HUMAN + ' and delegate the review'); const second = h.state()!.task_session_id
  await $.turn.start({ text: 'x', turnId: 't4' } as any)
  await spawn($, 'review the domain shift python port for parity bugs')  // agent-1, launched by the second task
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any); await complete($, 't4'); await settle(h)
  await stretch($, note({ task: 'agent-1', summary: 'Agent "review" completed' }), 'n5')   // the agent's own id in <task-id>
  await stretch($, note({ task: 'zz', agent: 'agent-1', summary: 'Agent "review" completed' }), 'n6')  // or in <agent-id>
  const ms = traces(h).filter((t: any) => t.task_origin === 'task-notification')
  expect(ms.map((t: any) => t.continuation_of ?? null)).toEqual([null, { task_session_id: first, seq: 1 }, { task_session_id: first, seq: 2 },
    { task_session_id: second, seq: 1 }, { task_session_id: second, seq: 2 }])
  expect(ms[1].task).toBe('User request: Woken by: a notification (failed)')
  expect(new Set(ms.map((t: any) => t.session_id)).size).toBe(5)
})

test('M1 the job text: a closed word and the final status word, nothing of the summary; without a status the word alone', async ($, on) => {
  const h = mk(on)
  const SECRET = 'sk-ant-api03-SECRETSECRET1234567890abcdef'
  await $.prompt.submit({ text: note({ summary: `job failed: key ${SECRET} rejected ` + 'x'.repeat(400) }), wait: false, origin: { kind: 'task-notification' } } as any)
  const a = h.state()!.user_prompt
  expect([a.includes(SECRET), a.includes('job failed'), a]).toEqual([false, false, 'Woken by: a notification (completed)'])
  await $.turn.start({ text: 'x', turnId: 'n1' } as any); await complete($, 'n1')
  await $.prompt.submit({ text: '<task-notification>' + 'y'.repeat(500) + '</task-notification>', wait: false, origin: { kind: 'task-notification' } } as any)
  expect(h.state()!.user_prompt).toBe('Woken by: a notification')
})

// ---------- M3 ----------
test('M3 with a deferred task or an open task state: behaviour unchanged, turn_end deferred / open_state', async ($, on) => {
  const h = mk(on)
  await submit($); const first = h.state()!.task_session_id
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await bash($, 'npm test', { tool_use_id: 'toolu_bg1', run_in_background: true })
  await ($ as any).classic.Stop({ session_id: SID, background_tasks: [{ type: 'shell', status: 'running' }, { type: 'subagent', status: 'running' }] })
  await done($, 'waiting')
  await stretch($, note({ tu: 'toolu_bg1' }), 'n1', async () => {})  // the deferred task's notification: learned as that task
  await settle(h)
  expect([traces(h).length, traces(h)[0].session_id, 'continuation_of' in traces(h)[0]]).toEqual([1, first, false])
  await submit($, HUMAN + ' second'); const second = h.state()!.task_session_id
  await $.turn.start({ text: 'x', turnId: 't2' } as any)               // its turn never ends: the state stays open
  await stretch($, note(), 'n2', async () => {})
  expect(h.state()!.task_session_id).toBe(second)
  expect(turnEnds(h).map((r: any) => [r.attached, r.task_session_id])).toEqual([['own', first], ['deferred', first], ['open_state', second]])
})

// ---------- M4 ----------
// the vote target count (vote_target_count.test.ts): a stretch of a counted launcher continues it: the launcher's record stays, only the tail follows (plus the stretch mark)
test('M4 after a stretch ends last-main-applied.json is the launcher\'s record with only the tail moved (stretch mark) and a pending vote is still pending', async ($, on) => {
  const h = mk(on)
  await launched($, h)
  const target = `${SDIR}/last-main-applied.json`, vote = `${SDIR}/pending-downvote.json`
  const before = h.files.get(target)
  expect(before).toBeTruthy()
  h.put(vote, '{"applied_log_ids": [7], "at": 1800000000}')
  await stretch($, note({ tu: 'toolu_bg1' }), 'n1')
  await settle(h, 2)
  expect(h.learns().length).toBe(2)
  expect([JSON.parse(h.files.get(target)!), h.files.get(vote)]).toEqual([{ ...JSON.parse(before!), answer_tail: 'checked', stretch: true }, '{"applied_log_ids": [7], "at": 1800000000}'])
})

// ---------- M5 ----------
// 8.4.30: a notification stretch has no search of its own any more (the file-name search that ran under its id is removed; the action search skips a
// machine task): what stays is the id the stretch works under, and that is what its trace carries
test('M5 sink trace: session_id equals the stretch\'s own task id; two stretches, two fresh ids, neither the launching task\'s', async ($, on) => {
  const h = mk(on, { env: { ACE_TRACE_SINK: 'file:/sink' } })
  const first = await launched($, h, 'toolu_bg1', 'sinked')
  const ids: string[] = []
  for (const [i, f] of [['n1', '/proj/ace-cli/notes.md'], ['n2', '/proj/claude-plugins/notes.md']] as const)
    await stretch($, note({ tu: 'toolu_bg1' }), i, async (x: any) => { await read(x, f); await work(x); ids.push(h.state()!.task_session_id) })
  const sinkedN = () => [...h.files.keys()].filter(k => k.startsWith('/sink/ace-trace-')).length
  await until('3 sinked traces (the launcher and two stretches)', () => sinkedN() >= 3)
  const sunk = [...h.files.keys()].filter(k => k.startsWith('/sink/ace-trace-')).map(k => JSON.parse(h.files.get(k)!)).filter((t: any) => t.task_origin === 'task-notification')
  expect(sunk.length).toBe(2)
  expect(new Set(sunk.map((t: any) => t.session_id))).toEqual(new Set(ids))
  expect(new Set(ids).size).toBe(2)
  for (const id of ids) expect([UUID4.test(id), id === first]).toEqual([true, false])
})

// the rule for a trace without a search of its own: playbook_used [] and applied_log_ids [] (present), no shown_by_retrieval, no retrieval_id, no feedback.
// The launching task SHOWED and USED a lesson, and the stretch names it again, so an id of the launcher leaking into the stretch's trace would show here.
test('M5b a stretch without a search sends an empty playbook and no applied ids, also when its launching task showed and used lessons', async ($, on) => {
  const h = mk(on)
  await submit($)
  const st0 = h.state()!, used = (st0.pattern_ids as string[]).find(id => typeof st0.retrieval_log_ids?.[id] === 'number')!
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await bash($, 'npm test', { tool_use_id: 'toolu_bg1', run_in_background: true })
  await bash($, `echo ${used}`)  // the launcher uses the lesson
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($)
  await settle(h)
  const t1 = traces(h)[0]
  expect(t1.applied_log_ids).toContain(st0.retrieval_log_ids[used])  // precondition: the launcher's trace credits it
  await stretch($, note({ tu: 'toolu_bg1' }), 'n1', async (x: any) => { await bash(x, `echo ${used}`); await work(x) })
  await settle(h, 2)
  const t = traces(h).find((x: any) => x.task_origin === 'task-notification')!
  expect([t.playbook_used, t.applied_log_ids, 'applied_log_ids' in t]).toEqual([[], [], true])
  for (const k of ['shown_by_retrieval', 'retrieval_id', 'feedback']) expect([k, k in t]).toEqual([k, false])
})

// ---------- M6 ----------
test('M6 a reminder-only line that opens a turn is no boundary and makes no task', async ($, on) => {
  const h = mk(on)
  const R = '<system-reminder>\nThe user opened /proj/x.py.\n</system-reminder>'
  await meta($, R, 'unclassified')
  await $.turn.start({ text: R, turnId: 'r1' } as any); await bash($, 'x'); await complete($, 'r1')
  expect([h.state(), h.learns().length]).toEqual([undefined, 0])
  await submit($); const st = h.files.get(`${SDIR}/patterns-used-main.json`)
  await meta($, R, 'unclassified')
  expect(h.files.get(`${SDIR}/patterns-used-main.json`)).toBe(st)
  expect(turnEnds(h)[0]).toMatchObject({ attached: 'cleared', reason: 'not_a_wake', task_session_id: null })
})

// ---------- M7 ----------
test('M7 the machine-stretch gate applies: 2 calls and 3 read-only calls are skipped, 3 with a state-changing one learned', async ($, on) => {
  const h = mk(on)
  await stretch($, note(), 'n1', async (x: any) => { await bash(x, 'a'); await bash(x, 'b') })
  await stretch($, note(), 'n2', async (x: any) => { await read(x); await read(x); await read(x) })
  await stretch($, note(), 'n3', async (x: any) => { await read(x); await read(x); await bash(x, 'c') })
  await settle(h)
  expect(rowsOf(h, 'learn_skipped').map((r: any) => r.reason)).toEqual(['no_substantial_work', 'no_substantial_work'])
  expect(h.learns().length).toBe(1)
})

// ---------- P2 ----------
test('P2 a sub-agent hand-back that opens a turn: not searched, a machine stretch "Woken by: a hand-back from <type>", continuation_of via the agent id, gate (iii)', async ($, on) => {
  const h = mk(on, { files: UM_ON })
  await submit($); const first = h.state()!.task_session_id
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await spawn($, 'review the domain shift python port for parity bugs')
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($); await settle(h)
  const searched = h.searches().length
  await meta($, REPORT(), 'unclassified')
  expect(h.searches().length).toBe(searched)
  const st = h.state()!
  expect([st.task_origin, st.user_prompt, st.continuation_of, st.continuation_seq]).toEqual(['peer', 'Woken by: a hand-back from general-purpose', first, 1])  // was 'Report from <type>: <first line>'
  await $.turn.start({ text: REPORT(), turnId: 't2' } as any)
  h.advance(100); await $.prompt.submit({ text: CORR, wait: false, origin: { kind: 'composer' }, turnId: 't2' } as any); h.advance(100)
  await work($); await complete($, 't2'); await settle(h, 2)
  const t = traces(h).at(-1)
  expect([t.session_id, t.task_origin, t.continuation_of, 'user_messages' in t]).toEqual([st.task_session_id, 'peer', { task_session_id: first, seq: 1 }, false])
  expect(h.files.get(`${SDIR}/user-messages-queue.json`) ?? '').toContain(CORR)
  expect(turnEnds(h).at(-1)).toMatchObject({ attached: 'machine_stretch', task_session_id: st.task_session_id, continuation_seq: 1 })
  await meta($, REPORT('a0123456789abcdef'), 'unclassified')  // an agent no launch record knows: its id names it, no continuation_of
  expect([h.state()!.user_prompt, 'continuation_of' in h.state()!]).toEqual(['Woken by: a hand-back from an agent', false])  // an unknown type: never the raw from= id (was the id)
  await $.turn.start({ text: 'x', turnId: 't3' } as any); await bash($, 'one'); await bash($, 'two'); await complete($, 't3')
  expect(rowsOf(h, 'learn_skipped').at(-1)).toMatchObject({ reason: 'no_substantial_work' })
})

// ---------- a typed prompt is unchanged in every respect ----------
// captured from e346e28e itself (git archive into the scratchpad), calls WITH tool_use_ids; the only addition allowed since: the turn_end row
const GOLD = {"state_keys":["pattern_ids","retrieval_id","retrieval_log_ids","task_session_id","user_prompt","rendered_context","hook_event_name","render_variant","render_control_pct","pattern_contents","start_head","eval_stats","search_org","search_project","shown_searches","rendered_shown","shown_scores","rendered_credit"],"trace":{"task":"User request: please fix the domain shift hook so it injects patterns when reading plugin files","trajectory":[{"step":1,"tool":"Edit","action":"Edited x.py","result":"Success","status":"ok","start_ms":"#","end_ms":"#","duration_ms":"#","tool_input":{"file_path":"/proj/x.py","old_string":"a","new_string":"b"},"tool_response":{"filePath":"/proj/x.py"}},{"step":2,"tool":"Bash","action":"pytest :: pytest -q","result":"ok","status":"ok","start_ms":"#","end_ms":"#","duration_ms":"#","tool_input":{"command":"pytest -q"},"tool_response":{"stdout":"ok","stderr":"","interrupted":false}},{"step":3,"tool":"Bash","action":"npm run :: npm run watch","result":"ok","status":"ok","start_ms":"#","end_ms":"#","duration_ms":"#","tool_input":{"command":"npm run watch","run_in_background":true},"tool_response":{"stdout":"ok","stderr":"","interrupted":false}}],"result":{"success":true,"failed_steps":0,"output":"Executed 3 tool calls","summary":"done","plugin_version":"0.0.0","outcome_rule":"end-outcome-2"},"playbook_used":["44ab6cce-8087-4b6f-b1e1-f6d2ef8acd12","5186ee32-ee8d-4ee9-b703-48a05d300cb9","6e405d93-ffed-4235-a88b-c781ae662675","f30b94fa-8252-4e86-beac-7eb7dc38f519","ctx-3000000000-ab00","8f7d9b78-2a1b-49cd-8697-bbd0e2520e33"],"agent_type":"main","chain":"mod","session_id":"#","render_variant":"budget","render_path":"mod","render_control_pct":0,"conversation_id":"#","interactive":true,"prompt_origin":"composer","human_prompt_count":1,"metadata":{"stale_check":{"lessons_checked":6,"names_checked":0,"names_missing":0,"names_gone":0,"ms":"#","gone_ids":[],"missing_ids":[],"capped":false,"head_from":"task","names_missing_strict":0,"missing_strict_ids":[],"unasked_ids":[]}},"retrieval_id":"bc01bfce-6a27-40df-8bf8-754472154e76","applied_log_ids":[],"shown_by_retrieval":[{"retrieval_id":"bc01bfce-6a27-40df-8bf8-754472154e76","shown_log_ids":[1003,1001,1002,1000,1005]}],"evidence_source":"none","effort_level":"normal","effort_weight":1,"git":{"commit_hash":"abc123","commit_is_fix":false,"timestamp":"#","insertions":0,"deletions":0,"files_changed":[]}},"rows":["context","reaction_seen","rejection_check","search","declaration","learn_dispatched"]}
test('a typed prompt is unchanged: state keys and the whole trace equal the golden of e346e28e; rows only gain turn_end', async ($, on) => {
  const h = mk(on)
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await submit($)
  const st = h.state()!
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b', tool_use_id: 'toolu_g1' } as any)
  await $.tool.call({ tool: 'Bash', command: 'pytest -q', tool_use_id: 'toolu_g2' } as any)
  await $.tool.call({ tool: 'Bash', command: 'npm run watch', run_in_background: true, tool_use_id: 'toolu_g3' } as any)
  await done($, 'done')
  await settle(h)
  const norm = (o: any) => JSON.parse(JSON.stringify(o, (k, v) => ['session_id', 'task_session_id', 'timestamp', 'start_ms', 'end_ms', 'duration_ms', 'ms', 'prompt_at', 'hook_ms', 'search_ms', 'execution_time_seconds', 'conversation_id'].includes(k) ? '#' : v))
  expect({ state_keys: Object.keys(st), trace: norm(h.trace(h.learns()[0]!)), rows: h.rows().map((r: any) => r.event) }).toEqual({ ...GOLD, rows: ['session_folder_created', ...GOLD.rows, 'turn_end'] })  // the named additions: the folder's birth row, the turn_end row
  const sr = h.rows().find((r: any) => r.event === 'search')
  expect([sr.searched_origin, sr.origin]).toEqual(['composer', 'composer'])  // the named additions on the search row
})

// ---------- review round 1 ----------
const ANOTE = (agent: string) => note({ task: agent, summary: 'Agent "review" finished' })
const skipRows = (h: any) => rowsOf(h, 'search_skipped').filter((r: any) => r.hook === 'UserPromptSubmit')
test('F1 a foreground Bash with a tool_use_id writes no launch file and no entry; a background one does and resolves', async ($, on) => {
  const h = mk(on)
  await submit($); await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  for (let i = 0; i < 5; i++) await bash($, 'ls', { tool_use_id: `toolu_fg${i}` })
  expect(h.files.has(LAUNCH)).toBe(false)
  await bash($, 'npm test', { tool_use_id: 'toolu_bg9', run_in_background: true })
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  const id = h.state()!.task_session_id
  await done($); await settle(h)
  expect(Object.keys(launches(h).tools)).toEqual(['toolu_bg9'])
  await stretch($, note({ tu: 'toolu_bg9' }), 'n1')
  expect(traces(h).at(-1).continuation_of).toEqual({ task_session_id: id, seq: 1 })
})
for (const [what, bad] of [['not JSON', 'not json'], ['non-object maps', '{"tools": [1, 2], "agents": "x", "seqs": null, "sent": 7}'], ['an array', '[1]']] as const)
  test(`F1 a corrupt launches.json (${what}) throws nowhere: the stretch is unresolved`, async ($, on) => {
    const h = mk(on)
    await launched($, h)
    h.put(LAUNCH, bad)
    await bash($, 'x', { tool_use_id: 'toolu_bg7', run_in_background: true })  // tool.call with a corrupt file: no throw
    h.put(LAUNCH, bad)
    await stretch($, note({ tu: 'toolu_bg1' }), 'n1')
    expect(h.state()?.continuation_of ?? traces(h).at(-1).continuation_of).toBe(undefined)
    expect(rowsOf(h, 'error').filter((r: any) => /prompt|tool|turn/.test(r.location ?? '')).length).toBe(0)
  })
test('F1 a launch write that rejects throws neither out of tool.call nor out of the prompt hook: unresolved', async ($, on) => {
  const h = mk(on, { beforeWrite: async (p: string) => { if (p.endsWith('/launches.json')) throw new Error('disk full') } })
  const first = await launched($, h)
  expect(h.files.has(LAUNCH)).toBe(false)
  await stretch($, note({ tu: 'toolu_bg1' }), 'n1')
  expect(traces(h).at(-1)).toMatchObject({ task_origin: 'task-notification' })
  expect('continuation_of' in traces(h).at(-1)).toBe(false)
  expect(first).toBeTruthy()
})
test('F1 an empty tool_use_id is not noted and throws nowhere; a shared id keeps its first launcher, counts, and the stretch row says shared', async ($, on) => {
  const h = mk(on)
  await submit($); const first = h.state()!.task_session_id
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Agent', prompt: 'x', tool_use_id: '' } as any)
  expect(h.files.has(LAUNCH)).toBe(false)
  await $.tool.call({ tool: 'Workflow', tool_use_id: 'toolu_wf' } as any)
  await $.tool.call({ tool: 'Workflow', tool_use_id: 'toolu_wf' } as any)
  expect(launches(h).tools.toolu_wf).toMatchObject({ task_session_id: first, n: 2 })
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($); await settle(h)
  await stretch($, note({ tu: 'toolu_wf' }), 'n1')
  expect(skipRows(h).at(-1)).toMatchObject({ origin: 'task-notification', tool_use_id_present: true, launch_resolved: 'tool', shared: true })
  expect(traces(h).at(-1).continuation_of).toEqual({ task_session_id: first, seq: 1 })
})
test('rows: a stretch prompt\'s row says origin, tool_use_id_present and launch_resolved (tool / agent / none); a task\'s search row its origin as given', async ($, on) => {
  const h = mk(on)
  await launched($, h)
  await stretch($, note({ tu: 'toolu_bg1' }), 'n1')
  await stretch($, note(), 'n2')
  await submit($, HUMAN + ' delegate'); await $.turn.start({ text: 'x', turnId: 't3' } as any)
  await spawn($, 'review the domain shift python port for parity bugs')
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any); await complete($, 't3'); await settle(h)
  await stretch($, ANOTE('agent-1'), 'n3')
  await $.prompt.submit({ text: HUMAN + ' without an origin', wait: false } as any)
  const st = skipRows(h).filter((r: any) => r.origin === 'task-notification')
  expect(st.map((r: any) => [r.tool_use_id_present, r.launch_resolved, r.shared])).toEqual([[true, 'tool', false], [false, 'none', false], [false, 'agent', false]])
  expect(rowsOf(h, 'search').filter((r: any) => r.hook === 'UserPromptSubmit').map((r: any) => r.origin)).toEqual(['composer', 'composer', null])
})
// F3: the hand-back route needs isMeta (the host sets it on every prompt the person did not type)
for (const [what, extra] of [['no origin', {}], ['origin bridge', { origin: { kind: 'bridge' } }], ['origin composer', { origin: { kind: 'composer' } }]] as const)
  test(`F3 a hand-back text without isMeta (${what}) is no stretch: behaviour as at e346e28e (no task, no search)`, async ($, on) => {
    const h = mk(on)
    await $.prompt.submit({ text: REPORT(), wait: false, ...extra } as any)
    expect([h.state(), h.searches().length]).toEqual([undefined, 0])
  })
test('F3 a hand-back delivered as a task notification (isMeta) still gets the report text and the agent id', async ($, on) => {
  const h = mk(on)
  await submit($); const first = h.state()!.task_session_id
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await spawn($, 'review the domain shift python port for parity bugs')
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($); await settle(h)
  await meta($, REPORT(), 'task-notification')
  expect([h.state()!.user_prompt, h.state()!.task_origin, h.state()!.continuation_of]).toEqual(['Woken by: a hand-back from general-purpose', 'peer', first])
})
// F4: the stretch gate counts exact state-changing names
test('F4 the stretch gate: BashOutput / TaskOutput / Read are not state-changing (skipped); two reads and one Bash are learned', async ($, on) => {
  const h = mk(on)
  await stretch($, note(), 'n1', async (x: any) => { await x.tool.call({ tool: 'BashOutput', bash_id: 'b1' }); await x.tool.call({ tool: 'TaskOutput', task_id: 'b1' }); await read(x) })
  await stretch($, note(), 'n2', async (x: any) => { await read(x); await read(x); await bash(x, 'c') })
  await settle(h)
  expect(rowsOf(h, 'learn_skipped').map((r: any) => r.reason)).toEqual(['no_substantial_work'])
  expect(h.learns().length).toBe(1)
})
// F5d: continuation_of names only an id of a trace the client SENT
test('F5d a job launched in a gated-out stretch whose own launcher A was sent: its later stretch names A', async ($, on) => {
  const h = mk(on)
  const A = await launched($, h)
  await stretch($, note({ tu: 'toolu_bg1' }), 'n1', async (x: any) => { await bash(x, 'npm run e2e', { tool_use_id: 'toolu_bg2', run_in_background: true }); await read(x) })  // 2 calls: gated out
  expect(h.learns().length).toBe(1)
  await stretch($, note({ tu: 'toolu_bg2' }), 'n2')
  expect(traces(h).at(-1).continuation_of).toEqual({ task_session_id: A, seq: 2 })
})
test('F5d the same with no resolved launcher: no continuation_of', async ($, on) => {
  const h = mk(on)
  await stretch($, note({ tu: 'toolu_unknown' }), 'n1', async (x: any) => { await bash(x, 'npm run e2e', { tool_use_id: 'toolu_bg2', run_in_background: true }); await read(x) })
  await stretch($, note({ tu: 'toolu_bg2' }), 'n2')
  await settle(h)
  expect(traces(h).length).toBe(1)
  expect('continuation_of' in traces(h)[0]).toBe(false)
})
test('F5d a job launched by a typed task that was skipped (trivial): no continuation_of', async ($, on) => {
  const h = mk(on)
  await submit($, 'ls -la src/parser/'); await $.turn.start({ text: 'x', turnId: 't1' } as any)
  await bash($, 'npm test', { tool_use_id: 'toolu_bg1', run_in_background: true })
  await done($); await until('a learn_skipped row (no learn follows)', () => rowsOf(h, 'learn_skipped').length > 0)
  expect(rowsOf(h, 'learn_skipped').map((r: any) => r.reason)).toEqual(['trivial_task'])
  await stretch($, note({ tu: 'toolu_bg1' }), 'n1')
  await settle(h)
  expect('continuation_of' in traces(h).at(-1)).toBe(false)
})
test('F5d a job launched by a SENT stretch: its later stretch names that stretch', async ($, on) => {
  const h = mk(on)
  await launched($, h)
  await stretch($, note({ tu: 'toolu_bg1' }), 'n1', async (x: any) => { await bash(x, 'npm run e2e', { tool_use_id: 'toolu_bg2', run_in_background: true }); await work(x) })
  await settle(h, 2)
  const S1 = traces(h)[1].session_id
  await stretch($, note({ tu: 'toolu_bg2' }), 'n2')
  await settle(h, 3)
  expect(traces(h).at(-1).continuation_of).toEqual({ task_session_id: S1, seq: 1 })
})

// ---------- review round 2 ----------
test('R2-1 a launches.json that exists but cannot be read: one launch_record_unreadable row (read_error), the file is never overwritten by later writes', async ($, on) => {
  let failing = false
  const h = mk(on, { failRead: (p: string) => failing && p.endsWith('/launches.json') })
  await launched($, h)
  const bytes = h.files.get(LAUNCH)
  failing = true
  await submit($, HUMAN + ' again'); await $.turn.start({ text: 'x', turnId: 't2' } as any)
  await bash($, 'npm test', { tool_use_id: 'toolu_bg2', run_in_background: true })  // noteLaunch
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await complete($, 't2'); await settle(h, 2)                                       // noteSent
  expect(h.files.get(LAUNCH)).toBe(bytes)
  const rows = rowsOf(h, 'launch_record_unreadable')
  expect(rows.map((r: any) => [r.why, r.session_id])).toEqual([['read_error', SID]])
  expect(Object.keys(rows[0]).every(k => ['timestamp', 'event', 'why', 'session_id', 'source', 'plugin_version'].includes(k))).toBe(true)
  await stretch($, note({ tu: 'toolu_bg1' }), 'n1')  // the lookup sees an empty record: unresolved
  expect('continuation_of' in traces(h).at(-1)).toBe(false)
  expect(h.files.get(LAUNCH)).toBe(bytes)
})
test('R2-1 corrupt JSON: one row not_json, later writes replace it with a fresh record; a missing file writes no row', async ($, on) => {
  const h = mk(on)
  await submit($); await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await bash($, 'npm test', { tool_use_id: 'toolu_bg0', run_in_background: true })
  expect(rowsOf(h, 'launch_record_unreadable').length).toBe(0)  // missing before: no row
  h.put(LAUNCH, '{not json')
  await bash($, 'npm test', { tool_use_id: 'toolu_bg1', run_in_background: true })
  await bash($, 'npm test', { tool_use_id: 'toolu_bg2', run_in_background: true })
  expect(rowsOf(h, 'launch_record_unreadable').map((r: any) => r.why)).toEqual(['not_json'])
  expect(Object.keys(launches(h).tools)).toEqual(['toolu_bg1', 'toolu_bg2'])
})
test('R2-1 a record of the wrong shape: one row bad_shape, then replaced', async ($, on) => {
  const h = mk(on)
  await submit($); await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  h.put(LAUNCH, '[1, 2]')
  await bash($, 'npm test', { tool_use_id: 'toolu_bg1', run_in_background: true })
  expect(rowsOf(h, 'launch_record_unreadable').map((r: any) => r.why)).toEqual(['bad_shape'])
  expect(Object.keys(launches(h).tools)).toEqual(['toolu_bg1'])
})
// accepted limit, pinned: a job whose launching task's learn was not dispatched yet (it waits for the self-evaluation) resolves to nothing
test('R2-3a a notification that opens a turn before the launching typed task\'s learn was dispatched: a stretch without continuation_of', async ($, on) => {
  let release!: () => void
  const held = new Promise<void>(r => { release = r })
  const h = mk(on, { selfEval: true, model: async () => { await held; return { isAnswered: false, reason: 'api-error' } } })
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await bash($, 'npm test', { tool_use_id: 'toolu_bg1', run_in_background: true })
  await done($)  // the learn waits for the self-evaluation: not dispatched yet
  await until('the self-evaluation call is pending (the learn is held)', () => h.modelCalls.length >= 1)
  expect(h.learns().length).toBe(0)
  await stretch($, note({ tu: 'toolu_bg1' }), 'n1')
  await settle(h, 1)
  const t = traces(h).find((x: any) => x.task_origin === 'task-notification')
  expect([!!t, t && 'continuation_of' in t]).toEqual([true, false])
  release(); await settle(h, 2)
  expect(h.learns().length).toBe(2)
})
