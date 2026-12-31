// session.end with reason `unload`: only this load of the plugin ends (a reload, an update, an enable / disable); the conversation goes on, and the next
// load of the SAME session finds its folder as it was. Every other reason ends the session as before. A pending vote never ends without a row: expired at a
// turn end, and a vote file in a folder that is removed (session end, the start-up sweep) is counted. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, HUMAN, PDIR, PRJ, ROOT, SDIR, SID, done, host, queuedVote, settle, spawn, submit } from './helpers.ts'
import { PARTIAL_TRACES_FILE, switchFileFor } from '../lib/cohort.ts'

const T0S = 1_800_000_000, H = 3600, DAY = 86_400_000
const PT_ON = { [`${ROOT}/${switchFileFor(PARTIAL_TRACES_FILE, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: T0S, org: 'org_t', project: PRJ }),
  '/home/u/.config/ace/config.json': JSON.stringify({ partialTraces: true }) }
const REC = `${SDIR}/last-main-applied.json`, DOWN = `${SDIR}/pending-downvote.json`, DEFER = `${SDIR}/learn-deferred`, LAUNCH = `${SDIR}/launches.json`, LAST = `${SDIR}/last-task-agent-1.json`
const vote = (at = T0S, o: any = {}) => JSON.stringify({ applied_log_ids: [7], at, task_session_id: 'task-0', reaction_id: 'r-1', path: 'phrase', detect_source: 'phrase', ...o })
const rowsOf = (h: any, ...ev: string[]) => h.rows().filter((r: any) => ev.includes(r.event))
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
const end = ($: any, reason: string) => $.session.end({ reason, sessionId: SID, resume: {} } as any)
const NOTE = '<task-notification>\n<task-id>bsyn0001</task-id>\n<tool-use-id>toolu_bg1</tool-use-id>\n<status>completed</status>\n<summary>Background command "npm test" completed (exit code 0)</summary>\n</task-notification>'

// a session with everything an unload must keep: a learned task (the vote target), a learned sub-agent (its last-task record), a background job of a
// second typed task that is now DEFERRED (launches.json, the deferral), and a pending vote
async function busySession($: any, h: any) {
  await start($)
  await submit($); await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($, 'done, following ctx-3000000000-ab00'); await settle(h)  // names a shown lesson: the vote target carries its log id
  await spawn($, 'review the domain shift python port for parity bugs')
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'r', 'agent-1'); await settle(h, 2)
  await submit($, HUMAN + ' and run the suite in the background'); await $.turn.start({ text: 'x', turnId: 't2' } as any)
  await $.tool.call({ tool: 'Bash', command: 'npm test', tool_use_id: 'toolu_bg1', run_in_background: true } as any)
  await ($ as any).classic.Stop({ session_id: SID, background_tasks: [{ type: 'subagent', status: 'running' }] })  // a shell alone never defers (§16 P2)
  await $.turn.complete({ answer: 'waiting', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any)
}

let kept: Record<string, string> = {}
test('unload part 1: session.end reason unload keeps the folder, the vote target, the deferral, launches.json and the last-task record; no partial, no end rows', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), files: PT_ON, env: { ACE_FEEDBACK_DOWNVOTE: '1' } })
  await busySession($, h)
  const files = [REC, DEFER, LAUNCH, LAST]
  const before = files.map(f => h.files.get(f))
  expect(before.every(Boolean)).toBe(true)
  const learns = h.learns().length
  await end($, 'unload')
  expect(files.map(f => h.files.get(f))).toEqual(before)
  expect(h.learns().length).toBe(learns)  // no feedback-only flush, no partial trace of the deferred task
  expect(rowsOf(h, 'session_end_pending', 'vote_dropped', 'partial_trace_taken').length).toBe(0)
  kept = Object.fromEntries(h.files)
})
test('unload part 2: the next load of the same session finds everything: a notification resolves through launches.json, a typed reaction finds its target', async ($, on) => {
  expect(Object.keys(kept).length).toBeGreaterThan(0)  // the part 1 snapshot is here (the kit loads the module once per test: no standalone part 2)
  const h = host(on, { search: () => ({ stdout: S8 }), files: kept, env: { ACE_FEEDBACK_DOWNVOTE: '1' } })
  await start($)  // a fresh load fires session.start again (host type file: "once per fresh load of one")
  expect(h.logs.some(l => l.includes('did not end cleanly'))).toBe(false)
  expect([h.files.has(REC), h.files.has(DEFER)]).toEqual([true, true])
  // the deferred task's notification: still that task (the deferral survived)
  const deferred = JSON.parse(h.files.get(`${SDIR}/patterns-used-main.json`)!).task_session_id
  await $.prompt.submit({ text: NOTE, wait: false, origin: { kind: 'task-notification' } } as any)
  await $.turn.start({ text: NOTE, turnId: 'n1' } as any)
  await $.tool.call({ tool: 'Bash', command: 'npm run lint' } as any)
  await $.turn.complete({ answer: 'suite green', durationMs: 5, isAborted: false, turnId: 'n1', reason: 'answer' } as any)
  await settle(h)
  expect(h.trace(h.learns()[0]!).session_id).toBe(deferred)
  // a second notification of the same job, after the deferred task was learned: a stretch that resolves through the surviving launch record
  await $.prompt.submit({ text: NOTE.replace('completed</status>', 'killed</status>'), wait: false, origin: { kind: 'task-notification' } } as any)
  expect(h.state()!.continuation_of).toBe(deferred)
})
let keptB: Record<string, string> = {}
test('unload part 1b: a learned task that named a lesson (the vote target carries its id), then unload', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1' } })
  await start($)
  await submit($); await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($, 'done, following ctx-3000000000-ab00'); await settle(h)
  expect(JSON.parse(h.files.get(REC)!).applied_log_ids.length > 0).toBe(true)
  await end($, 'unload')
  keptB = Object.fromEntries(h.files)
})
test('unload part 2b: a typed reaction after the reload finds the surviving target and casts', async ($, on) => {
  expect(Object.keys(keptB).length).toBeGreaterThan(0)  // the part 1 snapshot is here (the kit loads the module once per test: no standalone part 2)
  const h = host(on, { search: () => ({ stdout: S8 }), files: keptB, env: { ACE_FEEDBACK_DOWNVOTE: '1' } })
  await start($)
  const text = (await $.command.run({ command: 'ace-down', args: '' })).text as string
  expect(text).toMatch(/Vote noted/)
  expect(queuedVote(h, 'downvote').task_session_id).toBe(JSON.parse(keptB[REC]!).task_session_id)  // queued at once
})
test('unload: a re-enable more than 10 minutes later is no crash (the unload marked this load ended; the next load starts a fresh run)', async ($, on) => {
  expect(Object.keys(kept).length).toBeGreaterThan(0)  // the part 1 snapshot is here (the kit loads the module once per test: no standalone part 2)
  const h = host(on, { search: () => ({ stdout: S8 }), files: kept })
  h.advance(30 * 60_000)
  await start($)
  expect(h.logs.some(l => l.includes('did not end cleanly'))).toBe(false)
})

test('a real session end (reason other): nothing for votes, the deferred task goes as a partial, the end rows are written', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), files: PT_ON, env: { ACE_FEEDBACK_DOWNVOTE: '1' } })
  await busySession($, h)
  const learns = h.learns().length
  await end($, 'other')
  expect(h.learns().length).toBe(learns + 1)  // the deferred task's partial trace
  expect(h.rows().filter((r: any) => /^vote_/.test(r.event)).length).toBe(0)
  expect(rowsOf(h, 'partial_trace_taken').length).toBe(1)
  expect(h.files.has(`${SDIR}/mod-ended`)).toBe(true)  // the folder itself stays while a learn's lock is fresh (the detached child is not run here), as before
})

