// 8.4.5 vote surface, R3: a pending vote must not die with the session dir. session.end turns it into a QUEUED feedback trace through the
// existing trace queue (ace_trace_queue.py --enqueue, the park path of the learn), which the next good learn replays. No new channel.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { VOTE_SCOPE_FILE, switchFileFor } from '../lib/cohort.ts'
import { CWD, PRJ, ROOT, SDIR, SID, done, host, mainTask, st8a } from './helpers.ts'

const tick = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 2)) }
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
const end = ($: any) => $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)
const REC = `${SDIR}/last-main-applied.json`, UP = `${SDIR}/pending-upvote.json`, DOWN = `${SDIR}/pending-downvote.json`
const TSID = 'task-1', RID = '11111111-2222-4333-8444-555555555555'
const base = (o: any = {}) => ({ defaultArm: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1' }, ...o })
const rec = (hh: any, o: any = {}) => hh.put(REC, JSON.stringify({ task_session_id: TSID, applied_log_ids: [11, 12], at: hh.now() / 1000 - 60, answer_tail: 'SECRET-ANSWER', retrieval_id: RID, ...o }))
const vote = (hh: any, kind: 'up' | 'down', o: any = {}) => hh.put(kind === 'up' ? UP : DOWN, JSON.stringify({ applied_log_ids: [11, 12], at: hh.now() / 1000 - 30, task_session_id: TSID, detect_source: 'ui', ...o }))
const traces = (hh: any) => hh.enqueued.map((q: any) => JSON.parse(q.body))

test('a pending upvote at session.end -> ONE queued feedback trace {kind, ids, detect_source}, the pending file consumed', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); rec(hh); vote(hh, 'up')
  await end($)
  expect(hh.enqueued.length).toBe(1)
  const t = traces(hh)[0]
  expect(t.feedback).toEqual({ kind: 'upvote', applied_log_ids: [11, 12], retrieval_id: RID, detect_source: 'ui' })
  // server ruling (feedback-only early exit): nothing that could link the trace to the voted task's search or trace
  for (const k of ['retrieval_id', 'session_id', 'task_session_id', 'conversation_id', 'agent_id', 'parent_agent_id', 'fork_of', 'render_variant', 'render_path', 'render_control_pct', 'render_layout'])
    expect(k in t).toBe(false)
  expect([t.applied_log_ids, t.playbook_used, t.trajectory]).toEqual([[], [], []])
  expect('timestamp' in t).toBe(false)  // 8.4.6: no client-set trace timestamp
  expect('git' in t).toBe(false)  // a vote-only trace carries no git (with git the server counts it as a task trace)
  expect(JSON.stringify(t).split(RID).length - 1).toBe(1)  // the retrieval id appears once: inside feedback
  expect(hh.files.has(UP)).toBe(false)
  const job = JSON.parse(hh.enqueued[0].argv[hh.enqueued[0].argv.length - 1])
  expect([job.meta.retrieval_id, job.meta.applied_log_ids, job.meta.session_id]).toEqual([null, [], SID])  // the replay passes meta.retrieval_id as a flag: never set
})

test('a phrase vote is flushed too (any detect_source), with its own source kept', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); rec(hh); vote(hh, 'down', { detect_source: 'phrase' })
  await end($)
  expect(traces(hh)[0].feedback).toEqual({ kind: 'downvote', applied_log_ids: [11, 12], retrieval_id: RID, detect_source: 'phrase' })
})

test('downvote beats a waiting upvote: one feedback per trace', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); rec(hh); vote(hh, 'up'); vote(hh, 'down')
  await end($)
  expect(hh.enqueued.length).toBe(1)
  expect(traces(hh)[0].feedback.kind).toBe('downvote')
  expect(hh.files.has(UP) || hh.files.has(DOWN)).toBe(false)
})

test('the 6 h limit holds: a stale vote is dropped, nothing queued', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); rec(hh); vote(hh, 'up'); await hh.clock.advance(6 * 3600_000 + 1000)
  await end($)
  expect(hh.enqueued.length).toBe(0)
})

test('empty ids: nothing queued', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); rec(hh); vote(hh, 'up', { applied_log_ids: [] })
  await end($)
  expect(hh.enqueued.length).toBe(0)
})

test('no pending vote: nothing queued (a plain session.end is unchanged)', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); rec(hh)
  await end($)
  expect(hh.enqueued.length).toBe(0)
})

test('no double delivery: a vote the next main learn already took is not flushed again', async ($, on) => {
  const hh = host(on, base()); const { a, log } = st8a()
  await start($); await tick()
  await mainTask($, hh); await done($, 'applied ' + a)
  hh.put(UP, JSON.stringify({ applied_log_ids: [log], at: hh.now() / 1000, task_session_id: null, detect_source: 'ui' }))
  await mainTask($, hh); await done($, 'next')
  expect(hh.trace(hh.learns()[1]!).feedback.kind).toBe('upvote')
  await end($)
  expect(hh.enqueued.length).toBe(0)
})

test('text-free: the flushed trace carries no answer text and no prompt', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); rec(hh); vote(hh, 'up')
  await end($)
  const body = hh.enqueued[0].body as string
  expect(body).not.toContain('SECRET')
  expect(JSON.parse(body).trajectory).toEqual([])
})

test('a held token parks as it does for a learn: still queued, never sent directly', async ($, on) => {
  const hh = host(on, base({ authHeld: () => 'ACE: login needed' })); await start($); await tick(); rec(hh); vote(hh, 'up')
  await end($)
  expect(hh.enqueued.length).toBe(1)
  expect(hh.learns().length).toBe(0)
})

const unsent = `${'/home/u/.claude/plugins/data/ace-inline/projects/prj_t'}/unsent-vote-upvote.json`

test('enqueue fails (Python missing / timeout): the vote is NOT destroyed, it is kept durably in the project dir, the reason logged (class only)', async ($, on) => {
  const hh = host(on, base({ queueExit: 1 })); await start($); await tick(); rec(hh); vote(hh, 'up')
  await end($)
  expect(hh.files.has(unsent)).toBe(true)
  expect(JSON.parse(hh.files.get(unsent)!).applied_log_ids).toEqual([11, 12])
  const r = hh.rows().find((x: any) => x.event === 'vote_dropped')
  expect([r.reason, r.parked, r.why]).toEqual(['flush_failed', true, 'enqueue_failed'])
  expect(JSON.stringify(r)).not.toContain('SECRET')
})

test('exit 0 but no queue entry (ACE_TRACE_QUEUE=0 style): not counted as queued, the vote is kept', async ($, on) => {
  const hh = host(on, base({ queueDrop: true })); await start($); await tick(); rec(hh); vote(hh, 'up')
  await end($)
  expect(hh.files.has(unsent)).toBe(true)
  expect(hh.rows().find((x: any) => x.event === 'vote_dropped').why).toBe('no_queue_entry')
})

test('a kept vote is retried at the next session end and then leaves once', async ($, on) => {
  let code = 1
  const hh = host(on, base({ queueExit: () => code })); await start($); await tick(); rec(hh); vote(hh, 'up')
  await end($)
  expect(hh.files.has(unsent)).toBe(true)
  code = 0
  await start($); await tick(); await end($)
  expect(hh.files.has(unsent)).toBe(false)
  expect(traces(hh).filter((t: any) => t.feedback).length).toBe(2)  // the failed attempt's body was recorded too; the retry is the one that left
  expect(hh.rows().filter((x: any) => x.event === 'vote_flushed' && x.queued).length).toBe(1)
})

test('learn in flight + session.end: the vote leaves exactly once (atomic claim, not a read-then-remove)', async ($, on) => {
  const hh = host(on, base()); const { a, log } = st8a()
  await start($); await tick()
  await mainTask($, hh); await done($, 'applied ' + a)
  hh.put(UP, JSON.stringify({ applied_log_ids: [log], at: hh.now() / 1000, task_session_id: null, detect_source: 'ui' }))
  await mainTask($, hh)
  await Promise.all([done($, 'next'), end($)])
  const viaLearn = hh.learns().length > 1 && hh.trace(hh.learns()[1]!).feedback?.kind === 'upvote' ? 1 : 0
  expect(viaLearn + hh.enqueued.filter((q: any) => JSON.parse(q.body).feedback).length).toBe(1)
})

const PDIR = '/home/u/.claude/plugins/data/ace-inline/projects/prj_t'
const unsentFiles = (hh: any, kind = 'upvote') => [...hh.files.keys()].filter((k: string) => k.startsWith(`${PDIR}/unsent-vote-${kind}`))

test('a second vote of the same kind that also fails to queue is not lost: it gets its own slot, and both are delivered over later flushes', async ($, on) => {
  let code = 1
  const hh = host(on, base({ queueExit: () => code })); await start($); await tick()
  hh.put(unsent, JSON.stringify({ applied_log_ids: [1, 2], at: hh.now() / 1000 - 90, task_session_id: 'task-0', detect_source: 'ui' }))
  rec(hh); vote(hh, 'up')  // the restore finds the slot taken by the pending vote of this session? no: pending exists, so unsent stays
  await end($)
  expect(unsentFiles(hh).length).toBe(2)
  const kept = unsentFiles(hh).map((k: string) => JSON.parse(hh.files.get(k)!).applied_log_ids.join()).sort()
  expect(kept).toEqual(['1,2', '11,12'])
  code = 0
  await start($); await tick(); await end($)
  await start($); await tick(); await end($)
  expect(unsentFiles(hh).length).toBe(0)
  expect(hh.rows().filter((x: any) => x.event === 'vote_flushed' && x.queued).length).toBe(2)
})

test('a vote parked in one session and restored in a later one still sends feedback.retrieval_id (inside feedback only)', async ($, on) => {
  let code = 1
  const hh = host(on, base({ queueExit: () => code })); await start($); await tick(); rec(hh); vote(hh, 'up')
  await end($)
  expect(JSON.parse(hh.files.get(unsent)!).retrieval_id).toBe(RID)
  code = 0
  hh.files.delete(REC)  // the later session has no (matching) last record
  await start($); await tick(); await end($)
  const t = traces(hh).filter((x: any) => x.feedback).pop()
  expect(t.feedback.retrieval_id).toBe(RID)
  expect('retrieval_id' in t).toBe(false)
  expect(JSON.stringify(t).split(RID).length - 1).toBe(1)
})

// ---- 8.4.5 flush carries the session's real headless-gate fields; the shared idsFeedback builder; the funnel is countable from the log
const ORIGIN = `${SDIR}/prompt-origin.json`
const CAP = { [`${ROOT}/${switchFileFor(VOTE_SCOPE_FILE, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }) }
const rowsOf = (hh: any, ev: string) => hh.rows().filter((x: any) => x.event === ev)

test('the flush trace carries the session\'s REAL interactive flag and human_prompt_count (the server headless gate also runs on the feedback-only path)', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); rec(hh); vote(hh, 'up')
  hh.put(ORIGIN, JSON.stringify({ origin: 'composer', humanPrompts: 3 }))
  await end($)
  const t = traces(hh)[0]
  expect([t.interactive, t.human_prompt_count]).toEqual([true, 3])
})

test('headless session (isInteractive false, no human prompt): interactive false, no human_prompt_count (never defaulted)', async ($, on) => {
  const hh = host(on, base()); await $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any); await tick(); rec(hh); vote(hh, 'up')
  await end($)
  const t = traces(hh)[0]
  expect(t.interactive).toBe(false)
  expect('human_prompt_count' in t).toBe(false)
})

test('vote_scope goes through the one idsFeedback builder: shown always, evidenced only with the capability', async ($, on) => {
  const a = host(on, base()); await start($); await tick(); rec(a); vote(a, 'up', { vote_scope: 'shown' })
  await end($)
  expect(traces(a)[0].feedback.vote_scope).toBe('shown')
})
test('evidenced vote_scope: marker only while the server advertised the capability', async ($, on) => {
  const a = host(on, base({ files: CAP })); await start($); await tick(); rec(a); vote(a, 'up', { vote_scope: 'evidenced' })
  await end($)
  expect(traces(a)[0].feedback.vote_scope).toBe('evidenced')
})
test('evidenced vote without the capability: no vote_scope on the wire', async ($, on) => {
  const a = host(on, base()); await start($); await tick(); rec(a); vote(a, 'up', { vote_scope: 'evidenced' })
  await end($)
  expect('vote_scope' in traces(a)[0].feedback).toBe(false)
})

test('log: vote_flushed on a queued flush', async ($, on) => {
  const q = host(on, base()); await start($); await tick(); rec(q); vote(q, 'up')
  await end($)
  expect(rowsOf(q, 'vote_flushed').filter((x: any) => x.queued).length).toBe(1)
})
test('log: vote_dropped no_ids', async ($, on) => {
  const n = host(on, base()); await start($); await tick(); rec(n); vote(n, 'up', { applied_log_ids: [] })
  await end($)
  expect(rowsOf(n, 'vote_dropped').map((x: any) => [x.kind, x.reason])).toEqual([['upvote', 'no_ids']])
})
test('log: vote_dropped expired', async ($, on) => {
  const x = host(on, base()); await start($); await tick(); rec(x); vote(x, 'down'); await x.clock.advance(6 * 3600_000 + 1000)
  await end($)
  expect(rowsOf(x, 'vote_dropped').map((r: any) => [r.kind, r.reason])).toEqual([['downvote', 'expired']])
})
test('log: vote_dropped flush_failed (parked)', async ($, on) => {
  const f = host(on, base({ queueExit: 1 })); await start($); await tick(); rec(f); vote(f, 'up')
  await end($)
  expect(rowsOf(f, 'vote_dropped').map((r: any) => [r.reason, r.why])).toEqual([['flush_failed', 'enqueue_failed']])
})
test('log: a waiting upvote beaten by a downvote is logged superseded_by_downvote', async ($, on) => {
  const f = host(on, base()); await start($); await tick(); rec(f); vote(f, 'up'); vote(f, 'down')
  await end($)
  expect(rowsOf(f, 'vote_dropped').map((r: any) => [r.kind, r.reason])).toEqual([['upvote', 'superseded_by_downvote']])
})

test('log: vote_consumed when a normal learn attaches the vote', async ($, on) => {
  const hh = host(on, base()); const { a, log } = st8a()
  await start($); await tick()
  await mainTask($, hh); await done($, 'applied ' + a)
  hh.put(UP, JSON.stringify({ applied_log_ids: [log], at: hh.now() / 1000, task_session_id: null, detect_source: 'ui' }))
  await mainTask($, hh); await done($, 'next')
  expect(rowsOf(hh, 'vote_consumed').map((r: any) => [r.kind, r.ids])).toEqual([['upvote', 1]])
})

test('flush: enqueue timed out after the entry was written -> sent (the entry exists), not parked', async ($, on) => {
  const hh = host(on, base({ queueExit: 124, queueEntryAfterFail: true })); await start($); await tick(); rec(hh); vote(hh, 'up')
  await end($)
  expect([rowsOf(hh, 'vote_flushed').filter((x: any) => x.queued).length, rowsOf(hh, 'vote_dropped').length, hh.files.has(UP)]).toEqual([1, 0, false])
})

// an exception after the claim (trace build) never loses the vote; a refused mv to the project dir is logged parked:false and the vote falls back to the session slot
test('exception after the claim (the trace build throws): the vote is parked, not lost, flush_failed exception', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); rec(hh); vote(hh, 'up')
  Object.defineProperty(hh.env, 'CLAUDE_EFFORT', { get() { throw new Error('boom') }, configurable: true })
  await end($)
  expect(hh.files.has(unsent)).toBe(true)
  expect(rowsOf(hh, 'vote_dropped').map((x: any) => [x.reason, x.why, x.parked])).toEqual([['flush_failed', 'exception', true]])
})
test('mv to the project dir fails: parked false is logged (the vote goes back to the session slot as a last resort)', async ($, on) => {
  const hh = host(on, base({ queueExit: 1, mvFail: (argv: string[]) => String(argv[3]).includes('/unsent-vote-') })); await start($); await tick(); rec(hh); vote(hh, 'up')
  await end($)
  expect(rowsOf(hh, 'vote_dropped').map((x: any) => [x.reason, x.parked])).toEqual([['flush_failed', false]])
  expect(hh.files.has(unsent)).toBe(false)
})

test('a restored older downvote does not delete the session\'s upvote of ANOTHER task: it is parked for the next flush', async ($, on) => {
  const hh = host(on, base()); await start($); await tick()
  hh.put(`${PDIR}/unsent-vote-downvote.json`, JSON.stringify({ applied_log_ids: [1, 2], at: hh.now() / 1000 - 90, task_session_id: 'task-0', detect_source: 'ui' }))
  rec(hh); vote(hh, 'up')  // task-1
  await end($)
  expect(traces(hh).map((t: any) => t.feedback.kind)).toEqual(['downvote'])
  expect(rowsOf(hh, 'vote_dropped').length).toBe(0)
  expect(unsentFiles(hh, 'upvote').length).toBe(1)
})
test('the downvote of the SAME task still beats the upvote (dropped, logged)', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); rec(hh); vote(hh, 'up'); vote(hh, 'down')
  await end($)
  expect(rowsOf(hh, 'vote_dropped').map((x: any) => x.reason)).toEqual(['superseded_by_downvote'])
})

// 8.4.6 orphan sweep: a claimed vote (pending-<kind>.json.claim-<ms>-<uuid>) whose holder crashed before settling it is re-sent once it is
// older than the learn lock (a live learn settles well within it); a fresh claim belongs to a learn in flight and is left alone.
const DEAD = `${PDIR}/sessions/dead-session`
const claimFile = (hh: any, ageMs: number) => `${DEAD}/pending-upvote.json.claim-${hh.now() - ageMs}-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee`
const orphan = (hh: any, ageMs: number) => { const f = claimFile(hh, ageMs); hh.put(f, JSON.stringify({ applied_log_ids: [7, 8], at: hh.now() / 1000 - 60 * 30, task_session_id: 'task-dead', detect_source: 'ui', retrieval_id: RID })); return f }
test('orphan sweep: a stale claim of a crashed session is re-sent exactly once', async ($, on) => {
  const hh = host(on, base()); await start($); await tick()
  const f = orphan(hh, 20 * 60_000)
  await end($)
  expect(traces(hh).map((t: any) => [t.feedback.kind, t.feedback.applied_log_ids])).toEqual([['upvote', [7, 8]]])
  expect(hh.files.has(f)).toBe(false)
})
test('orphan sweep: a fresh claim (a learn in flight) is untouched', async ($, on) => {
  const hh = host(on, base()); await start($); await tick()
  const f = orphan(hh, 60_000)
  await end($)
  expect(hh.enqueued.length).toBe(0)
  expect(hh.files.has(f)).toBe(true)
})
test('orphan sweep: a second sweep right after sends nothing more', async ($, on) => {
  const hh = host(on, base()); await start($); await tick()
  orphan(hh, 20 * 60_000)
  await end($)
  await start($); await tick(); await end($)
  expect(hh.enqueued.length).toBe(1)
})

test('every feedback-only trace of the session.end flush (first, restored, recovered orphan) has task EXACTLY "User request: "', async ($, on) => {
  let code = 0
  const hh = host(on, base({ queueExit: () => code })); await start($); await tick()
  rec(hh); vote(hh, 'up'); await end($)                       // the first flush
  orphan(hh, 20 * 60_000); await start($); await tick(); await end($)  // a recovered orphan vote
  code = 1; await start($); await tick(); rec(hh); vote(hh, 'down'); await end($)  // parked
  code = 0; await start($); await tick(); await end($)        // the restored flush
  const fb = traces(hh).filter((t: any) => t.feedback)
  expect(fb.map((t: any) => t.feedback.kind)).toEqual(['upvote', 'upvote', 'downvote', 'downvote'])  // the parked attempt's body is recorded too
  for (const t of fb) expect([typeof t.task, t.task]).toEqual(['string', 'User request: '])  // ace_trace_queue.is_feedback_only takes this exact body
})

// S3: the same sweeper removes stop claims (and a claim's temp / tomb leftovers) older than the claim bound (600 s, lib/state.ts
// STOP_CLAIM_MAX_S); a fresh claim may still be read by the other chain of its stop and stays.
const stopClaim = (hh: any, name: string, ageMs: number) => { const f = `${DEAD}/${name}`; hh.put(f, '{"id":"x","chain":"mod","at":0}'); hh.mtime.set(f, hh.now() - ageMs); return f }
test('stop-claim sweep: stale claims and leftovers go, a fresh claim stays, a second sweep is harmless', async ($, on) => {
  const hh = host(on, base()); await start($); await tick()
  const stale = [stopClaim(hh, 'stop-claim-main.json', 11 * 60_000), stopClaim(hh, 'stop-claim-agent-a1.json', 11 * 60_000),
    stopClaim(hh, 'stop-claim-main.json.tmp-1234', 11 * 60_000), stopClaim(hh, 'stop-claim-main.json.tomb-abcd', 11 * 60_000)]
  const fresh = stopClaim(hh, 'stop-claim-agent-a2.json', 60_000)
  const other = stopClaim(hh, 'stop-claim-notes.txt', 11 * 60_000)  // not a claim name: never touched
  await end($)
  expect([stale.map(f => hh.files.has(f)), hh.files.has(fresh), hh.files.has(other)]).toEqual([[false, false, false, false], true, true])
  await start($); await tick(); await end($)
  expect([hh.files.has(fresh), hh.files.has(other)]).toEqual([true, true])
})

// 8.4.6: the server links a feedback-only vote -> feedback.retrieval_id -> the judged task's stored trace (and its git.session_commits).
// End to end, no seeded record: a real task (search, learn), a real phrase vote on it, a session.end flush that cannot queue (parked),
// and the restore + flush of the next session: every flushed body names the judged task's own search, inside feedback only.
test('a vote flushed on its own (session end, then parked and restored) carries the retrieval_id of the search it judges', async ($, on) => {
  let code = 1
  const hh = host(on, base({ queueExit: () => code })); const { a } = st8a()
  await start($); await tick()
  await mainTask($, hh); await done($, 'applied ' + a)
  const judged = hh.trace(hh.learns()[0]!)
  expect(typeof judged.retrieval_id).toBe('string')
  expect(judged.conversation_id).toBe(SID)
  await $.prompt.submit({ text: 'das ist falsch', wait: false, origin: { kind: 'composer' } } as any); await tick()
  await end($)  // the flush cannot queue: the vote is parked in the project dir
  const parked = `${'/home/u/.claude/plugins/data/ace-inline/projects/prj_t'}/unsent-vote-downvote.json`
  expect(JSON.parse(hh.files.get(parked)!).retrieval_id).toBe(judged.retrieval_id)
  code = 0
  await start($); await tick(); await end($)  // restored into the next session and flushed
  const bodies = traces(hh).filter((t: any) => t.feedback)
  expect(bodies.length).toBe(2)  // the failed attempt and the one that left
  for (const t of bodies) {
    expect([t.feedback.kind, t.feedback.retrieval_id]).toEqual(['downvote', judged.retrieval_id])
    expect('retrieval_id' in t).toBe(false)  // feedback only (server ruling: no top-level link)
    expect('git' in t).toBe(false)  // first flush and restored flush alike: no git key at all
  }
  expect(hh.files.has(parked)).toBe(false)
})

// F2: a recovered orphan carries feedback.retrieval_id from its ORIGINATING session's record (matched by task_session_id, the normal
// rule); the claim itself holds ids + task_session_id only, and the restoring session has no record of that task.
const orphanBare = (hh: any) => { const f = claimFile(hh, 20 * 60_000); hh.put(f, JSON.stringify({ applied_log_ids: [7, 8], at: hh.now() / 1000 - 60 * 30, task_session_id: 'task-dead', detect_source: 'ui' })); return f }
test('orphan sweep: the recovered vote takes retrieval_id from the originating session record (task_session_id match)', async ($, on) => {
  const hh = host(on, base()); await start($); await tick()
  hh.put(`${DEAD}/last-main-applied.json`, JSON.stringify({ task_session_id: 'task-dead', applied_log_ids: [7, 8], at: hh.now() / 1000 - 60 * 30, retrieval_id: RID }))
  orphanBare(hh)
  await end($)
  const t = traces(hh)[0]
  expect([t.feedback.applied_log_ids, t.feedback.retrieval_id]).toEqual([[7, 8], RID])
  expect('retrieval_id' in t).toBe(false)
})
test('orphan sweep: an originating record of ANOTHER task lends no retrieval_id', async ($, on) => {
  const hh = host(on, base()); await start($); await tick()
  hh.put(`${DEAD}/last-main-applied.json`, JSON.stringify({ task_session_id: 'task-later', applied_log_ids: [9], at: hh.now() / 1000 - 60, retrieval_id: RID }))
  orphanBare(hh)
  await end($)
  expect('retrieval_id' in traces(hh)[0].feedback).toBe(false)
})

// F1: a holder that launched the task trace carrying the vote, then died before settling: the sweep re-sends the vote, under the SAME
// Idempotency-Key (= the queue id = the claim's uuid), so the server de-duplicates it instead of booking the vote twice.
test('orphan sweep: a vote already sent with its task trace is re-sent under the same Idempotency-Key (queue id)', async ($, on) => {
  let snap: [string, string] | undefined
  const hh: any = host(on, base({ beforeWrite: async (p: string) => {
    if (snap || !p.includes('/tmp/ace-trace-')) return
    const k = [...hh.files.keys()].find((x: string) => x.startsWith(`${UP}.claim-`))
    if (k) snap = [k, hh.files.get(k)!]
  } })); const { a, log } = st8a()
  await start($); await tick()
  await mainTask($, hh); await done($, 'applied ' + a)
  hh.put(UP, JSON.stringify({ applied_log_ids: [log], at: hh.now() / 1000, task_session_id: 'task-v', detect_source: 'ui' }))
  await mainTask($, hh); await done($, 'next')
  const sent = hh.learns()[1]!
  expect(hh.trace(sent).feedback.kind).toBe('upvote')
  const key = /ace-trace-([0-9a-f-]+)\.json$/.exec(hh.flag(hh.learnArgv(sent), '--transcript'))![1]
  expect(snap).toBeDefined()
  hh.put(snap![0], snap![1])  // the crash: settle never ran, the claim stays behind
  await hh.clock.advance(20 * 60_000)
  await end($)
  const fb = hh.enqueued.filter((q: any) => JSON.parse(q.body).feedback)
  expect(fb.length).toBe(1)
  expect(JSON.parse(fb[0].argv[fb[0].argv.length - 1]).id).toBe(key)
})

const K = '12345678-9abc-4def-8123-456789abcdef'
const jobOf = (q: any) => JSON.parse(q.argv[q.argv.length - 1])
// G2: a sweep that crashed between its move and the enrichment leaves unsent-vote-<kind>-<K>.json without vote_id: K is in the
// name, and the restore takes it from there, so the re-send still carries K.
test('a parked vote without vote_id is sent under the key in its file name', async ($, on) => {
  const hh = host(on, base()); await start($); await tick()
  hh.put(`${PDIR}/unsent-vote-upvote-${K}.json`, JSON.stringify({ applied_log_ids: [7, 8], at: hh.now() / 1000 - 60, task_session_id: 'task-dead', detect_source: 'ui' }))
  await end($)
  expect(hh.enqueued.map((q: any) => jobOf(q).id)).toEqual([K])
})

// G1: a recovered vote (it carries a vote_id K, possibly already accepted with its first carrying trace) goes ONLY through the
// feedback-only flush: a later task trace never takes it (its whole trace would be de-duplicated away under K).
test('a recovered vote is never attached to a later task trace; the flush sends it once under its key', async ($, on) => {
  const hh = host(on, base()); await start($); await tick()
  // a recovered vote restored into the pending slot (an earlier flush restored it but took another one): it carries its vote_id K
  hh.put(UP, JSON.stringify({ applied_log_ids: [7, 8], at: hh.now() / 1000 - 60, task_session_id: 'task-dead', detect_source: 'ui', vote_id: K }))
  await mainTask($, hh); await done($, 'task B')
  const b = hh.learns()[0]!
  expect('feedback' in hh.trace(b)).toBe(false)
  expect(hh.flag(hh.learnArgv(b), '--transcript')).not.toContain(K)
  await end($)
  const fb = hh.enqueued.filter((q: any) => JSON.parse(q.body).feedback?.kind === 'upvote')
  expect(fb.map((q: any) => jobOf(q).id)).toEqual([K])
})

// F-P2: the producer stores the judged task's retrieval_id in the pending vote. The carrying task Y overwrites last-main-applied.json
// BEFORE it claims the vote; after a crash past the claim the originating session's record is Y's, so only the stored value keeps the link.
// No seeding: a real task X (search X), a real phrase downvote on it, a real task Y (search Y) whose learn claims the vote, the crash
// (the claim stays, the session dir is left behind as a dead session), and the sweep + flush of a later session.
test('a recovered orphan vote keeps the retrieval_id of the task it judged, not the carrying task\'s', async ($, on) => {
  const RID_Y = '99999999-8888-4777-8666-555555555555'
  let stdout = S8, snap: [string, string] | undefined
  const hh: any = host(on, base({ search: () => ({ stdout }), beforeWrite: async (p: string) => {
    if (snap || !p.includes('/tmp/ace-trace-')) return
    const k = [...hh.files.keys()].find((x: string) => x.startsWith(`${DOWN}.claim-`))
    if (k) snap = [k, hh.files.get(k)!]
  } })); const { a } = st8a()
  await start($); await tick()
  await mainTask($, hh); await done($, 'applied ' + a)
  const ridX = hh.trace(hh.learns()[0]!).retrieval_id
  expect(ridX).toBe('bc01bfce-6a27-40df-8bf8-754472154e76')
  await $.prompt.submit({ text: 'das ist falsch', wait: false, origin: { kind: 'composer' } } as any); await tick()
  expect(hh.files.has(DOWN)).toBe(true)
  stdout = S8.split(ridX).join(RID_Y)  // task Y has its own search
  await mainTask($, hh); await done($, 'task Y')
  const y = hh.trace(hh.learns()[1]!)
  expect([y.retrieval_id, y.feedback?.kind]).toEqual([RID_Y, 'downvote'])
  expect(snap).toBeDefined()
  hh.put(snap![0], snap![1])  // the crash: settle never ran, the claim stays behind
  for (const k of [...hh.files.keys()].filter((x: string) => x.startsWith(`${SDIR}/`))) {  // the crashed session's dir, as a later session finds it
    hh.put(k.replace(SDIR, DEAD), hh.files.get(k)!); hh.files.delete(k)
  }
  expect(JSON.parse(hh.files.get(`${DEAD}/last-main-applied.json`)!).retrieval_id).toBe(RID_Y)  // the record moved on to task Y
  await hh.clock.advance(20 * 60_000)
  await start($); await tick(); await end($)
  const fb = traces(hh).filter((t: any) => t.feedback?.kind === 'downvote' && !t.retrieval_id)
  expect(fb.length).toBe(1)
  expect(fb[0].feedback.retrieval_id).toBe(ridX)
})

// The restore race: a fresh vote B lands in the pending slot between the restore's empty-slot check and its `mv -n` (which then leaves the
// parked vote A in place and still exits 0). The restore owns nothing then: A stays parked, B is not touched. Both survive, neither is
// mixed with the other, and each leaves once, under its own fresh queue id (Idempotency-Key), never under a key taken from A's file name.
test('restore race: a fresh vote written into the pending slot before the restore move -> both survive, each sent once under its own fresh key', async ($, on) => {
  const A = `${PDIR}/unsent-vote-upvote-${K}.json`
  let raced = false
  const hh: any = host(on, base({ mvFail: (argv: string[]) => {
    if (!raced && argv[2] === A && argv[3] === UP) { raced = true; vote(hh, 'up') }  // B: this session's fresh upvote of task-1
    return false
  } })); await start($); await tick()
  hh.put(A, JSON.stringify({ applied_log_ids: [7, 8], at: hh.now() / 1000 - 60, task_session_id: 'task-dead', detect_source: 'ui' }))
  rec(hh)
  await end($)
  expect(raced).toBe(true)
  expect(hh.files.has(A)).toBe(true)  // A was not restored: still parked, unchanged
  expect(JSON.parse(hh.files.get(A)!)).toEqual({ applied_log_ids: [7, 8], at: hh.now() / 1000 - 60, task_session_id: 'task-dead', detect_source: 'ui' })
  await start($); await tick(); await end($)  // the next flush restores and sends A
  const fb = hh.enqueued.filter((q: any) => JSON.parse(q.body).feedback?.kind === 'upvote')
  expect(fb.map((q: any) => JSON.parse(q.body).feedback.applied_log_ids.join())).toEqual(['11,12', '7,8'])
  const keys = fb.map((q: any) => jobOf(q).id)
  expect(new Set(keys).size).toBe(2)
  expect(keys.includes(K)).toBe(false)
  expect(hh.files.has(A) || hh.files.has(UP)).toBe(false)
})
