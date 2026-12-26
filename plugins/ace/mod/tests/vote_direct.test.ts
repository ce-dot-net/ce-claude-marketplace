// A vote goes STRAIGHT into the trace queue: castReaction (io/reaction.ts, the one intake of all five paths) checks the gates, takes the per-task
// claim and hands the feedback-only trace to `ace_trace_queue.py --enqueue --due-now` (io/vote.ts queueVote); the queue entry is the vote's only
// station on disk (besides the per-task claim dir). No pending slot, no claim file, no parked copy, no restore, no expiry, nothing at session end.
// The band key and /ace-up /ace-down wait for the entry and then say the truth; the phrase and model paths stay detached and silent.
// No learn trace (full, partial, deferred, parked, machine) ever carries a vote; a vote that names ids carries no feedback.retrieval_id.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { UNRESOLVED_FILE, VOTE_SCOPE_FILE, WEAK_REJECTION_FILE, sha256Hex } from '../lib/cohort.ts'
import { APPROVAL_SYSTEM } from '../lib/rejection.ts'
import { CWD, HOME, PDIR, ROOT, SDIR, SID, SW, done, host as baseHost, mainTask, submit } from './helpers.ts'
import { flushRejections } from '../handlers/prompt.ts'
import { flushSends, later } from '../io/reaction.ts'

declare const h: any
const host = (on: any, o: any = {}) => { on('ui.render', async (x: any, e: any, next: any) => { try { return await next(e) } catch (err) { if (!/no implementation for ui\.render/.test(String(err))) throw err; return h(x.ui.resolve(e).Box, null) } }); return baseHost(on, o) }
const BAND = { plugin: 'ace', component: 'AbovePrompt', surface: 'terminal', props: { hasSurvey: false, isCollapsed: false, isWorking: false, bodyRows: 10, bodyColumns: 120 } } as any
const tick = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 2)) }
const start = ($: any, interactive = true) => $.session.start({ cwd: CWD, surface: null, isInteractive: interactive } as any)
const end = ($: any, reason = 'other') => $.session.end({ reason, sessionId: SID, resume: {} } as any)
const settle = async (hh: any) => { await hh.clock.advance(1); await flushRejections(); for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 1)) }
const REC = `${SDIR}/last-main-applied.json`
const TSID = 'task-1', RID = '11111111-2222-4333-8444-555555555555', T0S = 1_800_000_000
const NEUTRAL = 'could you look at the second file again please'
const cap = (f: string) => ({ [SW(f)]: JSON.stringify({ on: true, at: T0S, org: 'org_t', project: 'prj_t' }) })
const seed = (hh: any, o: any = {}) => hh.put(REC, JSON.stringify({ task_session_id: TSID, applied_log_ids: [11, 12], at: hh.now() / 1000 - 60, answer_tail: 'it is fixed', retrieval_id: RID, declared_ids: [11], ...o }))
const base = (o: any = {}) => ({ defaultArm: true, noDedupe: true, mockClock: true, search: () => ({ stdout: S8 }), ...o, env: { ACE_FEEDBACK_DOWNVOTE: '1', ...(o.env ?? {}) }, files: { ...(o.files ?? {}) } })
const model = (reject: [string, number], approve?: number) => (r: any) => r.system === APPROVAL_SYSTEM
  ? { isAnswered: true, text: JSON.stringify({ label: approve !== undefined ? 'approve' : 'not_approval', confidence: approve ?? 0.9 }) }
  : { isAnswered: true, text: JSON.stringify({ label: reject[0], confidence: reject[1] }) }
const run = async ($: any, name: string) => (await $.command.run({ command: name, args: '' })).text as string
const press = async ($: any, key: 'vote-up' | 'vote-down') => { const ui = await $.ui.mount(BAND); await ui.press({ key }); await tick(); await ui.unmount() }
const rows = (hh: any, ev: string) => hh.rows().filter((x: any) => x.event === ev)
const queued = (hh: any) => hh.enqueued.map((q: any) => JSON.parse(q.body)).filter((t: any) => t.feedback)
const learnFeedback = (hh: any) => hh.learns().map((r: any) => hh.trace(r).feedback ?? null)
const jobs = (hh: any) => hh.enqueued.filter((q: any) => JSON.parse(q.body).feedback).map((q: any) => JSON.parse(q.argv[q.argv.length - 1]))
const entries = (hh: any) => [...hh.files.keys()].filter((k: string) => k.startsWith(`${ROOT}/trace-queue/`))
// every file of an old station, ever written or still there: the pending slot, a claim file, a parked copy, the lock, a superseded copy
const OLD = /\/pending-(?:up|down)vote\.json|\.claim-|\/unsent-vote-|\/last-downvoted-task$|\.superseded-/
const stations = (hh: any) => [...new Set([...hh.files.keys(), ...hh.wrote.keys()])].filter((k: string) => OLD.test(k))
const voteRows = (hh: any) => hh.rows().filter((r: any) => /^vote_/.test(r.event) && r.event !== 'vote_row_shown')
  .map((r: any) => r.event === 'vote_dropped' || r.event === 'vote_refused' ? `${r.event}:${r.reason}` : r.event)
const claimDir = (key = TSID, weak = false) => `${SDIR}/vote-claim-${weak ? 'weak-' : ''}${key}`

// the five paths (and the shown scope), each with the feedback its vote must carry on the feedback-only trace
type Case = [string, any, ($: any) => Promise<unknown>, 'upvote' | 'downvote', any, any?]
const PATHS: Case[] = [
  ['key', base(), $ => press($, 'vote-up'), 'upvote', { kind: 'upvote', applied_log_ids: [11, 12], detect_source: 'ui' }],
  ['command', base(), $ => run($, 'ace-down'), 'downvote', { kind: 'downvote', applied_log_ids: [11, 12], detect_source: 'ui' }],
  ['phrase', base(), $ => submit($, 'das ist falsch'), 'downvote', { kind: 'downvote', applied_log_ids: [11, 12], detect_source: 'phrase' }],
  ['model', base({ model: model(['reject', 0.934]) }), $ => submit($, NEUTRAL), 'downvote', { kind: 'downvote', applied_log_ids: [11, 12], detect_source: 'model', model_conf: 0.93 }],
  // weak: ALWAYS vote_scope shown (the server books model_weak only in that pairing), here while vote_scope is NOT announced
  ['model_weak', base({ model: model(['reject', 0.65]), files: cap(WEAK_REJECTION_FILE) }), $ => submit($, NEUTRAL), 'downvote',
    { kind: 'downvote', applied_log_ids: [11], vote_scope: 'shown', detect_source: 'model_weak', model_conf: 0.65 }],
  ['command, shown scope', base({ files: cap(VOTE_SCOPE_FILE) }), $ => run($, 'ace-up'), 'upvote', { kind: 'upvote', applied_log_ids: [21, 22], vote_scope: 'shown', detect_source: 'ui' },
    { applied_log_ids: [], shown_ids: [21, 22] }],
]
const PATH_OF: Record<string, string> = { key: 'key', command: 'command', phrase: 'phrase', model: 'model', model_weak: 'model_weak', 'command, shown scope': 'command' }

for (const [name, o, act, kind, fb, rec] of PATHS) {
  test(`${name}: after the cast exactly ONE queue entry (due now) with the feedback-only body, and no file of any old station`, async ($, on) => {
    const hh = host(on, o); await start($); await tick(); seed(hh, rec)
    await act($); await settle(hh)
    const q = queued(hh)
    expect(q.length).toBe(1)
    expect(q[0].feedback).toEqual(fb)
    expect('retrieval_id' in q[0].feedback).toBe(false)
    expect([q[0].trajectory, q[0].applied_log_ids]).toEqual([[], []])
    const [job] = jobs(hh)
    expect(hh.enqueued.filter((x: any) => JSON.parse(x.body).feedback).every((x: any) => x.argv.includes('--due-now'))).toBe(true)
    expect([job.meta.hook, entries(hh)]).toEqual(['VoteCast', [`${ROOT}/trace-queue/${job.id}.json`]])
    expect(stations(hh)).toEqual([])
    expect(hh.learns().length).toBe(0)  // no turn ran: nothing but the vote left
  })

  test(`${name}: rows: vote_cast once the entry exists, then ONE step row vote_queued that joins the entry; no terminal row from the mod`, async ($, on) => {
    const hh = host(on, o); await start($); await tick(); seed(hh, rec)
    await act($); await settle(hh)
    expect(voteRows(hh)).toEqual(['vote_cast', 'vote_queued'])
    const [job] = jobs(hh), [qr] = rows(hh, 'vote_queued'), [cast] = rows(hh, 'vote_cast')
    expect([qr.when, qr.trace_id, qr.kind, qr.ids, qr.scope, qr.detect_source, qr.path, qr.task_session_id, typeof qr.reaction_id])
      .toEqual(['cast', job.id, kind, fb.applied_log_ids.length, fb.vote_scope === 'shown' ? 'shown' : 'evidenced', fb.detect_source, PATH_OF[name], TSID, 'string'])
    expect(qr.reaction_id).toBe(cast.reaction_id)
    // the local join keys go to rows only, never into the trace or the queue entry
    expect(JSON.stringify(queued(hh)) + JSON.stringify(job)).not.toContain(qr.reaction_id)
  })

  test(`${name}: a following human main learn trace carries no feedback; the vote left once`, async ($, on) => {
    const hh = host(on, o); await start($); await tick(); seed(hh, rec)
    await act($); await settle(hh)
    await mainTask($, hh); await done($, 'did something else'); await settle(hh)
    expect(learnFeedback(hh)).toEqual([null])
    expect([queued(hh).length, rows(hh, 'vote_queued').length]).toEqual([1, 1])
  })

  test(`${name}: a second vote for ANOTHER task right after is accepted and queued too`, async ($, on) => {
    const hh = host(on, o); await start($); await tick(); seed(hh, rec)
    await act($); await settle(hh)
    seed(hh, { ...rec, task_session_id: 'task-2' })
    await act($); await settle(hh)
    expect(rows(hh, 'vote_refused')).toEqual([])
    expect(queued(hh).map((t: any) => t.feedback.kind)).toEqual([kind, kind])
    expect(rows(hh, 'vote_queued').map((r: any) => r.task_session_id)).toEqual([TSID, 'task-2'])
  })

  test(`${name}: a second vote for the SAME task is refused voted, nothing more is queued`, async ($, on) => {
    const hh = host(on, o); await start($); await tick(); seed(hh, rec)
    await act($); await settle(hh)
    if (name === 'key') await run($, 'ace-down'); else await act($)
    await settle(hh)
    expect(rows(hh, 'vote_refused').map((r: any) => r.reason)).toEqual(['voted'])
    expect(queued(hh).length).toBe(1)
  })

  test(`${name}: a session end right after the cast does nothing for the vote: no row, no move; the entry stays in the queue`, async ($, on) => {
    const hh = host(on, o); await start($); await tick(); seed(hh, rec)
    await act($); await settle(hh)
    const before = voteRows(hh), entry = entries(hh), runs = hh.runs.length
    await end($, 'prompt_input_exit')
    expect(voteRows(hh)).toEqual(before)
    expect(hh.runs.slice(runs).filter((r: any) => (r.argv[0] === 'mv' && r.argv.some((a: string) => /vote/.test(a))) || r.argv.some((a: string) => a.endsWith('/ace_trace_queue.py') && r.argv.includes('--enqueue')))).toEqual([])
    expect(entries(hh)).toEqual(entry)
  })
}

// ---------- what the person sees: key and command wait for the entry ----------
test('command: the answer comes only after the entry exists and says noted', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  const text = await run($, 'ace-down')
  expect(text).toMatch(/Vote noted/)
  expect([entries(hh).length, rows(hh, 'vote_queued').length]).toEqual([1, 1])
})
test('key: the toast comes only after the entry exists and says noted', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  const ui = await $.ui.mount(BAND); await ui.press({ key: 'vote-up' }); await tick()
  expect(hh.toasts.filter((t: string) => /Vote noted/.test(t)).length).toBe(1)
  expect(entries(hh).length).toBe(1)
  await ui.unmount()
})

// ---------- each gate: ONE vote_dropped with the reason; the claim kept (headless, sink) or released (all others) ----------
type Gate = [string, any, string, boolean, RegExp, boolean?]
const GATES: Gate[] = [
  ['headless', base(), 'headless', true, /could not be noted \(headless\)/, false],
  ['sink', base({ env: { ACE_TRACE_SINK: 'file:/sink' } }), 'sink', true, /could not be noted \(trace sink\)/],
  ['queue off', base({ env: { ACE_TRACE_QUEUE: '0' } }), 'queue_off', false, /could not be noted \(queue off\)/],
]
for (const [name, o, reason, keep, said, interactive] of GATES) {
  for (const [via, act] of [['command', ($: any) => run($, 'ace-up')], ['phrase', ($: any) => submit($, 'das ist falsch')]] as const)
    test(`gate ${name} (${via}): ONE vote_dropped ${reason}, nothing queued, no queue call, no old station; the claim ${keep ? 'kept' : 'released'}`, async ($, on) => {
      const hh = host(on, o); await start($, interactive ?? true); await tick(); seed(hh)
      await act($); await settle(hh)
      expect(voteRows(hh)).toEqual([`vote_dropped:${reason}`])
      const [d] = rows(hh, 'vote_dropped')
      expect([d.kind, d.path, d.task_session_id, typeof d.reaction_id]).toEqual([via === 'command' ? 'upvote' : 'downvote', via, TSID, 'string'])
      expect([hh.enqueued.length, stations(hh), hh.files.has(claimDir())]).toEqual([0, [], keep])
    })
  test(`gate ${name}: the command says it could not be noted and why; a second cast is ${keep ? 'refused voted' : 'accepted (and dropped again)'}`, async ($, on) => {
    const hh = host(on, o); await start($, interactive ?? true); await tick(); seed(hh)
    expect(await run($, 'ace-up')).toMatch(said)
    const second = await run($, 'ace-up')
    expect(keep ? /Already voted/.test(second) : said.test(second)).toBe(true)
    expect(rows(hh, 'vote_dropped').length).toBe(keep ? 1 : 2)
    expect(rows(hh, 'vote_refused').map((r: any) => r.reason)).toEqual(keep ? ['voted'] : [])
  })
}
test('queue off released the claim: once the queue is on again the same task is voted and queued', async ($, on) => {
  const hh = host(on, base({ env: { ACE_TRACE_QUEUE: '0' } })); await start($); await tick(); seed(hh)
  await run($, 'ace-up')
  delete hh.env.ACE_TRACE_QUEUE
  expect(await run($, 'ace-up')).toMatch(/Vote noted/)
  expect([voteRows(hh), entries(hh).length]).toEqual([['vote_dropped:queue_off', 'vote_cast', 'vote_queued'], 1])
})
test('headless: the key row is not drawn; a typed reaction is dropped headless at cast; nothing at a later session end', async ($, on) => {
  const hh = host(on, base()); await start($, false); await tick(); seed(hh)
  await submit($, 'das ist falsch'); await settle(hh)
  await hh.clock.advance(6 * 3600_000 + 1000)
  await mainTask($, hh); await done($, 'did something else'); await settle(hh)
  await end($, 'prompt_input_exit')
  expect(voteRows(hh)).toEqual(['vote_dropped:headless'])
  expect(hh.enqueued.length).toBe(0)
})
test('sink: the sinked learn trace carries no feedback, nothing is written to the sink for the vote', async ($, on) => {
  const hh = host(on, base({ env: { ACE_TRACE_SINK: 'file:/sink' } })); await start($); await tick(); seed(hh)
  await run($, 'ace-down'); await settle(hh)
  await mainTask($, hh); await done($, 'did something else'); await settle(hh)
  const sinked = [...hh.files.keys()].filter((k: string) => k.startsWith('/sink/ace-trace-')).map((k: string) => JSON.parse(hh.files.get(k)!))
  expect([sinked.length, sinked[0]?.feedback ?? null, hh.enqueued.length]).toEqual([1, null, 0])
})
test('gate weak_rejection withdrawn between the judge and the cast: ONE vote_dropped weak_rejection_off, the weak claim released', async ($, on) => {
  let armed = false, reads = 0
  const hh: any = host(on, base({ model: (r: any) => { armed = true; return model(['reject', 0.65])(r) }, files: cap(WEAK_REJECTION_FILE),
    afterRead: (p: string, files: Map<string, string>) => { if (armed && p === SW(WEAK_REJECTION_FILE) && ++reads === 1) files.delete(p) } }))
  await start($); await tick(); seed(hh)
  await submit($, NEUTRAL); await settle(hh)
  expect(voteRows(hh)).toEqual(['vote_dropped:weak_rejection_off'])
  expect([hh.enqueued.length, hh.files.has(claimDir(TSID, true))]).toEqual([0, false])
})
test('gate unresolved capability withdrawn between the target and the cast: ONE vote_dropped unresolved_off, nothing queued, the claim released', async ($, on) => {
  let reads = 0
  const hh = host(on, base({ files: cap(UNRESOLVED_FILE), afterRead: (p: string, files: Map<string, string>) => { if (p === SW(UNRESOLVED_FILE) && ++reads === 1) files.delete(p) } }))
  await start($); await tick(); seed(hh, { applied_log_ids: [] })
  await submit($, 'das ist falsch'); await settle(hh)
  expect(voteRows(hh)).toEqual(['vote_dropped:unresolved_off'])
  expect(hh.enqueued.length).toBe(0)
  expect([...hh.files.keys()].filter((k: string) => k.startsWith(`${SDIR}/vote-claim-`))).toEqual([])
})
test('gate expired: a model verdict that comes when the target is 6 h old: ONE vote_dropped expired, the claim released', async ($, on) => {
  let hh: any
  hh = host(on, base({ model: async (r: any) => { await hh.clock.advance(60_000); return model(['reject', 0.95])(r) } }))
  await start($); await tick(); seed(hh, { at: hh.now() / 1000 - (6 * 3600 - 30) })
  await submit($, NEUTRAL); await settle(hh); await settle(hh)
  expect(voteRows(hh)).toEqual(['vote_dropped:expired'])
  expect([hh.enqueued.length, hh.files.has(claimDir())]).toEqual([0, false])
})

// ---------- each failure after the claim: ONE vote_dropped with its class, the claim released, a second cast accepted ----------
type Fail = [string, any, string, RegExp]
const FAILS: Fail[] = [
  ['no Python', base({ noPython: true }), 'no_python', /could not be noted \(no Python\)/],
  ['enqueue exits non-zero', base({ queueExit: 1 }), 'enqueue_failed', /could not be noted \(try again\)/],
  ['exit 0 but no entry', base({ queueDrop: true }), 'no_queue_entry', /could not be noted \(try again\)/],
  ['exit 0, no entry, the queue says queue_full', base({ queueDrop: true, queueReason: 'queue_full' }), 'queue_full', /could not be noted \(queue full\)/],
  ['the trace file cannot be written', base({ beforeWrite: (p: string) => { if (p.includes('/tmp/ace-trace-')) throw new Error('EIO') } }), 'trace_write', /could not be noted \(try again\)/],
]
for (const [name, o, reason, said] of FAILS) {
  test(`failure ${name}: ONE vote_dropped ${reason}, no vote_cast, no vote_queued, no replay; the claim released; the command says so`, async ($, on) => {
    const hh = host(on, o); await start($); await tick(); seed(hh)
    expect(await run($, 'ace-up')).toMatch(said)
    expect(voteRows(hh)).toEqual([`vote_dropped:${reason}`])
    expect([hh.files.has(claimDir()), stations(hh), entries(hh)]).toEqual([false, [], []])
    expect(hh.runs.filter((r: any) => r.argv.some((a: string) => a.endsWith('/ace_trace_queue.py')) && r.argv.includes('--session-start') && !r.argv.includes('--sweep')).length).toBe(0)
    expect(await run($, 'ace-up')).toMatch(said)  // accepted again (not "Already voted"), and fails the same way
    expect(rows(hh, 'vote_refused')).toEqual([])
  })
  test(`failure ${name}: the phrase path drops with the same row, silently`, async ($, on) => {
    const hh = host(on, o); await start($); await tick(); seed(hh)
    await submit($, 'das ist falsch'); await settle(hh)
    expect(voteRows(hh)).toEqual([`vote_dropped:${reason}`])
    expect(hh.toasts.filter((t: string) => /could not be noted|Vote noted/.test(t))).toEqual([])
  })
}
test('key: a failure says it could not be noted, never noted', async ($, on) => {
  const hh = host(on, base({ queueExit: 1 })); await start($); await tick(); seed(hh)
  await press($, 'vote-up')
  expect([hh.toasts.some((t: string) => /Vote noted/.test(t)), hh.toasts.some((t: string) => /could not be noted \(try again\)/.test(t))]).toEqual([false, true])
})

// ---------- phrase and model paths are detached ----------
test('phrase: prompt.submit returns with the claim taken and the queue not yet run; the scheduled work queues it', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  await submit($, 'das ist falsch')
  expect([hh.enqueued.length, rows(hh, 'vote_cast').length, hh.files.has(claimDir())]).toEqual([0, 0, true])
  await settle(hh)
  expect([queued(hh).length, voteRows(hh)]).toEqual([1, ['vote_cast', 'vote_queued']])
})
test('model: prompt.submit returns before the judge and the queue ran', async ($, on) => {
  const hh = host(on, base({ model: model(['reject', 0.95]) })); await start($); await tick(); seed(hh)
  await submit($, NEUTRAL)
  expect([hh.enqueued.length, voteRows(hh)]).toEqual([0, []])
  await settle(hh)
  expect(queued(hh).length).toBe(1)
})
// A session end 1 ms after a phrase cast (its scheduled work not yet run): the end starts that work at once and waits for it (bounded), so the
// vote is queued before the end returns: never lost silently while the process lives through the end.
test('a session end 1 ms after a phrase cast: the scheduled cast runs during the end; the entry exists when the end returns; queued once', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  await submit($, 'das ist falsch')
  expect(hh.enqueued.length).toBe(0)
  await end($, 'prompt_input_exit')
  expect([entries(hh).length, voteRows(hh)]).toEqual([1, ['vote_cast', 'vote_queued']])
  await settle(hh); await settle(hh)  // the timer fires later and finds the work done: never twice
  expect([queued(hh).length, rows(hh, 'vote_queued').length]).toEqual([1, 1])
})

// ---------- strong and weak ----------
const WEAK = () => base({ model: model(['reject', 0.65]), files: cap(WEAK_REJECTION_FILE) })
const sources = (hh: any) => queued(hh).map((t: any) => [t.feedback.kind, t.feedback.detect_source])
for (const [name, act, kind] of [['/ace-down', ($: any) => run($, 'ace-down'), 'downvote'], ['/ace-up', ($: any) => run($, 'ace-up'), 'upvote'],
  ['the band key', ($: any) => press($, 'vote-up'), 'upvote'], ['a phrase', ($: any) => submit($, 'das ist falsch'), 'downvote']] as const)
  test(`strong after weak (${name}) on the same task: two entries`, async ($, on) => {
    const hh = host(on, WEAK()); await start($); await tick(); seed(hh)
    await submit($, NEUTRAL); await settle(hh)
    await act($); await settle(hh)
    expect(rows(hh, 'vote_refused')).toEqual([])
    expect(sources(hh)).toEqual([['downvote', 'model_weak'], [kind, name === 'a phrase' ? 'phrase' : 'ui']])
    expect(entries(hh).length).toBe(2)
    expect(await run($, 'ace-down')).toMatch(/Already voted/)  // strong after strong
  })
test('a strong model verdict after a weak one: two entries', async ($, on) => {
  let conf = 0.65
  const hh = host(on, base({ model: (r: any) => model(['reject', conf])(r), files: cap(WEAK_REJECTION_FILE) })); await start($); await tick(); seed(hh)
  await submit($, NEUTRAL); await settle(hh)
  conf = 0.95
  await submit($, 'could you please look at the third file again'); await settle(hh)
  expect(sources(hh)).toEqual([['downvote', 'model_weak'], ['downvote', 'model']])
})
test('weak after weak: refused voted', async ($, on) => {
  const hh = host(on, WEAK()); await start($); await tick(); seed(hh)
  await submit($, NEUTRAL); await settle(hh)
  await submit($, 'could you please look at the third file again'); await settle(hh)
  expect([sources(hh).length, rows(hh, 'vote_refused').map((r: any) => [r.path, r.reason])]).toEqual([1, [['model_weak', 'voted']]])
})
test('weak after strong: refused voted, also after another task was voted since (the claim dir decides, no lock file)', async ($, on) => {
  const hh = host(on, WEAK()); await start($); await tick(); seed(hh)
  await run($, 'ace-down'); await settle(hh)
  seed(hh, { task_session_id: 'task-other' }); await run($, 'ace-up')
  seed(hh)
  await submit($, NEUTRAL); await settle(hh)
  expect([sources(hh), rows(hh, 'vote_refused').map((r: any) => [r.path, r.reason])]).toEqual([[['downvote', 'ui'], ['upvote', 'ui']], [['model_weak', 'voted']]])
})
test('strong after strong: refused voted', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  await run($, 'ace-up'); await run($, 'ace-down'); await settle(hh)
  expect([queued(hh).length, rows(hh, 'vote_refused').map((r: any) => [r.path, r.reason])]).toEqual([1, [['command', 'voted']]])
})
test('the band row is drawn again after a failed cast released its claim', async ($, on) => {
  const hh = host(on, base({ queueExit: 1 })); await start($); await tick(); seed(hh)
  await run($, 'ace-up')  // fails, released
  const ui = await $.ui.mount(BAND); await tick()
  expect(rows(hh, 'vote_row_shown').length).toBe(1)
  await ui.unmount()
})
test('weak in flight, then strong: both leave, no refusal', async ($, on) => {
  let fired = false
  const hh: any = host(on, { ...WEAK(), beforeWrite: async (p: string) => { if (!fired && p.includes('/tmp/ace-trace-')) { fired = true; await run($, 'ace-up') } } }); await start($); await tick(); seed(hh)
  await submit($, NEUTRAL); await settle(hh); await settle(hh)
  expect([sources(hh).sort(), rows(hh, 'vote_refused').length, rows(hh, 'vote_dropped').length]).toEqual([[['downvote', 'model_weak'], ['upvote', 'ui']], 0, 0])
})

// ---------- leftovers of older versions are never read ----------
test('a pending or parked vote file an older version left is not read and not sent; no row', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  const old = JSON.stringify({ applied_log_ids: [11, 12], at: hh.now() / 1000 - 30, task_session_id: TSID, detect_source: 'ui' })
  for (const f of [`${SDIR}/pending-upvote.json`, `${SDIR}/pending-downvote.json.claim-1-x`, `${SDIR}/pending-downvote.json.superseded-1-abc`, `${PDIR}/unsent-vote-upvote.json`]) hh.put(f, old)
  hh.put(`${SDIR}/last-downvoted-task`, TSID)
  await mainTask($, hh); await done($, 'x'); await settle(hh)
  await end($); await start($); await tick(); await end($, 'prompt_input_exit')
  expect([voteRows(hh), hh.enqueued.length]).toEqual([[], 0])
  expect(hh.reads.filter((p: string) => OLD.test(p))).toEqual([])
})
test('a lock file an older version left does not refuse a vote (only the claim dir counts)', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  hh.put(`${SDIR}/last-downvoted-task`, TSID)
  expect(await run($, 'ace-up')).toMatch(/Vote noted/)
})

// ---------- turn ends that are no learn ----------
const bg = ($: any, running = true) => $.classic.Stop({ session_id: SID, background_tasks: running ? [{ type: 'subagent', status: 'running' }] : [] })
test('a deferred turn end after the cast changes nothing for the vote: it already left, the deferred learn carries none', async ($, on) => {
  const hh = host(on, base({ files: cap(VOTE_SCOPE_FILE) })); await start($); await tick(); seed(hh)
  await run($, 'ace-down'); await settle(hh)
  await mainTask($, hh); await bg($); await done($, 'started the agent'); await settle(hh)
  expect(rows(hh, 'learn_deferred').length).toBe(1)
  const text = '<task-notification>agent finished</task-notification>'
  await submit($, text, 'task-notification'); await $.turn.start({ text, turnId: 't2' } as any)
  await $.tool.call({ tool: 'Bash', command: 'echo checked' } as any); await bg($, false)
  await $.turn.complete({ answer: 'all merged', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any); await settle(hh)
  expect(learnFeedback(hh).every((f: any) => f === null)).toBe(true)
  expect([queued(hh).length, rows(hh, 'vote_queued').length]).toEqual([1, 1])
})
test('a vote cast in the background window of a deferred task is queued at once; the deferred learn carries none', async ($, on) => {
  const hh = host(on, base({ files: cap(VOTE_SCOPE_FILE) })); await start($); await tick()
  await mainTask($, hh); const tsid = hh.state()!.task_session_id; await bg($); await done($, 'started the agent, it is fixed')
  await run($, 'ace-down'); await settle(hh)
  expect(rows(hh, 'vote_queued').map((r: any) => r.task_session_id)).toEqual([tsid])
  const text = '<task-notification>agent finished</task-notification>'
  await submit($, text, 'task-notification'); await $.turn.start({ text, turnId: 't2' } as any)
  await $.tool.call({ tool: 'Bash', command: 'echo checked' } as any); await bg($, false)
  await $.turn.complete({ answer: 'all merged', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any); await settle(hh)
  expect([hh.learns().length, learnFeedback(hh), queued(hh).length]).toEqual([1, [null], 1])
})
test('a skipped turn end after the cast changes nothing for the vote', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  await run($, 'ace-up')
  await submit($, 'ok'); await $.turn.start({ text: 'ok', turnId: 't3' } as any)
  await $.turn.complete({ answer: 'fine', durationMs: 5, isAborted: false, turnId: 't3', reason: 'answer' } as any); await settle(hh)
  expect([queued(hh).length, rows(hh, 'vote_queued').length, stations(hh)]).toEqual([1, 1, []])
})

// ---------- the unresolved vote keeps its contract ----------
test('an unresolved vote is queued with unresolved + target_retrieval_id + detect_label, no ids, no retrieval_id', async ($, on) => {
  const hh = host(on, base({ files: cap(UNRESOLVED_FILE) })); await start($); await tick(); seed(hh, { applied_log_ids: [] })
  await submit($, 'das ist falsch'); await settle(hh)
  expect(queued(hh).map((t: any) => t.feedback)).toEqual([{ kind: 'downvote', unresolved: true, target_retrieval_id: RID, detect_label: 'reject', detect_source: 'phrase' }])
  expect(rows(hh, 'vote_queued').map((r: any) => [r.ids, r.when])).toEqual([[0, 'cast']])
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
test('interactive unknown (no isInteractive at session start): the vote is queued, as in an interactive session', async ($, on) => {
  const hh = host(on, base()); await $.session.start({ cwd: CWD, surface: null } as any); await tick(); seed(hh)
  await run($, 'ace-up'); await settle(hh)
  expect([rows(hh, 'reaction_seen').map((r: any) => r.interactive), voteRows(hh)]).toEqual([[null], ['vote_cast', 'vote_queued']])
})

// ---------- the replay and the queue call ----------
const replays = (hh: any) => hh.runs.filter((r: any) => r.argv.some((a: string) => a.endsWith('/ace_trace_queue.py')) && r.argv.includes('--session-start') && !r.argv.includes('--sweep'))
const enqRuns = (hh: any) => hh.runs.filter((r: any) => r.argv.some((a: string) => a.endsWith('/ace_trace_queue.py')) && r.argv.includes('--enqueue'))
test('after a cast the replay is started once, before the vote_queued row', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  await run($, 'ace-up'); await settle(hh)
  expect(replays(hh).length).toBe(1)
  const iRep = hh.runs.indexOf(replays(hh)[0]), iRow = hh.runs.findIndex((r: any) => String(r.stdin ?? '').includes('"vote_queued"'))
  expect(iRep >= 0 && iRow > iRep).toBe(true)
})
for (const [name, o, interactive] of [['headless', base(), false], ['sink', base({ env: { ACE_TRACE_SINK: 'file:/sink' } }), true]] as const)
  test(`no replay in a ${name} session`, async ($, on) => {
    const hh = host(on, o); await start($, interactive); await tick(); seed(hh)
    await run($, 'ace-up'); await settle(hh)
    expect(replays(hh).length).toBe(0)
  })
test('the hand-over passes --due-now (FILE and JOB after it); the replay and the enqueue get CLAUDE_PLUGIN_DATA = the mod root', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  await run($, 'ace-up'); await settle(hh)
  const e = enqRuns(hh)
  expect(e.map((r: any) => r.argv.slice(r.argv.indexOf('--enqueue'), r.argv.indexOf('--enqueue') + 2))).toEqual([['--enqueue', '--due-now']])
  expect(JSON.parse(e[0].argv[e[0].argv.length - 1]).id).toMatch(/^[0-9a-f-]{36}$/)
  expect([e[0].env?.CLAUDE_PLUGIN_DATA, replays(hh)[0]?.env?.CLAUDE_PLUGIN_DATA]).toEqual([ROOT, ROOT])
})
test('every vote its own queue id (= Idempotency-Key)', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  await run($, 'ace-up'); seed(hh, { task_session_id: 'task-2' }); await run($, 'ace-up')
  const ids = jobs(hh).map((j: any) => j.id)
  expect([ids.length, new Set(ids).size]).toEqual([2, 2])
})
test('a learn that parks its trace (login held) enqueues without --due-now (its backoff stays)', async ($, on) => {
  const hh = host(on, base({ files: { [`${HOME}/.config/ace/config.json`]: '{}' } })); await start($); await tick()
  await mainTask($, hh)
  hh.put(`${ROOT}/auth-rejected`, sha256Hex('{}'))
  await done($, 'done'); await settle(hh)
  expect(rows(hh, 'learn_parked').length).toBe(1)
  const e = enqRuns(hh)
  expect(e.length > 0 && e.every((r: any) => !r.argv.includes('--due-now'))).toBe(true)
})

// ---------- `later`: scheduling that throws runs the work in line ----------
// the kit answers every clock.after (a refusing hook never reaches the caller), so `later` itself is driven with a $ whose scheduling throws / rejects
test('later: scheduling that throws runs the work in line (awaited); a timer refused afterwards still runs it once', async () => {
  const ran: string[] = []
  await later({ clock: { after() { throw new Error('refused') } } }, async () => { ran.push('sync') })
  expect(ran).toEqual(['sync'])
  let fire: any
  await later({ clock: { after(_ms: number, f: any) { fire = f; return Promise.reject(new Error('refused later')) } } }, async () => { ran.push('async') })
  await tick(); fire?.()  // a timer that fires anyway after the rejection: never twice
  await flushSends()
  expect(ran).toEqual(['sync', 'async'])
})
test('a phrase vote racing the session end: exactly one entry', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  await submit($, 'das ist falsch')
  await Promise.all([end($), settle(hh)])
  await settle(hh)
  expect([queued(hh).length, rows(hh, 'vote_queued').length, rows(hh, 'vote_dropped').length]).toEqual([1, 1, 0])
})

// ---------- the body (moved here from vote_flush.test.ts with the session-end flush) ----------
test('the queued trace is text-free: task EXACTLY "User request: " (ace_trace_queue.is_feedback_only), no answer, no prompt', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh, { answer_tail: 'SECRET answer' })
  await run($, 'ace-up')
  const body = hh.enqueued.find((q: any) => JSON.parse(q.body).feedback).body as string
  expect(body).not.toContain('SECRET')
  expect([JSON.parse(body).task, JSON.parse(body).trajectory]).toEqual(['User request: ', []])
})
test('the queued trace carries the session\'s REAL interactive flag and human_prompt_count (the server headless gate also runs on the feedback-only path)', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  hh.put(`${SDIR}/prompt-origin.json`, JSON.stringify({ origin: 'composer', humanPrompts: 3 }))
  await run($, 'ace-up')
  const t = queued(hh)[0]
  expect([t.interactive, t.human_prompt_count]).toEqual([true, 3])
})
test('evidenced vote_scope: the marker only while the server advertises the capability (lib/trace.ts idsFeedback)', async ($, on) => {
  const hh = host(on, base({ files: cap(VOTE_SCOPE_FILE) })); await start($); await tick(); seed(hh)
  await run($, 'ace-up')
  expect(queued(hh)[0].feedback.vote_scope).toBe('evidenced')
})
test('evidenced vote without the capability: no vote_scope on the wire', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  await run($, 'ace-up')
  expect('vote_scope' in queued(hh)[0].feedback).toBe(false)
})
test('an enqueue that timed out after the entry was written counts: noted, queued, no drop', async ($, on) => {
  const hh = host(on, base({ queueExit: 1, queueEntryAfterFail: true })); await start($); await tick(); seed(hh)
  expect(await run($, 'ace-up')).toMatch(/Vote noted/)
  expect(voteRows(hh)).toEqual(['vote_cast', 'vote_queued'])
})
test('an exception after the claim (the trace build throws): ONE vote_dropped exception, the claim released', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  Object.defineProperty(hh.env, 'CLAUDE_EFFORT', { get() { throw new Error('boom') }, configurable: true })
  expect(await run($, 'ace-up')).toMatch(/could not be noted \(try again\)/)
  expect([voteRows(hh), hh.files.has(claimDir())]).toEqual([['vote_dropped:exception'], false])
})
