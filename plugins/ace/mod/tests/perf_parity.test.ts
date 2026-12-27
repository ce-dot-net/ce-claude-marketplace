// 8.4.12 performance change: ONE sort per search, the gate on raw rank + score, only the rows the walk reaches are stripped, the reuse cache stores the
// reached prefix. The SHOWN RESULT must stay byte-identical: every cell below is the sha256 of everything a search shows or stores (the rendered blocks,
// the re-inject copy, ids, rlog, shown_searches, the state file JSON after mergeState, evalStats, the summary / title lines, the dedupe counts) on the
// synthetic fixtures (tests/fixtures/scale_gen.ts), for a FRESH answer and for a cache HIT, with nothing / 5 / a third of the rows already seen. The
// digests in GOLDEN were produced by the code of 7c4b517d (before the change); a cell that differs is a changed shown result. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { PDIR, PRJ, ROOT, SDIR, SID } from './helpers.ts'
import { APPEND_SH, PRIVATE_APPEND_SH, PRIVATE_WRITE_SH } from '../lib/sh.ts'
import { gen } from './fixtures/scale_gen.ts'
import * as J from '../lib/pyjson.ts'
import * as R from '../lib/render.ts'
import * as ST from '../lib/state.ts'
import * as EV from '../lib/evidence.ts'
import * as UI from '../ui/status.ts'
import { sha256Hex } from '../lib/cohort.ts'
import { reuseGet, reuseStore } from '../io/spawn.ts'
import { newLoad } from '../io/state.ts'
import GOLDEN from './fixtures/perf_golden.ts'

const parse = (t: string) => ((J as any).sanitizeResp ?? J.sanitize)(J.pyLoads(t))
const FR = '\nFRAMING\nHINT'
const dedupe = (resp: any, seen: Set<string>) => {
  if ((R as any).withoutIds) return (R as any).withoutIds(resp, seen)
  const all = resp.similar_patterns || [], f = seen.size ? all.filter((p: any) => !seen.has(p?.id)) : all
  return f === all ? resp : { ...resp, similar_patterns: f }
}
const cnt = (r: any) => (R as any).rowCount ? (R as any).rowCount(r) : (r.similar_patterns || []).length
// 8.4.30: the domain-shift render is removed from the plugin. The goldens of 7c4b517d include its block, so the test rebuilds it from the SAME
// compact render (renderCompact through renderAction) with the old tag; the ceiling is shifted by the tag-length difference so the cut is identical.
const DS_OPEN = '<ace-patterns-domain-shift domain="some-domain">', DS_CLOSE = '</ace-patterns-domain-shift>', AC_OPEN = '<ace-patterns-action op="read">', AC_CLOSE = '</ace-patterns-action>'
const DS_DELTA = DS_OPEN.length + DS_CLOSE.length - AC_OPEN.length - AC_CLOSE.length
const renderDomainShift = (resp: any, pool: any) => { const r: any = R.renderAction(resp, 'read', FR, R.CEILING - DS_DELTA, pool); return r && typeof r.context === 'string' ? { ...r, context: r.context.replace(AC_OPEN, DS_OPEN).replace(AC_CLOSE, DS_CLOSE) } : r }
// the removed domainsSummary (lib/render.ts before 8.4.30), for the golden's summary cell
const domainsSummary = (resp: any) => { const ds = resp.domains_summary; if (ds && typeof ds === 'object' && Object.keys(ds).length) return ds; const out: Record<string, number> = {}; for (const raw of resp.similar_patterns || []) { const d = J.sanitize(raw.domain); if (d) out[d] = (out[d] || 0) + 1 } return out }
const summary = (resp: any) => (R as any).summaryRows ? (R as any).summaryRows(resp) : R.renderPatternsDict(resp).dict.similar_patterns

// the hostile answer: an invalid id, a missing score, a null rank, a duplicate id, lone surrogates in a content and a domain, an id without log id
function hostile() {
  const r: any = gen(40, 'steep')
  const rows = r.similar_patterns
  rows[3].id = 'not a lesson id'; delete rows[5].match_factors.semantic_score; rows[7].match_factors.bandit_rank = null
  rows[10].id = rows[9].id; rows[11].content = 'lone \ud800 surrogate ' + rows[11].content; rows[12].domain = 'dom\udc00ain'
  delete rows[14].match_factors.retrieval_log_id; rows[16].match_factors.semantic_score = 0.1
  return r
}
const seenSets = (resp: any) => {
  const ordered = [...resp.similar_patterns].sort((a: any, b: any) => (a.match_factors.bandit_rank ?? 1e9) - (b.match_factors.bandit_rank ?? 1e9))
  return { none: new Set<string>(), top5: new Set<string>(ordered.slice(0, 5).map((p: any) => p.id)), third: new Set<string>(ordered.filter((_: any, i: number) => i % 3 === 0).map((p: any) => p.id)) }
}
const canon = (v: any) => J.pyDumps(JSON.parse(JSON.stringify(v, (k, x) => x instanceof Set ? [...x] : k === 'short' || k === 'profile' || k === 'shownScores' ? undefined : x)))  // log-only / internal fields are not part of the shown result
function view(resp: any, seen: Set<string>, fresh: any) {
  const dd = dedupe(resp, seen)
  const copy = R.renderBudget(resp, 'ace-patterns', 'agent-type="main"', FR)
  const r = cnt(dd) ? R.renderBudget(dd, 'ace-patterns', 'agent-type="main"', FR, undefined, resp) : null
  const ds = cnt(dd) ? renderDomainShift(dd, resp) : null
  const shown = r ? ST.shownUpdate(fresh.retrieval_id, r, false) : undefined
  const state = r ? J.pyDumps(ST.mergeState(undefined, { ids: r.ids, retrievalId: fresh.retrieval_id, rlog: r.rlog, shown, renderedShown: shown?.log_ids, rendered: copy.context,
    userPrompt: 'fix the thing', contents: EV.injectedContents(r.patterns, r.ids), tsid: 'x', hook: 'UserPromptSubmit' })) : null
  return { copy, r, ds, shown, state, deduped: cnt(resp) - cnt(dd), returned: cnt(resp) }
}
const SESS = { root: ROOT, sdir: SDIR, pdir: PDIR, logs: '/proj/.claude/data/logs', logRoot: '/proj', org: 'org_t', project: PRJ, sessionId: SID, clientId: 'x/1' }
// an in-memory `$` for the reuse cache alone (the files, the shell writes the cache goes through, the log rows)
function memory() {
  const files = new Map<string, string>(), mt = new Map<string, number>(), rows: any[] = []
  const $: any = { env: { get: async () => undefined }, clock: { now: async () => 1_800_000_000_000 },
    fs: { read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p)! }, stat: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return { mtimeMs: mt.get(p)! } },
      exists: async (p: string) => files.has(p), write: async (p: string, t: string) => { files.set(p, t); mt.set(p, 1_800_000_000_000) }, list: async (d: string) => [...files.keys()].filter(k => k.startsWith(d + '/')).map(k => ({ name: k.slice(d.length + 1), kind: 'file', mtimeMs: mt.get(k) })) },
    process: { run: async (argv: string[], init: any = {}) => {
      if (argv[2] === PRIVATE_WRITE_SH) { files.set(argv[4]!, init.stdin ?? ''); mt.set(argv[4]!, 1_800_000_000_000) }
      else if (argv[2] === PRIVATE_APPEND_SH || argv[2] === APPEND_SH) rows.push(...String(init.stdin ?? '').split('\n').filter(Boolean).map(l => JSON.parse(l)))
      else if (argv[0] === 'rm') for (const p of argv.slice(2)) files.delete(p)
      return { exitCode: 0, stdout: '', stderr: '' } } } }
  return { $, files, rows }
}
const cells: [string, () => any][] = []
for (const shape of ['steep', 'flat'] as const) for (const n of [250, 1000]) cells.push([`${shape}_${n}`, () => gen(n, shape)])
cells.push(['hostile', hostile])
for (const shape of ['steep', 'flat'] as const) for (const k of [20, 50]) cells.push([`${shape}_1000_rr${k}`, () => gen(1000, shape, { rerank: k })])  // rerank_score on the first k rows (the server's relevance model)
cells.push(['hostile_rr', () => { const r = hostile(); for (const p of r.similar_patterns) if (p.match_factors.bandit_rank <= 12) p.match_factors.rerank_score = 0.9 - 0.01 * p.match_factors.bandit_rank; return r }])

for (const [name, make] of cells) {
  test(`byte-identical shown result: fresh answer, ${name}`, () => {
    const resp = parse(JSON.stringify(make()))
    const out: any = {}
    for (const [k, seen] of Object.entries(seenSets(resp))) out[k] = view(resp, seen, resp)
    const proc = summary(resp)
    out.proc = { line: UI.searchSummary(proc), title: UI.sessionTitle(proc, { time_saved: '3m' }), domains: domainsSummary(resp), evalStats: EV.evalStats(out.none.r?.patterns ?? [], resp.similar_patterns || []) }
    expect(sha256Hex(canon(out))).toBe((GOLDEN as any)[`fresh_${name}`])
  })
  test(`byte-identical shown result: cache hit, ${name} (a short hit searches afresh = the fresh result)`, async () => {
    const { $ } = memory()
    const L = newLoad(), s: any = SESS
    const resp = parse(JSON.stringify(make()))
    await reuseStore($, L, s, 'subagent', 'q one', 'main', resp)  // the reuse cache's one kind since 8.4.30 (same stored entry)
    L.reuseUsed.clear()
    const cached = await reuseGet($, L, s, 'subagent', 'q one', 'other')
    expect(cached).not.toBe(null)
    const out: any = {}
    for (const [k, seen] of Object.entries(seenSets(resp))) {
      const c = view(cached, seen, resp)
      out[k] = (cached as any)._cache && (renderDomainShift(dedupe(cached, seen), cached) as any).short ? view(resp, seen, resp) : c
    }
    expect(sha256Hex(canon(out))).toBe((GOLDEN as any)[`cache_${name}`])
  })
}
test('the reuse cache stores the reached prefix, not the whole answer (flat 1000: a fraction of the 1.5 MB)', async () => {
  const { $, files } = memory()
  const L = newLoad(), s: any = SESS
  const resp = parse(JSON.stringify(gen(1000, 'flat')))
  await reuseStore($, L, s, 'subagent', 'q', 'main', resp)
  const f = [...files.entries()].find(([k]) => k.includes('/cache/search/'))!
  expect(f[1].length).toBeLessThan(0.4 * JSON.stringify(gen(1000, 'flat')).length)
  expect((R as any).rowCount(JSON.parse(f[1]))).toBe(1000)
})
test('a failed cache write is a counted row search_cache_store_failed with the reason and the bytes, never silent', async () => {
  const { $, rows } = memory()
  const run = $.process.run
  $.process.run = async (argv: string[], init: any = {}) => argv[2] === PRIVATE_WRITE_SH ? { exitCode: 1, stdout: '', stderr: 'x' } : run(argv, init)
  const L = newLoad(), s: any = SESS
  await reuseStore($, L, s, 'subagent', 'q', 'main', parse(JSON.stringify(gen(250, 'flat'))))
  const row = rows.find(r => r.event === 'search_cache_store_failed')
  expect(row).toBeDefined()
  expect([row.kind, typeof row.reason, row.reason.length > 0, row.bytes > 1000]).toEqual(['subagent', 'string', true, true])
})
