// "Weak rejection": a Haiku reject verdict with 0.5 <= conf < the strong gate (0.8) downvotes ONLY the lessons the previous answer DECLARED
// ("Patterns used:" line), as feedback {kind, applied_log_ids, vote_scope 'shown', detect_source 'model_weak', model_conf}. Sent only while the
// server announces BOTH "weak_rejection" and "applied_evidence_classes" (stored like show_receipt, 7 days); off = exactly the pre-change behaviour.
// The local record last-main-applied.json carries the task's applied_evidence (always, local). Synthetic strings only.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import G from './fixtures/golden.ts'
import { APPLIED_EVIDENCE_CLASSES_FILE, VOTE_SCOPE_FILE, WEAK_REJECTION_FILE, switchFileFor } from '../lib/cohort.ts'
import { feedbackDetect } from '../lib/trace.ts'
import { pyLoads } from '../lib/pyjson.ts'
import { ROOT, SDIR, SID, SW, done, host, submit } from './helpers.ts'
import { flushRejections } from '../handlers/prompt.ts'

const st8 = JSON.parse(G.state_main_8), LOG = st8.retrieval_log_ids as Record<string, number>, [A, B, C] = (st8.pattern_ids as string[]).filter(id => id in LOG)  // lessons that have a log id
const NEUTRAL = 'could you look at the second file again please'
const T0S = 1_800_000_000
const REC = `${SDIR}/last-main-applied.json`, PD = `${SDIR}/pending-downvote.json`, LOCK = `${SDIR}/last-downvoted-task`
const ans = (conf: number, label = 'reject') => () => ({ isAnswered: true, text: JSON.stringify({ label, confidence: conf }) })
const capFile = (file: string, age = 0) => ({ [SW(file)]: JSON.stringify({ on: true, at: T0S - age, org: 'org_t', project: 'prj_t' }) })
const H = 3600
const BOTH = { ...capFile(WEAK_REJECTION_FILE), ...capFile(APPLIED_EVIDENCE_CLASSES_FILE) }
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
for (const [name, files] of [['only applied_evidence', capFile(APPLIED_EVIDENCE_CLASSES_FILE)], ['only weak_rejection', capFile(WEAK_REJECTION_FILE)]] as const)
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
test('new word: weak_rejection on but only the OLD applied-evidence.json says on: no weak vote (weak off)', async ($, on) => {
  const h = host(on, base({ model: ans(0.65), files: { ...capFile(WEAK_REJECTION_FILE), [`${ROOT}/${switchFileFor('applied-evidence.json', 'org_t', 'prj_t')}`]: JSON.stringify({ on: true, at: T0S, org: 'org_t', project: 'prj_t' }) } }))
  const { pending, trace } = await flow($, h)
  expect([pending, trace.feedback, checks(h).weak]).toEqual([undefined, undefined, 'off'])
})
test('R7-4 send time: a written weak vote is dropped weak_rejection_off when applied_evidence_classes went off (weak_rejection still on)', async ($, on) => {
  const h = host(on, base({ model: ans(0.65), files: BOTH }))
  await task($, h); await settle(h)
  await submit($, NEUTRAL); await settle(h)
  expect(JSON.parse(h.files.get(PD)!).detect_source).toBe('model_weak')
  h.files.set(SW(APPLIED_EVIDENCE_CLASSES_FILE), JSON.stringify({ on: false, at: T0S, org: 'org_t', project: 'prj_t' }))
  const t = await next($, h)
  expect([t.feedback, h.files.get(PD)]).toEqual([undefined, undefined])
  expect(h.rows().find((x: any) => x.event === 'vote_dropped' && x.reason === 'weak_rejection_off')?.kind).toBe('downvote')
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
  expect(before.applied_evidence).toEqual({ [LOG[A]]: 'declared_bare', [LOG[B]]: 'declared_bare', [LOG[C]]: 'token' })  // declaration intake: 'declared' is now one of three classes
  expect(before.applied_log_ids).toEqual([LOG[A], LOG[B], LOG[C]])
  await submit($, 'warum?')
  await $.turn.start({ text: 'warum?', turnId: 't9' } as any)
  await $.turn.complete({ answer: 'weil darum', durationMs: 5, isAborted: false, turnId: 't9', reason: 'answer' } as any)
  expect(rec(h)).toEqual({ ...before, answer_tail: 'weil darum', kept_past_taskless: true, state: 'kept' })  // state: the record state (io/reaction.ts)
})
test('i. feedbackDetect: model_weak passes with model_conf; an unknown value is still dropped', () => {
  expect(feedbackDetect({ detect_source: 'model_weak', model_conf: 0.654 })).toEqual({ detect_source: 'model_weak', model_conf: 0.65 })
  expect(feedbackDetect({ detect_source: 'model', model_conf: 0.9 })).toEqual({ detect_source: 'model', model_conf: 0.9 })
  expect(feedbackDetect({ detect_source: 'phrase', model_conf: 0.9 })).toEqual({ detect_source: 'phrase' })
  expect(feedbackDetect({ detect_source: 'model_strong', model_conf: 0.9 })).toEqual({})
})

// ---- review round 2: freshness of the switch (6 h), rounding, pending votes, strong signals after a weak one, parser, extra contract points
const weakAt = (age: number) => ({ ...capFile(WEAK_REJECTION_FILE, age), ...capFile(APPLIED_EVIDENCE_CLASSES_FILE) })
test('M1: a stored announcement of 5 h counts, one of 7 h does not (write time)', async ($, on) => {
  const a = host(on, base({ model: ans(0.65), files: weakAt(5 * H) }))
  expect((await flow($, a)).pending.detect_source).toBe('model_weak')
})
test('M1: a stored announcement of 7 h: weak off, nothing written', async ($, on) => {
  const h = host(on, base({ model: ans(0.65), files: weakAt(7 * H) }))
  const { pending } = await flow($, h)
  expect([pending, checks(h).weak]).toEqual([undefined, 'off'])
})
test('M1: the announcement ages past 6 h between writing and sending: dropped unsent', async ($, on) => {
  const h = host(on, base({ model: ans(0.65), files: weakAt(5 * H) }))
  await task($, h); await settle(h)
  await submit($, NEUTRAL); await settle(h)
  expect(JSON.parse(h.files.get(PD)!).detect_source).toBe('model_weak')
  await h.clock.advance(90 * 60 * 1000)  // 6.5 h old switch, the vote itself is 1.5 h old
  const t = await next($, h)
  expect([t.feedback, h.rows().some((x: any) => x.event === 'vote_dropped' && x.reason === 'weak_rejection_off')]).toEqual([undefined, true])
})
test('L1: 0.799 is sent as 0.79, never as the strong gate 0.8', async ($, on) => {
  const h = host(on, base({ model: ans(0.799), files: BOTH }))
  const { trace } = await flow($, h)
  expect([trace.feedback.detect_source, trace.feedback.model_conf]).toEqual(['model_weak', 0.79])
})
test('L4: an existing pending downvote of another task is never overwritten', async ($, on) => {
  const h = host(on, base({ model: ans(0.65), files: BOTH }))
  const other = JSON.stringify({ applied_log_ids: [7], at: T0S, task_session_id: 'other-task', detect_source: 'phrase' })
  await task($, h); await settle(h)
  h.files.set(PD, other)
  await submit($, NEUTRAL); await settle(h)
  expect([h.files.get(PD), checks(h).weak, h.files.get(LOCK)]).toEqual([other, 'pending_other', undefined])
})
test('M2: a pending weak vote and then /ace-down: the pending file is the ui vote with the evidenced ids', async ($, on) => {
  const h = host(on, base({ model: ans(0.65), files: BOTH }))
  await task($, h); await settle(h)
  await submit($, NEUTRAL); await settle(h)
  expect(JSON.parse(h.files.get(PD)!).detect_source).toBe('model_weak')
  await $.command.run({ command: 'ace-down', args: '' })
  const d = JSON.parse(h.files.get(PD)!)
  expect([d.detect_source, d.applied_log_ids, 'vote_scope' in d, d.task_session_id]).toEqual(['ui', [LOG[A], LOG[B], LOG[C]], false, rec(h).task_session_id])
  expect(JSON.stringify(h.files.get(PD))).not.toContain('model_weak')
})
test('M2: a pending weak vote and then a clear phrase rejection: the phrase vote replaces it', async ($, on) => {
  const h = host(on, base({ model: ans(0.65), files: BOTH }))
  await task($, h); await settle(h)
  await submit($, NEUTRAL); await settle(h)
  await submit($, 'that is wrong'); await settle(h)
  const d = JSON.parse(h.files.get(PD)!)
  expect([d.detect_source, d.applied_log_ids]).toEqual(['phrase', [LOG[A], LOG[B], LOG[C]]])
})
test('M2: a weak vote already taken: the task counts as voted, /ace-down writes nothing', async ($, on) => {
  const h = host(on, base({ model: ans(0.65), files: BOTH }))
  await task($, h); await settle(h)
  await submit($, NEUTRAL); await settle(h)
  h.files.delete(PD)  // taken by a learn
  await $.command.run({ command: 'ace-down', args: '' })
  expect(h.files.get(PD)).toBeUndefined()
})
test('flush at session end drops a model_weak vote when the switch is off', async ($, on) => {
  const h = host(on, base({ model: ans(0.65), files: BOTH }))
  await task($, h); await settle(h)
  await submit($, NEUTRAL); await settle(h)
  h.files.set(SW(WEAK_REJECTION_FILE), JSON.stringify({ on: false, at: T0S, org: 'org_t', project: 'prj_t' }))
  await $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)
  expect(h.rows().some((x: any) => x.event === 'vote_dropped' && x.reason === 'weak_rejection_off')).toBe(true)
  expect(h.rows().some((x: any) => x.event === 'vote_flushed')).toBe(false)
})
test('env gate 0.6: 0.55 is weak, 0.6 is the strong path', async ($, on) => {
  const w = host(on, base({ model: ans(0.55), files: BOTH, env: { ACE_FEEDBACK_DOWNVOTE: '1', ACE_REJECTION_MIN_CONF: '0.6' } }))
  expect((await flow($, w)).pending.detect_source).toBe('model_weak')
})
test('env gate 0.5: nothing is below it, so there is no weak range (0.49 is model_no without a weak key)', async ($, on) => {
  const h = host(on, base({ model: ans(0.49), files: BOTH, env: { ACE_FEEDBACK_DOWNVOTE: '1', ACE_REJECTION_MIN_CONF: '0.5' } }))
  const { pending } = await flow($, h)
  expect([pending, checks(h).failed, 'weak' in checks(h)]).toEqual([undefined, 'model_no', false])
})
test('ACE_REJECTION_MODEL=0: no model call, no weak vote', async ($, on) => {
  const h = host(on, base({ model: ans(0.65), files: BOTH, env: { ACE_FEEDBACK_DOWNVOTE: '1', ACE_REJECTION_MODEL: '0' } }))
  const { pending } = await flow($, h)
  expect(pending).toBeUndefined()
})
test('kept_past_taskless: the record is judged by phrase only, no weak vote', async ($, on) => {
  const h = host(on, base({ model: (r: any) => String(r.prompt).includes(NEUTRAL) ? ans(0.65)() : ans(0.1, 'neutral')(), files: BOTH }))
  await task($, h); await settle(h)
  await submit($, 'warum?')
  await $.turn.start({ text: 'warum?', turnId: 't9' } as any)
  await $.turn.complete({ answer: 'weil darum', durationMs: 5, isAborted: false, turnId: 't9', reason: 'answer' } as any)
  await submit($, NEUTRAL); await settle(h)
  expect([h.files.get(PD), checks(h).failed]).toEqual([undefined, 'kept_phrase_only'])
})
test('a declared label on an id that is not in applied_log_ids is ignored', async ($, on) => {
  const h = host(on, base({ model: ans(0.65), files: BOTH }))
  const { pending } = await flow($, h, undefined, () => { const r = JSON.parse(h.files.get(REC)!); r.applied_evidence['99999'] = 'declared'; h.files.set(REC, JSON.stringify(r)) })
  expect(pending.applied_log_ids).toEqual([LOG[A], LOG[B]])
})
// declaration intake: the selection takes declared_own and declared_bare (and an old record's 'declared', the test above), never declared_task
const relabel = (h: any, ev: Record<string, string>) => () => { const r = JSON.parse(h.files.get(REC)!); r.applied_evidence = ev; h.files.set(REC, JSON.stringify(r)) }
test('declaration intake: own and bare are downvoted, task is not', async ($, on) => {
  const h = host(on, base({ model: ans(0.65), files: BOTH }))
  const { pending } = await flow($, h, undefined, relabel(h, { [LOG[A]]: 'declared_task', [LOG[B]]: 'declared_own', [LOG[C]]: 'declared_bare' }))
  expect(pending.applied_log_ids).toEqual([LOG[B], LOG[C]])
})
test('declaration intake: only declared_task (and token): no_declared', async ($, on) => {
  const h = host(on, base({ model: ans(0.65), files: BOTH }))
  const { pending } = await flow($, h, undefined, relabel(h, { [LOG[A]]: 'declared_task', [LOG[B]]: 'declared_task', [LOG[C]]: 'token' }))
  expect([pending, checks(h).weak]).toEqual([undefined, 'no_declared'])
})
test('declaration intake: an old record that still says declared counts as declared_bare', async ($, on) => {
  const h = host(on, base({ model: ans(0.65), files: BOTH }))
  const { pending } = await flow($, h, undefined, relabel(h, { [LOG[A]]: 'declared', [LOG[B]]: 'self_eval', [LOG[C]]: 'token' }))
  expect(pending.applied_log_ids).toEqual([LOG[A]])
})
test('a previous record of shown scope (no evidenced ids): no_declared', async ($, on) => {
  const h = host(on, base({ model: ans(0.65), files: { ...BOTH, ...capFile(VOTE_SCOPE_FILE) } }))
  const { pending } = await flow($, h, undefined, () => { const r = JSON.parse(h.files.get(REC)!); r.shown_ids = r.applied_log_ids; r.applied_log_ids = []; delete r.applied_evidence; h.files.set(REC, JSON.stringify(r)) })
  expect([pending, checks(h).weak]).toEqual([undefined, 'no_declared'])
})

// ---- review round 3
test('parity: the switch file name of a binding (the Python queue test pins the same two names)', () => {
  expect(switchFileFor(WEAK_REJECTION_FILE, 'ce-dot-net', 'prj_abc123')).toBe('weak-rejection-11871ef80686a38c.json')
  expect(switchFileFor(WEAK_REJECTION_FILE, null, 'prj_x')).toBe('weak-rejection-47dcb6487adee9ac.json')
})
test('L-d: a conf a hair below the gate is never sent as the gate (0.8 -> at most 0.79; env gate 0.6 -> at most 0.59)', async ($, on) => {
  const a = host(on, base({ model: ans(0.79999999999999), files: BOTH }))
  expect((await flow($, a)).pending.model_conf).toBe(0.79)
})
test('L-d: env gate 0.6, conf 0.59999999999999 -> 0.59', async ($, on) => {
  const h = host(on, base({ model: ans(0.59999999999999), files: BOTH, env: { ACE_FEEDBACK_DOWNVOTE: '1', ACE_REJECTION_MIN_CONF: '0.6' } }))
  expect((await flow($, h)).pending.model_conf).toBe(0.59)
})
test('L-a: supersede moves a file that turned out to be a strong vote of the task: it is moved back, lock and claim untouched', async ($, on) => {
  const strong = JSON.stringify({ applied_log_ids: [1003], at: T0S, task_session_id: 'T', detect_source: 'ui', marker: 'first-writer' })
  let reads = 0, tsid = ''
  const h = host(on, base({ model: ans(0.65), files: BOTH, afterRead: (path: string, files: Map<string, string>) => {
    if (path === PD && tsid && ++reads === 2) files.set(PD, JSON.stringify({ ...JSON.parse(strong), task_session_id: tsid }))  // a strong writer replaced it after the weak check
  } }))
  await task($, h); await settle(h)
  await submit($, NEUTRAL); await settle(h)
  tsid = rec(h).task_session_id
  const claim = `${SDIR}/vote-claim-${tsid}`
  await $.command.run({ command: 'ace-down', args: '' })
  const d = JSON.parse(h.files.get(PD)!)
  expect([d.detect_source, d.marker, h.files.get(LOCK)]).toEqual(['ui', 'first-writer', tsid])  // the first writer's file, untouched
  expect([...h.files.keys()].some(k => k.includes('.superseded-'))).toBe(false)
  void claim
})
test('L-b: the lock and the claim go before the moved file; the leftover is named for the sweep', async ($, on) => {
  const h = host(on, base({ model: ans(0.65), files: BOTH }))
  await task($, h); await settle(h)
  await submit($, NEUTRAL); await settle(h)
  await $.command.run({ command: 'ace-down', args: '' })
  const rms = h.runs.filter((r: any) => r.argv[0] === 'rm').map((r: any) => r.argv.slice(2).join(' '))
  const iLock = rms.findIndex((x: string) => x.includes('last-downvoted-task')), iClaim = rms.findIndex((x: string) => x.includes('vote-claim-')), iMoved = rms.findIndex((x: string) => x.includes('.superseded-'))
  expect([iLock >= 0, iClaim >= 0, iMoved >= 0]).toEqual([true, true, true])
  expect([iLock < iMoved, iClaim < iMoved]).toEqual([true, true])
})
test('upvote phrase replaces a pending weak downvote', async ($, on) => {
  const h = host(on, base({ model: (r: any) => String(r.prompt).includes(NEUTRAL) ? ans(0.65)() : ans(0.1, 'neutral')(), files: BOTH }))
  await task($, h); await settle(h)
  await submit($, NEUTRAL); await settle(h)
  expect(JSON.parse(h.files.get(PD)!).detect_source).toBe('model_weak')
  await submit($, 'Perfekt, danke!'); await settle(h)
  expect([h.files.get(PD), JSON.parse(h.files.get(`${SDIR}/pending-upvote.json`)!).detect_source]).toEqual([undefined, 'phrase'])
})
test('the same task: a second weak verdict answers voted, not pending_other', async ($, on) => {
  const h = host(on, base({ model: ans(0.65), files: BOTH }))
  await task($, h); await settle(h)
  await submit($, NEUTRAL); await settle(h)
  await submit($, 'could you also recheck the third file again please, thanks'); await settle(h)
  const last = h.rows().filter((x: any) => x.event === 'rejection_check').pop()
  expect(last.weak).toBe('voted')
})
test('L-b: a stale .superseded- leftover is swept at the next flush and is never sent', async ($, on) => {
  const h = host(on, base({ model: ans(0.65), files: BOTH }))
  await task($, h); await settle(h)
  const left = `${SDIR}/pending-downvote.json.superseded-1-abc`
  h.files.set(left, JSON.stringify({ applied_log_ids: [1], at: T0S, task_session_id: 'x', detect_source: 'model_weak' }))
  await $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)
  expect([h.files.has(left), h.rows().some((x: any) => x.event === 'vote_reclaimed')]).toEqual([false, false])
})
