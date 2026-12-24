// "Weak rejection": a Haiku reject verdict with 0.5 <= conf < the strong gate (0.8) downvotes ONLY the lessons the previous answer DECLARED
// ("Patterns used:" line), as feedback {kind, applied_log_ids, vote_scope 'shown', detect_source 'model_weak', model_conf}. Sent only while the
// server announces BOTH "weak_rejection" and "applied_evidence" (stored like show_receipt, 7 days); off = exactly the pre-change behaviour.
// The local record last-main-applied.json carries the task's applied_evidence (always, local). Synthetic strings only.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import G from './fixtures/golden.ts'
import { APPLIED_EVIDENCE_FILE, WEAK_REJECTION_FILE } from '../lib/cohort.ts'
import { feedbackDetect } from '../lib/trace.ts'
import { pyLoads } from '../lib/pyjson.ts'
import { SDIR, SW, done, host, submit } from './helpers.ts'
import { flushRejections } from '../handlers/prompt.ts'

const st8 = JSON.parse(G.state_main_8), LOG = st8.retrieval_log_ids as Record<string, number>, [A, B, C] = (st8.pattern_ids as string[]).filter(id => id in LOG)  // lessons that have a log id
const NEUTRAL = 'could you look at the second file again please'
const T0S = 1_800_000_000
const REC = `${SDIR}/last-main-applied.json`, PD = `${SDIR}/pending-downvote.json`, LOCK = `${SDIR}/last-downvoted-task`
const ans = (conf: number, label = 'reject') => () => ({ isAnswered: true, text: JSON.stringify({ label, confidence: conf }) })
const capFile = (file: string) => ({ [SW(file)]: JSON.stringify({ on: true, at: T0S, org: 'org_t', project: 'prj_t' }) })
const BOTH = { ...capFile(WEAK_REJECTION_FILE), ...capFile(APPLIED_EVIDENCE_FILE) }
const base = (o: any = {}) => ({ defaultArm: true, noDedupe: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1' }, ...o, files: { ...(o.files ?? {}) } })
const settle = async (h: any) => { await h.clock.advance(1); await flushRejections(); for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 1)) }
const checks = (h: any) => h.rows().filter((x: any) => x.event === 'rejection_check' && x.chars === [...NEUTRAL].length).pop()
const rec = (h: any) => pyLoads(h.files.get(REC)!)
// previous task: A and B declared on the Patterns used line, C named only by a tool step (token), then the reply
async function task($: any, h: any, answer = `done\nPatterns used: ${A}, ${B}`) {
  await submit($)
  await $.turn.start({ text: 'go', turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await $.tool.call({ tool: 'Bash', command: `echo ${C}` } as any)
  await done($, answer)
}
async function next($: any, h: any) {
  await submit($, 'a completely different job for you now, thanks a lot')
  await $.turn.start({ text: 'go', turnId: 't2' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/y.py', old_string: 'a', new_string: 'b' } as any)
  await $.turn.complete({ answer: 'did something else', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any)
  await settle(h)
  return h.trace(h.learns()[h.learns().length - 1]!)
}
async function flow($: any, h: any, answer?: string, prep?: () => void) {
  await task($, h, answer); await settle(h)
  prep?.()
  await submit($, NEUTRAL); await settle(h)
  const pending = h.files.get(PD)
  return { pending: pending ? JSON.parse(pending) : undefined, trace: await next($, h) }
}
const FB = { kind: 'downvote', applied_log_ids: [LOG[A], LOG[B]], vote_scope: 'shown', detect_source: 'model_weak', model_conf: 0.65 }

test('a. 0.65, both capabilities: a pending downvote of exactly the declared ids; the next main trace carries the feedback', async ($, on) => {
  const h = host(on, base({ model: ans(0.65), files: BOTH }))
  const { pending, trace } = await flow($, h)
  expect([pending.applied_log_ids, pending.vote_scope, pending.detect_source, pending.model_conf]).toEqual([[LOG[A], LOG[B]], 'shown', 'model_weak', 0.65])
  expect(trace.feedback).toEqual(FB)
  const r = checks(h)
  expect([r.failed, r.weak]).toEqual(['model_no', 'sent'])
  const cast = h.rows().find((x: any) => x.event === 'vote_cast' && x.detect_source === 'model_weak')
  expect([cast.scope, cast.ids, cast.kind]).toEqual(['shown', 2, 'downvote'])
  expect(JSON.stringify([r, cast]).includes(NEUTRAL)).toBe(false)
})
for (const [name, files] of [['only applied_evidence', capFile(APPLIED_EVIDENCE_FILE)], ['only weak_rejection', capFile(WEAK_REJECTION_FILE)]] as const)
  test('b. ' + name + ' announced: nothing written, weak off', async ($, on) => {
    const h = host(on, base({ model: ans(0.65), files }))
    const { pending, trace } = await flow($, h)
    expect([pending, trace.feedback, h.files.get(LOCK), checks(h).weak, checks(h).failed]).toEqual([undefined, undefined, undefined, 'off', 'model_no'])
  })
test('c. no declared id (token / mentioned only): nothing written, no lock, weak no_declared; a later /ace-down still works', async ($, on) => {
  const h = host(on, base({ model: ans(0.65), files: BOTH }))
  await task($, h, `applied ${A} only`); await settle(h)
  await submit($, NEUTRAL); await settle(h)
  expect([h.files.get(PD), h.files.get(LOCK), checks(h).weak]).toEqual([undefined, undefined, 'no_declared'])
  await $.command.run({ command: 'ace-down', args: '' })
  expect(JSON.parse(h.files.get(PD)!).detect_source).toBe('ui')
})
test('c. a record written before this change (no applied_evidence): nothing written, weak no_declared', async ($, on) => {
  const h = host(on, base({ model: ans(0.65), files: BOTH }))
  const { pending } = await flow($, h, undefined, () => { const r = JSON.parse(h.files.get(REC)!); delete r.applied_evidence; h.files.set(REC, JSON.stringify(r)) }).catch(() => ({ pending: 'x' }))
  expect(pending).toBeUndefined()
  expect(checks(h).weak).toBe('no_declared')
})
for (const [conf, sent] of [[0.49, false], [0.5, true]] as const)
  test('d. conf ' + conf + (sent ? ' is sent' : ' is below the weak floor: nothing'), async ($, on) => {
    const h = host(on, base({ model: ans(conf), files: BOTH }))
    const { pending, trace } = await flow($, h)
    expect([pending !== undefined, trace.feedback?.detect_source, checks(h).weak]).toEqual(sent ? [true, 'model_weak', 'sent'] : [false, undefined, undefined])
  })
test('d. conf 0.8 is the strong path as today: detect_source model, all evidenced ids, no weak', async ($, on) => {
  const h = host(on, base({ model: ans(0.8), files: BOTH }))
  const { trace } = await flow($, h)
  expect(trace.feedback).toEqual({ kind: 'downvote', applied_log_ids: [LOG[A], LOG[B], LOG[C]], detect_source: 'model', model_conf: 0.8 })
  expect('weak' in checks(h)).toBe(false)
})
test('e. the task already has a vote: nothing written, weak voted', async ($, on) => {
  const h = host(on, base({ model: ans(0.65), files: BOTH }))
  const { pending, trace } = await flow($, h, undefined, () => h.files.set(LOCK, rec(h).task_session_id))
  expect([pending, trace.feedback, checks(h).weak]).toEqual([undefined, undefined, 'voted'])
})
test('f. weak_rejection withdrawn between writing and sending: dropped unsent, no feedback', async ($, on) => {
  const h = host(on, base({ model: ans(0.65), files: BOTH }))
  await task($, h); await settle(h)
  await submit($, NEUTRAL); await settle(h)
  expect(JSON.parse(h.files.get(PD)!).detect_source).toBe('model_weak')
  h.files.set(SW(WEAK_REJECTION_FILE), JSON.stringify({ on: false, at: T0S, org: 'org_t', project: 'prj_t' }))
  const t = await next($, h)
  expect([t.feedback, h.files.get(PD)]).toEqual([undefined, undefined])
  const d = h.rows().find((x: any) => x.event === 'vote_dropped' && x.reason === 'weak_rejection_off')
  expect(d.kind).toBe('downvote')
})
test('g. capabilities off: the pre-change flow (model_no, nothing written; the row only says weak off)', async ($, on) => {
  const h = host(on, base({ model: ans(0.65) }))
  const { pending, trace } = await flow($, h)
  expect([pending, trace.feedback, h.files.get(LOCK), checks(h).failed, checks(h).weak]).toEqual([undefined, undefined, undefined, 'model_no', 'off'])
})
test('h. last-main-applied.json carries applied_evidence; the kept-past-taskless rewrite keeps it', async ($, on) => {
  const h = host(on, base({ files: BOTH }))
  await task($, h)
  const before = rec(h)
  expect(before.applied_evidence).toEqual({ [LOG[A]]: 'declared', [LOG[B]]: 'declared', [LOG[C]]: 'token' })
  expect(before.applied_log_ids).toEqual([LOG[A], LOG[B], LOG[C]])
  await submit($, 'warum?')
  await $.turn.start({ text: 'warum?', turnId: 't9' } as any)
  await $.turn.complete({ answer: 'weil darum', durationMs: 5, isAborted: false, turnId: 't9', reason: 'answer' } as any)
  expect(rec(h)).toEqual({ ...before, answer_tail: 'weil darum', kept_past_taskless: true })
})
test('i. feedbackDetect: model_weak passes with model_conf; an unknown value is still dropped', () => {
  expect(feedbackDetect({ detect_source: 'model_weak', model_conf: 0.654 })).toEqual({ detect_source: 'model_weak', model_conf: 0.65 })
  expect(feedbackDetect({ detect_source: 'model', model_conf: 0.9 })).toEqual({ detect_source: 'model', model_conf: 0.9 })
  expect(feedbackDetect({ detect_source: 'phrase', model_conf: 0.9 })).toEqual({ detect_source: 'phrase' })
  expect(feedbackDetect({ detect_source: 'model_strong', model_conf: 0.9 })).toEqual({})
})
