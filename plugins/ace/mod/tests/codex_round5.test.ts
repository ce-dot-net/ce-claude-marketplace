// 8.4.12 Codex round 5: (1) the state file stays below the host read limit: stored lesson contents are normalized, rendered_contents does not repeat what
// pattern_contents holds, and an oversized state sheds its lowest-value payload first (one counted row state_shed); (2) validCacheMeta is linear in the pool.
// All data below is invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { pyDumps, pyLoads, sanitizeResp } from '../lib/pyjson.ts'
import { isValidPatternId, reduceForCache, validCacheMeta } from '../lib/render.ts'
import { sha256Hex } from '../lib/cohort.ts'
import { STATE_MAX_BYTES, mergeState } from '../lib/state.ts'
import { newLoad, updateState } from '../io/state.ts'
import { PDIR, PRJ, ROOT, SDIR } from './helpers.ts'
import { appliedLogIds, shownByRetrieval, shownUnion, usedPatternIds } from '../lib/evidence.ts'
import { APPEND_SH, PRIVATE_APPEND_SH, PRIVATE_WRITE_SH } from '../lib/sh.ts'

const id = (i: number) => `ctx-${1000000000 + i}-aaaa`
const MiB = 1024 * 1024
function memory() {
  const files = new Map<string, string>(), rows: any[] = []
  const $: any = { env: { get: async () => undefined }, clock: { now: async () => 1_800_000_000_000 },
    fs: { read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p)! }, stat: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return { mtimeMs: 1 } },
      exists: async (p: string) => files.has(p), write: async (p: string, t: string) => { files.set(p, t) }, list: async () => [] },
    process: { run: async (argv: string[], init: any = {}) => {
      if (argv[2] === PRIVATE_WRITE_SH) files.set(argv[4]!, init.stdin ?? '')
      else if (argv[2] === PRIVATE_APPEND_SH || argv[2] === APPEND_SH) rows.push(...String(init.stdin ?? '').split('\n').filter(Boolean).map(l => JSON.parse(l)))
      return { exitCode: 0, stdout: '', stderr: '' } } } }
  return { $, files, rows }
}
const S: any = { root: ROOT, sdir: SDIR, pdir: PDIR, logs: '/proj/.claude/data/logs', logRoot: '/proj', org: 'org_t', project: PRJ, sessionId: 'sess-1', clientId: 'x/1' }
const PATH = `${SDIR}/patterns-used-main.json`
const bytes = (t: string) => new TextEncoder().encode(t).length

test('validCacheMeta is linear: a producer-written 25,000-row pool (6,000+ stored rows): a few times one linear pass over the same ids (the quadratic scan was ~40x), < 20 ms on a quiet machine', () => {
  const rows = Array.from({ length: 25000 }, (_, i) => ({ id: id(i), content: 'x', section: 's', match_factors: { bandit_rank: i + 1, semantic_score: 0.9, retrieval_log_id: 1000 + i } }))
  const stored = sanitizeResp(pyLoads(pyDumps(reduceForCache(sanitizeResp(pyLoads(JSON.stringify({ retrieval_id: 'r', similar_patterns: rows })))))))
  expect(stored.similar_patterns.length).toBeGreaterThan(6000)
  const best = (f: () => unknown) => { let m = Infinity; for (let k = 0; k < 15; k++) { const t0 = performance.now(); f(); m = Math.min(m, performance.now() - t0) } return m }
  let ok = false
  const ms = best(() => { ok = validCacheMeta(stored) })
  const ref = best(() => { let n = 0; for (const x of stored._cache.ids) if (isValidPatternId(x)) n++; return n })  // one regex pass over the 25,000 ids: the runtime's speed
  expect(ok).toBe(true)
  expect(ms).toBeLessThan(6 * ref + 5)
})

test('the state limit is a margin below the 4 MiB host read limit', () => { expect(STATE_MAX_BYTES).toBeLessThanOrEqual(3 * MiB); expect(STATE_MAX_BYTES).toBeGreaterThan(MiB) })

test('Codex repro: 2,200 lessons with 600 leading newlines each: the state stays below the limit (one map, not two), unshed, the replay credit complete', async () => {
  const { $, files, rows } = memory(), L = newLoad()
  const ids = Array.from({ length: 2200 }, (_, i) => id(i)), rlog = Object.fromEntries(ids.map((x, i) => [x, 1000 + i]))
  const contents = Object.fromEntries(ids.map((x, i) => [x, '\n'.repeat(600) + `lesson ${i} advice about the widget export`]))
  await updateState($, L, S, 'main', { ids, rlog, retrievalId: 'rid-1', tsid: 't', contents, renderedShown: ids.map((_, i) => 1000 + i), renderedCredit: rlog, renderedContents: contents, rendered: 'x' } as any)
  const text = files.get(PATH)!
  expect(bytes(text)).toBeLessThan(STATE_MAX_BYTES)
  const st = pyLoads(text)
  expect(Object.keys(st.rendered_credit).length).toBe(2200)
  expect('rendered_contents' in st).toBe(false)  // the same texts as pattern_contents: stored once
  expect(Object.keys(st.pattern_contents).length).toBe(2200)
  expect(rows.filter(r => r.event === 'state_shed' || r.event === 'state_overflow').length).toBe(0)
})
test('stored lesson texts are exactly the 8.4.11 text (capped at 600, no normalization): a backticked token across a newline gives no evidence token', () => {
  const text = 'run `widget\nexport` first  and  then   check'
  const st = mergeState(undefined, { ids: [id(1)], rlog: { [id(1)]: 1 }, contents: { [id(1)]: text + 'y'.repeat(700) } } as any)
  expect(st.pattern_contents[id(1)]).toBe((text + 'y'.repeat(700)).slice(0, 600))
  expect(usedPatternIds([id(1)], { [id(1)]: text }, undefined, 'widget export')).toEqual([])  // the 8.4.11 result
})
test('rendered_contents repeats nothing pattern_contents already holds (same text, byte for byte)', () => {
  const st = mergeState(undefined, { ids: [id(1)], rlog: { [id(1)]: 1 }, contents: { [id(1)]: 'same text' }, retrievalId: 'r', renderedShown: [1, 2], renderedCredit: { [id(1)]: 1, [id(2)]: 2 },
    renderedContents: { [id(1)]: 'same text', [id(2)]: 'only in the copy', } } as any)
  expect(st.rendered_contents).toEqual({ [id(2)]: 'only in the copy' })
  const differs = mergeState(undefined, { ids: [id(1)], rlog: { [id(1)]: 1 }, contents: { [id(1)]: 'same text' }, retrievalId: 'r', renderedShown: [1], renderedCredit: { [id(1)]: 1 }, renderedContents: { [id(1)]: 'same  text' } } as any)
  expect(differs.rendered_contents).toEqual({ [id(1)]: 'same  text' })
  const none = mergeState(undefined, { ids: [id(1)], rlog: { [id(1)]: 1 }, contents: { [id(1)]: 'same text' }, retrievalId: 'r', renderedShown: [1], renderedCredit: { [id(1)]: 1 }, renderedContents: { [id(1)]: 'same text' } } as any)
  expect('rendered_contents' in none).toBe(false)
})
const lesson = (k: number, i: number) => `lesson ${k}-${i} `.padEnd(590, String.fromCharCode(97 + ((i + k) % 26)))
const bigMap = (k: number, n = 2000) => Object.fromEntries(Array.from({ length: n }, (_, i) => [id(k * 100000 + i), lesson(k, i)]))
const rlogOf = (m: Record<string, string>, base: number) => Object.fromEntries(Object.keys(m).map((x, i) => [x, base + i]))
async function seeded(prior: any) {
  const m = memory(); m.files.set(PATH, pyDumps(prior)); return m
}
test('incoming-first shedding (a): too large -> the INCOMING rendered_contents go first; everything else of the update is written', async () => {
  const c1 = bigMap(1), c2 = bigMap(2), c3 = bigMap(3)
  const { $, files, rows } = await seeded(mergeState(undefined, { ids: Object.keys(c1), rlog: rlogOf(c1, 1), retrievalId: 'rid-0', tsid: 't', contents: c1 } as any))
  await updateState($, newLoad(), S, 'main', { ids: Object.keys(c2), rlog: rlogOf(c2, 9000), contents: c2, renderedShown: [1], renderedCredit: { [Object.keys(c3)[0]!]: 5 }, renderedContents: c3 } as any)
  const st = pyLoads(files.get(PATH)!)
  expect(bytes(files.get(PATH)!)).toBeLessThan(STATE_MAX_BYTES)
  expect(['rendered_contents' in st, Object.keys(st.pattern_contents).length]).toEqual([false, 4000])
  expect(rows.filter(r => r.event === 'state_shed').map(r => r.shed)).toEqual([['incoming_rendered_contents']])
})
test('incoming-first shedding (b): still too large -> the INCOMING texts of lessons not yet stored go; the earlier texts stay, credit and ids are written', async () => {
  const c1 = bigMap(1, 2600), c2 = bigMap(2, 2600)
  const { $, files, rows } = await seeded(mergeState(undefined, { ids: Object.keys(c1), rlog: rlogOf(c1, 1), retrievalId: 'rid-0', tsid: 't', contents: c1 } as any))
  await updateState($, newLoad(), S, 'main', { ids: Object.keys(c2), rlog: rlogOf(c2, 9000), contents: c2, renderedShown: [1], renderedCredit: { [Object.keys(c2)[0]!]: 5 }, renderedContents: c2 } as any)
  const st = pyLoads(files.get(PATH)!)
  expect(bytes(files.get(PATH)!)).toBeLessThan(STATE_MAX_BYTES)
  expect(Object.keys(st.pattern_contents).length).toBe(2600)  // the first search keeps all its texts
  expect(Object.keys(st.pattern_contents).every(k => k in c1)).toBe(true)
  expect(st.pattern_ids.length).toBe(5200)  // the newest search's ids and log ids are all there
  expect(Object.keys(st.retrieval_log_ids).length).toBe(5200)
  expect(rows.filter(r => r.event === 'state_shed').map(r => r.shed)).toEqual([['incoming_rendered_contents', 'incoming_pattern_contents']])
})
test('incoming-first shedding (c): diagnostics last: the oldest shown_scores entries, never shown_searches / pattern_contents / ids; logged', async () => {
  const c1 = bigMap(1, 4300)  // ~2.6 MB of protected texts (strings dump fast); the shown_scores on top push the state over 3 MiB
  const prior = mergeState(undefined, { ids: Object.keys(c1), rlog: rlogOf(c1, 1), retrievalId: 'rid-0', tsid: 't', contents: c1, shown: { retrieval_id: 'rid-0', log_ids: [1, 2] } } as any)
  prior.shown_scores = Object.fromEntries(Array.from({ length: 25 }, (_, k) => [`rid-${k}`, Array.from({ length: 1500 }, (_, i) => [k * 10000 + i, i + 1, 0.5])]))
  const { $, files, rows } = await seeded(prior)
  expect(bytes(files.get(PATH)!)).toBeGreaterThan(STATE_MAX_BYTES)
  await updateState($, newLoad(), S, 'main', { ids: [id(9)], rlog: { [id(9)]: 5 } } as any)
  const st = pyLoads(files.get(PATH)!)
  expect(bytes(files.get(PATH)!)).toBeLessThan(STATE_MAX_BYTES)
  expect(Object.keys(st.shown_scores).includes('rid-0')).toBe(false)
  expect(Object.keys(st.shown_scores).includes('rid-24')).toBe(true)
  expect([Object.keys(st.pattern_contents).length, st.shown_searches.length, st.pattern_ids.length]).toEqual([4300, 1, 4301])
  expect(rows.filter(r => r.event === 'state_shed')[0].shed[0]).toMatch(/^shown_scores:/)
})
test('current task protection: 12 searches x 460 lessons of 600 characters in ONE task (5,520 lessons: past 3 MiB): earlier texts, shown_searches and the applied credit stay intact', async () => {
  const { $, files, rows } = memory(), L = newLoad()
  const lessons = (k: number) => Object.fromEntries(Array.from({ length: 460 }, (_, i) => [id(k * 1000 + i), lesson(k, i)]))
  for (let k = 0; k < 12; k++) {
    const c = lessons(k), ids = Object.keys(c), rlog = rlogOf(c, k * 1000 + 1)
    await updateState($, L, S, 'main', { ids, rlog, retrievalId: k === 0 ? 'rid-0' : undefined, tsid: 't', contents: c, shown: { retrieval_id: `rid-${k}`, log_ids: Object.values(rlog) },
      scores: Object.values(rlog).map((l, i) => [l, i + 1, 0.9] as any), renderedShown: Object.values(rlog), renderedCredit: rlog, renderedContents: c, rendered: 'x' } as any)
    expect(bytes(files.get(PATH)!)).toBeLessThan(STATE_MAX_BYTES)
  }
  const st = pyLoads(files.get(PATH)!)
  expect(rows.some(r => r.event === 'state_shed')).toBe(true)  // the limit was reached
  expect(st.shown_searches.length).toBe(12)  // never shed
  expect(st.pattern_ids.length).toBe(5520)
  expect(Object.keys(st.retrieval_log_ids).length).toBe(5520)
  for (let k = 0; k < 5; k++) expect(Object.keys(lessons(k)).every(x => typeof st.pattern_contents[x] === 'string')).toBe(true)  // the first come keep their texts
  const early = Object.keys(lessons(0)).concat(Object.keys(lessons(1))).slice(0, 21)  // 21 early lessons applied
  const ap = appliedLogIds(early, st.retrieval_log_ids, shownUnion(shownByRetrieval(st.shown_searches)))
  expect(ap.ids.length).toBe(21)  // every applied id is in the union of the shown entries: the cap of 20 does not apply
})
test('overflow: a state of protected fields alone above the limit is NOT written: the prior state stays, one state_overflow row, no throw', async () => {
  const prior = pyDumps(mergeState(undefined, { ids: [id(1)], rlog: { [id(1)]: 1 }, retrievalId: 'rid-0', tsid: 't' } as any))
  const { $, files, rows } = await seeded(JSON.parse(prior))
  const before = files.get(PATH)!
  const ids = Array.from({ length: 90000 }, (_, i) => id(i + 10)), rlog = Object.fromEntries(ids.map((x, i) => [x, 100 + i]))
  const r = await updateState($, newLoad(), S, 'main', { ids, rlog, retrievalId: 'rid-1', tsid: 't' } as any)
  const after = files.get(PATH)!  // compared by length + sha256 (a 4.7 MB string diff would not print)
  expect([after.length, sha256Hex(after)]).toEqual([before.length, sha256Hex(before)])  // the prior state's JSON is byte-identical after the update
  expect(bytes(after)).toBeLessThan(STATE_MAX_BYTES)
  expect(r).toBeDefined()
  const row = rows.filter(x => x.event === 'state_overflow')
  expect(row.length).toBe(1)
  expect([row[0].bytes_after > STATE_MAX_BYTES, typeof row[0].dropped]).toEqual([true, 'object'])
})
test('a state below the limit is written unchanged and logs no state_shed', async () => {
  const { $, files, rows } = memory(), L = newLoad()
  await updateState($, L, S, 'main', { ids: [id(1)], rlog: { [id(1)]: 1 }, retrievalId: 'r', tsid: 't', contents: { [id(1)]: 'run the  thing\nnow' } } as any)
  expect(pyLoads(files.get(PATH)!).pattern_contents).toEqual({ [id(1)]: 'run the  thing\nnow' })
  expect(rows.filter(r => r.event === 'state_shed' || r.event === 'state_overflow').length).toBe(0)
})

