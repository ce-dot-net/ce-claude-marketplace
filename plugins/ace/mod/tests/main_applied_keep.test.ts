// A task-less human main answer ("warum?") must not overwrite the record of the last real main task: the next approval / rejection
// still carries that task's ids, shown set and retrieval id. A real new main task still replaces the record.
// Round 2: the kept record follows the latest answer's tail, flags kept_past_taskless, and then only a PHRASE can downvote (no model call).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { APPROVAL_SYSTEM, REJECTION_SYSTEM } from '../lib/rejection.ts'
import { num, pyLoads } from '../lib/pyjson.ts'
import { VOTE_SCOPE_FILE, switchFileFor } from '../lib/cohort.ts'
import { PRJ, ROOT, SDIR, done, host, mainTask, st8a, submit, voteTrace } from './helpers.ts'
import { flushRejections } from '../handlers/prompt.ts'

const REC = `${SDIR}/last-main-applied.json`
const base = (o: any = {}) => ({ defaultArm: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1' }, ...o })
const settle = async (h: any) => { await h.clock.advance(1); await flushRejections() }
const rec = (h: any) => pyLoads(h.files.get(REC)!)  // like the product's readJson: a fractional number is a PyFloat
const checks = (h: any, chars: number) => h.rows().filter((x: any) => x.event === 'rejection_check' && x.chars === chars).pop()
const NEUTRAL = 'could you look at the second file again please'
const ans = (reject: boolean, confidence: number) => ({ isAnswered: true, text: JSON.stringify({ label: reject ? 'reject' : 'neutral', confidence }) })
const rejCalls = (h: any) => h.modelCalls.filter((c: any) => c.system === REJECTION_SYSTEM)
async function taskless($: any, text = 'warum?', answer = 'weil darum') {
  await submit($, text)
  await $.turn.start({ text, turnId: 't9' } as any)
  await $.turn.complete({ answer, durationMs: 5, isAborted: false, turnId: 't9', reason: 'answer' } as any)
}
async function afterTask($: any, h: any) {
  const { a } = st8a()
  await mainTask($, h)
  await done($, 'applied ' + a)
  return rec(h)
}
// the next main trace, whose feedback is the reply's vote (sent at once on its own trace: the learn trace carries none)
const nextTrace = async ($: any, h: any) => { await settle(h); const v = voteTrace(h); await mainTask($, h); await done($, 'did something else')
  const t = h.trace(h.learns()[1]!); if (t.feedback !== undefined) throw new Error('a learn trace carried a vote'); return { ...t, feedback: v.feedback } }

test('task -> task-less human answer -> approval: the vote carries the main task ids; the record keeps ids/task/at, follows the tail, is flagged', async ($, on) => {
  const { log } = st8a()
  const h = host(on, base())
  const before = await afterTask($, h)
  expect(before.applied_log_ids).toEqual([log])
  await taskless($)
  const kept = rec(h)
  expect(kept).toEqual({ ...before, answer_tail: 'weil darum', kept_past_taskless: true, state: 'kept' })  // state: the record state (io/reaction.ts)
  await submit($, 'Perfekt, danke!')
  expect((await nextTrace($, h)).feedback).toEqual({ kind: 'upvote', applied_log_ids: [log], detect_source: 'phrase' })
})

test('a real new main task still replaces the record (no kept flag)', async ($, on) => {
  const h = host(on, base())
  const before = await afterTask($, h)
  await taskless($)
  await mainTask($, h)
  await done($, 'second task answer')
  const after = rec(h)
  expect(after.task_session_id).not.toBe(before.task_session_id)
  expect(after.answer_tail).toContain('second task answer')
  expect('kept_past_taskless' in after).toBe(false)
})

test('rejection_check row values with evidenced ids: evidenced_count 1, shown_count 0 (no shown set stored), vote_scope null (not consulted)', async ($, on) => {
  const h = host(on, base())
  const r0 = await afterTask($, h)
  await submit($, 'das ist falsch')
  const r = checks(h, 'das ist falsch'.length)
  expect([r0.applied_log_ids.length, r0.shown_ids]).toEqual([1, undefined])
  expect([r.evidenced_count, r.shown_count, r.vote_scope]).toEqual([1, 0, null])
})

test('rejection_check row: no evidenced ids -> shown_count counts the shown ids, vote_scope is the advertised capability', async ($, on) => {
  const files = { [`${ROOT}/${switchFileFor(VOTE_SCOPE_FILE, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }) }
  const h = host(on, base({ files, search: () => ({ stdout: JSON.stringify({ ...JSON.parse(S8), supports: ['vote_scope'] }) }) }))
  await mainTask($, h)
  await done($, 'no pattern named here')
  const r0 = rec(h)
  await submit($, 'das ist falsch')
  const r = checks(h, 'das ist falsch'.length)
  expect([r0.applied_log_ids, r0.shown_ids.length > 0]).toEqual([[], true])
  expect([r.evidenced_count, r.shown_count, r.vote_scope]).toEqual([0, r0.shown_ids.length, true])
})

test('older than 6 h: the task-less answer replaces the record as before', async ($, on) => {
  const h = host(on, base())
  await afterTask($, h)
  await h.clock.advance(6 * 3600 * 1000 + 1000)
  await taskless($)
  expect(rec(h)).toMatchObject({ task_session_id: null, applied_log_ids: [], answer_tail: 'weil darum', retrieval_id: null })
  expect('kept_past_taskless' in rec(h)).toBe(false)
})

test('repeated task-less answers: the record stays the task\'s, at unchanged, answer_tail follows the latest', async ($, on) => {
  const h = host(on, base())
  const before = await afterTask($, h)
  await taskless($, 'warum?', 'erste antwort')
  await h.clock.advance(1000)
  await taskless($, 'und wieso?', 'zweite antwort')
  expect(rec(h)).toEqual({ ...before, answer_tail: 'zweite antwort', kept_past_taskless: true, state: 'kept' })
})

test('kept record: a model-path rejection is skipped (no model call, failed kept_phrase_only), no vote', async ($, on) => {
  const h = host(on, base({ model: (r: any) => ans(String(r.prompt).includes('<user_message>\n' + NEUTRAL + '\n'), 0.95) }))  // rejects only the NEUTRAL reply
  await afterTask($, h)
  await taskless($)
  await submit($, NEUTRAL)
  await settle(h)
  expect(rejCalls(h).filter((c: any) => String(c.prompt).includes(NEUTRAL)).length).toBe(0)
  expect(checks(h, NEUTRAL.length).failed).toBe('kept_phrase_only')
  expect((await nextTrace($, h)).feedback).toBe(undefined)
})

test('kept record: a PHRASE rejection still downvotes with the task\'s ids', async ($, on) => {
  const { log } = st8a()
  const h = host(on, base({ model: () => ans(false, 0.9) }))
  await afterTask($, h)
  await taskless($)
  await submit($, 'das ist falsch')
  const t = await nextTrace($, h)
  expect(t.feedback).toEqual({ kind: 'downvote', applied_log_ids: [log], detect_source: 'phrase' })
})

test('no kept flag (fresh task record): the model path runs and sees the answer tail of that record', async ($, on) => {
  const h = host(on, base({ model: () => ans(true, 0.95) }))
  const before = await afterTask($, h)
  await submit($, NEUTRAL)
  await settle(h)
  const calls = rejCalls(h).filter((c: any) => String(c.prompt).includes(NEUTRAL))
  expect(calls.length).toBe(1)
  expect(before.answer_tail.length).toBeGreaterThan(0)
  expect(String(calls[0].prompt)).toContain('<assistant_previous_answer_tail>\n' + before.answer_tail + '\n</assistant_previous_answer_tail>')
})

// ---- Round 3 ----
const HOUR = 3600 * 1000
const EDIT = { tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }

test('fractional clock (production): the kept record keeps a numeric `at`, and the vote still carries the task ids', async ($, on) => {
  const { log } = st8a()
  const h = host(on, base())
  await h.clock.advance(123)   // at = (T0 + 123) / 1000: a fractional number, a PyFloat after readJson
  const before = await afterTask($, h)
  expect(num(before.at)).toBeGreaterThan(0)
  expect(Number.isInteger(num(before.at))).toBe(false)
  await taskless($)
  expect(h.files.get(REC)).not.toContain('"v"')
  expect(num(rec(h).at)).toBe(num(before.at))
  await submit($, 'Perfekt, danke!')
  expect((await nextTrace($, h)).feedback).toEqual({ kind: 'upvote', applied_log_ids: [log], detect_source: 'phrase' })
})

test('a previous record with task_session_id null is NOT kept', async ($, on) => {
  const h = host(on, base({ files: { [REC]: JSON.stringify({ task_session_id: null, applied_log_ids: [5], at: 1_800_000_000 - 60, answer_tail: 'old', retrieval_id: null }) } }))
  await taskless($)
  expect(rec(h)).toMatchObject({ task_session_id: null, applied_log_ids: [], answer_tail: 'weil darum' })
  expect('kept_past_taskless' in rec(h)).toBe(false)
})

test('kept record: a model neutral + approve casts no upvote (the approval judge is not even asked)', async ($, on) => {
  const h = host(on, base({ model: (r: any) => r.system === APPROVAL_SYSTEM && String(r.prompt).includes(NEUTRAL) ? { isAnswered: true, text: JSON.stringify({ label: 'approve', confidence: 0.99 }) } : ans(false, 0.9) }))
  await afterTask($, h)
  await taskless($)
  await submit($, NEUTRAL)
  await settle(h)
  expect(h.modelCalls.filter((c: any) => c.system === APPROVAL_SYSTEM && String(c.prompt).includes(NEUTRAL)).length).toBe(0)
  expect((await nextTrace($, h)).feedback).toBe(undefined)
})

test('`at` stays the task\'s: task-less answers do not extend the 6 h window', async ($, on) => {
  const h = host(on, base())
  const before = await afterTask($, h)
  await h.clock.advance(5 * HOUR)
  await taskless($)
  expect(num(rec(h).at)).toBe(num(before.at))
  await h.clock.advance(1.2 * HOUR)   // 6.2 h after the task
  await submit($, 'Perfekt, danke!')
  await settle(h)
  expect(h.rows().filter((x: any) => x.event === 'upvote_check').pop().failed).toBe('prev_stale')
  expect((await nextTrace($, h)).feedback).toBe(undefined)
})

test('one feedback per task: a second vote on a kept record is task_voted; rows carry kept_past_taskless', async ($, on) => {
  const h = host(on, base())
  await afterTask($, h)
  await taskless($)
  await submit($, 'Perfekt, danke!'); await settle(h)  // the phrase vote's hand-over runs detached
  await submit($, 'Perfekt, danke!'); await settle(h)
  const ups = h.rows().filter((x: any) => x.event === 'upvote_check')
  expect(ups.map((x: any) => [x.failed, x.kept_past_taskless])).toEqual([[null, true], ['task_voted', true]])
  expect(h.rows().filter((x: any) => x.event === 'vote_cast').map((x: any) => x.kept_past_taskless)).toEqual([true])
})

test('a vote on a real (unflagged) record logs kept_past_taskless false', async ($, on) => {
  const h = host(on, base())
  await afterTask($, h)
  await submit($, 'Perfekt, danke!'); await settle(h)  // the phrase vote's hand-over runs detached
  expect(h.rows().filter((x: any) => x.event === 'upvote_check').pop().kept_past_taskless).toBe(false)
  expect(h.rows().filter((x: any) => x.event === 'vote_cast').pop().kept_past_taskless).toBe(false)
})

// the vote target count (vote_target_count.test.ts): a machine turn with lessons (a peer task is searched) writes its own record over the kept one
test('a machine turn (peer origin) with lessons replaces the kept record with its own (task_origin peer, no kept flag)', async ($, on) => {
  const h = host(on, base())
  await afterTask($, h)
  await taskless($)
  const kept = h.files.get(REC)
  const text = '<cross-session-message from="bridge:session_x" from-name="Peer">please probe the nuc over ssh and fix the broken unit file there</cross-session-message>'
  await submit($, text, 'peer')
  await $.turn.start({ text, turnId: 't7' } as any)
  await $.tool.call(EDIT as any)
  await $.turn.complete({ answer: 'finished', durationMs: 5, isAborted: false, turnId: 't7', reason: 'answer' } as any)
  const r = rec(h)
  expect([r.task_session_id !== JSON.parse(kept!).task_session_id, r.task_origin, 'kept_past_taskless' in r]).toEqual([true, 'peer', false])
})
