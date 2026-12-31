// A main task is deferred only by background work it started itself: the ids running when it began (`before`, from the ids seen at the earlier main
// turn end) are another task's and never defer it. Unknown (no ids on the Stop list, an entry without an id, no seen set) = as before.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, HUMAN, LOCKED, PDIR, PRJ, ROOT, SDIR, SID, host, mainTask, settle, submit } from './helpers.ts'
import { newLoad, readSeen } from '../io/state.ts'
import { PARTIAL_TRACES_FILE, USER_MESSAGES_FILE, switchFileFor } from '../lib/cohort.ts'

const sw = (f: string) => `${ROOT}/${switchFileFor(f, 'org_t', PRJ)}`
const ANN = (f: string) => ({ [sw(f)]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }) })
const GC = '/home/u/.config/ace/config.json'
const mk = (on: any) => host(on, { search: () => ({ stdout: S8 }),
  files: { ...ANN(PARTIAL_TRACES_FILE), ...ANN(USER_MESSAGES_FILE), [GC]: JSON.stringify({ userMessages: true, partialTraces: true }) } })
const TWO = HUMAN + ' second task, about the band'
const TOOLS = [{ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }, { tool: 'Bash', command: 'pytest -q' }]
const e = (id: string | null, type = 'subagent', status = 'running') => ({ ...(id === null ? {} : { id }), type, status })
const stop = ($: any, list?: any[]) => $.classic.Stop({ session_id: SID, ...(list ? { background_tasks: list } : {}) })
const rowsOf = (h: any, ...ev: string[]) => h.rows().filter((r: any) => ev.includes(r.event))
const traces = (h: any) => h.learns().map((l: any) => h.trace(l))
const begin = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
// one main task: its prompt, its tools, the Stop list, the end of the turn
const task = async ($: any, id: string, text: string, list?: any[]) => {
  await submit($, text); await $.turn.start({ text, turnId: id } as any)
  for (const t of TOOLS) await $.tool.call(t as any)
  await stop($, list)
  await $.turn.complete({ answer: 'done ' + id, durationMs: 5, isAborted: false, turnId: id, reason: 'answer' } as any)
}
// the notification turn of a deferred task: its own turn id, the Stop list as the host gives it then
const NOTE = '<task-notification>agent finished</task-notification>'
const wake = async ($: any, id: string, list: any[]) => {
  await submit($, NOTE, 'task-notification'); await $.turn.start({ text: NOTE, turnId: id } as any)
  await $.tool.call({ tool: 'Bash', command: 'git status' } as any); await stop($, list)
  await $.turn.complete({ answer: 'merged', durationMs: 5, isAborted: false, turnId: id, reason: 'answer' } as any)
}
// task 1 starts h1 and defers
const first = async ($: any, h: any) => {
  await begin($)
  await mainTask($, h); await stop($, [e('h1')])
  await $.turn.complete({ answer: 'waiting', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' } as any)
  expect(rowsOf(h, 'learn_deferred').length).toBe(1)
}

test('a: an earlier task\'s helper still runs at the end of a task that started nothing: that task is learned in FULL, no learn_deferred, no partial', async ($, on) => {
  const h = mk(on)
  await first($, h)
  const a = h.state()!.task_session_id
  await task($, 't2', TWO, [e('h1')]); await settle(h, 2)
  const t2 = traces(h).find((t: any) => t.session_id !== a)
  expect([rowsOf(h, 'learn_deferred').length, t2.partial_deferred, h.files.has(`${SDIR}/learn-deferred`)]).toEqual([1, undefined, false])
  expect(rowsOf(h, 'turn_end').filter((r: any) => r.agent_id === null).pop().foreign_running).toBe(1)
})
test('b: a task that starts its own helper h2 is deferred until h2 leaves the list; the earlier h1 does not matter', async ($, on) => {
  const h = mk(on)
  await begin($)
  await mainTask($, h); await stop($, [])  // task 1 ends, nothing running: the seen set is empty and known
  await $.turn.complete({ answer: 'ok', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' } as any); await settle(h, 1)
  await task($, 't2', TWO, [e('h2')])
  expect([rowsOf(h, 'learn_deferred').map((r: any) => [r.own_n, r.foreign_n]), h.learns().length, h.files.has(`${SDIR}/learn-deferred`)]).toEqual([[[1, 0]], 1, true])
  await wake($, 'n1', []); await settle(h, 2)
  expect(h.files.has(`${SDIR}/learn-deferred`)).toBe(false)
})
test('c: a task that starts h2 while h1 runs is deferred by h2 only: it is learned when h2 is gone although h1 still runs', async ($, on) => {
  const h = mk(on)
  await first($, h)
  await task($, 't2', TWO, [e('h1'), e('h2')])
  expect(rowsOf(h, 'learn_deferred').map((r: any) => [r.own_n, r.foreign_n]).pop()).toEqual([1, 1])
  expect(h.learns().length).toBe(1)  // task 1's partial trace only
  await wake($, 'n1', [e('h1')]); await settle(h, 2)
  expect(rowsOf(h, 'learn_deferred').length).toBe(2)
  expect(traces(h).filter((t: any) => t.partial_deferred).length).toBe(1)
})
test('d: a Stop input without background_tasks is as before (no deferral)', async ($, on) => {
  const h = mk(on)
  await first($, h)
  await task($, 't2', TWO); await settle(h, 2)
  expect([rowsOf(h, 'learn_deferred').length, traces(h).filter((t: any) => t.partial_deferred).length]).toEqual([1, 1])
})
test('e: a running entry without an id decides as before: the task is deferred', async ($, on) => {
  const h = mk(on)
  await first($, h)
  await task($, 't2', TWO, [e('h1'), e(null)])
  expect([rowsOf(h, 'learn_deferred').length, h.learns().length, h.files.has(`${SDIR}/learn-deferred`)]).toEqual([2, 1, true])
})
test('f: a finished helper still listed at its SubagentStop, gone at the next Stop: the task completes as before and the task after it is not deferred by it', async ($, on) => {
  const h = mk(on)
  await begin($)
  await task($, 't2', TWO, [e('h2')])            // task 2 starts h2: deferred
  expect(rowsOf(h, 'learn_deferred').length).toBe(1)
  await $.classic.SubagentStop({ session_id: SID, agent_id: 'h2', background_tasks: [e('h2')] })  // h2 ended, the host still lists it
  await $.turn.complete({ answer: 'h2 done', durationMs: 5, isAborted: false, turnId: 'ta', reason: 'answer', agentId: 'h2' } as any)
  await wake($, 'n1', []); await settle(h, 1)     // the next Stop lists nothing: task 2 completes
  await task($, 't3', TWO + ' again', []); await settle(h, 2)
  expect([rowsOf(h, 'learn_deferred').length, traces(h).filter((t: any) => t.partial_deferred).length, h.files.has(`${SDIR}/learn-deferred`)]).toEqual([1, 0, false])
})

// ---------- machine tasks: the queued path and the direct path (a machine task 1 that starts h1; task 2 starts nothing) ----------
const PEER = '<cross-session-message from="bridge:session_x" from-name="Peer">please probe the nuc over ssh and fix the broken unit file there</cross-session-message>'
const PEER2 = '<cross-session-message from="bridge:session_y" from-name="Peer">please also check the second unit file on the nuc over ssh and report</cross-session-message>'
const QB = HUMAN + ' queued prompt B, about the band'
const peerTask = async ($: any) => {
  await $.prompt.submit({ text: PEER, wait: false, origin: { kind: 'peer' }, isMeta: true } as any)
  await $.turn.start({ text: PEER, turnId: 't0' } as any)
  await $.tool.call({ tool: 'Bash', command: 'ssh nuc probe the unit' } as any)
}
const second = async ($: any, h: any, a: string, text: string) => {
  await $.turn.start({ text, turnId: 't1' } as any)
  for (const t of TOOLS) await $.tool.call(t as any)
  await stop($, [e('h1')])
  await $.turn.complete({ answer: 'done t1', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' } as any); await settle(h, 2)
  const t2 = traces(h).find((t: any) => t.session_id !== a)
  expect([rowsOf(h, 'machine_task_closed_by_peer').map((r: any) => [r.was, r.task_session_id, r.sent]), rowsOf(h, 'learn_deferred').length, t2.partial_deferred, h.files.has(`${SDIR}/learn-deferred`)])
    .toEqual([[['deferred', a, true]], 1, undefined, false])
  expect(rowsOf(h, 'turn_end').filter((r: any) => r.agent_id === null).pop().foreign_running).toBe(1)
}
test('h: a prompt queued during task 1, promoted after task 1 started h1 and deferred: its `before` is read again, task 2 is learned in FULL', async ($, on) => {
  const h = mk(on)
  await begin($)
  await peerTask($)
  await $.prompt.submit({ text: QB, wait: false, origin: { kind: 'composer' }, turnId: 't0' } as any)  // queued while task 1's turn runs: before = []
  const a = h.files.get(`${SDIR}/patterns-used-main.json`) && JSON.parse(h.files.get(`${SDIR}/patterns-used-main.json`)!).task_session_id
  await stop($, [e('h1')]); await $.turn.complete({ answer: 'checked', durationMs: 5, isAborted: false, turnId: 't0', reason: 'answer' } as any)
  expect(rowsOf(h, 'learn_deferred').length).toBe(1)
  await second($, h, a, QB)
})
test('g: the same on the direct path: task 2 is submitted after task 1\'s Stop', async ($, on) => {
  const h = mk(on)
  await begin($)
  await peerTask($)
  const a = h.state()!.task_session_id
  await stop($, [e('h1')]); await $.turn.complete({ answer: 'checked', durationMs: 5, isAborted: false, turnId: 't0', reason: 'answer' } as any)
  await $.prompt.submit({ text: PEER2, wait: false, origin: { kind: 'peer' }, isMeta: true } as any)
  await second($, h, a, PEER2)
})
test('bg_rule: own when the new rule decided, no_id for an entry without an id', async ($, on) => {
  const h = mk(on)
  await first($, h)                                   // task 1: a session.start ran, before = [] -> own
  const rules = () => rowsOf(h, 'turn_end').filter((r: any) => r.agent_id === null).map((r: any) => r.bg_rule)
  expect(rules().pop()).toBe('own')
  await task($, 't2', TWO, [e('h1'), e(null)])
  expect(rules().pop()).toBe('no_id')
})
test('bg_rule: no_before when the task began with the seen set unknown (no session.start, no Stop yet)', async ($, on) => {
  const g = mk(on)
  await mainTask($, g); await stop($, [e('h1')])
  await $.turn.complete({ answer: 'w', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' } as any)
  expect(rowsOf(g, 'turn_end').filter((r: any) => r.agent_id === null).pop().bg_rule).toBe('no_before')
  expect(rowsOf(g, 'learn_deferred').length).toBe(1)
})
const SEEN = `${SDIR}/seen-running.json`
test('the seen set is written only when it changed; ids are capped at 64 of at most 100 characters', async ($, on) => {
  const h = mk(on)
  await begin($)
  const writes = () => h.runs.filter((r: any) => r.argv.includes(SEEN)).length
  await task($, 't1', TWO, [])
  await task($, 't2', TWO + ' b', [])
  expect(writes()).toBe(1)                            // the session start's empty set; the two empty Stops wrote nothing
  const many = Array.from({ length: 200 }, (_, i) => e('x' + i)).concat([e('y'.repeat(500))])
  await task($, 't3', TWO + ' c', many)
  const ids = JSON.parse(h.files.get(SEEN)!)
  expect([writes(), ids.length, ids.every((x: string) => x.length <= 100)]).toEqual([2, 64, true])
})
test('a notification of ANOTHER job during task 1\'s deferral joins task 1: its marker stays while h1 runs, and task 1 is learned once when h1 is gone', async ($, on) => {
  const h = mk(on)
  await first($, h)
  const a = h.state()!.task_session_id
  await wake($, 'n1', [e('h1')])                       // another job's notification turn: h1 (task 1's own) still runs
  expect([h.files.has(`${SDIR}/learn-deferred`), h.state()?.task_session_id, h.learns().length]).toEqual([true, a, 0])
  await wake($, 'n2', []); await settle(h, 1)
  expect([traces(h).filter((t: any) => t.session_id === a).length, h.files.has(`${SDIR}/learn-deferred`)]).toEqual([1, false])
})

// ---------- after review bb948b83: reload, resumed helper, wake-up turns, the failed search, a turn bound to no task, a prompt typed into a task-less turn ----------
test('a second session.start of the SAME session (a plugin reload) keeps the seen list: the next task is not deferred by the old helper', async ($, on) => {
  const h = mk(on)
  await first($, h)                                    // task 1 started h1: seen = [h1]
  await begin($)                                       // reload: session.start again, same session
  expect(JSON.parse(h.files.get(SEEN)!)).toEqual(['h1'])
  const a = h.state()!.task_session_id
  await task($, 't2', TWO, [e('h1')]); await settle(h, 2)
  const t2 = traces(h).find((t: any) => t.session_id !== a)
  expect([rowsOf(h, 'learn_deferred').length, t2.partial_deferred, rowsOf(h, 'turn_end').filter((r: any) => r.agent_id === null).pop().bg_rule]).toEqual([1, undefined, 'own'])
})
test('a helper of an earlier task that THIS task resumes (SendMessage) is its own: the task is deferred while it runs', async ($, on) => {
  const h = mk(on)
  await first($, h)                                    // h1 runs when task 2 begins: before = [h1]
  await submit($, TWO); await $.turn.start({ text: TWO, turnId: 't2' } as any)
  for (const t of TOOLS) await $.tool.call(t as any)
  await $.classic.SubagentStop({ session_id: SID, agent_id: 'h1', background_tasks: [e('h1')] })
  await $.turn.complete({ answer: 'h1 done', durationMs: 5, isAborted: false, turnId: 'ta', reason: 'answer', agentId: 'h1' } as any)
  await $.agent.spawn({ prompt: 'now also check the second unit file and report back', description: 'x', subagentType: 'general-purpose', resume: { agentId: 'h1' } } as any)
  await stop($, [e('h1')])                             // the host lists the resumed helper under its old id (probe 2026-12-31)
  await $.turn.complete({ answer: 'resumed h1', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any)
  expect(rowsOf(h, 'learn_deferred').map((r: any) => [r.task_session_id === h.state()?.task_session_id, r.own_n, r.foreign_n]).pop()).toEqual([true, 1, 0])
  expect(h.files.has(`${SDIR}/learn-deferred`)).toBe(true)
})
// task 1 starts the given helpers and defers; task 2 is typed and finishes (task 1 goes as a partial trace, task 2 in full): no task state is left
const twoTasks = async ($: any, h: any, ids: string[]) => {
  await begin($)
  await mainTask($, h); await stop($, ids.map(i => e(i)))
  await $.turn.complete({ answer: 'waiting', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' } as any)
  await task($, 't2', TWO, ids.map(i => e(i))); await settle(h, 2)
  expect(h.state()).toBe(undefined)
}
const EDIT = (n: number) => ({ tool: 'Edit', file_path: `/proj/w${n}.py`, old_string: 'a', new_string: 'b' })
const wakeN = async ($: any, id: string, calls: any[], list: any[]) => {
  await submit($, NOTE, 'task-notification'); await $.turn.start({ text: NOTE, turnId: id } as any)
  for (const c of calls) await $.tool.call(c as any)
  await stop($, list)
  await $.turn.complete({ answer: 'noted ' + id, durationMs: 5, isAborted: false, turnId: id, reason: 'answer' } as any)
}
const stretchTraces = (h: any) => traces(h).filter((t: any) => t.task_origin === 'task-notification' || /Woken by/.test(String(t.task)))
test('three small wake-up turns while sibling helpers still run are joined and learned once, with all their calls', async ($, on) => {
  const h = mk(on)
  await twoTasks($, h, ['h1', 'h2', 'h3'])
  await wakeN($, 'n1', [EDIT(1), { tool: 'Bash', command: 'pytest -q' }], [e('h2'), e('h3')])
  await wakeN($, 'n2', [EDIT(2), { tool: 'Bash', command: 'pytest -q' }], [e('h3')])
  await wakeN($, 'n3', [EDIT(3), { tool: 'Bash', command: 'pytest -q' }], []); await settle(h, 3)
  expect(stretchTraces(h).map((t: any) => t.trajectory.length)).toEqual([6])
})
test('a wake-up turn with three calls is not learned while a sibling helper still runs', async ($, on) => {
  const h = mk(on)
  await twoTasks($, h, ['h1', 'h2'])
  await wakeN($, 'n1', [EDIT(1), EDIT(2), { tool: 'Bash', command: 'pytest -q' }], [e('h2')])
  expect([h.learns().length, h.files.has(`${SDIR}/learn-deferred`)]).toEqual([2, true])
  await wakeN($, 'n2', [EDIT(3)], []); await settle(h, 3)
  expect(stretchTraces(h).map((t: any) => t.trajectory.length)).toEqual([4])
})
test('a failed search still stores the task\'s `before`', async ($, on) => {
  const h = host(on, { search: () => LOCKED })
  await begin($)
  await task($, 't1', TWO, [e('h1'), e('h2')])          // task 1 (no search answer) starts h1, h2: seen = [h1, h2]
  await submit($, TWO + ' next')
  expect(h.state()!.before_running).toEqual(['h1', 'h2'])
})
test('bg_rule: no_task for a turn bound to no task while a helper runs', async ($, on) => {
  const h = mk(on)
  await begin($)
  await submit($, 'ok'); await $.turn.start({ text: 'ok', turnId: 't1' } as any); await stop($, [e('h1')])
  await $.turn.complete({ answer: 'fine', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' } as any)
  expect(rowsOf(h, 'turn_end').filter((r: any) => r.agent_id === null).pop().bg_rule).toBe('no_task')
})
test('a prompt typed into a task-less turn that starts h1 reads `before` again at its own turn start: it is not deferred by h1', async ($, on) => {
  const h = mk(on)
  await begin($)
  await submit($, 'ja mach'); await $.turn.start({ text: 'ja mach', turnId: 't0' } as any)
  await $.prompt.submit({ text: QB, wait: false, origin: { kind: 'composer' }, turnId: 't0' } as any)  // typed while the task-less turn runs: before = []
  await stop($, [e('h1')]); await $.turn.complete({ answer: 'started', durationMs: 5, isAborted: false, turnId: 't0', reason: 'answer' } as any)
  await $.turn.start({ text: QB, turnId: 't1' } as any)
  for (const t of TOOLS) await $.tool.call(t as any)
  await stop($, [e('h1')]); await $.turn.complete({ answer: 'done t1', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' } as any); await settle(h, 1)
  expect([rowsOf(h, 'learn_deferred').length, h.files.has(`${SDIR}/learn-deferred`)]).toEqual([0, false])
})
test('a NEW session in the same load (/clear) starts with an empty seen list, not the old session\'s', async ($, on) => {
  let sid = SID
  const h = host(on, { search: () => ({ stdout: S8 }), sid: () => sid })
  await begin($)
  await task($, 't1', TWO, [e('h1')])                  // the old session saw h1
  sid = 'sess-2'
  await begin($)
  await submit($, TWO + ' in the new session')
  expect(JSON.parse(h.files.get(`${PDIR}/sessions/sess-2/patterns-used-main.json`)!).before_running).toEqual([])
})
test('a FRESH load on an existing session folder reads the seen list from its file (a real reload)', async () => {
  const f = new Map<string, string>([[SEEN, JSON.stringify(['h1'])]])
  const $: any = { fs: { read: async (p: string) => { if (!f.has(p)) throw new Error('ENOENT'); return f.get(p) } } }
  expect(await readSeen($, newLoad(), { sessionId: SID, sdir: SDIR } as any)).toEqual(['h1'])
})
