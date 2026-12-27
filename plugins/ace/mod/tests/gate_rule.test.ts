// 8.4.12: the relevance gate is the SERVER'S RELEVANCE MODEL. PRIMARY: every row that carries a rerank_score (match_factors.rerank_score, a finite number) is shown
// in server (bandit_rank) order, no ratio on top; rows without one are not shown in this mode. FALLBACK (no row carries one), since 8.4.13:
// NO ratio: every valid-id row in server order, up to the ceiling (no top1 mode either).
// The 95,000-char ceiling is the only volume bound. Also: admission is per ROW (a duplicate id renders once, the first occurrence wins), a float tie at the
// ratio is shown, the log profile is bounded. All data below is invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import * as R from '../lib/render.ts'
import { CEILING, PROFILE_AFTER, renderBudget, renderAction, reduceForCache, withoutIds, sortedRows } from '../lib/render.ts'
import { PyFloat, pyDumps, pyLoads, sanitizeResp } from '../lib/pyjson.ts'
import { TAIL } from './helpers.ts'
import { searchRow } from '../io/log.ts'

const id = (i: number) => `ctx-${1000000000 + i}-aaaa`
const pat = (i: number, score?: number | null, o: any = {}) => ({ id: o.id ?? id(i), content: o.content ?? `Lesson ${i}: run \`tool-${i}\` before the commit.`, section: 'strategies_and_hard_rules', domain: 'invented-domain',
  confidence: 0.5, helpful: 2, harmful: 1, match_factors: { bandit_rank: o.rank ?? i + 1, ...(score === undefined || score === null ? {} : { semantic_score: score }),
    ...(o.rr === undefined ? {} : { rerank_score: o.rr }), retrieval_log_id: 100 + i } })
const resp = (pats: any[]) => ({ retrieval_id: 'ret-gr', count: pats.length, similar_patterns: pats })
const render = (pats: any[]) => renderBudget(resp(pats), 'ace-patterns', 'agent-type="main"', TAIL)
const shown = (r: any) => (r.ids as string[]).map(x => Number(x.slice(4, 14)) - 1000000000)

test('constants: the ceiling is 95,000 and there is no fallback ratio any more', () => { expect(CEILING).toBe(95000); expect('GATE_RATIO_FALLBACK' in R).toBe(false) })

// ---- primary: rerank_score ----
test('rerank_score on rows 1..20, none after: exactly those 20 rows, whatever their cosine ratios', () => {
  const pats = Array.from({ length: 60 }, (_, i) => pat(i, i < 20 ? 0.9 - 0.04 * i : 0.99, { rr: i < 20 ? 0.9 - 0.01 * i : undefined }))  // rows 21+ have the HIGHEST cosine
  const r = render(pats)
  expect(shown(r)).toEqual(Array.from({ length: 20 }, (_, i) => i))
  expect([r.gate.mode, r.gate.ratio, r.gate.admitted, r.gate.fallback, r.total]).toEqual(['rerank', null, 20, false, 60])
})
test('rank 1 with the LOWEST cosine of the reranked rows is shown (no ratio on top)', () => {
  expect(shown(render([pat(0, 0.05, { rr: 0.9 }), pat(1, 0.9, { rr: 0.8 }), pat(2, 0.95, { rr: 0.7 })]))).toEqual([0, 1, 2])
})
test('reranked rows interleaved with unreranked rows: only the rows that carry it, in server order', () => {
  expect(shown(render([pat(0, 0.9), pat(1, 0.9, { rr: 0.5 }), pat(2, 0.9), pat(3, 0.1, { rr: 0.4 }), pat(4, 0.9, { rr: 0.3 })]))).toEqual([1, 3, 4])
})
test('rerank_score on a non-prefix only (rows 3..4): those rows, not rank 1', () => {
  expect(shown(render([pat(0, 0.9), pat(1, 0.9), pat(2, 0.9, { rr: 0.2 }), pat(3, 0.9, { rr: 0.1 })]))).toEqual([2, 3])
})
test('"carries" = a finite number: 0 counts, null / NaN / a string / a bool do not', () => {
  expect(shown(render([pat(0, 0.9, { rr: 0 }), pat(1, 0.9, { rr: 0.4 })]))).toEqual([0, 1])
  const none = render([pat(0, 1.0, { rr: null }), pat(1, 0.2, { rr: Number.NaN }), pat(2, 0.95, { rr: '0.9' }), pat(3, 0.95, { rr: true })])
  expect([none.gate.mode, shown(none)]).toEqual(['cosine_fallback', [0, 1, 2, 3]])  // no ratio: 0.2 shown too
})
test('a PyFloat rerank_score (read back from a file) carries too', () => {
  const r = render([pat(0, 0.9, { rr: new PyFloat(0.5) }), pat(1, 0.9)])
  expect(shown(r)).toEqual([0])
})
test('the ceiling cuts huge reranked lessons at a prefix', () => {
  const big = 'x'.repeat(30000)
  const r = render([0, 1, 2, 3, 4].map(i => pat(i, 0.5, { rr: 0.9 - 0.01 * i, content: big })))
  expect(shown(r)).toEqual([0, 1, 2])
  expect(r.context.length).toBeLessThanOrEqual(CEILING)
  expect([r.gate.admitted, r.shown]).toEqual([5, 3])
})
test('the compact block (the action search; the removed domain shift used it too) uses the same rule; a deduped list keeps the pool rule', () => {
  const pool = resp([pat(0, 1.0, { rr: 0.9 }), pat(1, 0.1, { rr: 0.8 }), pat(2, 0.98), pat(3, 0.8, { rr: 0.7 })])
  const dd = withoutIds(pool, new Set([id(0)]))
  const r = renderAction(dd, 'run', '', undefined, pool)
  expect([shown(r), r.total, r.gate.mode]).toEqual([[1, 3], 3, 'rerank'])
})
test('the cached prefix renders the SAME rows as the fresh search (rerank and fallback pools), also with dedupe, and the same profile', () => {
  const pools = [
    resp([pat(0, 1.0, { rr: 0.9 }), pat(1, 0.65), pat(2, 0.98, { rr: 0.7 }), pat(3, 0.3), pat(4, 0.75, { rr: 0.2 }), pat(5, undefined), pat(6, 0.69), pat(7, 0.71)]),
    resp([pat(0, 1.0), pat(1, 0.65), pat(2, 0.98), pat(3, 0.3), pat(4, 0.95), pat(5, undefined), pat(6, 0.89), pat(7, 0.91)]),
  ]
  for (const big of pools) {
    const cached = sanitizeResp(pyLoads(pyDumps(reduceForCache(sanitizeResp(pyLoads(pyDumps(big)))))))
    for (const seen of [new Set<string>(), new Set([id(0)]), new Set([id(2), id(5)])]) {
      const a = renderAction(withoutIds(big, seen), 'run', '', undefined, big), b = renderAction(withoutIds(cached, seen), 'run', '', undefined, cached)
      expect([b.ids, b.total, b.gate, b.context, b.profile, b.shownScores]).toEqual([a.ids, a.total, a.gate, a.context, a.profile, a.shownScores])
    }
    expect(sortedRows(cached).length).toBe(big === pools[0] ? 3 : 8)  // the rerank pool stores its 3 reranked rows; the fallback pool every row (well below the ceiling)
  }
})

// ---- fallback: no rerank_score anywhere -> every valid row, server order, no ratio ----
test('no rerank anywhere: every row in server order, a 0.85 dip or a 0.1 score hides nothing', () => {
  const r = render([pat(0, 1.0), pat(1, 0.99), pat(2, 0.85), pat(3, 0.97), pat(4, 0.1)])
  expect([shown(r), r.gate.mode, r.gate.ratio]).toEqual([[0, 1, 2, 3, 4], 'cosine_fallback', null])
  expect([r.gate.admitted, r.total, r.gate.fallback]).toEqual([5, 5, false])
})
test('fallback: rows without a valid score are shown too, missing is counted', () => {
  const r = render([pat(0, 0.8), pat(1, 0.1), pat(2, undefined), pat(3, 0.79), pat(4, null), pat(5, 0.2)])
  expect(shown(r)).toEqual([0, 1, 2, 3, 4, 5])
  expect([r.gate.admitted, r.gate.missing, r.gate.fallback]).toEqual([6, 2, false])
})
test('fallback with no score at all or zero scores: still every row (no top1 mode)', () => {
  const a = render([pat(0, undefined), pat(1, undefined)]), b = render([pat(0, 0, { rank: 2 }), pat(1, 0, { rank: 1 })])
  expect([shown(a), a.gate.admitted, a.gate.fallback, a.gate.mode]).toEqual([[0, 1], 2, false, 'cosine_fallback'])
  expect([shown(b), b.gate.admitted, b.gate.fallback]).toEqual([[1, 0], 2, false])
})
test('fallback: the ceiling still cuts a huge pool at a prefix', () => {
  const big = 'x'.repeat(30000)
  const r = render([0, 1, 2, 3, 4].map(i => pat(i, 0.5 - 0.1 * i, { content: big })))
  expect(shown(r)).toEqual([0, 1, 2])
  expect(r.context.length).toBeLessThanOrEqual(CEILING)
  expect([r.gate.admitted, r.shown]).toEqual([5, 3])
})
test('an empty pool: nothing shown, nothing admitted', () => {
  const r = render([])
  expect([shown(r), r.gate.admitted, r.gate.fallback]).toEqual([[], 0, false])
})

// ---- row-keyed admission ----
test('duplicate ids: admission is per row, and a duplicate id renders ONCE (the first occurrence wins)', () => {
  const dup = (i: number, s: number, o: any = {}) => pat(i, s, { ...o, id: id(7) })
  const r = render([dup(0, 1.0), dup(1, 0.1), pat(2, 0.95)])
  expect(shown(r)).toEqual([7, 2])
  expect([r.gate.admitted, r.context.split(id(7)).length - 1]).toEqual([3, 1])
  const rr = render([dup(0, 0.1, { rr: 0.9 }), dup(1, 0.9, { rr: 0.85 }), pat(2, 0.8, { rr: 0.8 })])
  expect(shown(rr)).toEqual([7, 2])
})
// ---- bounded profile ----
test('profile: a 10,000-row pool with 2 shown rows logs the shown rows plus 40, hidden rows in the gaps are a count', () => {
  const pats = Array.from({ length: 10000 }, (_, i) => pat(i, i === 0 ? 1.0 : i === 5000 ? 0.95 : 0.1, { rr: i === 0 || i === 5000 ? 0.9 : undefined }))
  const r = render(pats)
  expect(shown(r)).toEqual([0, 5000])
  expect(r.profile.score_profile.length).toBe(2 + PROFILE_AFTER)
  expect(r.profile.hidden_in_gaps_n).toBe(4999)
  expect(r.profile.pool_n).toBe(10000)
  const cached = sanitizeResp(pyLoads(pyDumps(reduceForCache(sanitizeResp(pyLoads(pyDumps(resp(pats))))))))
  expect(cached._cache.prof.length).toBeLessThanOrEqual(PROFILE_AFTER + 2 * (PROFILE_AFTER + 1))  // the first 40 rows and 40 after each stored row, not the 10,000 profile entries
  const c = renderAction(withoutIds(cached, new Set()), 'run', '', undefined, cached)
  expect([c.profile, c.shown]).toEqual([renderAction(withoutIds(resp(pats), new Set()), 'run', '', undefined, resp(pats)).profile, 2])
})
test('perf: render time is linear in the pool: 8,000 tiny rows cost at most ~10x of 2,000 (no per-row Object.keys of the score map; the quadratic version was ~16x)', () => {
  const best = (n: number) => {
    const pats = Array.from({ length: n }, (_, i) => pat(i, 0.8, { content: 'tiny' }))
    let m = Infinity
    for (let k = 0; k < 7; k++) { const t0 = performance.now(); const r = render(pats); m = Math.min(m, performance.now() - t0); expect(r.shown).toBeGreaterThan(1000) }  // the ceiling cuts it
    return m
  }
  const small = best(2000), big = best(8000)
  expect(big).toBeLessThan(10 * small + 5)
})
test('the search row logs no lesson text in top_patterns (ids, numbers and the domain / section labels only)', () => {
  const p = { id: id(1), content: 'SECRET lesson text that must not be logged', confidence: 0.5, helpful: 1, harmful: 0, domain: 'd', section: 's' }
  const row: any = searchRow({ hook: 'UserPromptSubmit', sessionId: 's', userPrompt: 'q', query: 'q', returned: [p], injected: [p], projectId: 'p', agentType: 'main', cohort: 'c', hookMs: 1, nowIso: '2026-12-15T00:00:00Z' })
  expect(row.top_patterns.length).toBe(1)
  expect('content' in row.top_patterns[0]).toBe(false)
  expect(JSON.stringify(row).includes('SECRET')).toBe(false)
})
