// 8.4.12 (LOG ONLY): the relevance log says how the scores of the pool fell. `search` / `domain_shift` rows carry score_ref, pool_n and score_profile =
// per pool row [rank, score / ref (4 decimals, null without a score), shown 0/1] over the shown rows plus the next 40 (a bounded diagnostic window, not a
// rule); the learn_dispatched row carries applied_profile = per applied lesson [rank, ratio, retrieval_id[0..8]]. Numbers only, ids only as the integer
// retrieval_log_id in the state. All data below is invented. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import G from './fixtures/golden.ts'
import { PROFILE_AFTER, renderBudget } from '../lib/render.ts'
import { appliedProfile, mergeState, shownScoresOf, shownUpdate } from '../lib/state.ts'
import { done, host, mainTask, TAIL } from './helpers.ts'

const id = (i: number) => `ctx-${1000000000 + i}-aaaa`
const pat = (i: number, score?: number | null, o: any = {}) => ({ id: id(i), content: `Lesson ${i} about tool-${i}.`, section: 'strategies_and_hard_rules', domain: 'd', confidence: 0.5,
  match_factors: { bandit_rank: o.rank ?? i + 1, ...(score === undefined || score === null ? {} : { semantic_score: score }), ...(o.rr === undefined ? {} : { rerank_score: o.rr }), retrieval_log_id: 100 + i } })
const render = (pats: any[]) => renderBudget({ retrieval_id: 'ret-1', count: pats.length, similar_patterns: pats }, 'ace-patterns', 'agent-type="main"', TAIL)

test('profile: ratios to the first valid score, shown flags follow the filter, hidden rows inside the gaps are a COUNT, pool_n counts the valid rows', () => {
  const r = render([pat(0, 1.0), pat(1, 0.97), pat(2, 0.5), pat(3, 0.96)])
  expect(r.profile).toEqual({ score_ref: 1, pool_n: 4, hidden_in_gaps_n: 0, score_profile: [[1, 1, 1, 0], [2, 0.97, 1, 0], [3, 0.5, 1, 0], [4, 0.96, 1, 0]] })  // 8.4.13: no ratio, all shown
  const tail = render([pat(0, 1.0), pat(1, 0.5, { rr: 0.4 }), pat(2, 0.4)])  // rerank mode: only the reranked row is shown, the others are the hidden / after rows
  expect(tail.profile).toEqual({ score_ref: 1, pool_n: 3, hidden_in_gaps_n: 1, score_profile: [[2, 0.5, 1, 1], [3, 0.4, 0, 0]] })
})
test('profile: the 4th number per row is the rerank flag (0/1); gate_mode rerank logs the reranked rows as shown', () => {
  const r = render([pat(0, 0.1, { rr: 0.9 }), pat(1, 0.9), pat(2, 0.5, { rr: 0.7 })])
  expect(r.profile).toEqual({ score_ref: 0.1, pool_n: 3, hidden_in_gaps_n: 1, score_profile: [[1, 1, 1, 1], [3, 5, 1, 1]] })
})
test('profile: a missing score is a null ratio (and shown), rank 1 below a later row gives ratios above 1', () => {
  expect(render([pat(0, 0.8), pat(1, undefined), pat(2, 0.4)]).profile).toEqual({ score_ref: 0.8, pool_n: 3, hidden_in_gaps_n: 0, score_profile: [[1, 1, 1, 0], [2, null, 1, 0], [3, 0.5, 1, 0]] })
  expect(render([pat(0, 0.7), pat(1, 0.9)]).profile).toEqual({ score_ref: 0.7, pool_n: 2, hidden_in_gaps_n: 0, score_profile: [[1, 1, 1, 0], [2, 1.2857, 1, 0]] })
})
test('profile: no valid reference (fallback): ratios null, every row shown (no top1 mode)', () => {
  expect(render([pat(0, undefined), pat(1, 0)]).profile).toEqual({ score_ref: null, pool_n: 2, hidden_in_gaps_n: 0, score_profile: [[1, null, 1, 0], [2, null, 1, 0]] })
})
test('profile: a bounded window: the shown rows plus the next 40 (steep and flat pools of 100)', () => {
  const steep = render(Array.from({ length: 100 }, (_, i) => pat(i, i < 3 ? 1.0 : 0.1, { rr: i < 3 ? 0.9 : undefined })))
  expect([steep.shown, steep.profile.pool_n, steep.profile.score_profile.length, steep.profile.score_profile.slice(0, 4).map((x: any) => x[2])]).toEqual([3, 100, 3 + PROFILE_AFTER, [1, 1, 1, 0]])
  const flat = render(Array.from({ length: 100 }, (_, i) => pat(i, 0.8 - i * 0.001, { rr: i < 41 ? 0.9 : undefined })))
  expect([flat.shown, flat.profile.score_profile.length]).toEqual([41, 81])  // the 40 rows after the last shown one are in the window
  expect(render(Array.from({ length: 100 }, (_, i) => pat(i, 0.8 - i * 0.001))).profile.score_profile.length).toBe(100)  // fallback: every row shown, no rows after
})
test('profile: the rank is the pool order by bandit_rank, not the arrival order', () => {
  expect(render([pat(0, 0.5, { rank: 3 }), pat(1, 0.9, { rank: 1 }), pat(2, 0.8, { rank: 2 })]).profile.score_profile.map((x: any) => x[0])).toEqual([1, 2, 3])
})
test('state: shown_scores per retrieval_id (log id, rank, ratio), merged by log id; applied_profile reads two searches of one task', () => {
  const a = render([pat(0, 1.0), pat(1, 0.96)]), b = render([pat(5, 0.6), pat(6, 0.58)])
  let st = mergeState(undefined, { ids: a.ids, rlog: a.rlog, retrievalId: 'aaaaaaaa-1111', shown: shownUpdate('aaaaaaaa-1111', a), scores: shownScoresOf(a), tsid: 't' })
  st = mergeState(st, { ids: b.ids, rlog: b.rlog, shown: shownUpdate('bbbbbbbb-2222', b), scores: shownScoresOf(b), tsid: 't' })
  expect(st.shown_scores).toEqual({ 'aaaaaaaa-1111': [[100, 1, 1], [101, 2, 0.96]], 'bbbbbbbb-2222': [[105, 6, 1], [106, 7, 0.9667]] })
  expect(appliedProfile(st.shown_scores, [101, 105, 999])).toEqual([[2, 0.96, 'aaaaaaaa'], [6, 1, 'bbbbbbbb']])
  expect(Object.keys(st).slice(-1)).toEqual(['shown_scores'])  // mod-only, last
  expect(JSON.stringify(st.shown_scores).includes('Lesson')).toBe(false)
})
test('state: replayed rows (a re-inject copy of a search that showed nothing fresh) keep their score entry for the retrieval that showed them', () => {
  const copy = render([pat(0, 1.0), pat(1, 0.95)])
  const st = mergeState(undefined, { ids: [], rlog: copy.rlog, retrievalId: 'rrrrrrrr-1', shown: undefined, scores: shownScoresOf(copy), tsid: 't' })
  expect(st.shown_scores).toEqual({ 'rrrrrrrr-1': [[100, 1, 1], [101, 2, 0.95]] })
  expect(appliedProfile(st.shown_scores, [101])).toEqual([[2, 0.95, 'rrrrrrrr']])
})
test('state: shown_scores is bounded by relevance of use: a re-logged lesson drops its old log id, an emptied retrieval is dropped, a live one is the same array (no clone)', () => {
  let st: any
  const first = (k: number) => ({ ids: [id(0), id(1)], rlog: { [id(0)]: 1000 + 10 * k, [id(1)]: 1001 + 10 * k }, retrievalId: `ret-${k}`, tsid: 't', shown: { retrieval_id: `ret-${k}`, log_ids: [1000 + 10 * k, 1001 + 10 * k] },
    scores: [[1000 + 10 * k, 1, 1], [1001 + 10 * k, 2, 0.95]] as any })
  for (let k = 0; k < 1000; k++) st = mergeState(st, first(k))
  expect(Object.keys(st.shown_scores)).toEqual(['ret-999'])  // 1,000 searches re-logged the same two lessons: only the live one stays
  const other = mergeState(st, { ids: [id(5)], rlog: { [id(5)]: 77 }, retrievalId: 'ret-x', tsid: 't', shown: { retrieval_id: 'ret-x', log_ids: [77] }, scores: [[77, 1, 1]] })
  expect(other.shown_scores['ret-999']).toBe(st.shown_scores['ret-999'])  // the untouched entry is not cloned
  expect(Object.keys(other.shown_scores)).toEqual(['ret-999', 'ret-x'])
})

const nums = (v: unknown): boolean => Array.isArray(v) ? v.every(nums) : v === null || typeof v === 'number'
test('main prompt row: score_ref / pool_n / score_profile are numbers only; the learn row has applied_profile of the applied lesson', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), env: { ACE_RENDER_FULL_PCT: '0' }, defaultArm: true })
  const st8 = JSON.parse(G.state_main_8), used = Object.keys(st8.retrieval_log_ids)[1]!
  await mainTask($, h)
  await done($, 'followed ' + used)
  const row = h.rows().find((x: any) => x.event === 'search' && x.hook === 'UserPromptSubmit')
  expect([typeof row.score_ref, typeof row.pool_n, nums(row.score_profile), row.score_profile.length > 0]).toEqual(['number', 'number', true, true])
  expect(row.score_profile.every((x: any) => x.length === 4 && (x[2] === 0 || x[2] === 1) && (x[3] === 0 || x[3] === 1))).toBe(true)
  const ld = h.rows().find((x: any) => x.event === 'learn_dispatched')
  expect(ld.applied_profile.length).toBe(1)
  expect([nums(ld.applied_profile.map((x: any) => x.slice(0, 2))), ld.applied_profile[0][2]]).toEqual([true, JSON.parse(S8).retrieval_id.slice(0, 8)])
})
test('control arm: nothing is rendered, so no profile is logged and no applied_profile', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), env: { ACE_AB_CONTROL_PCT: '100' }, defaultArm: false })
  await mainTask($, h)
  await done($, 'done')
  const row = h.rows().find((x: any) => x.event === 'search' && x.hook === 'UserPromptSubmit')
  expect(row).toBeDefined()
  expect(['score_profile' in row, 'pool_n' in row]).toEqual([false, false])
  expect(h.rows().filter((x: any) => x.event === 'learn_dispatched').every((x: any) => !('applied_profile' in x))).toBe(true)
})
