// session.end with reason `unload`: only this load of the plugin ends (a reload, an update, an enable / disable); the conversation goes on, and the next
// load of the SAME session finds its folder as it was. Every other reason ends the session as before. A pending vote never ends without a row: expired at a
// turn end, and a vote file in a folder that is removed (session end, the start-up sweep) is counted. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, HUMAN, PDIR, PRJ, ROOT, SDIR, SID, done, host, settle, spawn, submit } from './helpers.ts'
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
  h.put(DOWN, vote())
}

let kept: Record<string, string> = {}
test('unload part 1: session.end reason unload keeps the folder, the vote target, the pending vote, the deferral, launches.json and the last-task record; no flush, no partial, no end rows', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), files: PT_ON, env: { ACE_FEEDBACK_DOWNVOTE: '1' } })
  await busySession($, h)
  const files = [REC, DOWN, DEFER, LAUNCH, LAST]
  const before = files.map(f => h.files.get(f))
  expect(before.every(Boolean)).toBe(true)
  const learns = h.learns().length
  await end($, 'unload')
  expect(files.map(f => h.files.get(f))).toEqual(before)
  expect(h.learns().length).toBe(learns)  // no feedback-only flush, no partial trace of the deferred task
  expect(rowsOf(h, 'session_end_pending', 'vote_dropped', 'partial_trace_taken').length).toBe(0)
  kept = Object.fromEntries(h.files)
})
test('unload part 2: the next load of the same session finds everything: the pending vote waits, a notification resolves through launches.json, a typed reaction finds its target', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), files: kept, env: { ACE_FEEDBACK_DOWNVOTE: '1' } })
  await start($)  // a fresh load fires session.start again (host type file: "once per fresh load of one")
  expect(h.logs.some(l => l.includes('did not end cleanly'))).toBe(false)
  expect([h.files.has(DOWN), h.files.has(REC), h.files.has(DEFER)]).toEqual([true, true, true])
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
  const h = host(on, { search: () => ({ stdout: S8 }), files: keptB, env: { ACE_FEEDBACK_DOWNVOTE: '1' } })
  await start($)
  const text = (await $.command.run({ command: 'ace-down', args: '' })).text as string
  expect(text).toMatch(/Vote noted/)
  expect(JSON.parse(h.wrote.get(DOWN)!).task_session_id).toBe(JSON.parse(keptB[REC]!).task_session_id)  // as written (it was sent at once)
})
test('unload: a re-enable more than 10 minutes later is no crash (the unload marked this load ended; the next load starts a fresh run)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), files: kept })
  h.advance(30 * 60_000)
  await start($)
  expect(h.logs.some(l => l.includes('did not end cleanly'))).toBe(false)
})

test('a real session end (reason other) behaves as before: the vote is flushed, the deferred task goes as a partial, the end rows are written', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), files: PT_ON, env: { ACE_FEEDBACK_DOWNVOTE: '1' } })
  await busySession($, h)
  const learns = h.learns().length
  await end($, 'other')
  expect(h.learns().length).toBe(learns + 1)  // the deferred task's partial trace (the vote goes as a queued feedback-only trace: vote_flushed)
  expect([h.files.has(DOWN), rowsOf(h, 'vote_flushed').length]).toEqual([false, 1])
  expect(rowsOf(h, 'partial_trace_taken').length).toBe(1)
  expect(h.files.has(`${SDIR}/mod-ended`)).toBe(true)  // the folder itself stays while a learn's lock is fresh (the detached child is not run here), as before
})

// ---------- a pending vote never ends without a row ----------
test('a pending vote aged 6 h at a deferred Stop: vote_dropped expired with its join keys, the file goes', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($); await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  h.put(DOWN, vote(T0S - 6 * H))
  await ($ as any).classic.Stop({ session_id: SID, background_tasks: [{ type: 'subagent', status: 'running' }] })
  await done($, 'waiting')
  expect(h.learns().length).toBe(0)  // deferred: no learn took the vote
  expect(h.files.has(DOWN)).toBe(false)
  expect(rowsOf(h, 'vote_dropped').map((r: any) => [r.kind, r.reason, r.reaction_id, r.path, r.task_session_id])).toEqual([['downvote', 'expired', 'r-1', 'phrase', 'task-0']])
})
// round 11: expireVotes CLAIMS (mv -n) before it removes: what it drops is what it judged, one row per vote really dropped
const claims = (h: any) => [...h.files.keys()].filter((k: string) => k.startsWith(DOWN + '.claim'))
async function deferredStop($: any) {
  await submit($); await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await $.classic.Stop({ session_id: SID, background_tasks: [{ type: 'subagent', status: 'running' }] })
  await done($, 'waiting')
}
test('an expired vote is claimed, then dropped: exactly one vote_dropped expired, no claim file left', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  h.put(DOWN, vote(T0S - 6 * H))
  await deferredStop($)
  expect([h.files.has(DOWN), claims(h), rowsOf(h, 'vote_dropped').map((r: any) => r.reason)]).toEqual([false, [], ['expired']])
})
test('a fresh cast that replaces an expired vote between the read and the removal is put back, no row', async ($, on) => {
  const fresh = vote(T0S, { reaction_id: 'r-2' })
  const h = host(on, { search: () => ({ stdout: S8 }),
    afterRead: (p: string, f: Map<string, string>) => { if (p === DOWN && JSON.parse(f.get(p)!).reaction_id === 'r-1') f.set(p, fresh) } })
  h.put(DOWN, vote(T0S - 6 * H))
  await deferredStop($)
  expect([h.files.get(DOWN), claims(h), rowsOf(h, 'vote_dropped').length]).toEqual([fresh, [], 0])
})
test('a young vote put back while a second cast retook the slot: one vote_dropped displaced, its task lock freed, the newer vote untouched', async ($, on) => {
  const young = vote(T0S, { reaction_id: 'r-2', task_session_id: 'task-2' }), newer = vote(T0S, { reaction_id: 'r-3', task_session_id: 'task-3' })
  const h = host(on, { search: () => ({ stdout: S8 }), afterRead: (p: string, f: Map<string, string>) => {
    if (p === DOWN && JSON.parse(f.get(p)!).reaction_id === 'r-1') f.set(p, young)  // a fresh cast between the read and the claim
    else if (p.startsWith(DOWN + '.claim-')) f.set(DOWN, newer)  // a second cast between the claim and the put-back
  } })
  h.put(DOWN, vote(T0S - 6 * H))
  h.put(`${SDIR}/last-downvoted-task`, 'task-2'); h.put(`${SDIR}/vote-claim-task-2`, '')
  await deferredStop($)
  expect(rowsOf(h, 'vote_dropped').map((r: any) => [r.kind, r.reason, r.reaction_id, r.task_session_id])).toEqual([['downvote', 'displaced', 'r-2', 'task-2']])
  expect([h.files.has(`${SDIR}/last-downvoted-task`), h.files.has(`${SDIR}/vote-claim-task-2`), h.files.get(DOWN), claims(h)]).toEqual([false, false, newer, []])
})
test('an expired vote another consumer claims between the read and the removal: no row from the expiry', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }),
    afterRead: (p: string, f: Map<string, string>) => { if (p === DOWN) { f.set(`${SDIR}/taken-by-other`, f.get(p)!); f.delete(p) } } })
  h.put(DOWN, vote(T0S - 6 * H))
  await deferredStop($)
  expect([h.files.has(`${SDIR}/taken-by-other`), rowsOf(h, 'vote_dropped').length]).toEqual([true, 0])
})
test('a younger pending vote stays at a turn end', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  h.put(DOWN, vote(T0S - 5 * H))
  await submit($, 'ok'); await $.turn.start({ text: 'ok', turnId: 't1' } as any)
  await $.turn.complete({ answer: 'a', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' } as any)
  expect([h.files.has(DOWN), rowsOf(h, 'vote_dropped').length]).toEqual([true, 0])
})
test('a pending vote left in a folder that a session end removes: one vote_dropped folder_removed (after the non-terminal vote_parked)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), queueExit: 1, mvFail: (argv: string[]) => String(argv[3]).includes('/unsent-vote-') })  // the flush cannot hand it over and the project dir refuses it: it is left in the folder
  await submit($)
  h.put(DOWN, vote())
  await end($, 'prompt_input_exit')  // a final end: the folder goes
  expect(rowsOf(h, 'vote_parked').map((r: any) => [r.kind, r.where, r.reaction_id])).toEqual([['downvote', 'slot', 'r-1']])
  expect(rowsOf(h, 'vote_dropped').map((r: any) => [r.kind, r.reason, r.reaction_id])).toEqual([['downvote', 'folder_removed', 'r-1']])
})
test('a pending vote in an old session folder the start-up sweep removes: one vote_dropped orphaned', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  h.put(`${PDIR}/sessions/old-session/pending-upvote.json`, vote(T0S, { reaction_id: 'r-old' }))
  h.advance(8 * DAY)
  await start($)
  expect(h.files.has(`${PDIR}/sessions/old-session/pending-upvote.json`)).toBe(false)
  expect(rowsOf(h, 'vote_dropped').map((r: any) => [r.kind, r.reason, r.reaction_id])).toEqual([['upvote', 'orphaned', 'r-old']])
})
