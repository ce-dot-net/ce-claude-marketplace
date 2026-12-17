// 8.4.12 Codex round 4: (1) cached duplicate credit == fresh when the first occurrence has no log id; (2) a replay merges only into the task it was read from;
// (3) a replay restores the lesson contents too; (4) a cache entry with inconsistent meta is a miss (reason schema). All data below is invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { pyDumps, pyLoads, sanitizeResp } from '../lib/pyjson.ts'
import { reduceForCache, renderBudget, renderDomainShift, withoutIds } from '../lib/render.ts'
import { mergeState } from '../lib/state.ts'
import { newLoad, updateState } from '../io/state.ts'
import { PRJ, ROOT, PDIR, SDIR, TAIL, HUMAN, host, done, settle, submit } from './helpers.ts'
import { PRIVATE_WRITE_SH } from '../lib/sh.ts'
import S8 from './fixtures/search_8.ts'
import { reuseKey } from '../lib/state.ts'

const id = (i: number) => `ctx-${1000000000 + i}-aaaa`
const pat = (i: number, o: any = {}) => ({ id: o.id ?? id(i), content: o.content ?? `Lesson ${i}: run \`tool-${i}\`.`, section: 's', domain: 'd', confidence: 0.5,
  match_factors: { bandit_rank: i + 1, semantic_score: 0.9, rerank_score: 0.9 - 0.01 * i, ...(o.log === null ? {} : { retrieval_log_id: o.log ?? 100 + i }) } })
const resp = (pats: any[]) => ({ retrieval_id: 'ret-r4', count: pats.length, similar_patterns: pats })
const viaFile = (r: any) => sanitizeResp(pyLoads(pyDumps(reduceForCache(sanitizeResp(pyLoads(pyDumps(r)))))))

// ---------- 1 ----------
test('cached duplicate credit: the first admitted occurrence has no log id -> fresh {} and cached {} (a later duplicate never lends its log id)', () => {
  const pool = resp([pat(0, { id: id(7), log: null }), pat(1, { id: id(7), log: 22 }), pat(2)])
  const a = renderBudget(pool, 'ace-patterns', 'agent-type="main"', TAIL)
  const c = viaFile(pool)
  const b = renderDomainShift(withoutIds(c, new Set()), 'd', '', undefined, c)
  expect([a.ids, a.rlog]).toEqual([[id(7), id(2)], { [id(2)]: 102 }])
  expect([b.ids, b.rlog]).toEqual([a.ids, a.rlog])
})

// ---------- 4 ----------
const entry = (n: number, mut: (c: any) => void, mode: 'rerank' | 'cosine' = 'rerank') => {
  const rows = Array.from({ length: n }, (_, i) => mode === 'rerank' ? pat(i) : { ...pat(i), match_factors: { bandit_rank: i + 1, semantic_score: 0.9, retrieval_log_id: 100 + i } })
  const c = JSON.parse(pyDumps(reduceForCache(sanitizeResp(pyLoads(pyDumps(resp(rows)))))))
  mut(c)
  return JSON.stringify(c)
}
const bad: [string, number, (c: any) => void, 'rerank' | 'cosine'?][] = [
  ['mode rerank with fallback=true', 5, c => { c._cache.fallback = true }],
  ['mode cosine_fallback with fallback=true', 5, c => { c._cache.fallback = true }, 'cosine'],
  ['mode top1 (gone in 8.4.13: an older entry is a miss)', 5, c => { c._cache.mode = 'top1'; c._cache.fallback = true; c._cache.admitted = 0 }],
  ['a one-row pool with 10,001 prof entries', 1, c => { c._cache.prof = Array.from({ length: 10001 }, () => [1, 1, 0, 0, 0]); c._cache.prof[0][3] = 1 }],
  ['negative missing', 5, c => { c._cache.missing = -1 }],
  ['negative admitted', 5, c => { c._cache.admitted = -3 }],
  ['negative skipped count in prof', 5, c => { c._cache.prof[1][4] = -2 }],
  ['inflated validN', 5, c => { c._cache.validN = 50 }],
  ['validN below the valid ids', 5, c => { c._cache.validN = 2 }],
  ['admitted above the stored rows although nothing more is stored', 5, c => { c._cache.admitted = 9 }],
  ['admitted below the stored rows', 5, c => { c._cache.admitted = 2 }],
  ['missing above validN', 5, c => { c._cache.missing = 99 }],
  ['an rlog id that is not a stored row', 5, c => { c._cache.rlog['ctx-1999999999-zzzz'] = 5 }],
  ['prof with a hole before row 40 (first rows are stored contiguously)', 5, c => { c._cache.prof[2][4] = 3 }],
  ['prof positions beyond validN', 5, c => { c._cache.prof[4][4] = 40 }],
]
for (const [name, n, mut, mode] of bad) {
  test(`cache entry, ${name}: a miss with reason schema, a fresh search, no throw`, async ($, on) => {
    const h = host(on, { files: { [`${PDIR}/domains.json`]: JSON.stringify({ 'ace-cli': 3 }) }, search: () => ({ stdout: S8 }) })
    h.put(`${ROOT}/cache/search/${reuseKey('org_t', PRJ, 'domain', 'notes')}.json`, entry(n, mut, mode))
    await submit($)
    const before = h.searches().length
    await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
    expect(h.searches().length).toBe(before + 1)
    expect(h.rows().filter((x: any) => x.event === 'search_cache_miss').map((x: any) => x.reason)).toContain('schema')
  })
}
const shapes: [string, any[]][] = [
  ['rerank', Array.from({ length: 5 }, (_, i) => pat(i))],
  ['cosine fallback with hidden rows and a long prefix', Array.from({ length: 80 }, (_, i) => ({ ...pat(i), match_factors: { bandit_rank: i + 1, semantic_score: i % 3 === 0 ? 0.9 : 0.1, retrieval_log_id: 100 + i } }))],
  ['cosine fallback without any score (was top1)', Array.from({ length: 4 }, (_, i) => ({ ...pat(i), match_factors: { bandit_rank: i + 1, retrieval_log_id: 100 + i } }))],
  ['rerank interleaved with unreranked rows', Array.from({ length: 80 }, (_, i) => i % 3 === 0 ? pat(i) : { ...pat(i), match_factors: { bandit_rank: i + 1, semantic_score: 0.9, retrieval_log_id: 100 + i } })],
]
for (const [name, rows] of shapes) test(`cache entries the producer writes stay hits: ${name}`, async ($, on) => {
  const h = host(on, { files: { [`${PDIR}/domains.json`]: JSON.stringify({ 'ace-cli': 3 }) }, search: () => ({ stdout: S8 }) })
  h.put(`${ROOT}/cache/search/${reuseKey('org_t', PRJ, 'domain', 'notes')}.json`, pyDumps(reduceForCache(sanitizeResp(pyLoads(pyDumps(resp(rows)))))))
  await submit($)
  const before = h.searches().length
  await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
  expect(h.searches().length).toBe(before)
})

// ---------- 2 + 3: the replay ----------
const R = (rid: string, rows: [number, number][], content = (k: number) => `p${k}`) => JSON.stringify({ retrieval_id: rid, count: rows.length, similar_patterns: rows.map(([k, log], i) => ({
  id: id(k), content: content(k), section: 's', confidence: 0.5, match_factors: { bandit_rank: i + 1, semantic_score: 0.5, retrieval_log_id: log } })) })
const CMD = 'npm run verify-gizmo-two --strict'
const body = (k: number) => `Lesson ${k}: run \`${k === 2 ? CMD : 'make audit-sprocket-one --fast'}\` before the commit, then check the ${k === 2 ? 'gizmo' : 'sprocket'} report.`
async function replayScenario($: any, on: any, afterRead?: (path: string, files: Map<string, string>) => void) {
  const answers = [R('rid-1', [[1, 11], [2, 12]], body), R('rid-2', [[1, 21], [2, 22]], body)]
  let n = 0
  const h = host(on, { search: () => ({ stdout: answers[Math.min(n++, 1)]! }), afterRead })
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await done($)
  await submit($, HUMAN + ' again')
  await $.turn.start({ text: HUMAN + ' again', turnId: 't2' } as any)
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as any)
  return h
}
const composeArgs = { model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as any
test('replay restores the lesson contents: the state has pattern_contents of the replayed rows and the same tool command credits the lesson', async ($, on) => {
  const h = await replayScenario($, on)
  expect(h.state()!.pattern_contents ?? {}).toEqual({})  // nothing fresh was shown: no contents yet
  await $.prompt.compose(composeArgs)
  expect(Object.keys(h.state()!.pattern_contents ?? {}).sort()).toEqual([id(1), id(2)])
  expect(h.state()!.pattern_contents[id(2)]).toContain(CMD)
  await $.tool.call({ tool: 'Bash', command: CMD, description: 'verify' } as any)
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z' } as any)
  await done($, 'ok', undefined)
  await settle(h)
  expect(h.trace(h.learns()[0]!).applied_log_ids).toContain(22)
})
test('guard: a reset racing the replay: the old task\'s ids, log ids and contents never land in the new task (compose and the next prompt interleaved)', async ($, on) => {
  const answers = [R('rid-1', [[1, 11], [2, 12]], body), R('rid-2', [[1, 21], [2, 22]], body), R('rid-3', [[5, 31], [6, 32]], body)]
  let n = 0
  const h = host(on, { search: () => ({ stdout: answers[Math.min(n++, 2)]! }) })
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await done($)
  await submit($, HUMAN + ' again')
  await $.turn.start({ text: HUMAN + ' again', turnId: 't2' } as any)
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as any)
  await done($)
  await Promise.all([$.prompt.compose(composeArgs), submit($, 'a completely different task about the billing export pipeline')])
  const st = h.state()!
  expect(st.pattern_ids.every((x: string) => [id(5), id(6)].includes(x))).toBe(true)
  expect(Object.values(st.retrieval_log_ids).every((x: any) => [31, 32].includes(x))).toBe(true)
  expect(Object.keys(st.pattern_contents ?? {}).every(x => [id(5), id(6)].includes(x))).toBe(true)
})
function memory() {
  const files = new Map<string, string>()
  const $: any = { env: { get: async () => undefined }, clock: { now: async () => 1_800_000_000_000 },
    fs: { read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p)! }, stat: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return { mtimeMs: 1 } },
      exists: async (p: string) => files.has(p), write: async (p: string, t: string) => { files.set(p, t) }, list: async () => [] },
    process: { run: async (argv: string[], init: any = {}) => { if (argv[2] === PRIVATE_WRITE_SH) files.set(argv[4]!, init.stdin ?? ''); return { exitCode: 0, stdout: '', stderr: '' } } } }
  return { $, files }
}
test('a replay merge anchored to task A is skipped when the state already belongs to task B (checked inside the queued update); an anchor that matches merges', async () => {
  const { $, files } = memory()
  const L = newLoad(), s: any = { root: ROOT, sdir: SDIR, pdir: PDIR, logs: '/proj/.claude/data/logs', logRoot: '/proj', org: 'org_t', project: PRJ, sessionId: 'sess-1', clientId: 'x/1' }
  const path = `${SDIR}/patterns-used-main.json`
  files.set(path, JSON.stringify(mergeState(undefined, { ids: [id(5)], rlog: { [id(5)]: 31 }, retrievalId: 'rid-B', tsid: 'task-B' })))
  await updateState($, L, s, 'main', { expectTask: 'task-A', ids: [id(1)], rlog: { [id(1)]: 21 }, contents: { [id(1)]: 'old advice' } } as any)
  const b = JSON.parse(files.get(path)!)
  expect([b.task_session_id, b.pattern_ids, b.retrieval_log_ids, b.pattern_contents ?? {}]).toEqual(['task-B', [id(5)], { [id(5)]: 31 }, {}])
  await updateState($, L, s, 'main', { expectTask: 'task-B', ids: [id(6)], rlog: { [id(6)]: 32 } } as any)
  expect(JSON.parse(files.get(path)!).pattern_ids).toEqual([id(5), id(6)])
})
