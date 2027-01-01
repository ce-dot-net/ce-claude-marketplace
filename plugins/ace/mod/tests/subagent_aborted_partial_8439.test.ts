// 8.4.39: an errored or aborted SUB-AGENT turn was dropped (abstain: learn_skipped turn_<reason>). With the partial-trace gate open (the server's `supports`
// "partial_traces", io/usermsg.ts partialTracesGate) and the learn's own work gate passed, it is learned ONCE, at once, through the partial-trace path of learn():
// outcome unknown (no result.success, no self-eval), and WITHOUT retrieval_id, shown_by_retrieval or applied ids (the server consumes shown rows: an unfinished
// turn must not book them). Gate closed: as before. Below the work gate: nothing sent. A later resume of the same sub-agent does not send the sent steps again.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { PRJ, ROOT, host, spawn } from './helpers.ts'
import { PARTIAL_TRACES_FILE, switchFileFor } from '../lib/cohort.ts'

const ANN = { [`${ROOT}/${switchFileFor(PARTIAL_TRACES_FILE, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }) }
const mk = (announced = true) => ({ search: () => ({ stdout: S8 }), files: announced ? ANN : {} })
const BRIEF = 'review the domain shift python port for parity bugs'
const A = 'agent-1'
const rowsOf = (h: any, ev: string) => h.rows().filter((r: any) => r.event === ev)
const start = ($: any, turnId: string, text = BRIEF) => $.turn.start({ text, turnId, agentId: A } as any)
const work = async ($: any) => {
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b', agentId: A } as any)
  await $.tool.call({ tool: 'Bash', command: 'pytest -q', agentId: A } as any)
}
const end = ($: any, turnId: string, o: any = {}) => $.turn.complete({ answer: 'half way', durationMs: 5, isAborted: false, turnId, reason: 'answer', agentId: A, ...o } as any)
const ABORTS: [string, any][] = [['aborted', { isAborted: true, reason: 'aborted' }], ['error', { reason: 'error' }]]

for (const [name, how] of ABORTS) {
  test(`a sub-agent turn ended by ${name} with work: ONE partial learn at once, outcome unknown, no retrieval_id / shown / applied ids`, async ($, on) => {
    const h = host(on, mk())
    await spawn($, BRIEF)
    await start($, 'a1')
    await work($)
    const st = h.state(A)!
    expect(typeof st.retrieval_id).toBe('string')                 // the search DID give a retrieval id and shown rows: they must be left out
    expect(Array.isArray(st.shown_searches) && st.shown_searches.length > 0).toBe(true)
    await end($, 'a1', how)
    expect(h.learns().length).toBe(1)
    const l = h.learns()[0]!, t = h.trace(l)
    expect([t.session_id, t.agent_id, t.partial_deferred, 'success' in t.result]).toEqual([st.task_session_id, A, true, false])
    expect(t.trajectory.map((x: any) => x.tool)).toEqual(['Edit', 'Bash'])
    expect(['retrieval_id' in t, 'shown_by_retrieval' in t, 'fork_of' in t, t.applied_log_ids]).toEqual([false, false, false, []])
    expect([t.playbook_used, 'stale_check' in (t.metadata ?? {})]).toEqual([[], false])  // no shown ids either: without a retrieval_id the server would book them against later searches
    expect([l.argv.includes('--retrieval-id'), l.argv.includes('--applied-log-ids')]).toEqual([false, false])
    expect(h.state(A)).toBeUndefined()                            // reaped: nothing left to send twice
    expect(rowsOf(h, 'learn_skipped').filter((r: any) => r.agent_id === A).length).toBe(0)
    const te = rowsOf(h, 'turn_end').filter((r: any) => r.agent_id === A)
    expect(te.map((r: any) => [r.task_session_id, r.attached, r.reason, r.tools, r.aborted_sent])).toEqual([[st.task_session_id, 'cleared', 'aborted', 2, true]])
    // a second turn.complete of the same turn sends nothing more
    await end($, 'a1', how)
    expect(h.learns().length).toBe(1)
  })
}

test('partial-trace gate closed: the aborted sub-agent turn is dropped as before (learn_skipped turn_aborted, nothing sent)', async ($, on) => {
  const h = host(on, mk(false))
  await spawn($, BRIEF)
  await start($, 'a1')
  await work($)
  const tsid = h.state(A)!.task_session_id
  await end($, 'a1', { isAborted: true, reason: 'aborted' })
  expect(h.learns().length).toBe(0)
  expect(h.state(A)).toBeUndefined()
  expect(rowsOf(h, 'learn_skipped').filter((r: any) => r.agent_id === A).map((r: any) => [r.reason, r.task_session_id])).toEqual([['turn_aborted', tsid]])
  const te = rowsOf(h, 'turn_end').filter((r: any) => r.agent_id === A)
  expect(te.map((r: any) => [r.attached, r.reason, r.aborted_sent ?? false])).toEqual([['cleared', 'aborted', false]])
})

test('below the work gate (one read): the aborted sub-agent turn sends nothing, its state is reaped', async ($, on) => {
  const h = host(on, mk())
  await spawn($, BRIEF)
  await start($, 'a1')
  await $.tool.call({ tool: 'Read', file_path: '/proj/x.py', agentId: A } as any)
  await end($, 'a1', { isAborted: true, reason: 'aborted' })
  expect(h.learns().length).toBe(0)
  expect(h.state(A)).toBeUndefined()
  expect(rowsOf(h, 'learn_skipped').filter((r: any) => r.agent_id === A).length).toBe(1)
  expect(rowsOf(h, 'turn_end').filter((r: any) => r.agent_id === A).map((r: any) => r.aborted_sent ?? false)).toEqual([false])
})

test('a later resume of the same sub-agent after the aborted send: the sent steps are not sent again', async ($, on) => {
  const h = host(on, mk())
  await spawn($, BRIEF)
  await start($, 'a1')
  await work($)
  const first = h.state(A)!.task_session_id
  await end($, 'a1', { isAborted: true, reason: 'aborted' })
  expect(h.learns().length).toBe(1)
  const NEXT = 'now port the trace builder to TypeScript'
  await spawn($, NEXT, { resume: { agentId: A } })   // the main task sends to it again: same agent id
  await start($, 'a2', NEXT)
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: A } as any)
  const second = h.state(A)!.task_session_id
  expect(second).not.toBe(first)
  await end($, 'a2', { answer: 'ported' })
  expect(h.learns().length).toBe(2)
  const t2 = h.trace(h.learns()[1]!)
  expect([t2.session_id, t2.trajectory.map((x: any) => x.tool), t2.partial_deferred, 'success' in t2.result]).toEqual([second, ['Write'], undefined, true])
  expect(h.learns().map((l: any) => h.trace(l)).filter((t: any) => t.session_id === first).length).toBe(1)
})

test('an answered sub-agent turn is unchanged: a normal learn with retrieval_id and shown_by_retrieval, outcome set, no aborted word', async ($, on) => {
  const h = host(on, mk())
  await spawn($, BRIEF)
  await start($, 'a1')
  await work($)
  const st = h.state(A)!
  await end($, 'a1', { answer: 'all parity bugs fixed' })
  expect(h.learns().length).toBe(1)
  const l = h.learns()[0]!, t = h.trace(l)
  expect([t.retrieval_id, 'shown_by_retrieval' in t, t.partial_deferred, 'success' in t.result]).toEqual([st.retrieval_id, true, undefined, true])
  expect(l.argv.includes('--retrieval-id')).toBe(true)
  expect(rowsOf(h, 'turn_end').filter((r: any) => r.agent_id === A).map((r: any) => [r.attached, 'aborted_sent' in r])).toEqual([['own', false]])
})
