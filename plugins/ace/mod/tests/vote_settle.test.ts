// 8.4.5: a pending vote is validated first (6 h, unresolved capability) and deleted only after the trace carrying it was sent or is verified in the
// queue. A failed send keeps it pending for the next send and releases the claim lock (a re-vote on that task is possible).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, PDIR, SDIR, SID, done, host, mainTask, st8a } from './helpers.ts'

const tick = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 2)) }
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
const UP = `${SDIR}/pending-upvote.json`, LOCK = `${SDIR}/last-downvoted-task`, CLAIM = `${SDIR}/vote-claim-task-1`
const base = (o: any = {}) => ({ defaultArm: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1', ...(o.env ?? {}) }, ...o })
const rowsOf = (hh: any, ev: string) => hh.rows().filter((x: any) => x.event === ev)
const pending = (hh: any, o: any = {}) => { const { log } = st8a(); hh.put(UP, JSON.stringify({ applied_log_ids: [log], at: hh.now() / 1000 - 30, task_session_id: 'task-1', detect_source: 'ui', ...o })) }
const twoTasks = async ($: any, hh: any) => { const { a } = st8a(); await start($); await tick(); await mainTask($, hh); await done($, 'applied ' + a); pending(hh); await mainTask($, hh); await done($, 'next') }

test('a send that failed (invalid sink) keeps the pending vote for the next send', async ($, on) => {
  const hh = host(on, base({ env: { ACE_TRACE_SINK: 'bad' } })); await twoTasks($, hh)
  expect(hh.files.has(UP)).toBe(true)
  expect(rowsOf(hh, 'vote_consumed').length).toBe(0)
})

test('a failed send releases the claim lock of the voted task', async ($, on) => {
  const hh = host(on, base({ env: { ACE_TRACE_SINK: 'bad' } })); await twoTasks($, hh)
  hh.put(LOCK, 'task-1'); hh.put(CLAIM, '')  // what castVote wrote for that task
  // the next send fails again; the lock stays released only if the failed send removed it: run a third task
  await mainTask($, hh); await done($, 'third')
  expect([hh.files.has(LOCK), hh.files.has(CLAIM)]).toEqual([false, false])
})

test('a sent trace consumes the vote once (sink write ok): file gone, vote_consumed logged', async ($, on) => {
  const hh = host(on, base({ env: { ACE_TRACE_SINK: 'file:/sink' } })); await twoTasks($, hh)
  expect(hh.files.has(UP)).toBe(false)
  expect(rowsOf(hh, 'vote_consumed').length).toBe(1)
})

test('stale (>= 6 h) vote at the next send: dropped with vote_dropped(expired), file removed, nothing attached', async ($, on) => {
  const hh = host(on, base()); const { a } = st8a()
  await start($); await tick(); await mainTask($, hh); await done($, 'applied ' + a); pending(hh, { at: hh.now() / 1000 - 7 * 3600 })
  await mainTask($, hh); await done($, 'next')
  expect(hh.files.has(UP)).toBe(false)
  expect(rowsOf(hh, 'vote_dropped').map((r: any) => r.reason)).toEqual(['expired'])
  expect(hh.trace(hh.learns()[1]!).feedback).toBeUndefined()
})

// the learn's queue hand-over (launcher failed -> the parent queues the trace) is verified like the session.end flush: the entry file must exist
const reclaimed = async ($: any, hh: any) => twoTasks($, hh)
test('launcher failed, enqueue exits 0 but wrote no entry (queue off / invalid meta): the vote is kept, vote_kept logged', async ($, on) => {
  const hh = host(on, base({ learnExit: 1, queueDrop: true })); await reclaimed($, hh)
  expect(hh.files.has(UP)).toBe(true)
  expect([rowsOf(hh, 'vote_kept').length, rowsOf(hh, 'vote_consumed').length]).toEqual([1, 0])
})
test('launcher failed, the entry exists: the vote is consumed', async ($, on) => {
  const hh = host(on, base({ learnExit: 1 })); await reclaimed($, hh)
  expect([hh.files.has(UP), rowsOf(hh, 'vote_consumed').length]).toEqual([false, 1])
})
test('launcher failed, enqueue timed out (non-zero exit) after the entry was written: the entry counts as sent (no double send)', async ($, on) => {
  const hh = host(on, base({ learnExit: 1, queueExit: 124, queueEntryAfterFail: true })); await reclaimed($, hh)
  expect([hh.files.has(UP), rowsOf(hh, 'vote_consumed').length]).toEqual([false, 1])
})

// a vote put back by a failed send has its claim lock released: a re-vote of the OTHER kind on that task replaces it (never both kinds for one task)
test('opposite-kind re-vote on a task whose vote is back pending replaces it: one feedback per task', async ($, on) => {
  const { log } = st8a()
  const hh = host(on, base()); await start($); await tick()
  hh.put(`${SDIR}/last-main-applied.json`, JSON.stringify({ task_session_id: 'task-1', applied_log_ids: [log], at: hh.now() / 1000 - 60, answer_tail: 'x', retrieval_id: null }))
  pending(hh)  // the restored upvote of task-1, no lock
  expect((await $.command.run({ command: 'ace-down', args: '' })).text).toMatch(/Vote noted/)
  expect([hh.files.has(UP), hh.files.has(`${SDIR}/pending-downvote.json`)]).toEqual([false, true])
})

// An undelivered claimed vote is never deleted: vote A (task-1) is claimed by the next task's learn; while that delivery is pending the user
// votes the same kind again (B, task-2) into the pending slot; the launcher fails and the enqueue writes no entry. A is parked in the project
// dir (unsent-vote-<kind>-<uuid>.json, never over B), vote_kept says parked:true, B is untouched; later session.end flushes send both, once each, under fresh keys.
test('failed send while a newer vote of the same kind holds the slot: the claimed vote is parked, not deleted; both are flushed once', async ($, on) => {
  let code = 1, raced = false
  const B = JSON.stringify({ applied_log_ids: [99], at: 0, task_session_id: 'task-2', detect_source: 'ui' })
  const hh: any = host(on, base({ learnExit: 1, queueExit: () => code, mvFail: (argv: string[]) => {
    if (!raced && String(argv[2]).includes('/ace-trace-') && hh.files.has(`${UP}`) === false && [...hh.files.keys()].some((k: string) => k.startsWith(`${UP}.claim-`))) {
      raced = true; hh.put(UP, B.replace('"at":0', `"at":${hh.now() / 1000}`))
    }
    return false
  } })); await twoTasks($, hh)
  expect(raced).toBe(true)
  expect(JSON.parse(hh.files.get(UP)!).applied_log_ids).toEqual([99])  // B untouched
  const parked = [...hh.files.keys()].filter((k: string) => k.startsWith(`${PDIR}/unsent-vote-upvote`))
  expect(parked.length).toBe(1)
  expect(JSON.parse(hh.files.get(parked[0])!).task_session_id).toBe('task-1')  // A survives
  expect(rowsOf(hh, 'vote_kept').map((r: any) => r.parked)).toEqual([true])
  code = 0
  const end = () => $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)
  await end(); await start($); await tick(); await end()
  const fb = hh.enqueued.map((q: any) => ({ b: JSON.parse(q.body), id: JSON.parse(q.argv[q.argv.length - 1]).id })).filter((x: any) => x.b.feedback?.kind === 'upvote' && x.b.task === 'User request: ')
  expect(fb.map((x: any) => x.b.feedback.applied_log_ids.join()).sort()).toEqual([String(st8a().log), '99'].sort())
  expect(new Set(fb.map((x: any) => x.id)).size).toBe(2)
  expect([...hh.files.keys()].some((k: string) => k.startsWith(`${PDIR}/unsent-vote-upvote`)) || hh.files.has(UP)).toBe(false)
})
