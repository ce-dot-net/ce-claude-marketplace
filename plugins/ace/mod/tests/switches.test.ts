// ACE mod suite, server switches: render_full_pct kill switch, user rejection -> downvote. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S100 from './fixtures/search_100.ts'
import S8 from './fixtures/search_8.ts'
import SEDGE from './fixtures/search_edge.ts'
import G from './fixtures/golden.ts'
import USED_CASES from './fixtures/used_cases.ts'
import { pyLoads } from '../lib/pyjson.ts'
import { renderPatternsDict } from '../lib/render.ts'
import { renderCohort } from '../lib/cohort.ts'
import { hasSubstantialWork, toolRec } from '../lib/trace.ts'
import { evalStats, usedPatternIds, toolHaystack } from '../lib/evidence.ts'
import { PRIVATE_WRITE_SH } from '../lib/sh.ts'
import { statusLine, learnLine } from '../ui/status.ts'
import { flushRejections } from '../handlers/prompt.ts'
import { CWD, EVAL_REQ, FULL_PCT, HOME, HUMAN, LOCAL_CLI, LOCKED, MALFORMED, MIN, PDIR, PLACEHOLDER, PRJ, PROOT, REAL, REL, ROOT, SDIR, SECOND, SID, UUID4, bodyOf, bound, cliOf, cmd, done, dsSearches, execRow, host, mainTask, ranked, rejectFlow, settle, shownOf, spawn, st8a, submit, voteTrace, withPct } from './helpers.ts'
import type { Opts, Run, SearchAnswer } from './helpers.ts'

// 8.4.5: the full arm and its render_full_pct switch are gone (tests/full_removed.test.ts pins that they have no effect).

// the rejection judge (lib/rejection.ts), stubbed: a reject at 0.93 for REPLY (made-up words), neutral for anything else (mainTask's own prompt)
const REPLY = 'plomvar the helper again'
const REJECT = (r: any) => ({ isAnswered: true, text: JSON.stringify(String(r.prompt).includes('<user_message>\n' + REPLY + '\n') ? { label: 'reject', confidence: 0.93 } : { label: 'neutral', confidence: 0.9 }) })
const MODEL_DOWN = (log: number) => ({ kind: 'downvote', applied_log_ids: [log], detect_source: 'model', model_conf: 0.93 })

test('rejection + previous evidenced ids + gate on -> feedback downvote on its own queued trace, once', async ($, on) => {
  const { a, log } = st8a()
  const h = host(on, { defaultArm: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1' }, model: REJECT })
  const t2 = await rejectFlow($, h, 'applied ' + a, () => submit($, REPLY))
  expect(t2.feedback).toEqual(MODEL_DOWN(log))
  expect(h.trace(h.learns()[0]!).feedback).toBe(undefined)
  const row = h.rows().find((x: any) => x.event === 'rejection_detected')!
  expect([row.detect_source, row.downvote_sent, row.prev_task?.length]).toEqual(['model', true, 8])
  expect(JSON.stringify(row).includes(HUMAN)).toBe(false)
  await mainTask($, h)
  await done($, 'third')
  expect(h.trace(h.learns()[2]!).feedback).toBe(undefined)
})

test('rejection with a real (sub-second) clock: the stored seconds stamp is a float and must still read as fresh', async ($, on) => {
  const { a, log } = st8a()
  const h = host(on, { defaultArm: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1' }, model: REJECT })
  await h.clock.advance(1234)  // clock no longer on a whole second: `now / 1000` is a float, which pyLoads reads as a PyFloat
  const t2 = await rejectFlow($, h, 'applied ' + a, () => submit($, REPLY))
  expect(t2.feedback).toEqual(MODEL_DOWN(log))
})

test('rejection: gate off (default) -> nothing; the server gate in a search response turns it on', async ($, on) => {
  const { a } = st8a()
  let gate: boolean | undefined
  const h = host(on, { defaultArm: true, mockClock: true, noDedupe: true, model: REJECT, search: () => { const o = JSON.parse(S8); if (gate !== undefined) o.feedback_downvote = gate; return { stdout: JSON.stringify(o) } } })
  expect((await rejectFlow($, h, 'applied ' + a, () => submit($, REPLY))).feedback).toBe(undefined)
  expect(h.rows().filter((x: any) => x.event === 'rejection_check' && x.chars === [...REPLY].length).map((x: any) => x.failed)).toEqual(['switch_off'])  // the gate runs before the judge
  gate = true
  await mainTask($, h)  // this search stores the gate
  await done($, 'applied ' + a)
  gate = undefined      // missing field keeps it
  await submit($, REPLY)
  await h.clock.advance(1); await flushRejections()  // the detached send
  await mainTask($, h)
  await done($, 'x')
  expect(h.trace(h.learns()[3]!).feedback).toBe(undefined)
  expect(voteTrace(h).feedback?.kind).toBe('downvote')
})

test('rejection: no previous evidenced ids, a machine prompt or a slash command -> nothing', async ($, on) => {
  const { a } = st8a()
  const h = host(on, { defaultArm: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1' }, model: REJECT })
  expect((await rejectFlow($, h, 'done', () => submit($, REPLY))).feedback).toBe(undefined)
  expect(h.rows().filter((x: any) => x.event === 'rejection_check' && x.chars === [...REPLY].length).map((x: any) => x.failed)).toEqual(['empty_ids'])
  for (const reply of [() => submit($, REPLY, 'task-notification'),
    () => $.prompt.submit({ text: '/review ' + REPLY, wait: false, origin: { kind: 'composer' }, command: { name: 'review', args: REPLY } } as any)]) {
    const n = h.learns().length
    await mainTask($, h)
    await done($, 'applied ' + a)
    await reply()
    await h.clock.advance(1); await flushRejections()
    await mainTask($, h)
    await done($, 'x')
    expect(h.trace(h.learns()[n + 1]!).feedback).toBe(undefined)
  }
  expect([h.rows().filter((x: any) => x.event === 'rejection_detected').length, voteTrace(h).feedback]).toEqual([0, undefined])
})

test('rejection: a previous-task record older than 6 h is ignored', async ($, on) => {
  const { a } = st8a()
  const h = host(on, { defaultArm: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1' }, model: REJECT })
  const t2 = await rejectFlow($, h, 'applied ' + a, async () => {
    const f = `${SDIR}/last-main-applied.json`, rec = JSON.parse(h.files.get(f)!)
    h.put(f, JSON.stringify({ ...rec, at: rec.at - 7 * 3600 }))
    await submit($, REPLY)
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
  await submit($, REPLY)
  await mainTask($, h)
  await done($, 'x')
  expect(h.learns().length).toBe(2)
  expect(h.trace(h.learns()[1]!).feedback).toBe(undefined)
  expect(h.rows().find((x: any) => x.event === 'rejection_check' && x.chars === [...REPLY].length)!.failed).toBe('empty_ids')
})

test('8.2.9 every human main prompt logs one text-free rejection_check row', async ($, on) => {
  const { a } = st8a()
  const h = host(on, { defaultArm: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1', ACE_REJECTION_MODEL: '0' } })  // no judge (the model path has its own suite)
  await mainTask($, h)
  await done($, 'applied ' + a)
  for (const t of ['plomvar weiter damit', 'oder treskel ich das ?', 'unbarid fesk']) await submit($, t)
  const rows = h.rows().filter((x: any) => x.event === 'rejection_check')
  expect(rows.slice(-3).map((x: any) => [x.failed, 'matched' in x, 'blocked' in x])).toEqual([['judge_off', false, false], ['judge_off', false, false], ['judge_off', false, false]])
  expect(rows.slice(-3).every((x: any) => x.prev_ids === 1 && Number.isInteger(x.chars))).toBe(true)
  expect(JSON.stringify(rows).includes('plomvar') || JSON.stringify(rows).includes('treskel')).toBe(false)
})

test('8.2.9 a judge hit logs one text-free rejection_check row of an exact shape (reject at 0.8)', async ($, on) => {
  const { a } = st8a()
  const AT = (r: any) => ({ isAnswered: true, text: JSON.stringify(String(r.prompt).includes('<user_message>\n' + REPLY + '\n') ? { label: 'reject', confidence: 0.8 } : { label: 'neutral', confidence: 0.9 }) })
  const h = host(on, { defaultArm: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1' }, model: AT })
  await mainTask($, h)
  await done($, 'applied ' + a)
  await submit($, REPLY)
  await h.clock.advance(1); await flushRejections()
  const hit = h.rows().filter((x: any) => x.event === 'rejection_check' && x.chars === [...REPLY].length)
  // every field the row carries now (matched / blocked are gone with the phrase lists, by design)
  expect(hit).toEqual([{ timestamp: '2027-01-15T08:00:00.001Z', event: 'rejection_check', chars: [...REPLY].length, failed: null, prev_age_s: 0, prev_ids: 1, session_id: SID,
    shown_count: 0, evidenced_count: 1, vote_scope: null, detect_source: 'model', model_reject: true, model_conf: 0.8, model_ms: 0, model_label: 'reject',
    reaction_id: expect.any(String), target_kind: 'evidenced', target_state: 'final', interactive: null, source: 'mod' }])
  expect(hit[0].reaction_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  expect(JSON.stringify(h.rows().filter((x: any) => x.event === 'rejection_check')).includes('plomvar')).toBe(false)
})

test('8.2.9 rejection_check failed conditions: prev_stale (also for a long text of several lines: there is no too_long), switch_off', async ($, on) => {
  const { a } = st8a()
  const h = host(on, { defaultArm: true, noDedupe: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '0' } })
  await submit($, REPLY)                                    // no previous record
  await submit($, 'x.\n' + 'x '.repeat(199) + REPLY)          // a long message of two lines, no previous record
  await mainTask($, h)
  await done($, 'applied ' + a)
  await submit($, REPLY)                                    // switch off
  const mine = h.rows().filter((x: any) => x.event === 'rejection_check' && x.chars !== [...HUMAN].length)  // mainTask's own prompt logs a row too
  expect(mine.map((x: any) => x.failed)).toEqual(['prev_stale', 'prev_stale', 'switch_off'])
})

test('8.2.9 a main Stop without task state (e.g. a task-notification turn) keeps the previous record: the rejection still downvotes it', async ($, on) => {
  const { a, log } = st8a()
  const h = host(on, { defaultArm: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1' }, model: REJECT })
  await mainTask($, h)
  await done($, 'applied ' + a)
  await done($, 'notified')  // the state is gone: no new record
  await submit($, REPLY)
  await h.clock.advance(1); await flushRejections()  // the detached send
  await mainTask($, h)
  await done($, 'x')
  expect(h.trace(h.learns()[1]!).feedback).toBe(undefined)
  expect(voteTrace(h).feedback).toEqual(MODEL_DOWN(log))
})
