// 8.4.3: unresolved votes, gated by the server capability `feedback_unresolved` (exactly true in the /patterns/search answer; stored per
// org/project, 7 days; a real answer without it = off). A vote the client's judge detects (Haiku >= 0.8) that cannot be tied to the
// evidenced ids of a fresh previous task (empty_ids, prev_stale) goes out as
//   trace.feedback = { kind, unresolved: true, target_retrieval_id?, detect_label: 'reject' (downvotes only), detect_source, model_conf? }
// with NO applied_log_ids and NO retrieval_id in the feedback. switch_off stays off. Off: byte-identical to 8.4.2 (golden).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, HOME, PRJ, ROOT, SDIR, SID, done, host, mainTask, queuedVote, st8a, submit, voteTrace } from './helpers.ts'
import { GOLDEN, NEUTRAL, SCENARIOS, T0S, ans, snapshot } from './vote_scenarios.ts'
import { flushRejections } from '../handlers/prompt.ts'
import { UNRESOLVED_FILE as UJ, serverUnresolved, storedUnresolved, sha256Hex, switchFileFor } from '../lib/cohort.ts'
import { PROOT } from './helpers.ts'
import { buildTrace } from '../lib/trace.ts'

const RID = JSON.parse(S8).retrieval_id as string
const CAP_FILE = `${ROOT}/${switchFileFor(UJ, 'org_t', PRJ)}`
// every search answer carries the capability (a real answer without it switches it off)
const resp = (extra: Record<string, unknown> = {}) => () => { const o = JSON.parse(S8); Object.assign(o, { feedback_unresolved: true }, extra); return { stdout: JSON.stringify(o) } }
const base = (o: any = {}) => ({ defaultArm: true, noDedupe: true, mockClock: true, search: o.search ?? resp(o.resp), env: { ACE_FEEDBACK_DOWNVOTE: '1', ...(o.env ?? {}) },
  files: { ...(o.files ?? {}) }, model: o.model ?? ans('reject', 0.93) })  // the judge: a reject at 0.93 unless a test says otherwise
const settle = async (h: any) => { await h.clock.advance(1); await flushRejections(); for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 1)) }
const checks = (h: any, text: string) => h.rows().filter((x: any) => x.event === 'rejection_check' && x.chars === [...text].length)
const CAP_ON = { [CAP_FILE]: JSON.stringify({ on: true, at: T0S, org: 'org_t', project: PRJ }) }
const LMA = `${SDIR}/last-main-applied.json`, PD = `${SDIR}/pending-downvote.json`, PU = `${SDIR}/pending-upvote.json`
// a previous task WITHOUT evidenced ids ('done' names no pattern), the reply, the next main task: its trace, whose feedback is the reply's vote
// (queued at once on its own trace: the learn trace itself carries none)
async function flow($: any, h: any, reply: string, prev = 'done') {
  await mainTask($, h); await done($, prev); await settle(h)
  await submit($, reply); await settle(h)
  const pending = { down: queuedVote(h, 'downvote'), up: queuedVote(h, 'upvote') }, vote = voteTrace(h)
  await mainTask($, h); await done($, 'did something else'); await settle(h)
  const learn = h.trace(h.learns()[h.learns().length - 1]!)
  expect(learn.feedback).toBeUndefined()
  return { pending, trace: { ...learn, feedback: vote.feedback } }
}
const DOWN = (extra: any = {}) => ({ kind: 'downvote', unresolved: true, target_retrieval_id: RID, detect_label: 'reject', detect_source: 'model', model_conf: 0.93, ...extra })

// ---------- the capability ----------
test('serverUnresolved: only exactly true; absent -> undefined; storedUnresolved: {on: true, at} < 7 days (the bind check is the shared reader\'s)', () => {
  expect(serverUnresolved({ feedback_unresolved: true })).toBe(true)
  for (const v of [false, 'true', 1, null, {}, [true]]) expect(serverUnresolved({ feedback_unresolved: v })).toBe(false)
  expect([serverUnresolved({}), serverUnresolved(null)]).toEqual([undefined, undefined])
  const f = (o: any) => JSON.stringify({ on: true, at: T0S, org: 'o', project: 'p', ...o }), now = T0S * 1000
  expect(storedUnresolved(f({}), now)).toBe(true)
  for (const t of [f({ on: 'true' }), f({ on: false }), f({ at: T0S - 8 * 86400 }), f({ at: T0S + 3600 }), 'junk', undefined])
    expect(storedUnresolved(t, now)).toBe(false)
})
const ENGINE = { [`${PROOT}/engine/search.js`]: '' }
test('capture (engine answer): stores {on, at, org, project} in this project\'s file; an engine answer without the key stores off', async ($, on) => {
  let v: unknown = true
  const h = host(on, { ...base({ files: ENGINE }), engine: () => { const o = JSON.parse(S8); if (v !== undefined) o.feedback_unresolved = v; return { stdout: JSON.stringify(o) } } })
  await submit($)
  expect(JSON.parse(h.files.get(CAP_FILE)!)).toEqual({ on: true, at: Math.floor(h.now() / 1000), org: 'org_t', project: PRJ })
  v = undefined; await submit($, 'second prompt please')
  expect(JSON.parse(h.files.get(CAP_FILE)!).on).toBe(false)
  v = 'true'; await submit($, 'third prompt please')
  expect(JSON.parse(h.files.get(CAP_FILE)!).on).toBe(false)
})

test('ace-cli fallback answer WITHOUT the key keeps the stored capability; WITH it, the value counts (exactly true)', async ($, on) => {
  let v: unknown
  const h = host(on, base({ files: CAP_ON, search: () => { const o = JSON.parse(S8); if (v !== undefined) o.feedback_unresolved = v; return { stdout: JSON.stringify(o) } } }))
  await submit($)
  expect(JSON.parse(h.files.get(CAP_FILE)!).on).toBe(true)
  v = 'true'; await submit($, 'second prompt please')
  expect(JSON.parse(h.files.get(CAP_FILE)!).on).toBe(false)
})
test('another project\'s file is never written by this project\'s answers; a legacy global file is ignored', async ($, on) => {
  const other = `${ROOT}/${switchFileFor(UJ, 'org_t', 'prj_other')}`, legacy = `${ROOT}/feedback-unresolved.json`
  const otherText = JSON.stringify({ on: true, at: T0S, org: 'org_t', project: 'prj_other' })
  const h = host(on, { ...base({ files: { ...ENGINE, [other]: otherText, [legacy]: JSON.stringify({ on: true, at: T0S, org: 'org_t', project: PRJ }) } }), engine: () => ({ stdout: S8 }) })
  await mainTask($, h); await done($, 'done'); await settle(h)
  expect([h.files.get(other), JSON.parse(h.files.get(CAP_FILE)!).on]).toEqual([otherText, false])
  await submit($, NEUTRAL); await settle(h)
  expect(checks(h, NEUTRAL).shift().failed).toBe('empty_ids')   // the legacy file did not switch it on
})

// ---------- empty_ids ----------
test('empty_ids + Haiku reject >= 0.8 -> unresolved downvote {kind, unresolved, target_retrieval_id, detect_label, detect_source, model_conf}; no ids, no retrieval_id in feedback', async ($, on) => {
  const h = host(on, base())
  const { pending, trace } = await flow($, h, NEUTRAL)
  expect(pending.down).toEqual(expect.objectContaining({ unresolved: true, target_retrieval_id: RID, detect_source: 'model' }))
  expect(trace.feedback).toEqual(DOWN())
  expect(Object.keys(trace.feedback)).toEqual(['kind', 'unresolved', 'target_retrieval_id', 'detect_label', 'detect_source', 'model_conf'])
  expect(Array.isArray(trace.applied_log_ids)).toBe(true)                // the trace's own applied_log_ids are untouched
  const r = checks(h, NEUTRAL).shift()
  expect([r.failed, r.unresolved, r.prev_ids]).toEqual([null, true, 0])
})
test('empty_ids + Haiku below 0.8 -> nothing', async ($, on) => {
  const h = host(on, base({ model: ans('reject', 0.79) }))
  expect((await flow($, h, NEUTRAL)).trace.feedback).toBe(undefined)
})
test('headless: the judge is never asked, judge_off, no vote and nothing dropped (headless sends no vote)', async ($, on) => {
  const h = host(on, base({ model: ans('reject', 1) }))
  await $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
  const { trace, pending } = await flow($, h, NEUTRAL)
  expect([dropped(h).map((r: any) => r.reason), pending.down, trace.feedback, h.modelCalls.length, checks(h, NEUTRAL).shift().failed]).toEqual([[], undefined, undefined, 0, 'judge_off'])
})

// ---------- prev_stale ----------
// the six-hour rule (fix/count-float V4): a record older than six hours takes no vote by words, retrieval id or not (8.4.3 aimed an unresolved vote at
// the OLD search; that is gone). The key and the commands were never affected (vote_target_count.test.ts pins them).
test('prev_stale (record >= 6 h old, with a retrieval id) -> no vote by words, failed prev_stale, no unresolved', async ($, on) => {
  const old = JSON.stringify({ task_session_id: 'old-task', applied_log_ids: [1003], at: T0S - 7 * 3600, answer_tail: 'x', retrieval_id: RID })
  const h = host(on, base({ files: { ...CAP_ON, [LMA]: old } }))
  await submit($, NEUTRAL); await settle(h)
  const r = checks(h, NEUTRAL).shift()
  expect([r.failed, 'unresolved' in r, r.prev_ids]).toEqual(['prev_stale', false, 0])
  await mainTask($, h); await done($, 'x'); await settle(h)
  expect(voteTrace(h).feedback).toBeUndefined()
})
test('prev_stale (no record at all) -> no target, no vote (8.4.5)', async ($, on) => {
  const h = host(on, base({ files: CAP_ON }))   // the capability from an earlier answer (this prompt is checked before its own search)
  await submit($, NEUTRAL); await settle(h)
  await mainTask($, h); await done($, 'x'); await settle(h)
  expect(voteTrace(h).feedback).toBeUndefined()
})
test('a record whose retrieval_id is not a UUID -> no target, no vote (8.4.5)', async ($, on) => {
  const h = host(on, base({ resp: { retrieval_id: 'not-a-uuid' } }))
  expect((await flow($, h, NEUTRAL)).trace.feedback).toBeUndefined()
})

// review 1 (save Haiku): with the capability, the model only runs when there is a previous record
test('no record + capability: no model call; failed no_prev_record; nothing queued', async ($, on) => {
  const h = host(on, base({ files: CAP_ON, model: ans('reject', 1) }))
  await submit($, NEUTRAL); await settle(h)
  expect([h.modelCalls.length, checks(h, NEUTRAL).shift().failed, checks(h, NEUTRAL).shift().unresolved, h.files.has(PD)]).toEqual([0, 'no_prev_record', true, false])
})
test('a STALE record (>= 6 h) gets no model call and no vote (the six-hour rule for words)', async ($, on) => {
  const old = JSON.stringify({ task_session_id: 'old-task', applied_log_ids: [1003], at: T0S - 7 * 3600, answer_tail: 'x', retrieval_id: RID })
  const h = host(on, base({ files: { ...CAP_ON, [LMA]: old }, model: ans('reject', 0.95) }))
  await submit($, NEUTRAL); await settle(h)
  expect([h.modelCalls.filter((c: any) => String(c.prompt).includes(NEUTRAL)).length, checks(h, NEUTRAL).shift().failed]).toEqual([0, 'prev_stale'])
  await mainTask($, h); await done($, 'x'); await settle(h)
  expect(voteTrace(h).feedback).toBeUndefined()
})

// review S1: a record WITHOUT a valid retrieval_id counts like no record for the model path (model votes always carry a target)
for (const [name, rec, failed] of [
  ['a task-less answer record (retrieval_id null)', { task_session_id: null, applied_log_ids: [], at: T0S, answer_tail: 'x', retrieval_id: null }, 'no_target_record'],
  ['a Python / 8.4.2 record without ids (no retrieval_id)', { task_session_id: null, applied_log_ids: [], at: T0S }, 'no_target_record'],
  ['a record with a non-UUID retrieval_id', { task_session_id: 't', applied_log_ids: [], at: T0S, retrieval_id: 'nope' }, 'no_target_record'],
] as [string, any, string][])
  test('model path skipped for ' + name + ' (no model call, failed ' + failed + ', no vote)', async ($, on) => {
    const h = host(on, base({ files: { ...CAP_ON, [LMA]: JSON.stringify(rec) }, model: ans('reject', 1) }))
    await submit($, NEUTRAL); await settle(h)
    const r = checks(h, NEUTRAL).shift()
    expect([h.modelCalls.length, r.failed, h.files.has(PD)]).toEqual([0, failed, false])
  })
test('a fresh record WITH evidenced ids but no UUID (Python format) stays a RESOLVED vote (8.4.2 path, capability irrelevant)', async ($, on) => {
  const h = host(on, base({ files: { ...CAP_ON, [LMA]: JSON.stringify({ task_session_id: null, applied_log_ids: [1003], at: T0S }) } }))
  await submit($, NEUTRAL); await settle(h)
  await mainTask($, h); await done($, 'x'); await settle(h)
  expect(voteTrace(h).feedback).toEqual({ kind: 'downvote', applied_log_ids: [1003], detect_source: 'model', model_conf: 0.93 })
})
// review S2: no vote by words without a target: a task-less record is never judged (8.4.5)
test('a task-less record: no target, no judge call, no vote, no lock (8.4.5)', async ($, on) => {
  const rec = (at: number) => JSON.stringify({ task_session_id: null, applied_log_ids: [], at, answer_tail: 'x', retrieval_id: null })
  const h = host(on, base({ files: { ...CAP_ON, [LMA]: rec(T0S) } }))
  await submit($, NEUTRAL); await settle(h)
  await submit($, 'and the third file please'); await settle(h)
  expect([checks(h, NEUTRAL).shift().failed, checks(h, 'and the third file please').shift().failed, h.files.has(PD), h.modelCalls.length]).toEqual(['no_target_record', 'no_target_record', false, 0])
})

// review (round 6): no_prev_record / no_target_record only when the model would otherwise have run; else judge_off
for (const [name, env, headless] of [['headless', {}, true], ['ACE_REJECTION_MODEL=0', { ACE_REJECTION_MODEL: '0' }, false]] as [string, any, boolean][])
  test('no record + capability, ' + name + ': failed judge_off (the model would not have run anyway)', async ($, on) => {
    const h = host(on, base({ files: CAP_ON, env }))
    if (headless) await $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
    await submit($, NEUTRAL); await settle(h)
    expect(checks(h, NEUTRAL).shift().failed).toBe('judge_off')
  })

// prod finding: an untargeted unresolved vote books nothing on the server; the log shows whether a target went with it and why not
const dropped = (h: any) => h.rows().filter((x: any) => x.event === 'vote_dropped')
const ROW_KEYS = (r: any) => ({ target: r.target, no_target_reason: r.no_target_reason })
const detected = (h: any) => h.rows().filter((x: any) => x.event === 'rejection_detected').pop()
test('target log: a judged downvote WITH a target -> target true, no reason (rejection_check and rejection_detected)', async ($, on) => {
  const h = host(on, base())
  await flow($, h, NEUTRAL)
  expect([ROW_KEYS(checks(h, NEUTRAL).shift()), ROW_KEYS(detected(h))]).toEqual([{ target: true, no_target_reason: undefined }, { target: true, no_target_reason: undefined }])
  expect('no_target_reason' in checks(h, NEUTRAL).shift()).toBe(false)
})
test('target log: Haiku downvote with a target -> rejection_detected target true', async ($, on) => {
  const old = JSON.stringify({ task_session_id: 'old-task', applied_log_ids: [], at: T0S, answer_tail: 'x', retrieval_id: RID })  // fresh, no ids: the unresolved target (a stale one takes no vote by words)
  const h = host(on, base({ files: { ...CAP_ON, [LMA]: old }, model: ans('reject', 0.95) }))
  await submit($, NEUTRAL); await settle(h)
  expect([ROW_KEYS(checks(h, NEUTRAL).pop()), ROW_KEYS(detected(h)), detected(h).detect_source]).toEqual([{ target: true, no_target_reason: undefined }, { target: true, no_target_reason: undefined }, 'model'])
})
test('target log: no record -> target false, no_target_reason no_prev_record (rejection_check; no judge, so no rejection_detected)', async ($, on) => {
  const h = host(on, base({ files: CAP_ON }))
  await submit($, NEUTRAL); await settle(h)
  expect([ROW_KEYS(checks(h, NEUTRAL).shift()), detected(h)]).toEqual([{ target: false, no_target_reason: 'no_prev_record' }, undefined])
})
test('target log: a task-less record (retrieval_id null) -> target false, no_prev_retrieval (rejection_check; no judge)', async ($, on) => {
  const h = host(on, base({ files: { ...CAP_ON, [LMA]: JSON.stringify({ task_session_id: null, applied_log_ids: [], at: T0S, answer_tail: 'x', retrieval_id: null }) } }))
  await submit($, NEUTRAL); await settle(h)
  expect([ROW_KEYS(checks(h, NEUTRAL).shift()), detected(h)]).toEqual([{ target: false, no_target_reason: 'no_prev_retrieval' }, undefined])
})
test('target log: a non-UUID retrieval_id -> no_prev_retrieval', async ($, on) => {
  const h = host(on, base({ files: { ...CAP_ON, [LMA]: JSON.stringify({ task_session_id: 't', applied_log_ids: [], at: T0S, retrieval_id: 'nope' }) } }))
  await submit($, NEUTRAL); await settle(h)
  expect(ROW_KEYS(checks(h, NEUTRAL).shift())).toEqual({ target: false, no_target_reason: 'no_prev_retrieval' })
})
test('target log: capability off -> no target fields on any row (8.4.2)', async ($, on) => {
  const h = host(on, base({ search: () => ({ stdout: S8 }) }))
  await flow($, h, NEUTRAL, 'applied ' + st8a().a)
  const rows = h.rows().filter((x: any) => /rejection|upvote/.test(x.event))
  expect(rows.some((r: any) => 'target' in r || 'no_target_reason' in r)).toBe(false)
})

// ---------- stays off ----------
test('too long for the judge -> no unresolved vote (nothing was classified)', async ($, on) => {
  const h = host(on, base())
  const reply = 'x.\n' + 'x '.repeat(199) + NEUTRAL  // two lines, over the judge input
  const { trace } = await flow($, h, reply)
  expect([trace.feedback, checks(h, reply).shift().failed]).toEqual([undefined, 'too_long_for_judge'])
})
test('switch_off (downvote off) -> no unresolved downvote', async ($, on) => {
  const h = host(on, base({ env: { ACE_FEEDBACK_DOWNVOTE: '0' } }))
  const { trace } = await flow($, h, NEUTRAL)
  expect([trace.feedback, checks(h, NEUTRAL).shift().failed]).toEqual([undefined, 'switch_off'])
})
test('one vote per task: a second rejection of the same task -> task_downvoted', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h); await done($, 'done'); await settle(h)
  await submit($, NEUTRAL); await settle(h)
  await submit($, 'and the third file please'); await settle(h)
  expect(checks(h, 'and the third file please').shift()).toEqual(expect.objectContaining({ failed: 'task_downvoted', unresolved: true }))
})
test('capability off (never advertised) -> 8.4.2: empty_ids drops the vote', async ($, on) => {
  const h = host(on, base({ search: () => ({ stdout: S8 }) }))
  const { pending, trace } = await flow($, h, NEUTRAL)
  expect([pending.down, trace.feedback, checks(h, NEUTRAL).shift().failed]).toEqual([undefined, undefined, 'empty_ids'])
  expect('unresolved' in checks(h, NEUTRAL).shift()).toBe(false)
})

// ---------- followup_judging ----------
test('followup_judging live -> no client vote at all, also no unresolved one', async ($, on) => {
  const h = host(on, base({ resp: { followup_judging: true } }))
  const { pending, trace } = await flow($, h, NEUTRAL)
  expect([pending.down, trace.feedback]).toEqual([undefined, undefined])
})
test('followup_judging shadow -> the unresolved vote AND the followup', async ($, on) => {
  let n = 0   // own retrieval ids per search: the follow-up of a task never rides on that task's own trace
  const h = host(on, base({ search: () => { const o = JSON.parse(S8); Object.assign(o, { feedback_unresolved: true, followup_judging: 'shadow', retrieval_id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}` }); return { stdout: JSON.stringify(o) } } }))
  const { trace } = await flow($, h, NEUTRAL)
  expect(trace.feedback).toEqual(DOWN({ target_retrieval_id: trace.followup?.target_retrieval_id }))
  expect([trace.followup?.text, trace.followup?.target_retrieval_id]).toEqual([NEUTRAL, '00000000-0000-4000-8000-000000000001'])
})

test('held login (8.4.1): a parked learn carries no vote; the unresolved vote is its own queue entry (the queue holds it while the login is held)', async ($, on) => {
  const CFG = `${HOME}/.config/ace/config.json`
  const h = host(on, base({ files: { [CFG]: '{}' } }))
  await mainTask($, h); await done($, 'done'); await settle(h)
  h.put(`${ROOT}/auth-rejected`, sha256Hex('{}'))
  await submit($, NEUTRAL); await settle(h)
  await mainTask($, h); await done($, 'x'); await settle(h)
  const bodies = h.enqueued.map((q: any) => JSON.parse(q.body))
  expect(bodies.filter((b: any) => b.trajectory?.length).every((b: any) => !('feedback' in b))).toBe(true)
  expect(bodies.filter((b: any) => b.feedback).map((b: any) => b.feedback)).toEqual([DOWN()])
})
test('ACE_TRACE_SINK: a sink session sends no vote: no sinked trace carries feedback, nothing queued', async ($, on) => {
  const h = host(on, base({ env: { ACE_TRACE_SINK: 'file:/home/u/sink' } }))
  await mainTask($, h); await done($, 'done'); await settle(h)
  await submit($, NEUTRAL); await settle(h)
  await mainTask($, h); await done($, 'x'); await settle(h)
  const fb = [...h.files.keys()].filter(k => k.startsWith('/home/u/sink/')).map(k => JSON.parse(h.files.get(k)!).feedback).filter(Boolean)
  expect([fb, h.enqueued.length]).toEqual([[], 0])
})
test('buildTrace: unresolved feedback shape; resolved feedback byte-identical (no unresolved keys)', () => {
  const b = (o: any) => buildTrace({ userPrompt: 'p', tools: [], answer: '', playbookUsed: [], agentType: 'main', appliedLogIds: [5], nowIso: 'x', effort: 'normal', ...o }).trace
  expect(b({ downvote: [], downvoteDetect: { unresolved: true, target_retrieval_id: RID, detect_source: 'model', model_conf: 0.912 } }).feedback)
    .toEqual({ kind: 'downvote', unresolved: true, target_retrieval_id: RID, detect_label: 'reject', detect_source: 'model', model_conf: 0.91 })
  expect(b({ downvote: [], downvoteDetect: { unresolved: true, target_retrieval_id: 'x' } }).feedback).toBeUndefined()
  expect(b({ downvote: [3], downvoteDetect: { unresolved: true, target_retrieval_id: RID, detect_source: 'model', model_conf: 0.9 } }).feedback).toEqual({ kind: 'downvote', applied_log_ids: [3], detect_source: 'model', model_conf: 0.9 })
  expect(b({ upvote: [], upvoteDetect: { unresolved: true, target_retrieval_id: RID, detect_source: 'model', model_conf: 0.9 } }).feedback).toEqual({ kind: 'upvote', unresolved: true, target_retrieval_id: RID, detect_source: 'model', model_conf: 0.9 })
  expect(b({ downvote: [], downvoteDetect: { detect_source: 'model' } }).feedback).toBe(undefined)
  expect(b({ downvote: [], downvoteDetect: { unresolved: true } }).applied_log_ids).toEqual([5])
})

// ---------- the golden scenarios with the capability ON: resolved votes unchanged ----------
// (the first prompt of each scenario has no record: with the capability it is a prev_stale check and may ask the model, so only the
// sent traces, feedback and the vote files are compared, for the scenarios whose prompts carry no rejection the model could find)
const strip = (snap: any) => ({ afterReply: snap.afterReply, end: snap.end, feedback: snap.feedback, enqueued: snap.enqueued, traces: snap.full.traces, sink: snap.full.sink })
for (const name of ['model_err', 'model_off'])
  test('golden with feedback_unresolved true: ' + name + ' -> sent traces and vote files identical to 8.4.2', async ($, on) => {
    const { snap } = await snapshot($, on, SCENARIOS[name]!, {}, {}, (o: any) => { o.feedback_unresolved = true })
    expect(strip(snap)).toEqual(strip((GOLDEN as any)[name]))
  })

