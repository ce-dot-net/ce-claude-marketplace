// Every cast vote is sent AT ONCE, on its own: right after castReaction wrote it, the feedback-only trace of io/vote.ts flushVote goes into the trace
// queue (the session-end path). No learn trace (full, partial, deferred, parked, machine) ever carries a vote. A vote that names ids carries no
// feedback.retrieval_id (the server lets a retrieval id win over the named ids). Session end and the restore of a parked vote stay as safety nets.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { UNRESOLVED_FILE, VOTE_SCOPE_FILE, WEAK_REJECTION_FILE } from '../lib/cohort.ts'
import { APPROVAL_SYSTEM } from '../lib/rejection.ts'
import { CWD, PDIR, SDIR, SID, SW, done, host as baseHost, mainTask, submit } from './helpers.ts'
import { flushRejections } from '../handlers/prompt.ts'

declare const h: any
const host = (on: any, o: any = {}) => { on('ui.render', async (x: any, e: any, next: any) => { try { return await next(e) } catch (err) { if (!/no implementation for ui\.render/.test(String(err))) throw err; return h(x.ui.resolve(e).Box, null) } }); return baseHost(on, o) }
const BAND = { plugin: 'ace', component: 'AbovePrompt', surface: 'terminal', props: { hasSurvey: false, isCollapsed: false, isWorking: false, bodyRows: 10, bodyColumns: 120 } } as any
const tick = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 2)) }
const start = ($: any, interactive = true) => $.session.start({ cwd: CWD, surface: null, isInteractive: interactive } as any)
const end = ($: any) => $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)
const settle = async (hh: any) => { await hh.clock.advance(1); await flushRejections(); for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 1)) }
const REC = `${SDIR}/last-main-applied.json`, UP = `${SDIR}/pending-upvote.json`, DOWN = `${SDIR}/pending-downvote.json`
const TSID = 'task-1', RID = '11111111-2222-4333-8444-555555555555', T0S = 1_800_000_000
const NEUTRAL = 'could you look at the second file again please'
const cap = (f: string) => ({ [SW(f)]: JSON.stringify({ on: true, at: T0S, org: 'org_t', project: 'prj_t' }) })
const seed = (hh: any, o: any = {}) => hh.put(REC, JSON.stringify({ task_session_id: TSID, applied_log_ids: [11, 12], at: hh.now() / 1000 - 60, answer_tail: 'it is fixed', retrieval_id: RID, declared_ids: [11], ...o }))
const base = (o: any = {}) => ({ defaultArm: true, noDedupe: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1', ...(o.env ?? {}) }, ...o, files: { ...(o.files ?? {}) } })
const model = (reject: [string, number], approve?: number) => (r: any) => r.system === APPROVAL_SYSTEM
  ? { isAnswered: true, text: JSON.stringify({ label: approve !== undefined ? 'approve' : 'not_approval', confidence: approve ?? 0.9 }) }
  : { isAnswered: true, text: JSON.stringify({ label: reject[0], confidence: reject[1] }) }
const run = async ($: any, name: string) => (await $.command.run({ command: name, args: '' })).text as string
const press = async ($: any, key: 'vote-up' | 'vote-down') => { const ui = await $.ui.mount(BAND); await ui.press({ key }); await tick(); await ui.unmount() }
const rows = (hh: any, ev: string) => hh.rows().filter((x: any) => x.event === ev)
const queued = (hh: any) => hh.enqueued.map((q: any) => JSON.parse(q.body)).filter((t: any) => t.feedback)
const learnFeedback = (hh: any) => hh.learns().map((r: any) => hh.trace(r).feedback ?? null)

// the five paths (and the shown scope), each with the feedback its vote must carry on the feedback-only trace
type Case = [string, any, ($: any) => Promise<unknown>, 'upvote' | 'downvote', any, any?]
const PATHS: Case[] = [
  ['key', base(), $ => press($, 'vote-up'), 'upvote', { kind: 'upvote', applied_log_ids: [11, 12], detect_source: 'ui' }],
  ['command', base(), $ => run($, 'ace-down'), 'downvote', { kind: 'downvote', applied_log_ids: [11, 12], detect_source: 'ui' }],
  ['phrase', base(), $ => submit($, 'das ist falsch'), 'downvote', { kind: 'downvote', applied_log_ids: [11, 12], detect_source: 'phrase' }],
  ['model', base({ model: model(['reject', 0.934]) }), $ => submit($, NEUTRAL), 'downvote', { kind: 'downvote', applied_log_ids: [11, 12], detect_source: 'model', model_conf: 0.93 }],
  ['model_weak', base({ model: model(['reject', 0.65]), files: cap(WEAK_REJECTION_FILE) }), $ => submit($, NEUTRAL), 'downvote',
    { kind: 'downvote', applied_log_ids: [11], vote_scope: 'shown', detect_source: 'model_weak', model_conf: 0.65 }],
  ['command, shown scope', base({ files: cap(VOTE_SCOPE_FILE) }), $ => run($, 'ace-up'), 'upvote', { kind: 'upvote', applied_log_ids: [21, 22], vote_scope: 'shown', detect_source: 'ui' },
    { applied_log_ids: [], shown_ids: [21, 22] }],
]

for (const [name, o, act, kind, fb, rec] of PATHS) {
  test(`${name}: the cast vote is queued at once as ONE feedback-only trace, without feedback.retrieval_id`, async ($, on) => {
    const hh = host(on, o); await start($); await tick(); seed(hh, rec)
    await act($); await settle(hh)
    const q = queued(hh)
    expect(q.length).toBe(1)
    expect(q[0].feedback).toEqual(fb)
    expect('retrieval_id' in q[0].feedback).toBe(false)
    expect([q[0].trajectory, q[0].applied_log_ids]).toEqual([[], []])
    expect(hh.files.has(kind === 'upvote' ? UP : DOWN)).toBe(false)
    expect(rows(hh, 'vote_flushed').map((r: any) => [r.kind, r.when, r.queued])).toEqual([[kind, 'cast', true]])
    expect(rows(hh, 'vote_dropped').length + rows(hh, 'vote_consumed').length).toBe(0)
    expect(hh.learns().length).toBe(0)  // no turn ran: nothing but the vote left
  })

  test(`${name}: a following human main learn trace carries no feedback; the vote left once`, async ($, on) => {
    const hh = host(on, o); await start($); await tick(); seed(hh, rec)
    await act($); await settle(hh)
    await mainTask($, hh); await done($, 'did something else'); await settle(hh)
    expect(hh.learns().length).toBe(1)
    expect(learnFeedback(hh)).toEqual([null])
    expect(queued(hh).length).toBe(1)
    expect(rows(hh, 'vote_flushed').length).toBe(1)
  })

  test(`${name}: a second vote for ANOTHER task right after is accepted (no pending_other) and sent at once too`, async ($, on) => {
    const hh = host(on, o); await start($); await tick(); seed(hh, rec)
    await act($); await settle(hh)
    seed(hh, { ...rec, task_session_id: 'task-2' })
    await act($); await settle(hh)
    expect(rows(hh, 'vote_refused').map((r: any) => r.reason)).toEqual([])
    expect(rows(hh, 'vote_cast').map((r: any) => r.task_session_id)).toEqual([TSID, 'task-2'])
    expect(queued(hh).map((t: any) => t.feedback.kind)).toEqual([kind, kind])
    expect(rows(hh, 'vote_flushed').map((r: any) => [r.task_session_id, r.when])).toEqual([[TSID, 'cast'], ['task-2', 'cast']])
  })

  test(`${name}: a second vote for the SAME task is refused voted, nothing more is queued`, async ($, on) => {
    const hh = host(on, o); await start($); await tick(); seed(hh, rec)
    await act($); await settle(hh)
    if (name === 'key') await run($, 'ace-down'); else await act($)
    await settle(hh)
    expect(rows(hh, 'vote_refused').map((r: any) => r.reason)).toEqual(['voted'])
    expect(queued(hh).length).toBe(1)
  })
}

// ---------- turn ends that are no learn ----------
const bg = ($: any, running = true) => $.classic.Stop({ session_id: SID, background_tasks: running ? [{ type: 'subagent', status: 'running' }] : [] })
test('a deferred turn end after the cast changes nothing for the vote: it already left, the deferred learn carries none', async ($, on) => {
  const hh = host(on, base({ files: cap(VOTE_SCOPE_FILE) })); await start($); await tick(); seed(hh)
  await run($, 'ace-down'); await settle(hh)
  expect(queued(hh).length).toBe(1)
  await mainTask($, hh); await bg($); await done($, 'started the agent'); await settle(hh)
  expect(rows(hh, 'learn_deferred').length).toBe(1)
  const text = '<task-notification>agent finished</task-notification>'
  await submit($, text, 'task-notification'); await $.turn.start({ text, turnId: 't2' } as any)
  await $.tool.call({ tool: 'Bash', command: 'echo checked' } as any); await bg($, false)
  await $.turn.complete({ answer: 'all merged', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any); await settle(hh)
  expect(learnFeedback(hh).every((f: any) => f === null)).toBe(true)
  expect([queued(hh).length, rows(hh, 'vote_flushed').length]).toEqual([1, 1])
})
test('a vote cast in the background window of a deferred task is sent at once; the deferred learn carries none', async ($, on) => {
  const hh = host(on, base({ files: cap(VOTE_SCOPE_FILE) })); await start($); await tick()
  await mainTask($, hh); const tsid = hh.state()!.task_session_id; await bg($); await done($, 'started the agent, it is fixed')
  await run($, 'ace-down'); await settle(hh)
  expect(rows(hh, 'vote_flushed').map((r: any) => [r.task_session_id, r.when])).toEqual([[tsid, 'cast']])
  const text = '<task-notification>agent finished</task-notification>'
  await submit($, text, 'task-notification'); await $.turn.start({ text, turnId: 't2' } as any)
  await $.tool.call({ tool: 'Bash', command: 'echo checked' } as any); await bg($, false)
  await $.turn.complete({ answer: 'all merged', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any); await settle(hh)
  expect(hh.learns().length).toBe(1)
  expect(learnFeedback(hh)).toEqual([null])
  expect(queued(hh).length).toBe(1)
})
test('a skipped turn end after the cast changes nothing for the vote', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  await run($, 'ace-up')
  await submit($, 'ok'); await $.turn.start({ text: 'ok', turnId: 't3' } as any)
  await $.turn.complete({ answer: 'fine', durationMs: 5, isAborted: false, turnId: 't3', reason: 'answer' } as any); await settle(hh)
  expect([queued(hh).length, rows(hh, 'vote_flushed').length, hh.files.has(UP)]).toEqual([1, 1, false])
})

// ---------- gates ----------
test('headless: a phrase vote queues nothing, at cast and at session end', async ($, on) => {
  const hh = host(on, base()); await start($, false); await tick(); seed(hh)
  await submit($, 'das ist falsch'); await settle(hh)
  expect(hh.enqueued.length).toBe(0)
  await end($)
  expect(hh.enqueued.length).toBe(0)
  expect(rows(hh, 'vote_dropped').map((r: any) => r.reason)).toEqual(['headless'])
})
test('sink session: a vote queues nothing, and the sinked learn trace carries no feedback', async ($, on) => {
  const hh = host(on, base({ env: { ACE_TRACE_SINK: 'file:/sink' } })); await start($); await tick(); seed(hh)
  await run($, 'ace-down'); await settle(hh)
  expect(hh.enqueued.length).toBe(0)
  await mainTask($, hh); await done($, 'did something else'); await settle(hh)
  const sinked = [...hh.files.keys()].filter((k: string) => k.startsWith('/sink/ace-trace-')).map((k: string) => JSON.parse(hh.files.get(k)!))
  expect(sinked.length).toBe(1)
  expect(sinked.map((t: any) => t.feedback ?? null)).toEqual([null])
  expect(hh.enqueued.length).toBe(0)
})

// ---------- a vote that cannot be sent says why: one terminal row at cast, nothing later ----------
const LOCK = `${SDIR}/last-downvoted-task`
const dropped = (hh: any) => rows(hh, 'vote_dropped').map((r: any) => [r.kind, r.reason, r.task_session_id, typeof r.reaction_id])
const voteEvents = (hh: any) => hh.rows().filter((r: any) => ['vote_cast', 'vote_dropped', 'vote_flushed'].includes(r.event)).map((r: any) => r.event === 'vote_dropped' ? `vote_dropped:${r.reason}` : r.event)
test('headless: a cast vote is terminal at cast: vote_cast, then ONE vote_dropped headless; nothing queued, no file, the lock kept; no further row at session end or expiry', async ($, on) => {
  const hh = host(on, base()); await start($, false); await tick(); seed(hh)
  await submit($, 'das ist falsch'); await settle(hh)
  expect(voteEvents(hh)).toEqual(['vote_cast', 'vote_dropped:headless'])
  expect(dropped(hh)).toEqual([['downvote', 'headless', TSID, 'string']])
  expect([hh.enqueued.length, hh.files.has(DOWN), hh.files.get(LOCK)?.trim()]).toEqual([0, false, TSID])
  expect(await run($, 'ace-down')).toMatch(/Already voted/)  // the task counts as voted
  await hh.clock.advance(6 * 3600_000 + 1000)
  await mainTask($, hh); await done($, 'did something else'); await settle(hh)  // a main turn end: expireVotes finds nothing
  await end($)
  expect(voteEvents(hh)).toEqual(['vote_cast', 'vote_dropped:headless'])
  expect(hh.enqueued.length).toBe(0)
})
test('headless, a final end that removes the folder: no folder_removed row for a vote that already ended', async ($, on) => {
  const hh = host(on, base()); await start($, false); await tick(); seed(hh)
  await run($, 'ace-up'); await settle(hh)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: SID, resume: {} } as any)
  expect(voteEvents(hh)).toEqual(['vote_cast', 'vote_dropped:headless'])
})
test('sink: a cast vote is terminal at cast: vote_cast, then ONE vote_dropped sink; nothing queued, no file, nothing written to the sink for it, the lock kept', async ($, on) => {
  const hh = host(on, base({ env: { ACE_TRACE_SINK: 'file:/sink' } })); await start($); await tick(); seed(hh)
  await run($, 'ace-down'); await settle(hh)
  expect(voteEvents(hh)).toEqual(['vote_cast', 'vote_dropped:sink'])
  expect(dropped(hh)).toEqual([['downvote', 'sink', TSID, 'string']])
  expect([hh.enqueued.length, hh.files.has(DOWN), hh.files.get(LOCK)?.trim(), [...hh.files.keys()].some((k: string) => k.startsWith('/sink/'))]).toEqual([0, false, TSID, false])
  await end($)
  expect(voteEvents(hh)).toEqual(['vote_cast', 'vote_dropped:sink'])
})
test('headless session end: a vote an older version left in the slot ends with ONE row headless, not folder_removed', async ($, on) => {
  const hh = host(on, base()); await start($, false); await tick(); seed(hh)
  hh.put(UP, JSON.stringify({ applied_log_ids: [11, 12], at: hh.now() / 1000 - 30, task_session_id: TSID, detect_source: 'ui', reaction_id: '99999999-2222-4333-8444-555555555555', path: 'command' }))
  await $.session.end({ reason: 'prompt_input_exit', sessionId: SID, resume: {} } as any)
  expect(rows(hh, 'vote_dropped').map((r: any) => [r.kind, r.reason, r.reaction_id])).toEqual([['upvote', 'headless', '99999999-2222-4333-8444-555555555555']])
  expect(hh.enqueued.length).toBe(0)
})
test('interactive unknown (null: no isInteractive at session start): the vote is sent at once, as in an interactive session', async ($, on) => {
  const hh = host(on, base()); await $.session.start({ cwd: CWD, surface: null } as any); await tick(); seed(hh)
  await run($, 'ace-up'); await settle(hh)
  expect(rows(hh, 'reaction_seen').map((r: any) => r.interactive)).toEqual([null])
  expect(voteEvents(hh)).toEqual(['vote_cast', 'vote_flushed'])
  expect(queued(hh).length).toBe(1)
})

// ---------- a failed hand-over ----------
const parked = (hh: any, kind: string) => [...hh.files.keys()].filter((k: string) => k.startsWith(`${PDIR}/unsent-vote-${kind}`))
test('a failed hand-over at cast parks the vote (one failure row); the session-end flush sends it exactly once', async ($, on) => {
  let code = 1
  const hh = host(on, base({ queueExit: () => code })); await start($); await tick(); seed(hh)
  expect(await run($, 'ace-up')).toMatch(/Vote noted/); await settle(hh)
  expect(parked(hh, 'upvote').length).toBe(1)
  expect(rows(hh, 'vote_parked').map((r: any) => [r.why, r.where])).toEqual([['flush_failed', 'parked']])
  expect(rows(hh, 'vote_dropped').length).toBe(0)
  expect(rows(hh, 'vote_flushed').length).toBe(0)
  await mainTask($, hh); await done($, 'did something else'); await settle(hh)
  expect(learnFeedback(hh)).toEqual([null])
  code = 0
  await end($)
  const fl = rows(hh, 'vote_flushed')
  expect(fl.map((r: any) => [r.kind, r.when, r.queued])).toEqual([['upvote', 'restore', true]])
  expect(parked(hh, 'upvote').length).toBe(0)
  const keys = hh.enqueued.map((q: any) => JSON.parse(q.argv[q.argv.length - 1]).id)
  expect(new Set(keys).size).toBe(keys.length)  // every hand-over its own queue id (= Idempotency-Key), as before
  await start($); await tick(); await end($)
  expect(rows(hh, 'vote_flushed').length).toBe(1)  // never twice
})
test('a failed hand-over: a vote for ANOTHER task right after is accepted', async ($, on) => {
  const hh = host(on, base({ queueExit: 1 })); await start($); await tick(); seed(hh)
  await run($, 'ace-up'); await settle(hh)
  seed(hh, { task_session_id: 'task-2' })
  expect(await run($, 'ace-up')).toMatch(/Vote noted/)
  expect(rows(hh, 'vote_refused').length).toBe(0)
})
test('a weak vote whose weak_rejection is withdrawn between the cast and its restore is dropped with one row, never sent', async ($, on) => {
  let code = 1
  const hh = host(on, base({ model: model(['reject', 0.65]), files: cap(WEAK_REJECTION_FILE), queueExit: () => code })); await start($); await tick(); seed(hh)
  await submit($, NEUTRAL); await settle(hh)
  expect(parked(hh, 'downvote').length).toBe(1)
  hh.files.delete(SW(WEAK_REJECTION_FILE))
  code = 0
  const before = hh.enqueued.length
  await end($)
  expect(hh.enqueued.length).toBe(before)
  expect(rows(hh, 'vote_dropped').filter((r: any) => r.reason === 'weak_rejection_off').length).toBe(1)
  expect(rows(hh, 'vote_flushed').length).toBe(0)
})

// ---------- the unresolved vote keeps its contract ----------
test('an unresolved vote is sent at once with unresolved + target_retrieval_id, no ids, no retrieval_id', async ($, on) => {
  const hh = host(on, base({ files: cap(UNRESOLVED_FILE) })); await start($); await tick(); seed(hh, { applied_log_ids: [] })
  await submit($, 'das ist falsch'); await settle(hh)
  const q = queued(hh)
  expect(q.map((t: any) => t.feedback)).toEqual([{ kind: 'downvote', unresolved: true, target_retrieval_id: RID, detect_label: 'reject', detect_source: 'phrase' }])
  expect(rows(hh, 'vote_flushed').map((r: any) => r.when)).toEqual(['cast'])
})

// ---------- rows: interactive ----------
test('reaction_seen, rejection_check and upvote_check carry interactive', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  await submit($, 'das ist falsch'); await settle(hh)
  seed(hh, { task_session_id: 'task-2' })
  await submit($, 'Perfekt, danke!'); await settle(hh)
  seed(hh, { task_session_id: 'task-3' })
  await run($, 'ace-up')
  expect(rows(hh, 'reaction_seen').map((r: any) => [r.path, r.interactive])).toEqual([['typed', true], ['typed', true], ['command', true]])
  expect(rows(hh, 'rejection_check').map((r: any) => r.interactive)).toEqual([true, true])
  expect(rows(hh, 'upvote_check').map((r: any) => r.interactive)).toEqual([true])
})
test('headless rows say interactive false', async ($, on) => {
  const hh = host(on, base()); await start($, false); await tick(); seed(hh)
  await submit($, 'das ist falsch'); await settle(hh)
  expect([rows(hh, 'reaction_seen')[0]?.interactive, rows(hh, 'rejection_check')[0]?.interactive]).toEqual([false, false])
})

// ---------- review round 1 ----------
// 1. one terminal row per cast vote (vote_flushed or vote_dropped), any number of non-terminal vote_parked before it
const terminal = (hh: any) => hh.rows().filter((r: any) => r.event === 'vote_flushed' || r.event === 'vote_dropped')
test('a failed hand-over writes vote_parked (never vote_dropped); the later restore is the ONE terminal row', async ($, on) => {
  let code = 1
  const hh = host(on, base({ queueExit: () => code })); await start($); await tick(); seed(hh)
  await run($, 'ace-up'); await settle(hh)
  await end($)  // the session-end flush fails too: parked again
  expect(rows(hh, 'vote_parked').map((r: any) => [r.why, r.where, typeof r.failure])).toEqual([['flush_failed', 'parked', 'string'], ['flush_failed', 'parked', 'string']])
  expect(terminal(hh).length).toBe(0)
  code = 0
  await start($); await tick(); await end($)
  expect(terminal(hh).map((r: any) => [r.event, r.when])).toEqual([['vote_flushed', 'restore']])
})

// 2. the cast-time send is detached: the hook, the command and the key return before the queue runs
test('phrase: prompt.submit returns with the vote written and cast, the queue not yet run; the scheduled send queues it', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  await submit($, 'das ist falsch')
  expect([rows(hh, 'vote_cast').length, hh.files.has(DOWN), hh.enqueued.length]).toEqual([1, true, 0])
  await settle(hh)
  expect([queued(hh).length, hh.files.has(DOWN), rows(hh, 'vote_flushed').map((r: any) => r.when)]).toEqual([1, false, ['cast']])
})
test('command and key: the answer / toast comes before the queue runs; the scheduled send queues it', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  expect(await run($, 'ace-down')).toMatch(/Vote noted/)
  expect(hh.enqueued.length).toBe(0)
  await settle(hh)
  expect(queued(hh).length).toBe(1)
  seed(hh, { task_session_id: 'task-2' })
  const ui = await $.ui.mount(BAND); await ui.press({ key: 'vote-up' })
  expect(hh.toasts.some((t: string) => /Vote noted/.test(t))).toBe(true)
  expect(queued(hh).length).toBe(1)
  await settle(hh); await ui.unmount()
  expect(queued(hh).map((t: any) => t.feedback.kind)).toEqual(['downvote', 'upvote'])
})
test('a failing queue in the detached send still writes vote_parked', async ($, on) => {
  const hh = host(on, base({ queueExit: 1 })); await start($); await tick(); seed(hh)
  await submit($, 'das ist falsch'); await settle(hh)
  expect(rows(hh, 'vote_parked').map((r: any) => [r.kind, r.why, r.where])).toEqual([['downvote', 'flush_failed', 'parked']])
})

// 3. a good hand-over starts the detached replay (the learn child's spawn_replay, through the queue's --session-start entry, no --sweep)
const replays = (hh: any) => hh.runs.filter((r: any) => r.argv.some((a: string) => a.endsWith('/ace_trace_queue.py')) && r.argv.includes('--session-start') && !r.argv.includes('--sweep'))
test('after a cast the replay is started once; not after a failed hand-over', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  await run($, 'ace-up'); await settle(hh)
  expect(replays(hh).length).toBe(1)
})
test('no replay after a failed hand-over', async ($, on) => {
  const hh = host(on, base({ queueExit: 1 })); await start($); await tick(); seed(hh)
  await run($, 'ace-up'); await settle(hh)
  expect(replays(hh).length).toBe(0)
})
for (const [name, o, interactive] of [['headless', base(), false], ['sink', base({ env: { ACE_TRACE_SINK: 'file:/sink' } }), true]] as const)
  test(`no replay in a ${name} session`, async ($, on) => {
    const hh = host(on, o); await start($, interactive); await tick(); seed(hh)
    await run($, 'ace-up'); await settle(hh)
    expect(replays(hh).length).toBe(0)
  })

// 4. a machine-judged weak vote never blocks the person's own vote of that task
const WEAK = () => base({ model: model(['reject', 0.65]), files: cap(WEAK_REJECTION_FILE) })
const sources = (hh: any) => queued(hh).map((t: any) => [t.feedback.kind, t.feedback.detect_source])
for (const [name, act, kind] of [['/ace-down', ($: any) => run($, 'ace-down'), 'downvote'], ['/ace-up', ($: any) => run($, 'ace-up'), 'upvote'],
  ['the band key', ($: any) => press($, 'vote-up'), 'upvote'], ['a phrase', ($: any) => submit($, 'das ist falsch'), 'downvote']] as const)
  test(`a weak vote already sent, then ${name} on the same task: accepted and sent too`, async ($, on) => {
    const hh = host(on, WEAK()); await start($); await tick(); seed(hh)
    await submit($, NEUTRAL); await settle(hh)
    expect(sources(hh)).toEqual([['downvote', 'model_weak']])
    await act($); await settle(hh)
    expect(rows(hh, 'vote_refused').length).toBe(0)
    expect(sources(hh)).toEqual([['downvote', 'model_weak'], [kind, name === 'a phrase' ? 'phrase' : 'ui']])
    expect(await run($, 'ace-down')).toMatch(/Already voted/)  // now the task has its strong vote
  })
test('a weak vote, then a strong model verdict on the same task: accepted and sent', async ($, on) => {
  let conf = 0.65
  const hh = host(on, base({ model: (r: any) => model(['reject', conf])(r), files: cap(WEAK_REJECTION_FILE) })); await start($); await tick(); seed(hh)
  await submit($, NEUTRAL); await settle(hh)
  conf = 0.95
  await submit($, 'could you please look at the third file again'); await settle(hh)
  expect(sources(hh)).toEqual([['downvote', 'model_weak'], ['downvote', 'model']])
})
test('a second weak vote of the same task is refused voted', async ($, on) => {
  const hh = host(on, WEAK()); await start($); await tick(); seed(hh)
  await submit($, NEUTRAL); await settle(hh)
  await submit($, 'could you please look at the third file again'); await settle(hh)
  expect([sources(hh).length, rows(hh, 'vote_refused').map((r: any) => [r.path, r.reason])]).toEqual([1, [['model_weak', 'voted']]])
})
test('a weak vote after a strong one is refused voted', async ($, on) => {
  const hh = host(on, WEAK()); await start($); await tick(); seed(hh)
  await run($, 'ace-down'); await settle(hh)
  await submit($, NEUTRAL); await settle(hh)
  expect([sources(hh), rows(hh, 'vote_refused').map((r: any) => [r.path, r.reason])]).toEqual([[['downvote', 'ui']], [['model_weak', 'voted']]])
})
test('a weak vote still in the slot (its hand-over fell back there), then a strong one: superseded with ONE vote_dropped superseded_by_strong', async ($, on) => {
  const hh = host(on, { ...WEAK(), queueExit: 1, mvFail: (argv: string[]) => String(argv[3]).includes('/unsent-vote-') }); await start($); await tick(); seed(hh)
  await submit($, NEUTRAL); await settle(hh)
  expect(JSON.parse(hh.files.get(DOWN)!).detect_source).toBe('model_weak')
  expect(await run($, 'ace-up')).toMatch(/Vote noted/)
  await settle(hh)
  expect(rows(hh, 'vote_dropped').map((r: any) => [r.reason, r.detect_source])).toEqual([['superseded_by_strong', 'model_weak']])
  expect(hh.files.has(DOWN)).toBe(false)
})

// 5. the queue meta's hook says when the vote was handed over
const hooks = (hh: any) => hh.enqueued.filter((q: any) => JSON.parse(q.body).feedback).map((q: any) => JSON.parse(q.argv[q.argv.length - 1]).meta.hook)
test('meta.hook: VoteCast at cast, SessionEnd at the session-end flush', async ($, on) => {
  let code = 1
  const hh = host(on, base({ queueExit: () => code })); await start($); await tick(); seed(hh)
  await run($, 'ace-up'); await settle(hh)
  code = 0; await end($)
  expect(hooks(hh)).toEqual(['VoteCast', 'SessionEnd'])
})
