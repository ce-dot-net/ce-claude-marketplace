// 8.4.5 vote_scope: a vote on the INJECTED set of the last answer ("shown") when nothing was evidenced; evidenced ids stay primary.
// ONLY while the search answer advertises `supports: [.., "vote_scope"]` (stored per org/project like feedback_unresolved; no env knob),
// for manual (/ace-up /ace-down, band u/d) and automatic (phrase, upvote phrase, model) votes alike: today's server books EVERY id in
// feedback.applied_log_ids as applied. Without it: 8.4.5 exactly (evidenced ids only, no marker). With it: shown votes carry
// vote_scope 'shown' (at most 20 ids, display order), evidenced votes 'evidenced'.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { PRJ, ROOT, SDIR, done, host, mainTask, st8a, submit, voteTrace } from './helpers.ts'
import { T0S } from './vote_scenarios.ts'
import { flushRejections } from '../handlers/prompt.ts'
import { VOTE_SCOPE_FILE, serverVoteScope, switchFileFor } from '../lib/cohort.ts'

const CAP_FILE = `${ROOT}/${switchFileFor(VOTE_SCOPE_FILE, 'org_t', PRJ)}`
const CAP_ON = { [CAP_FILE]: JSON.stringify({ on: true, at: T0S, org: 'org_t', project: PRJ }) }
const base = (cap: boolean, o: any = {}) => ({ defaultArm: true, noDedupe: true, mockClock: true, search: () => ({ stdout: cap ? JSON.stringify({ ...JSON.parse(S8), supports: ['vote_scope'] }) : S8 }),
  env: { ACE_FEEDBACK_DOWNVOTE: '1', ACE_FEEDBACK_UPVOTE: '1', ...(o.env ?? {}) }, files: cap ? CAP_ON : {} })
const settle = async (h: any) => { await h.clock.advance(1); await flushRejections(); for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 1)) }
const PD = `${SDIR}/pending-downvote.json`, PU = `${SDIR}/pending-upvote.json`
// previous task (evidenced: 'applied <pattern>' | shown only: 'done'), a manual or automatic vote, the next main task: its trace
async function flow($: any, h: any, evid: boolean, vote: (h: any) => Promise<unknown>) {
  const { a } = st8a()
  await mainTask($, h); await done($, evid ? 'applied ' + a : 'done'); await settle(h)
  await vote(h); await settle(h)
  const pending = JSON.parse(h.wrote.get(PD) ?? h.wrote.get(PU) ?? 'null'), fb = voteTrace(h).feedback  // the vote as written, and its own trace (sent at once)
  await mainTask($, h); await done($, 'did something else'); await settle(h)
  if (h.trace(h.learns()[h.learns().length - 1]!).feedback !== undefined) throw new Error('a learn trace carried a vote')
  return { pending, fb }
}
const manual = ($: any) => async () => { await $.command.run({ command: 'ace-down', args: '' }) }
const auto = ($: any) => async () => { await submit($, 'das ist falsch') }

test('serverVoteScope: supports includes "vote_scope"; absent key -> undefined; anything else false', () => {
  expect(serverVoteScope({ supports: ['x', 'vote_scope'] })).toBe(true)
  for (const v of [[], ['vote_scope_x'], 'vote_scope', null, true]) expect(serverVoteScope({ supports: v })).toBe(false)
  expect([serverVoteScope({}), serverVoteScope(null)]).toEqual([undefined, undefined])
})

for (const cap of [false, true]) {
  test(`manual, shown only, capability ${cap}: ${cap ? 'voted on the shown set, pending + wire carry vote_scope shown' : 'nothing to vote on, no file, no feedback'}`, async ($, on) => {
    const h = host(on, base(cap)); await $.session.start({ cwd: '/proj', surface: null, isInteractive: true } as any)
    const { log } = st8a()
    const { pending, fb } = await flow($, h, false, manual($))
    if (!cap) return void expect([pending, fb]).toEqual([null, undefined])
    expect(pending.vote_scope).toBe('shown')
    expect(fb).toEqual({ kind: 'downvote', applied_log_ids: expect.arrayContaining([log]), vote_scope: 'shown', detect_source: 'ui' })
  })
  test(`manual, evidenced, capability ${cap}: ids evidenced; marker on the wire only with the capability`, async ($, on) => {
    const h = host(on, base(cap)); await $.session.start({ cwd: '/proj', surface: null, isInteractive: true } as any)
    const { log } = st8a()
    const { pending, fb } = await flow($, h, true, manual($))
    expect(pending.vote_scope).toBe(undefined)
    expect(fb).toEqual({ kind: 'downvote', applied_log_ids: [log], ...(cap ? { vote_scope: 'evidenced' } : {}), detect_source: 'ui' })
  })
  test(`automatic phrase, evidenced, capability ${cap}: marker only with the capability`, async ($, on) => {
    const h = host(on, base(cap)); await $.session.start({ cwd: '/proj', surface: null, isInteractive: true } as any)
    const { log } = st8a()
    const { fb } = await flow($, h, true, auto($))
    expect(fb).toEqual({ kind: 'downvote', applied_log_ids: [log], ...(cap ? { vote_scope: 'evidenced' } : {}), detect_source: 'phrase' })
  })
  test(`automatic phrase, shown only, capability ${cap}: ${cap ? 'downvotes the shown set (vote_scope shown)' : 'nothing (a "nein" never downvotes patterns nobody used)'}`, async ($, on) => {
    const h = host(on, base(cap)); await $.session.start({ cwd: '/proj', surface: null, isInteractive: true } as any)
    const { log } = st8a()
    const { pending, fb } = await flow($, h, false, auto($))
    if (!cap) return void expect([pending, fb]).toEqual([null, undefined])
    expect(pending.vote_scope).toBe('shown')
    expect(fb).toEqual({ kind: 'downvote', applied_log_ids: expect.arrayContaining([log]), vote_scope: 'shown', detect_source: 'phrase' })
  })
  test(`automatic upvote phrase, shown only, capability ${cap}`, async ($, on) => {
    const h = host(on, base(cap)); await $.session.start({ cwd: '/proj', surface: null, isInteractive: true } as any)
    const { fb } = await flow($, h, false, async () => { await submit($, 'Perfekt, danke!') })
    if (!cap) expect(fb).toBe(undefined)
    else expect(fb).toEqual({ kind: 'upvote', applied_log_ids: expect.any(Array), vote_scope: 'shown', detect_source: 'phrase' })
  })
}

test('capability ON, 30 patterns injected, none evidenced: the shown vote keeps the first 20 in display order', async ($, on) => {
  const many = () => { const o = JSON.parse(S8); o.supports = ['vote_scope']; o.similar_patterns = Array.from({ length: 30 }, (_, i) => ({ id: `ctx-30000000${String(i).padStart(2, '0')}-ab00`, content: `p${i}`, domain: 'd', confidence: 0.5, bandit_rank: i + 1, match_factors: { semantic_score: 0.5 /* 8.4.12: else the gate shows the top one only */, retrieval_log_id: 500 + i } })); return { stdout: JSON.stringify(o) } }
  const h = host(on, { ...base(true), search: many }); await $.session.start({ cwd: '/proj', surface: null, isInteractive: true } as any)
  const { fb } = await flow($, h, false, manual($))
  expect(fb.applied_log_ids).toEqual(Array.from({ length: 20 }, (_, i) => 500 + i))
  expect(fb.vote_scope).toBe('shown')
})

test('the top-level trace applied_log_ids is never filled from the shown set', async ($, on) => {
  const h = host(on, base(true)); await $.session.start({ cwd: '/proj', surface: null, isInteractive: true } as any)
  await mainTask($, h); await done($, 'done'); await settle(h)
  expect(h.trace(h.learns()[0]!).applied_log_ids).toEqual([])
})
