// 8.4.39: at session end the deferred task is STORED first. The host gives all session.end mod hooks together the SessionEnd budget (1.5 s unless the user
// changes it) and skips a hook past it; the flush of pending self-evals and the 4 s wait for a pending action answer ran before the store, so a session end
// cut off at 1.5 s lost the deferred task. One text-free session_end_deferred row per session ending (outcome stored / gate_closed / nothing_deferred / error),
// and the no_state turn_end row names the session's last bound task (last_bound_task_id), apart from its task_session_id.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import S100 from './fixtures/search_100.ts'
import { CWD, HUMAN, PRJ, PROOT, ROOT, SDIR, SID, done, drain, host, mainTask, submit, until } from './helpers.ts'
import { PARTIAL_TRACES_FILE, switchFileFor } from '../lib/cohort.ts'

const T0S = 1_800_000_000
const sw = (f: string) => `${ROOT}/${switchFileFor(f, 'org_t', PRJ)}`
const ANN = (f: string) => ({ [sw(f)]: JSON.stringify({ on: true, at: T0S, org: 'org_t', project: PRJ }) })
const GC = '/home/u/.config/ace/config.json'
const PEND = `${ROOT}/projects/${PRJ}/deferred-partial`
const stored = (h: any) => [...h.files.keys()].filter((k: string) => k.startsWith(PEND + '/'))
const rowsOf = (h: any, ev: string) => h.rows().filter((r: any) => r.event === ev)
const mk = (o: any = {}) => ({ search: () => ({ stdout: S8 }), ...o,
  files: { ...(o.partial === false ? {} : ANN(PARTIAL_TRACES_FILE)), [GC]: JSON.stringify({ partialTraces: true }), ...(o.files ?? {}) } })
const bg = ($: any) => $.classic.Stop({ session_id: SID, background_tasks: [{ type: 'subagent', status: 'running' }] })
const end = ($: any, reason = 'other', sid = SID) => $.session.end({ reason, sessionId: sid, resume: {} } as any)
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
async function deferOnce($: any, h: any) { await mainTask($, h); await bg($); await done($, 'waiting for the agent') }

// the action search is held open (never answered): at session end the mod waits up to 4 s for it
const ENGINE = { [`${PROOT}/engine/search.js`]: '' }
const caps = (stdout: string) => JSON.stringify({ ...JSON.parse(stdout), supports: ['action_trigger_async', 'partial_traces'] })
const READ = { tool: 'Read', file_path: `${CWD}/src/deep/foo.py` }

test('a session end CUT OFF at the 1.5 s budget while an action search still runs: the deferred task is stored first and learned at the next start', async ($, on) => {
  let sid = SID
  const never = new Promise<any>(() => {})
  const h = host(on, mk({ mockClock: true, sid: () => sid, files: { ...ENGINE, ...ANN('action-trigger-async.json') },
    engine: (i?: string) => { const b = JSON.parse(i ?? '{}'); return b.origin === 'action' ? never : { stdout: caps(String(b.query).startsWith(HUMAN.slice(0, 20)) ? S100 : S8) } } }))
  await start($)
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  let back = false
  void ($.tool.call(READ as any) as Promise<any>).then(() => { back = true })
  await until('the tool result, with the action search still running,', () => back)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await bg($); await done($, 'waiting for the agent')
  const tsid = h.state()!.task_session_id
  expect(h.files.has(`${SDIR}/learn-deferred`)).toBe(true)
  let over = false
  void end($).then(() => { over = true })
  await drain(); await h.clock.advance(1500); await drain()
  expect(over).toBe(false)  // the host skips the hook here: what it has not done by now is lost
  expect(stored(h).length).toBe(1)
  expect(rowsOf(h, 'session_end_deferred').map((r: any) => [r.outcome, r.task_session_id])).toEqual([['stored', tsid]])
  expect(h.learns().length).toBe(0)
  sid = 'sess-2'; await start($)
  await until('the stored task learned at the next start', () => h.learns().length === 1)
  const t = h.trace(h.learns()[0]!)
  expect([t.partial_deferred, t.session_id]).toEqual([true, tsid])
  expect(stored(h)).toEqual([])
})

test('a session end within the budget: stored, learned at once, nothing left on disk, exactly one session_end_deferred row', async ($, on) => {
  const h = host(on, mk())
  await deferOnce($, h)
  const tsid = h.state()!.task_session_id
  await end($)
  expect(h.learns().length).toBe(1)
  expect(stored(h)).toEqual([])
  expect(rowsOf(h, 'session_end_deferred').map((r: any) => [r.outcome, r.task_session_id])).toEqual([['stored', tsid]])
})

test('gate closed: one row gate_closed, nothing stored (the pending count row stays)', async ($, on) => {
  const h = host(on, mk({ partial: false }))
  await deferOnce($, h)
  await end($)
  expect([h.learns().length, stored(h).length]).toEqual([0, 0])
  expect(rowsOf(h, 'session_end_deferred').map((r: any) => r.outcome)).toEqual(['gate_closed'])
  expect(rowsOf(h, 'session_end_pending').map((r: any) => [r.deferred, r.count])).toEqual([[true, 1]])
})

test('nothing deferred: one row nothing_deferred, without a task id', async ($, on) => {
  const h = host(on, mk())
  await mainTask($, h); await done($)
  await end($)
  const rows = rowsOf(h, 'session_end_deferred')
  expect(rows.map((r: any) => [r.outcome, 'task_session_id' in r])).toEqual([['nothing_deferred', false]])
})

test('the store fails: one row error, the deferral stays for the session_end_pending count', async ($, on) => {
  const h = host(on, mk({ beforeWrite: async (p: string) => { if (p.startsWith(PEND + '/')) throw new Error('disk full') } }))
  await deferOnce($, h)
  const tsid = h.state()!.task_session_id
  await end($)
  expect(rowsOf(h, 'session_end_deferred').map((r: any) => [r.outcome, r.task_session_id])).toEqual([['error', tsid]])
  expect(stored(h).length).toBe(0)
})

test('an unload is no session ending: no session_end_deferred row, the deferral stays', async ($, on) => {
  const h = host(on, mk())
  await deferOnce($, h)
  await end($, 'unload')
  expect(rowsOf(h, 'session_end_deferred').length).toBe(0)
  expect(h.files.has(`${SDIR}/learn-deferred`)).toBe(true)
})

test('the no_state turn_end row carries the session\'s last bound task apart from task_session_id (null before any task)', async ($, on) => {
  const h = host(on, mk())
  await start($)
  await $.turn.start({ text: 'x', turnId: 'z0', agentId: 'agent-8' } as any)
  await $.turn.complete({ answer: 'ok', durationMs: 5, isAborted: false, turnId: 'z0', reason: 'answer', agentId: 'agent-8' } as any)
  await mainTask($, h)
  const tsid = h.state()!.task_session_id
  await done($)
  await $.turn.start({ text: 'x', turnId: 'z1', agentId: 'agent-9' } as any)
  await $.turn.complete({ answer: 'ok', durationMs: 5, isAborted: false, turnId: 'z1', reason: 'answer', agentId: 'agent-9' } as any)
  const rows = h.rows().filter((r: any) => r.event === 'turn_end' && r.reason === 'no_state')
  expect(rows.map((r: any) => [r.agent_id, r.task_session_id, r.last_bound_task_id])).toEqual([['agent-8', null, null], ['agent-9', null, tsid]])
  expect(h.rows().filter((r: any) => r.event === 'turn_end' && r.reason !== 'no_state').every((r: any) => !('last_bound_task_id' in r))).toBe(true)
})
