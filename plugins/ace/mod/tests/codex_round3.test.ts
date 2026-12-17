// 8.4.12 Codex review round 3. (1) a cache entry of another schema / garbage is a MISS (reason `schema`), never a throw; (2) a replayed lesson carries its own
// ids + log ids into the state at replay time, so it earns credit; (3) a duplicate id is credited with the log id of the row that was RENDERED; (4) the profile of a
// cache hit equals the fresh one; (5) an independent oracle of the rule on randomized pools, and cached == fresh on the perf fixtures incl. profile, scores, short.
// All data below is invented. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { gen } from './fixtures/scale_gen.ts'
import { PyFloat, pyDumps, pyLoads, sanitizeResp } from '../lib/pyjson.ts'
import { reduceForCache, renderBudget, renderDomainShift, withoutIds } from '../lib/render.ts'
import { reuseKey } from '../lib/state.ts'
import { PRJ, ROOT, PDIR, SDIR, TAIL, HUMAN, host, done, settle, submit } from './helpers.ts'
import S8 from './fixtures/search_8.ts'

const id = (i: number) => `ctx-${1000000000 + i}-aaaa`
const pat = (i: number, score: number | undefined, o: any = {}) => ({ id: o.id ?? id(i), content: o.content ?? `Lesson ${i}: run \`tool-${i}\`.`, section: 's', domain: 'd', confidence: 0.5,
  match_factors: { bandit_rank: o.rank ?? i + 1, ...(score === undefined ? {} : { semantic_score: score }), ...(o.rr === undefined ? {} : { rerank_score: o.rr }), retrieval_log_id: o.log ?? 100 + i } })
const resp = (pats: any[]) => ({ retrieval_id: 'ret-r3', count: pats.length, similar_patterns: pats })
const viaFile = (r: any) => sanitizeResp(pyLoads(pyDumps(reduceForCache(sanitizeResp(pyLoads(pyDumps(r)))))))

// ---------- 1. old / garbage cache entries are a miss, never a throw ----------
const cacheEntry = (mut: (c: any) => void) => {
  const rows = Array.from({ length: 5 }, (_, i) => pat(i, 0.9, { rr: 0.9 - 0.01 * i }))
  const c = JSON.parse(pyDumps(reduceForCache(sanitizeResp(pyLoads(pyDumps(resp(rows)))))))
  mut(c)
  return JSON.stringify(c)
}
const schemaCases: [string, (c: any) => void][] = [
  ['previous schema (prof, no pref/tail/mode/v)', c => { const m = c._cache; c._cache = { n: m.n, ids: m.ids, admitted: m.admitted, missing: m.missing, fallback: m.fallback, more: m.more, rlog: m.rlog, validN: m.validN, ref: m.ref, prof: [[1, 1, 1]] } }],
  ['prof is not an array', c => { c._cache.prof = 'x' }],
  ['prof entry truncated', c => { c._cache.prof = [[1, 1]] }],
  ['prof has fewer prefix rows than the stored rows', c => { c._cache.prof = c._cache.prof.slice(0, 2) }],
  ['missing mode', c => { delete c._cache.mode }],
  ['missing ids', c => { delete c._cache.ids }],
  ['rlog is an array', c => { c._cache.rlog = [] }],
  ['validN is a string', c => { c._cache.validN = 'many' }],
  ['wrong schema version', c => { c._cache.v = 1 }],
  ['_cache is a string', c => { c._cache = 'garbage' }],
]
for (const [name, mut] of schemaCases) {
  test(`cache entry, ${name}: a miss with reason schema, a fresh search, no throw`, async ($, on) => {
    const h = host(on, { files: { [`${PDIR}/domains.json`]: JSON.stringify({ 'ace-cli': 3 }) }, search: () => ({ stdout: S8 }) })
    h.put(`${ROOT}/cache/search/${reuseKey('org_t', PRJ, 'domain', 'notes')}.json`, cacheEntry(mut))
    await submit($)
    const before = h.searches().length
    await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
    expect(h.searches().length).toBe(before + 1)
    expect(h.rows().filter((x: any) => x.event === 'search_cache_miss').map((x: any) => x.reason)).toContain('schema')
    expect(h.rows().some((x: any) => x.event === 'domain_shift' && x.search_succeeded === true)).toBe(true)
  })
}
test('cache entry of the current schema is still a hit (the check is not a blanket miss)', async ($, on) => {
  const h = host(on, { files: { [`${PDIR}/domains.json`]: JSON.stringify({ 'ace-cli': 3 }) }, search: () => ({ stdout: S8 }) })
  h.put(`${ROOT}/cache/search/${reuseKey('org_t', PRJ, 'domain', 'notes')}.json`, cacheEntry(() => {}))
  await submit($)
  const before = h.searches().length
  await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
  expect(h.searches().length).toBe(before)
  expect(h.rows().some((x: any) => x.event === 'search_cache_hit')).toBe(true)
})

// ---------- 2. a replayed lesson earns credit ----------
const R = (rid: string, rows: [number, number][]) => JSON.stringify({ retrieval_id: rid, count: rows.length, similar_patterns: rows.map(([k, log], i) => ({
  id: id(k), content: `p${k}`, section: 's', confidence: 0.5, match_factors: { bandit_rank: i + 1, semantic_score: 0.5, retrieval_log_id: log } })) })
test('replay credit end to end: everything already visible -> compaction replay -> "Patterns used: <replayed id>" -> applied_log_ids has its log id', async ($, on) => {
  const answers = [R('rid-1', [[1, 11], [2, 12]]), R('rid-2', [[1, 21], [2, 22]])]
  let n = 0
  const h = host(on, { search: () => ({ stdout: answers[Math.min(n++, 1)]! }) })
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await done($)
  await submit($, HUMAN + ' again')  // 1 and 2 are still visible: nothing fresh, the copy holds rid-2's rows
  await $.turn.start({ text: HUMAN + ' again', turnId: 't2' } as any)
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as any)
  await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as any)
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z' } as any)
  await done($, `ok\nPatterns used: ${id(2)}`, undefined)
  await settle(h)
  const t = h.trace(h.learns()[0]!)
  expect(t.applied_log_ids).toContain(22)
})

// ---------- 3. a duplicate id is credited with the log id of the rendered row ----------
test('duplicate ids: the credited log id is the one of the first ADMITTED row (fresh), the later duplicate that fails the gate never wins', () => {
  const pats = [pat(0, 1.0, { id: id(7), log: 100 }), pat(1, 0.1, { id: id(7), log: 200 }), pat(2, 0.99)]
  const r = renderBudget(resp(pats), 'ace-patterns', 'agent-type="main"', TAIL)
  expect([r.ids, r.rlog[id(7)]]).toEqual([[id(7), id(2)], 100])
})
test('duplicate ids: same in the cached path', () => {
  const pats = [pat(0, 1.0, { id: id(7), log: 100 }), pat(1, 0.1, { id: id(7), log: 200 }), pat(2, 0.99)]
  const c = viaFile(resp(pats))
  const r = renderDomainShift(withoutIds(c, new Set()), 'd', '', undefined, c)
  expect([r.ids, r.rlog[id(7)]]).toEqual([[id(7), id(2)], 100])
})
test('duplicate ids: the first row is not admitted, the later one is: its own log id', () => {
  const pats = [pat(0, 1.0), pat(1, 0.1, { id: id(9), log: 300 }), pat(2, 0.99, { id: id(9), log: 400 })]
  expect(renderBudget(resp(pats), 'ace-patterns', 'agent-type="main"', TAIL).rlog[id(9)]).toBe(400)
})

// ---------- 4. the cached profile equals the fresh one ----------
const same = (pool: any, ceiling?: number, seens: Set<string>[] = [new Set()]) => {
  const c = viaFile(pool)
  for (const seen of seens) {
    const a = renderDomainShift(withoutIds(pool, seen), 'd', '', ceiling, pool), b = renderDomainShift(withoutIds(c, seen), 'd', '', ceiling, c)
    if ((b as any).short) continue
    expect([b.ids, b.context, b.gate, b.profile, b.shownScores]).toEqual([a.ids, a.context, a.gate, a.profile, a.shownScores])
  }
  return c
}
test('cached profile == fresh: interleaved reranked rows, hidden rows between and before the first candidate', () => {
  const pats = [pat(0, 0.5), pat(1, 0.5), pat(2, 0.9, { rr: 0.9 }), pat(3, 0.5), pat(4, 0.5), pat(5, 0.9, { rr: 0.8 }), pat(6, 0.5), pat(7, 0.9, { rr: 0.7 }), ...Array.from({ length: 60 }, (_, i) => pat(8 + i, 0.5))]
  same(resp(pats), undefined, [new Set(), new Set([id(2)]), new Set([id(5), id(7)])])
})
test('cached profile == fresh: the ceiling truncates the walk (ranks of the shown rows and of the after-window)', () => {
  const pats = Array.from({ length: 40 }, (_, i) => i % 2 === 0 ? pat(i, 0.9, { rr: 0.9 - 0.01 * i, content: 'x'.repeat(300) }) : pat(i, 0.9))  // reranked rows with unreranked (hidden) rows between
  const c = same(resp(pats), 1100, [new Set(), new Set([id(0)])])
  expect(renderDomainShift(withoutIds(c, new Set()), 'd', '', 1100, c).shown).toBeLessThan(20)
})
test('cached profile == fresh: 10,000 rows, 2 shown, hidden in gaps counted', () => {
  const pats = Array.from({ length: 10000 }, (_, i) => pat(i, i === 0 ? 1.0 : i === 5000 ? 0.97 : 0.1))
  same(resp(pats), undefined, [new Set(), new Set([id(0)])])
})
test('cached profile == fresh: fallback mode with a dip', () => {
  same(resp(Array.from({ length: 30 }, (_, i) => pat(i, i % 4 === 3 ? 0.5 : 1.0 - 0.001 * i))), undefined, [new Set(), new Set([id(0), id(1)])])
})

// ---------- 5. an independent oracle of the rule ----------
let seed = 20261215
const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296
const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)]!
type Row = { id: string; rank: number | null; score: number | undefined; rr: number | undefined | null | string; log: number | undefined }
// the oracle's own id shapes (not the production regex): uuid, ctx-<x>[-<x>]*, web-<32 hex>, cpy_<hex>
const okId = (x: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x) || /^ctx-[a-z0-9]+(-[a-z0-9]+)*$/.test(x) || /^web-[0-9a-f]{32}$/i.test(x) || /^cpy_[0-9a-f]+$/i.test(x)
function oracle(rows: Row[]): { ids: string[]; log: Record<string, number> } {
  const order = rows.map((r, i) => ({ r, i })).sort((a, b) => a.r.rank === null && b.r.rank === null ? a.i - b.i : a.r.rank === null ? 1 : b.r.rank === null ? -1 : a.r.rank - b.r.rank || a.i - b.i).map(x => x.r)
  const valid = order.filter(r => okId(r.id))
  const carries = (r: Row) => typeof r.rr === 'number' && Number.isFinite(r.rr)
  let admitted: Row[]
  if (valid.some(carries)) admitted = valid.filter(carries)
  else {
    const ref = valid.map(r => r.score).find(s => s !== undefined)
    if (ref === undefined || ref <= 0) admitted = valid.slice(0, 1)
    else admitted = valid.filter(r => r.score === undefined || Math.round(r.score * 1e9) * 100 >= Math.round(ref * 1e9) * 95)  // integer compare: scores have <= 6 decimals
  }
  const ids: string[] = [], log: Record<string, number> = {}
  const seen = new Set<string>()
  for (const r of admitted) if (!seen.has(r.id)) { seen.add(r.id); ids.push(r.id); if (r.log !== undefined) log[r.id] = r.log }  // the FIRST admitted occurrence is the rendered row, with or without a log id
  return { ids, log }
}
test('oracle: 600 seeded random pools (ranks, interleaved rerank, missing scores, duplicates, exact ties, zero / negative refs) give the same rows and credit as the production gate', () => {
  for (let t = 0; t < 600; t++) {
    const n = 1 + Math.floor(rnd() * 14), ref = pick([1, 0.2, 0.0187, 0.3, 0.5, 0, -0.4, undefined]) as number | undefined
    const rrMode = pick(['none', 'none', 'prefix', 'interleaved', 'junk'])
    const rows: Row[] = Array.from({ length: n }, (_, i) => {
      const r = rnd()
      const base = ref === undefined || ref <= 0 ? pick([0.4, undefined, 0]) : ref
      const score = i === 0 ? ref : r < 0.15 ? undefined : r < 0.4 && base !== undefined ? Math.round(base * 0.95 * 1e6) / 1e6 : r < 0.6 && base !== undefined ? Math.round(base * 0.9 * 1e6) / 1e6 : base === undefined ? undefined : Math.round(base * (0.8 + rnd() * 0.4) * 1e6) / 1e6
      const idn = rnd() < 0.2 ? Math.floor(rnd() * 3) : i
      const rr = rrMode === 'prefix' ? (i < 3 ? 0.9 - 0.1 * i : undefined) : rrMode === 'interleaved' ? (rnd() < 0.4 ? rnd() : undefined) : rrMode === 'junk' ? pick([null, 'x', Number.NaN, undefined]) : undefined
      return { id: rnd() < 0.05 ? 'bad id' : id(idn), rank: rnd() < 0.1 ? null : i + 1 + (rnd() < 0.3 ? 100 : 0), score, rr: rr as any, log: rnd() < 0.3 ? undefined : 1000 + i }
    })
    const pool = resp(rows.map(r => ({ id: r.id, content: `c${r.id}`, section: 's', domain: 'd', confidence: 0.5, match_factors: { ...(r.rank === null ? {} : { bandit_rank: r.rank }),
      ...(r.score === undefined ? {} : { semantic_score: r.score }), ...(r.rr === undefined ? {} : { rerank_score: typeof r.rr === 'number' && Number.isNaN(r.rr) ? new PyFloat(Number.NaN) : r.rr }), ...(r.log === undefined ? {} : { retrieval_log_id: r.log }) } })))
    const want = oracle(rows), got = renderBudget(pool, 'ace-patterns', 'agent-type="main"', TAIL)
    expect([t, got.ids, got.rlog]).toEqual([t, want.ids, want.log])
    if (rrMode === 'junk') continue  // NaN is not a value the cache file can hold (the fresh path is compared above)
    const c = viaFile(pool)
    const gc = renderDomainShift(withoutIds(c, new Set()), 'd', '', undefined, c)
    expect([t, gc.ids, gc.rlog]).toEqual([t, got.ids, got.rlog])
  }
})

// ---------- 5b. cached == fresh on the perf fixtures, with profile, scores and the short flag ----------
const cells: [string, () => any][] = [['steep_250', () => gen(250, 'steep')], ['flat_250', () => gen(250, 'flat')], ['steep_1000_rr20', () => gen(1000, 'steep', { rerank: 20 })], ['flat_1000_rr50', () => gen(1000, 'flat', { rerank: 50 })]]
for (const [name, make] of cells) test(`perf fixtures: a cache hit renders the fresh result incl. profile, shown scores and ids (${name})`, () => {
  const pool = sanitizeResp(pyLoads(JSON.stringify(make())))
  const ordered = [...pool.similar_patterns].sort((a: any, b: any) => a.match_factors.bandit_rank - b.match_factors.bandit_rank)
  same(pool, undefined, [new Set<string>(), new Set(ordered.slice(0, 5).map((p: any) => p.id)), new Set(ordered.filter((_: any, i: number) => i % 3 === 0).map((p: any) => p.id))])
})
test('a short hit recovers through the real caller: the fresh search is rendered and the marker is written once it is final', async ($, on) => {
  const rows = Array.from({ length: 300 }, (_, i) => ({ id: id(i), content: `Lesson ${i}: ` + 'x'.repeat(1000), section: 's', domain: 'ace-cli', confidence: 0.5,
    match_factors: { bandit_rank: i + 1, semantic_score: 0.5, rerank_score: 0.9 - 0.001 * i, retrieval_log_id: 5000 + i } }))
  const full = JSON.stringify({ retrieval_id: 'ret-short', count: 300, similar_patterns: rows })
  const cache = reduceForCache(sanitizeResp(pyLoads(full)))
  const seen = (cache.similar_patterns as any[]).slice(0, cache.similar_patterns.length - 2).map(p => p.id)
  const h = host(on, { files: { [`${PDIR}/domains.json`]: JSON.stringify({ 'ace-cli': 3 }) }, search: argv => argv.includes('--pin-session') ? { stdout: S8 } : { stdout: full } })
  await submit($)
  h.put(`${SDIR}/full-injected.json`, JSON.stringify(seen))
  h.put(`${ROOT}/cache/search/${reuseKey('org_t', PRJ, 'domain', 'notes')}.json`, pyDumps(cache))
  await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
  const row = h.rows().find((x: any) => x.event === 'domain_shift')
  expect([row.cache_hit, row.search_succeeded, row.patterns_found > 0]).toEqual([false, true, true])
  expect(h.files.get(`${SDIR}/domain-last-main.txt`)!.trim()).toBe('ace-cli')
})
