// ACE mod suite, agent.spawn: own ACE session per subagent, and the §32 local reuse cache. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S100 from './fixtures/search_100.ts'
import S8 from './fixtures/search_8.ts'
import SEDGE from './fixtures/search_edge.ts'
import G from './fixtures/golden.ts'
import GC from './fixtures/golden_compact.ts'
import USED_CASES from './fixtures/used_cases.ts'
import REJECTION_CASES from './fixtures/rejection_cases.ts'
import { pyLoads } from '../lib/pyjson.ts'
import { mergeState } from '../lib/state.ts'
import { renderPatternsDict } from '../lib/render.ts'
import { subagentSearchText } from '../lib/search_text.ts'
import { redact } from '../lib/redact.ts'
// the sub-agent's search text as the plugin sends it (form dense; the helpers' spawn passes description 'x')
const dense = (prompt: string, desc: string | undefined = 'x') => redact(subagentSearchText(prompt, desc))
import { renderCohort } from '../lib/cohort.ts'
import { hasSubstantialWork, toolRec } from '../lib/trace.ts'
import { rejectionProbe, evalStats, usedPatternIds, toolHaystack } from '../lib/evidence.ts'
import { PRIVATE_WRITE_SH } from '../lib/sh.ts'
import { statusLine, learnLine } from '../ui/status.ts'
import { CWD, EVAL_REQ, FULL_PCT, HOME, HUMAN, LOCAL_CLI, LOCKED, MALFORMED, MIN, PDIR, PLACEHOLDER, PRJ, PROOT, REAL, REL, ROOT, SDIR, SECOND, SID, UUID4, bodyOf, cliOf, cmd, done, dsSearches, execRow, host, mainTask, ranked, rejectFlow, settle, shownOf, spawn, st8a, submit, withPct, hinted } from './helpers.ts'
import type { Opts, Run, SearchAnswer } from './helpers.ts'

// ---------- agent.spawn: §12 own ACE session per subagent ----------


test('agent.spawn: own search, FRESH uuid4 pin per subagent (never the parent pin), parent_task_id, all patterns appended', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($)
  const main = h.pin(h.searches()[0]!)!
  const p1 = 'review the domain shift python port for parity bugs'
  const r1: any = await spawn($, p1)
  const r2: any = await spawn($, 'audit the learn trace builder for missing fields', { description: 'audit the trace builder' })  // its own description: dense texts of token-free briefs are the description, and one text would be a reuse-cache hit
  expect(h.searches().length).toBe(3)
  const s1 = h.pin(h.searches()[1]!)!, s2 = h.pin(h.searches()[2]!)!
  expect(UUID4.test(s1) && UUID4.test(s2)).toBe(true)
  expect(s1).not.toBe(main)
  expect(s2).not.toBe(main)
  expect(s1).not.toBe(s2)
  expect(h.flag(h.searches()[1]!.argv, '--session-id')).toBe(s1)  // SubagentStart: the subagent's own task session
  expect(h.searches()[1]!.stdin).toBe(dense(p1))  // the dense search text (lib/search_text.ts)
  expect(h.searches()[1]!.timeoutMs! <= 25000).toBe(true)
  expect(r1.seenPrompt).toBe(p1 + '\n\n' + hinted(GC.sub_8))
  expect(r2.seenPrompt.includes('<ace-patterns-subagent shown="6" of="8"')).toBe(true)
  const st = h.state('agent-1')!
  expect(st.task_session_id).toBe(s1)
  expect(st.parent_task_id).toBe(main)
  expect(st.hook_event_name).toBe('SubagentStart')
  expect(st.user_prompt).toBe(p1)
  expect(h.state('agent-2')!.task_session_id).toBe(s2)
  // 8.2.6: the binding the search ran with, read back by the Python learn (search_org / search_project)
  expect([st.search_org, st.search_project]).toEqual(['org_t', PRJ])
})

test('agent.spawn from a Workflow: real prompt searched and rewritten, workflow run id logged', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const p = 'implement the TS renderer and make the parity harness pass'
  const r: any = await spawn($, p, { workflow: { runId: 'wf_abc', agentIndex: 1 } })
  expect(h.searches().length).toBe(1)
  expect(r.seenPrompt.startsWith(p + '\n\n<ace-patterns-subagent shown="6" of="8"')).toBe(true)
  expect(h.rows().find((x: any) => x.event === 'search' && x.hook === 'SubagentStart')!.workflow).toBe('wf_abc')
})

test('Workflow placeholder: the first turn.start text differs -> fresh pin, no uninjected credit, the real text searched at the first tool call', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, PLACEHOLDER, { workflow: { runId: 'wf_x', agentIndex: 2 } })
  const pinned = h.state('agent-1')!.task_session_id
  await $.turn.start({ text: REAL, turnId: 'w1', agentId: 'agent-1' } as any)
  const st = h.state('agent-1')!
  expect(st.pattern_ids).toEqual([])
  expect(st.retrieval_log_ids).toEqual({})
  expect(st.retrieval_id).toBe(null)
  expect(st.user_prompt).toBe(REAL)
  expect(UUID4.test(st.task_session_id)).toBe(true)
  expect(st.task_session_id).not.toBe(pinned)
  expect(h.rows().some((x: any) => x.event === 'workflow_placeholder' && x.agent_id === 'agent-1')).toBe(true)
  const r: any = await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'agent-1' } as any)
  expect(h.searches().length).toBe(2)
  const late = h.searches()[1]!
  expect(late.stdin).toBe(dense(REAL, ''))  // the dense text of the real text; a placeholder's late search has no description
  expect(h.pin(late)).toBe(st.task_session_id)
  expect(r.context[0].startsWith('<ace-patterns-subagent shown="6" of="8"')).toBe(true)
  expect(h.state('agent-1')!.pattern_ids.length > 0).toBe(true)
  expect(h.state('agent-1')!.task_session_id).toBe(st.task_session_id)
  await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'agent-1' } as any)
  expect(h.searches().length).toBe(2)  // once
})

test('Workflow placeholder: a text seen as a placeholder burns no second search at agent.spawn', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, PLACEHOLDER, { workflow: { runId: 'wf_x', agentIndex: 1 } })
  await $.turn.start({ text: REAL, turnId: 'w1', agentId: 'agent-1' } as any)
  await spawn($, PLACEHOLDER, { workflow: { runId: 'wf_x', agentIndex: 2 } })
  expect(h.searches().length).toBe(1)
  expect(h.state('agent-2')!.task_session_id).toBeDefined()
})

test('Workflow: an empty first turn.start text (the docs allow it) keeps the credit', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, 'implement the TS renderer and make the parity harness pass', { workflow: { runId: 'wf_x', agentIndex: 1 } })
  const before = h.state('agent-1')!
  await $.turn.start({ text: '', turnId: 'w1', agentId: 'agent-1' } as any)
  expect(h.state('agent-1')!.pattern_ids).toEqual(before.pattern_ids)
  expect(h.state('agent-1')!.task_session_id).toBe(before.task_session_id)
})

test('an agent that starts before next(e) settles keeps its records and merges; a placeholder is still detected', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), early: async (id) => {
    await $.turn.start({ text: REAL, turnId: 'w1', agentId: id } as any)
    await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b', agentId: id } as any)
  } })
  await spawn($, PLACEHOLDER, { workflow: { runId: 'wf_x', agentIndex: 1 } })
  expect(h.state('agent-1')!.user_prompt).toBe(REAL)
  expect(h.state('agent-1')!.pattern_ids).toEqual([])
  expect(h.rows().some((x: any) => x.event === 'workflow_placeholder')).toBe(true)
  await done($, 'ok', 'agent-1')
  expect(h.trace(h.learns()[0]!).trajectory.map((t: any) => t.tool)).toEqual(['Edit'])
})

test('agent.spawn resume with live state / fork: no new search, no second pin', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, 'review the domain shift python port for parity bugs')
  const pinned = h.state('agent-1')!.task_session_id
  await spawn($, 'continue', { resume: { agentId: 'agent-1' } })
  await spawn($, 'fork this context please now', { fork: true, subagentType: 'fork' })
  expect(h.searches().length).toBe(1)
  expect(h.state('agent-1')!.task_session_id).toBe(pinned)
})

test('§16 P7 fork: own uuid4 pin + state (parent_task_id), no search / inject, search_skipped; it learns with its own pin', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($)
  const main = h.state()!.task_session_id
  const r: any = await spawn($, 'fork this context and fix the parser module now', { fork: true, subagentType: 'fork' })
  expect(h.searches().length).toBe(1)
  expect(r.seenPrompt).toBe('fork this context and fix the parser module now')
  const st = h.state('agent-1')!
  expect(UUID4.test(st.task_session_id)).toBe(true)
  expect(st.task_session_id).not.toBe(main)
  expect(st.parent_task_id).toBe(main)
  expect('search_project' in st || 'search_org' in st).toBe(false)  // 8.2.6: no search answered, no binding (ACE_FORK_RETRIEVAL_ID off = 8.3.0)
  expect(h.rows().some((x: any) => x.event === 'search_skipped' && x.reason === 'fork_inherits_context')).toBe(true)
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'fork done', 'agent-1')
  expect(h.trace(h.learns()[0]!).session_id).toBe(st.task_session_id)
})

// Assumption (server contract): a fork's trace carrying the PARENT's retrieval_id is correlation only. Credit flows through
// applied_log_ids, and the fork's are [] (it searched nothing, injected nothing: playbook_used []), so the server credits nothing
// again for that retrieval; the parent's own trace keeps its applied_log_ids. Nothing is omitted: [] is sent, never left out.
test('ACE_FORK_RETRIEVAL_ID=1: fork carries the parent retrieval_id (no own search); applied_log_ids [] and playbook_used [] -> no double credit', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), env: { ACE_FORK_RETRIEVAL_ID: '1' } })
  await submit($)
  const parentRid = h.state()!.retrieval_id
  expect(typeof parentRid).toBe('string')
  await spawn($, 'fork this context and fix the parser module now', { fork: true, subagentType: 'fork' })
  expect(h.searches().length).toBe(1)                                   // the fork never searches
  expect(h.state('agent-1')!.retrieval_id).toBe(parentRid)
  expect(h.state('agent-1')!.pattern_ids).toEqual([])
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'fork done', 'agent-1')
  const l = h.learns()[0]!, t = h.trace(l)
  expect([t.retrieval_id, t.applied_log_ids, t.playbook_used]).toEqual([parentRid, [], []])
  expect(t.fork_of).toEqual({ parent_retrieval_id: parentRid })   // server: the marker that keeps a fork from being booked twice
  expect(h.flag(l.argv, '--retrieval-id')).toBe(parentRid)
  expect(l.argv.includes('--applied-log-ids')).toBe(false)
})
test('ACE_FORK_RETRIEVAL_ID=1: fork without a parent retrieval_id (parent search failed / none) carries none', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), env: { ACE_FORK_RETRIEVAL_ID: '1' } })
  await spawn($, 'fork this context and fix the parser module now', { fork: true, subagentType: 'fork' })
  expect(h.state('agent-1')!.retrieval_id).toBe(null)
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'fork done', 'agent-1')
  const t = h.trace(h.learns()[0]!)
  expect(['retrieval_id' in t, t.applied_log_ids, 'fork_of' in t]).toEqual([false, [], false])
})

// Fork credit is unconfirmed server-side: the parent retrieval_id on a fork trace is opt-in (ACE_FORK_RETRIEVAL_ID=1), default off.
for (const env of [{}, { ACE_FORK_RETRIEVAL_ID: '0' }, { ACE_FORK_RETRIEVAL_ID: 'maybe' }])
  test('fork retrieval_id default OFF (8.3.0 semantics) with env ' + JSON.stringify(env), async ($, on) => {
    const h = host(on, { search: () => ({ stdout: S8 }), env })
    await submit($)
    await spawn($, 'fork this context and fix the parser module now', { fork: true, subagentType: 'fork' })
    const st = h.state('agent-1')!
    expect([st.retrieval_id, 'search_org' in st]).toEqual([null, false])
    await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
    await done($, 'fork done', 'agent-1')
    const l = h.learns()[0]!, t = h.trace(l)
    expect(['retrieval_id' in t, t.applied_log_ids, l.argv.includes('--retrieval-id'), 'fork_of' in t]).toEqual([false, [], false, false])
  })
test('ACE_FORK_RETRIEVAL_ID=1: the parent binding comes with the parent retrieval_id (8.2.6)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), env: { ACE_FORK_RETRIEVAL_ID: '1' } })
  await submit($)
  await spawn($, 'fork this context and fix the parser module now', { fork: true, subagentType: 'fork' })
  const st = h.state('agent-1')!
  expect([st.search_org, st.search_project]).toEqual([h.state()!.search_org, h.state()!.search_project])
})
test('ACE_FORK_RETRIEVAL_ID=1: the MAIN trace never carries fork_of; a non-fork subagent neither', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), env: { ACE_FORK_RETRIEVAL_ID: '1' } })
  await mainTask($, h)
  await spawn($, 'review the domain shift python port for parity bugs')
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'sub done', 'agent-1')
  await done($)
  expect(h.learns().map((l: any) => 'fork_of' in h.trace(l))).toEqual([false, false])
})
// no learn trace carries a vote (fork, subagent or main): every vote leaves on its own feedback-only trace; a pending marker is left for that flush
for (const kind of ['downvote', 'upvote'])
  test(`ACE_FORK_RETRIEVAL_ID=1: a fork trace with a pending ${kind} has no feedback and leaves the marker (the main trace takes none either); fork_of is exactly {parent_retrieval_id}`, async ($, on) => {
    const h = host(on, { search: () => ({ stdout: S8 }), env: { ACE_FORK_RETRIEVAL_ID: '1' } })
    await submit($)
    const rid = h.state()!.retrieval_id
    const f = `${SDIR}/pending-${kind}.json`
    h.put(f, JSON.stringify({ applied_log_ids: [4242], at: h.now() / 1000, detect_source: 'phrase' }))
    await spawn($, 'fork this context and fix the parser module now', { fork: true, subagentType: 'fork' })
    await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
    await done($, 'fork done', 'agent-1')
    const t = h.trace(h.learns()[0]!)
    expect(['feedback' in t, h.files.has(f)]).toEqual([false, true])
    expect(Object.keys(t.fork_of)).toEqual(['parent_retrieval_id'])
    expect(t.fork_of.parent_retrieval_id).toBe(rid)
    await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
    await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
    await done($)
    expect(['feedback' in h.trace(h.learns()[1]!), h.files.has(f)]).toEqual([false, true])
  })
test('§16 P7 ACE_SUBAGENT_INJECT_FORKS=1 restores the fork search', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), env: { ACE_SUBAGENT_INJECT_FORKS: '1' } })
  await spawn($, 'fork this context and fix the parser module now', { fork: true, subagentType: 'fork' })
  expect(h.searches().length).toBe(1)
})

test('§16 P1 subagent summary = the LAST SubagentHandback message (complete, no 4000 cut), else the closing answer', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, 'review the domain shift python port for parity bugs')
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await $.tool.call({ tool: 'SubagentHandback', message: 'first draft', agentId: 'agent-1' } as any)
  await $.tool.call({ tool: 'SubagentHandback', message: '## Findings\n' + 'x'.repeat(6000), agentId: 'agent-1' } as any)
  await done($, 'Now qdrant_search.', 'agent-1')
  const sum = h.trace(h.learns()[0]!).result.summary
  expect(sum.startsWith('## Findings')).toBe(true)
  expect(sum.length).toBe('## Findings\n'.length + 6000)  // full steps: no handback cap any more
})

test('§16 P2 main Stop with a running subagent/workflow defers the learn; the task-notification turn then learns it', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await mainTask($, h)
  const tsid = h.state()!.task_session_id
  await ($ as any).classic.Stop({ session_id: SID, background_tasks: [{ type: 'monitor', status: 'running' }, { type: 'subagent', status: 'running' }] })
  await done($, 'waiting for the agent')
  expect(h.learns().length).toBe(0)
  expect(h.state()!.task_session_id).toBe(tsid)
  expect(h.rows().some((x: any) => x.event === 'learn_deferred')).toBe(true)
  await submit($, '<task-notification>agent finished</task-notification>', 'task-notification')
  await $.turn.start({ text: '<task-notification>agent finished</task-notification>', turnId: 't2' } as any)
  await $.tool.call({ tool: 'Bash', command: 'git diff' } as any)
  await ($ as any).classic.Stop({ session_id: SID, background_tasks: [{ type: 'monitor', status: 'running' }] })
  await $.turn.complete({ answer: 'all merged', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any)
  expect(h.learns().length).toBe(1)
  const t = h.trace(h.learns()[0]!)
  expect(t.task).toBe('User request: ' + HUMAN)
  expect(t.session_id).toBe(tsid)
  expect(t.result.summary).toBe('all merged')
  expect(t.trajectory.length).toBe(3)
})

test('§16 P2 a monitor/shell alone never defers', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await mainTask($, h)
  await ($ as any).classic.Stop({ session_id: SID, background_tasks: [{ type: 'monitor', status: 'running' }, { type: 'shell', status: 'running' }] })
  await done($)
  expect(h.learns().length).toBe(1)
})

test('an agent resumed after its learn: fresh pin, resume prompt searched at the first tool call, learned again', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, 'review the domain shift python port for parity bugs')
  const first = h.state('agent-1')!.task_session_id
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'first', 'agent-1')
  expect(h.learns().length).toBe(1)
  const resume = 'now also cover the workflow spawn path please'
  const r0: any = await spawn($, resume, { resume: { agentId: 'agent-1' } })
  expect(r0.seenPrompt).toBe(resume)  // a rewrite of a resume is not applied: the patterns go out at the first tool call
  const st = h.state('agent-1')!
  expect(UUID4.test(st.task_session_id)).toBe(true)
  expect(st.task_session_id).not.toBe(first)
  expect(st.user_prompt).toBe(resume)
  expect(st.agent_type).toBe('general-purpose')
  const r: any = await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'agent-1' } as any)
  expect(h.searches().length).toBe(2)
  expect(h.searches()[1]!.stdin).toBe(dense(resume))  // the dense text, with the resume's description
  expect(r.context[0].includes('ace-patterns-subagent')).toBe(true)
  await done($, 'second', 'agent-1')
  expect(h.learns().length).toBe(2)
  const t = h.trace(h.learns()[1]!)
  expect(t.session_id).toBe(st.task_session_id)
  expect(t.trajectory.map((x: any) => x.tool)).toEqual(['Bash'])
  expect(t.playbook_used.length > 0).toBe(true)
})

test('a resume with an empty prompt: no search but still anchored', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, '', { resume: { agentId: 'agent-7' }, description: 'continue the port work' })
  expect(UUID4.test(h.state('agent-7')!.task_session_id)).toBe(true)
  await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'agent-7' } as any)
  expect(h.searches().length).toBe(0)
  await done($, 'ok', 'agent-7')
  expect(h.learns().length).toBe(1)
})

test('a woken teammate (turn.start only, its state reaped): the message is the new task', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, 'review the domain shift python port for parity bugs', { isTeammate: true, name: 'scout' })
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'first', 'agent-1')
  const wake = 'scout, please look at the learn trace builder next'
  await $.turn.start({ text: wake, turnId: 'tb', agentId: 'agent-1' } as any)
  expect(h.state('agent-1')!.user_prompt).toBe(wake)
  await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'agent-1' } as any)
  expect(h.searches().length).toBe(2)
  await done($, 'second', 'agent-1')
  expect(h.learns().length).toBe(2)
})

test('a turn.start that lands while the spawn state is still being written is not a woken teammate: 1 search, 1 tsid, ids kept', async ($, on) => {
  let racing: Promise<unknown> | undefined, fired = false
  const h = host(on, { search: () => ({ stdout: S8 }), beforeWrite: async (path) => {
    if (fired || !path.endsWith('patterns-used-agent-1.json')) return
    fired = true
    racing = Promise.resolve($.turn.start({ text: 'review the domain shift python port for parity bugs', turnId: 'r1', agentId: 'agent-1' } as any))
    await new Promise(r => setTimeout(r, 20))  // the turn.start runs to its state read before the write lands
  } })
  await spawn($, 'review the domain shift python port for parity bugs')
  await racing
  expect(h.searches().length).toBe(1)
  const st = h.state('agent-1')!
  expect(st.task_session_id).toBe(h.pin(h.searches()[0]!)!)
  const want = JSON.parse(S8).similar_patterns.map((p: any) => p.id).filter((id: any) => /^[\w-]+$/.test(id ?? ''))
  expect(want.length > 0 && [...st.pattern_ids].sort().join()).toBe([...want].sort().join())
  await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'agent-1' } as any)
  expect(h.searches().length).toBe(1)  // no late search queued
})

// ---------- DESIGN §32: hybrid local reuse (domain-shift + agent.spawn) ----------

test('§32 domain shift: a different agent with the same query is served from the cache (no spawn), cache_hit logged', async ($, on) => {
  const h = host(on)
  await submit($)
  await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
  const r: any = await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md', agentId: 'agent-1' } as any)
  expect(dsSearches(h).length).toBe(1)
  expect(r.context[r.context.length - 1].startsWith('<ace-patterns-domain-shift domain="ace-cli">')).toBe(true)
  expect(h.rows().filter((x: any) => x.event === 'domain_shift').map((x: any) => x.cache_hit)).toEqual([false, true])
})

test('§32 domain shift: the same agent never gets the same entry twice (server again)', async ($, on) => {
  const h = host(on)
  await submit($)
  await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
  h.files.delete(`${SDIR}/domain-last-main.txt`)
  await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
  expect(dsSearches(h).length).toBe(2)
})

test('§32 domain shift: a stale (> 15 min) entry goes to the server', async ($, on) => {
  const h = host(on)
  await submit($)
  await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
  h.advance(16 * MIN)
  await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md', agentId: 'agent-1' } as any)
  expect(dsSearches(h).length).toBe(2)
})

test('§32 domain shift: an empty server result is never cached or served', async ($, on) => {
  const h = host(on, { search: (argv) => ({ stdout: !argv.includes('--pin-session') ? JSON.stringify({ similar_patterns: [], count: 0 }) : S100 }) })
  await submit($)
  await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
  await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md', agentId: 'agent-1' } as any)
  expect(dsSearches(h).length).toBe(2)
})

test('§32 domain shift: a different query goes to the server; ACE_LOCAL_REUSE=subagent turns domain reuse off', async ($, on) => {
  const h = host(on, { env: { ACE_LOCAL_REUSE: 'subagent' } })
  await submit($)
  await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
  await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md', agentId: 'agent-1' } as any)
  expect(dsSearches(h).length).toBe(2)
})

test('§32 agent.spawn: the same task text for a new agent is served from the cache, keeping the cached retrieval_id', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const p1 = 'review the domain shift python port for parity bugs'
  await spawn($, p1)
  const r2: any = await spawn($, p1)
  expect(h.searches().length).toBe(1)
  expect(r2.seenPrompt).toBe(p1 + '\n\n' + hinted(GC.sub_8))
  expect(h.state('agent-2')!.retrieval_id).toBe(JSON.parse(S8).retrieval_id)
  expect(h.rows().filter((x: any) => x.hook === 'SubagentStart').map((x: any) => x.cache_hit)).toEqual([false, true])
})

test('§32 agent.spawn: ACE_LOCAL_REUSE=domain and a different task text both go to the server', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), env: { ACE_LOCAL_REUSE: 'domain' } })
  await spawn($, 'review the domain shift python port for parity bugs')
  await spawn($, 'review the domain shift python port for parity bugs')
  expect(h.searches().length).toBe(2)
})

test('§32 agent.spawn: a different task text is a different key (server)', async ($, on) => {
  const h2 = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, 'audit the learn trace builder for missing fields', { description: 'audit missing fields' })  // the key follows the dense text sent, whose head is the description
  await spawn($, 'audit the learn trace builder for other things', { description: 'audit other things' })
  expect(h2.searches().length).toBe(2)
})

test('8.2.6 mergeState: the search binding only with a retrieval_id, and only as a pair (no mixing)', () => {
  expect('search_project' in mergeState({}, { searchOrg: 'o', searchProject: 'p' })).toBe(false)
  const st = mergeState({}, { retrievalId: 'r', searchOrg: 'o', searchProject: 'p' })
  expect([st.search_org, st.search_project]).toEqual(['o', 'p'])
  const half = mergeState(st, { searchOrg: 'z' })
  expect([half.search_org, half.search_project]).toEqual(['o', 'p'])
})

// ---- Round 10 / T3: a fork's fork_of survives a later state merge (a domain shift inside the fork, then its end) ----
test('Round 10 / T3: fork_of stays after a domain-shift merge in the fork', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), env: { ACE_FORK_RETRIEVAL_ID: '1' } })
  await submit($)
  const parentRid = h.state()!.retrieval_id
  await spawn($, 'fork this context and fix the parser module now', { fork: true, subagentType: 'fork' })
  await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md', agentId: 'agent-1' } as any)   // domain shift -> state merge
  expect(dsSearches(h).length).toBe(1)
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'fork done', 'agent-1')
  const t = h.trace(h.learns()[0]!)
  expect([t.fork_of, t.retrieval_id]).toEqual([{ parent_retrieval_id: parentRid }, parentRid])
})
