// ACE mod suite, server switches: render_full_pct kill switch, user rejection -> downvote. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S100 from './fixtures/search_100.ts'
import S8 from './fixtures/search_8.ts'
import SEDGE from './fixtures/search_edge.ts'
import G from './fixtures/golden.ts'
import USED_CASES from './fixtures/used_cases.ts'
import REJECTION_CASES from './fixtures/rejection_cases.ts'
import { pyLoads } from '../lib/pyjson.ts'
import { renderPatternsDict } from '../lib/render.ts'
import { renderCohort } from '../lib/cohort.ts'
import { hasSubstantialWork, toolRec } from '../lib/trace.ts'
import { rejectionProbe, evalStats, usedPatternIds, toolHaystack } from '../lib/evidence.ts'
import { PRIVATE_WRITE_SH } from '../lib/sh.ts'
import { statusLine, learnLine } from '../ui/status.ts'
import { flushRejections } from '../handlers/prompt.ts'
import { CWD, EVAL_REQ, FULL_PCT, HOME, HUMAN, LOCAL_CLI, LOCKED, MALFORMED, MIN, PDIR, PLACEHOLDER, PRJ, PROOT, REAL, REL, ROOT, SDIR, SECOND, SID, UUID4, bodyOf, bound, cliOf, cmd, done, dsSearches, execRow, host, mainTask, ranked, rejectFlow, settle, shownOf, spawn, st8a, submit, voteTrace, withPct } from './helpers.ts'
import type { Opts, Run, SearchAnswer } from './helpers.ts'

// 8.4.5: the full arm and its render_full_pct switch are gone (tests/full_removed.test.ts pins that they have no effect).

test('rejection phrases: the shared fixture cases (parity with ace_feedback.rejection_probe)', async () => {
  for (const c of REJECTION_CASES as any[]) expect([c.text, rejectionProbe(c.text).matched]).toEqual([c.text, c.match])
})

test('rejection + previous evidenced ids + gate on -> feedback downvote on its own queued trace, once', async ($, on) => {
  const { a, log } = st8a()
  const h = host(on, { defaultArm: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1' } })
  const t2 = await rejectFlow($, h, 'applied ' + a, () => submit($, 'falsch'))
  expect(t2.feedback).toEqual({ kind: 'downvote', applied_log_ids: [log], detect_source: 'phrase' })
  expect(h.trace(h.learns()[0]!).feedback).toBe(undefined)
  const row = h.rows().find((x: any) => x.event === 'rejection_detected')!
  expect([row.matched, row.downvote_sent, row.prev_task?.length]).toEqual(['falsch', true, 8])
  expect(JSON.stringify(row).includes(HUMAN)).toBe(false)
  await mainTask($, h)
  await done($, 'third')
  expect(h.trace(h.learns()[2]!).feedback).toBe(undefined)
})

test('rejection with a real (sub-second) clock: the stored seconds stamp is a float and must still read as fresh', async ($, on) => {
  const { a, log } = st8a()
  const h = host(on, { defaultArm: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1' } })
  await h.clock.advance(1234)  // clock no longer on a whole second: `now / 1000` is a float, which pyLoads reads as a PyFloat
  const t2 = await rejectFlow($, h, 'applied ' + a, () => submit($, 'das ist falsch'))
  expect(t2.feedback).toEqual({ kind: 'downvote', applied_log_ids: [log], detect_source: 'phrase' })
})

test('rejection: gate off (default) -> nothing; the server gate in a search response turns it on', async ($, on) => {
  const { a } = st8a()
  let gate: boolean | undefined
  const h = host(on, { defaultArm: true, mockClock: true, noDedupe: true, search: () => { const o = JSON.parse(S8); if (gate !== undefined) o.feedback_downvote = gate; return { stdout: JSON.stringify(o) } } })
  expect((await rejectFlow($, h, 'applied ' + a, () => submit($, "that's wrong"))).feedback).toBe(undefined)
  expect(h.rows().find((x: any) => x.event === 'rejection_detected')!.downvote_sent).toBe(false)
  gate = true
  await mainTask($, h)  // this search stores the gate
  await done($, 'applied ' + a)
  gate = undefined      // missing field keeps it
  await submit($, 'das ist falsch')
  await h.clock.advance(1); await flushRejections()  // the detached send
  await mainTask($, h)
  await done($, 'x')
  expect(h.trace(h.learns()[3]!).feedback).toBe(undefined)
  expect(voteTrace(h).feedback?.kind).toBe('downvote')
})

test('rejection: no previous evidenced ids, a negated phrase, a machine prompt or a slash command -> nothing', async ($, on) => {
  const { a } = st8a()
  const h = host(on, { defaultArm: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1' } })
  expect((await rejectFlow($, h, 'done', () => submit($, 'falsch'))).feedback).toBe(undefined)
  expect(h.rows().filter((x: any) => x.event === 'rejection_detected').map((x: any) => x.downvote_sent)).toEqual([false])
  for (const reply of [() => submit($, 'das ist nicht falsch, mach weiter'), () => submit($, 'falsch', 'task-notification'),
    () => $.prompt.submit({ text: '/review falsch', wait: false, origin: { kind: 'composer' }, command: { name: 'review', args: 'falsch' } } as any)]) {
    const n = h.learns().length
    await mainTask($, h)
    await done($, 'applied ' + a)
    await reply()
    await mainTask($, h)
    await done($, 'x')
    expect(h.trace(h.learns()[n + 1]!).feedback).toBe(undefined)
  }
  expect(h.rows().filter((x: any) => x.event === 'rejection_detected').length).toBe(1)
})

test('rejection: a previous-task record older than 6 h is ignored', async ($, on) => {
  const { a } = st8a()
  const h = host(on, { defaultArm: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1' } })
  const t2 = await rejectFlow($, h, 'applied ' + a, async () => {
    const f = `${SDIR}/last-main-applied.json`, rec = JSON.parse(h.files.get(f)!)
    h.put(f, JSON.stringify({ ...rec, at: rec.at - 7 * 3600 }))
    await submit($, 'falsch')
  })
  expect(t2.feedback).toBe(undefined)
})


test('fix 5a: a Bash call with a non-zero exit code is a failed step (trace success false), an interpreted exit is not', async () => {
  const rec = (res: any, isError = false) => toolRec('Bash', { command: 'curl -s http://x' }, res, isError, undefined, 0, 1)
  expect(rec({ stdout: '', stderr: '', interrupted: false, exitCode: 6 }).failed).toBe(true)
  expect(rec({ stdout: '', stderr: '', interrupted: false, exitCode: 6 }).result).toBe('Exit code 6')
  expect(rec({ stdout: '', stderr: '', exit_code: 6 }).failed).toBe(true)
  expect(rec('Exit code 6').failed).toBe(true)
  expect(rec({ stdout: '', stderr: '', exitCode: 1, returnCodeInterpretation: 'No matches found' }).failed).toBe(false)
  expect(rec({ stdout: 'ok', stderr: '', exitCode: 0 }).failed).toBe(false)
  expect(rec({ stdout: 'ok', stderr: '' }).failed).toBe(false)
})

test('render keeps only retrieval_id and count at top level (cli 4.3.0 passes every server field through)', async () => {
  const resp: any = { retrieval_id: 'r1', count: 1, search_params: { top_k: 100 }, tokens_in_response: 4000, local_count: 1,
    session_id: 's', feedback_downvote: true, render_full_pct: 50,
    similar_patterns: [{ id: '11111111-2222-4333-8444-555555555555', content: 'x', domain: 'd' }] }
  expect(Object.keys(renderPatternsDict(resp).dict).sort()).toEqual(['count', 'retrieval_id', 'similar_patterns'])
})

// ---- 8.2.9: the per-prompt check row, the skipped-task record, the wider guards ----

test('8.2.9 a skipped main task (no substantial work) becomes the record: a later rejection hits it, not the older task', async ($, on) => {
  const { a } = st8a()
  const h = host(on, { defaultArm: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1' } })
  await mainTask($, h)
  await done($, 'applied ' + a)
  await mainTask($, h, [])  // no tools: learn_skipped no_substantial_work
  await done($, 'just talking')
  await submit($, 'falsch')
  await mainTask($, h)
  await done($, 'x')
  expect(h.learns().length).toBe(2)
  expect(h.trace(h.learns()[1]!).feedback).toBe(undefined)
  expect(h.rows().find((x: any) => x.event === 'rejection_check' && x.matched === 'falsch')!.failed).toBe('empty_ids')
})

test('8.2.9 every human main prompt logs one text-free rejection_check row', async ($, on) => {
  const { a } = st8a()
  const h = host(on, { defaultArm: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1', ACE_REJECTION_MODEL: '0' } })  // 8.3.0: phrases only (the model path has its own suite)
  await mainTask($, h)
  await done($, 'applied ' + a)
  for (const t of ['mach weiter damit', 'oder sehe ich das falsch ?', 'das ist falsch']) await submit($, t)
  const rows = h.rows().filter((x: any) => x.event === 'rejection_check')
  expect(rows.slice(-3).map((x: any) => [x.matched, x.blocked, x.failed])).toEqual([[null, null, 'no_phrase'], [null, 'falsch', 'no_phrase'], ['das ist falsch', null, null]])
  expect(rows.slice(-3).every((x: any) => x.prev_ids === 1 && Number.isInteger(x.chars))).toBe(true)
  expect(JSON.stringify(rows).includes('mach weiter') || JSON.stringify(rows).includes('sehe ich')).toBe(false)
})

test('8.2.9 rejection_check failed conditions: prev_stale, too_long, switch_off', async ($, on) => {
  const { a } = st8a()
  const h = host(on, { defaultArm: true, noDedupe: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '0' } })
  await submit($, 'falsch')                                 // no previous record
  await submit($, 'x.\n' + 'x '.repeat(199) + 'falsch')         // a long message, the phrase only on a later line (8.4.5: the head is the first line, no length)
  await mainTask($, h)
  await done($, 'applied ' + a)
  await submit($, 'falsch')                                 // switch off
  const mine = h.rows().filter((x: any) => x.event === 'rejection_check' && x.chars !== [...HUMAN].length)  // mainTask's own prompt logs a row too
  expect(mine.map((x: any) => x.failed)).toEqual(['prev_stale', 'too_long', 'switch_off'])
})

test('8.2.9 a main Stop without task state (e.g. a task-notification turn) keeps the previous record: the rejection still downvotes it', async ($, on) => {
  const { a, log } = st8a()
  const h = host(on, { defaultArm: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1' } })
  await mainTask($, h)
  await done($, 'applied ' + a)
  await done($, 'notified')  // the state is gone: no new record
  await submit($, 'falsch')
  await h.clock.advance(1); await flushRejections()  // the detached send
  await mainTask($, h)
  await done($, 'x')
  expect(h.trace(h.learns()[1]!).feedback).toBe(undefined)
  expect(voteTrace(h).feedback).toEqual({ kind: 'downvote', applied_log_ids: [log], detect_source: 'phrase' })
})
