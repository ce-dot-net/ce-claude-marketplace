// Pattern rendering (ace_pattern_render): allow-list strip, bandit_rank sort, full/budget/compact renders (prompt, sub-agent, action, error).
// Pure: no `$`, no I/O.
import { PyFloat, num, sanitize } from './pyjson'
import { redact } from './redact'
import { denseMask, hasDense } from './script'

// ---------- the ONE lesson-id shape (8.4.12) ----------
// UUID (uuid5 of the server), ctx-<x> (also the normalized legacy pattern_<x>), web-<alnum/hyphen> (web-<uuid4 hex>, legacy
// web-<second>-<4 chars>), cpy_<hex> (shared copies). Every place that validates or finds an id in text uses these parts.
const ID_PARTS = ['[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}', 'ctx-[a-z0-9]+(?:-[a-z0-9]+)*',
  'web-[0-9a-fA-F]{32}', 'cpy_[0-9a-fA-F]+']  // web- is exactly what the server writes (uuid4 hex); the legacy web-<second>-<4 chars> is not shown to be reachable
const ID_RE = new RegExp('^(?:' + ID_PARTS.join('|') + ')$')
export const isValidPatternId = (id: unknown): boolean => typeof id === 'string' && ID_RE.test(id)
// found in text only as a whole token (no word character or hyphen glued on either side): "web-fetch", "preweb-<hex>" are no ids
export const findPatternIds = (text: string | undefined): string[] =>
  (text?.match(new RegExp('(?<![\\w-])(?:' + ID_PARTS.join('|') + ')(?![\\w-])', 'g')) ?? [])

// ---------- utils/ace_pattern_render.render_patterns_dict ----------
const KEEP = ['id', 'domain', 'content', 'section', 'when', 'evidence', 'root_cause', 'error_context',
  'cumulative_v15_reward', 'n_hot_pos', 'n_hot_neg', 'isAtRisk', 'confidence', 'helpful', 'harmful']
// Allow-list, not deny-list: since @ace-sdk/cli 4.3.0 the search response carries every server field
// (search_params, tokens_in_response, local_count, session_id, feedback_downvote ...); the model needs only these.
const KEEP_TOP = new Set(['retrieval_id', 'count'])
const truthy = (v: any) => !(v === null || v === undefined || v === false || v === 0 || v === ''
  || (Array.isArray(v) && v.length === 0) || (v instanceof PyFloat && v.v === 0)
  || (typeof v === 'object' && !Array.isArray(v) && !(v instanceof PyFloat) && Object.keys(v).length === 0))

export function hoistAndStrip(p: any): any {
  const mf = p.match_factors && typeof p.match_factors === 'object' ? p.match_factors : {}
  const r: any = {}
  for (const k of KEEP) {
    if (k === 'evidence') { if (truthy(p.evidence)) r.evidence = Array.isArray(p.evidence) ? p.evidence.slice(0, 2) : p.evidence }
    else if (k === 'root_cause' || k === 'error_context') { if (truthy(p[k])) r[k] = p[k] }
    else if (k in p) r[k] = p[k]
  }
  if (mf.bandit_rank !== undefined && mf.bandit_rank !== null) r.bandit_rank = mf.bandit_rank
  if (mf.semantic_score !== undefined && mf.semantic_score !== null) r.semantic_score = mf.semantic_score
  return sanitize(r)  // 8.4.12: the rows of a response are sanitized HERE, only the ones that are stripped (io/spawn.ts leaves them raw)
}

const isPyInt = (x: any) => typeof x === 'number' && Number.isInteger(x) // bool/PyFloat excluded by type

// The response rows in bandit_rank order (ties and rows without a rank: arrival order), RAW (not stripped, not sanitized). ONE sort per response object
// (memoized): a render, its re-render of the deduped list and the summaries of a prompt all share it. `withoutIds` derives the sorted rows of a deduped
// response from its parent's by filtering (the sort order is a function of rank and arrival index, so a filter keeps it): no second sort.
const SORTED = new WeakMap<object, any[]>()
const rankOf = (p: any) => { const mf = p.match_factors; return mf && typeof mf === 'object' ? num(mf.bandit_rank) ?? null : null }
export function sortedRows(resp: any): any[] {
  const hit = SORTED.get(resp)
  if (hit) return hit
  const pats: any[] = resp.similar_patterns || []
  const out = pats.map((p, idx) => ({ p, idx })).sort((a, b) => {
    const ra = rankOf(a.p), rb = rankOf(b.p)
    if (ra === null || rb === null) return ra === null && rb === null ? a.idx - b.idx : ra === null ? 1 : -1
    return ra - rb || a.idx - b.idx
  }).map(x => x.p)
  SORTED.set(resp, out)
  return out
}
// the response without the rows whose id is in `seen` (dedupe); the same object when nothing is removed
export function withoutIds(resp: any, seen: Set<string>): any {
  const all: any[] = resp.similar_patterns || []
  const fresh = seen.size ? all.filter((p: any) => !seen.has(p?.id)) : all
  const meta: CacheMeta | undefined = resp._cache
  const ids = meta && seen.size ? meta.ids.filter(id => !(id !== null && seen.has(id))) : undefined  // a reduced (cached) response counts ALL its rows by id
  if (fresh.length === all.length && (!meta || !ids || ids.length === meta.n)) return resp
  const r: any = { ...resp, similar_patterns: fresh }
  if (meta) r._cache = { ...meta, n: ids ? ids.length : meta.n, ids: ids ?? meta.ids }
  SORTED.set(r, sortedRows(resp).filter((p: any) => !seen.has(p?.id)))
  return r
}

// ---------- the reduced response of the reuse cache (sub-agent searches) ----------
// What the cache stores is the rank-ordered PREFIX of rows the gate admits and the ceiling can reach (never the whole answer: a 25,000-row answer was 38 MB
// on disk) plus what the rest of the rows contribute to the result: their number and ids (the count `of=` and the dedupe), the gate numbers, the log ids of
// the prefix, and `more` (admitted rows exist beyond the prefix). A hit renders byte-identically to the fresh search, except that dedupe could walk past the
// prefix: the render then says `short` and the caller searches afresh. `pref` / `tail` are the LOG-ONLY score profile of the pool (see profileOfPool).
export const CACHE_SCHEMA = 3  // 8.4.13: 3 = the fallback stores every row (v2 entries were ratio-filtered, admitted < validN, and would render short); the stored meta layout; an entry of another version is a miss (reason `schema`), never read
// prof = the LOG-ONLY profile material, one entry per stored pool row: [rank, ratio, rerank 0/1, inPrefix 0/1, pool rows skipped (not stored) right before it]. Stored are
// the first PROFILE_AFTER pool rows, every row of the prefix and the PROFILE_AFTER pool rows after each prefix row: whatever a hit can show of the fresh window.
export type CacheMeta = { v: number; n: number; ids: (string | null)[]; admitted: number; missing: number; fallback: boolean; mode: GateMode; more: boolean; rlog: Record<string, number>
  validN: number; ref: number | null; prof: [number | null, number | null, 0 | 1, 0 | 1, number][] }
const isNum = (x: unknown) => { const v = num(x); return v !== undefined && Number.isFinite(v) }
const isInt = (x: unknown) => { const v = num(x); return typeof x === 'number' && Number.isInteger(v) }
// the whole meta shape of a stored entry (arrays, numbers, flags) against the rows beside it; anything else is no entry this code can read
export function validCacheMeta(resp: any): boolean {
  try {
    const m = resp?._cache
    if (!m || typeof m !== 'object' || Array.isArray(m) || m.v !== CACHE_SCHEMA || !Array.isArray(resp.similar_patterns)) return false
    const cnt = (x: unknown) => isInt(x) && (num(x) as number) >= 0
    if (!cnt(m.n) || !cnt(m.validN) || !cnt(m.admitted) || !cnt(m.missing) || typeof m.fallback !== 'boolean' || typeof m.more !== 'boolean') return false
    if (m.mode !== 'rerank' && m.mode !== 'cosine_fallback') return false
    if (!Array.isArray(m.ids) || m.ids.length !== m.n || m.validN > m.n || m.missing > m.validN) return false
    const idSet = new Set<string>(), validSet = new Set<string>()  // one pass over the id list: shapes, and the number of valid ids must equal validN
    let validIds = 0
    for (const x of m.ids) { if (x === null) continue; if (typeof x !== 'string') return false; idSet.add(x); if (isValidPatternId(x)) { validIds++; validSet.add(x) } }
    if (validIds !== m.validN) return false  // the counts agree with the id list
    if (!m.rlog || typeof m.rlog !== 'object' || Array.isArray(m.rlog) || !Object.values(m.rlog).every(isInt)) return false
    if (m.ref !== null && !isNum(m.ref)) return false
    const rows: any[] = resp.similar_patterns, P = rows.length
    const stored = new Set<string>()  // the ids of the stored rows, built once (the rlog check below is a lookup per key, not a scan of the rows)
    for (const r of rows) { if (!r || typeof r.id !== 'string' || !validSet.has(r.id)) return false; stored.add(r.id) }  // validSet: no second regex per row
    if (!Object.keys(m.rlog).every(k => stored.has(k))) return false
    // the gate numbers: neither mode carries the top-one flag (8.4.13: no top1 mode any more; an older entry with mode top1 is a miss)
    if (m.fallback || m.admitted > m.validN || P > m.admitted || (!m.more && P !== m.admitted) || (m.more && P >= m.admitted)) return false
    if (!Array.isArray(m.prof) || m.prof.length > m.validN || m.prof.length < Math.min(PROFILE_AFTER, m.validN) || m.prof.length > PROFILE_AFTER + P * (PROFILE_AFTER + 1)) return false
    let inPrefix = 0, at = -1
    for (let q = 0; q < m.prof.length; q++) {
      const e = m.prof[q]
      if (!Array.isArray(e) || e.length !== 5) return false
      if (!(e[0] === null || isNum(e[0])) || !(e[1] === null || isNum(e[1])) || (e[2] !== 0 && e[2] !== 1) || (e[3] !== 0 && e[3] !== 1) || !cnt(e[4])) return false
      if (q < PROFILE_AFTER && e[4] !== 0) return false  // the first rows of the pool are stored without a hole
      at += Number(e[4]) + 1
      inPrefix += e[3]
    }
    return inPrefix === P && at < m.validN
  } catch { return false }
}

// ---------- the fate of every returned lesson (LOG ONLY: the relevance log's search / action_trigger rows; never sent, never stored) ----------
// Closed words, in the order the code decides (handlers/prompt.ts renderArm, handlers/action_trigger.ts deliverAction, renderCompact below):
//   held_arm_unset / held_control_arm: the arm shows nothing (unreadable / control); held_task_ended: an action answer whose task ended first;
//   held_seen: still visible in this session / segment (withoutIds); held_gate: not admitted by gateRaw (rerank mode: no rerank_score), or a row a
//   reduced cache entry did not store while every admitted row is stored; held_budget: admitted but after the walk broke at the ceiling;
//   held_other: a row a cache entry did not store while admitted rows lie beyond its prefix (gate or ceiling, not known here).
// held_no_id (a row without a valid id) and held_dup (a repeat of an id already counted) are numbers. Every valid id is in exactly one list.
export const FATE_CAP = 60
export type FateWord = 'held_seen' | 'held_gate' | 'held_budget' | 'held_control_arm' | 'held_arm_unset' | 'held_task_ended' | 'held_other'
export function lessonFate(pool: any, o: { shown?: string[]; seen?: Set<string>; all?: FateWord }): { fate?: Record<string, string[] | number>; fate_n?: Record<string, number> } {
  if (!pool || typeof pool !== 'object') return {}
  const meta: CacheMeta | undefined = pool?._cache
  const rows0: unknown = meta ? undefined : pool?.similar_patterns
  if (!meta && rows0 !== undefined && rows0 !== null && !Array.isArray(rows0)) return {}
  // a row that is no object (null, a number, a string) is never sorted or gated here: it counts as a row without a valid id
  const objs = meta ? [] : ((rows0 ?? []) as unknown[]).filter((p): p is object => !!p && typeof p === 'object')
  const odd = meta ? 0 : ((rows0 ?? []) as unknown[]).length - objs.length
  const clean = meta || !odd ? pool : { ...pool, similar_patterns: objs }
  const ids: unknown[] = meta ? (Array.isArray(meta.ids) ? meta.ids : []) : [...sortedRows(clean).map((p: any) => p.id), ...Array(odd).fill(null)]
  pool = clean
  if (!ids.length) return {}
  const shown = new Set((o.shown ?? []).filter(isValidPatternId) as string[])
  let adm: Set<unknown> | undefined
  const admitted = () => adm ??= new Set([...(meta ? pool.similar_patterns ?? [] : gateRaw(sortedRows(pool)).rows)].map((p: any) => p?.id))
  const lists: Record<string, string[]> = { shown: [], held_seen: [] }, met = new Set<string>()
  let noId = 0, dup = 0
  for (const x of ids) {
    if (!isValidPatternId(x)) { noId++; continue }
    const id = x as string
    if (met.has(id)) { dup++; continue }
    met.add(id)
    if (shown.has(id)) continue
    // held_budget is the RESIDUAL reason: an admitted, unseen, unshown first occurrence. Today the walk drops such a row only at the ceiling; a new drop
    // reason in the renderer must get a word of its own here (tests/lesson_fate.test.ts pins the list: held_budget must be what follows the shown prefix)
    const w = o.all ?? (o.seen?.has(id) ? 'held_seen' : !admitted().has(id) ? (meta?.more ? 'held_other' : 'held_gate') : 'held_budget')
    ;(lists[w] ??= []).push(id)
  }
  lists.shown = [...shown].filter(id => met.has(id))
  const fate: Record<string, string[] | number> = {}, n: Record<string, number> = {}
  let cut = false
  for (const [k, v] of Object.entries(lists)) { fate[k] = v.slice(0, FATE_CAP); if (v.length) n[k] = v.length; if (v.length > FATE_CAP) cut = true }
  if (noId) fate.held_no_id = noId
  if (dup) fate.held_dup = dup
  return cut ? { fate, fate_n: n } : { fate }
}
// the one way the handlers call it: building the fate never changes or loses anything else (any failure: no field)
export function fateOf(pool: any, o: Parameters<typeof lessonFate>[1]): ReturnType<typeof lessonFate> {
  try { return lessonFate(pool, o) } catch { return {} }
}
export const rowCount = (resp: any): number => resp._cache ? (resp._cache as CacheMeta).n : (resp.similar_patterns || []).length
export const returnedOf = (resp: any): any[] => resp._cache ? ({ length: (resp._cache as CacheMeta).n } as any[]) : (resp.similar_patterns || [])
// How far past the ceiling the stored prefix reaches: TWO ceilings of lessons. A render with nothing deduped breaks inside the first; dedupe of up to a whole
// earlier block (what a domain shift skips: the ids still visible, themselves at most one ceiling per block) still leaves a full block. Deeper dedupe: `short`.
const storeReach = () => 2 * CEILING
const CACHED_FIELDS = ['similar_patterns', 'retrieval_id'] as const
export function reduceForCache(resp: any): any {
  const rows = sortedRows(resp)
  const pg = gateRaw(rows)
  const prefix: any[] = [], prof: CacheMeta['prof'] = []
  let cum = 0, more = false, lastCand = -Infinity, skipped = 0
  for (let i = 0; i < pg.valid.length; i++) {
    const p = pg.valid[i]
    let inPrefix = false
    if (pg.rows.has(p) && !more) {
      if (cum > storeReach()) more = true  // rows the walk could still reach only after more than two blocks of dedupe
      else { cum += compactLesson(hoistAndStrip(p)).length + 1; prefix.push(p); inPrefix = true; lastCand = i }
    }
    if (inPrefix || i < PROFILE_AFTER || i - lastCand <= PROFILE_AFTER) { prof.push([rankNum(p), ratioOf(pg.scores[i], pg.ref), pg.rer[i] ? 1 : 0, inPrefix ? 1 : 0, skipped]); skipped = 0 }
    else skipped++
    if (more && i - lastCand > PROFILE_AFTER && i >= PROFILE_AFTER) break  // nothing after this point is stored
  }
  // the log id credited to a lesson id is the one of the row that is rendered: the first admitted occurrence (a later duplicate never overrides it)
  const rlog: Record<string, number> = {}, firstSeen = new Set<string>()
  for (const p of prefix) {
    if (!truthy(p.id) || firstSeen.has(p.id)) continue  // the first occurrence is the rendered row, with or without a log id of its own
    firstSeen.add(p.id)
    const rl = p.match_factors && typeof p.match_factors === 'object' ? p.match_factors.retrieval_log_id : undefined
    if (isPyInt(rl)) rlog[p.id] = rl
  }
  const out: any = {}
  // only what the plugin reads of a cached answer (the switches are stored from the FRESH answer, never from the cache): the rows and the id
  for (const key of CACHED_FIELDS) if (key in resp) out[key] = key === 'similar_patterns' ? prefix.map(sanitize) : sanitize(resp[key])
  out._cache = { v: CACHE_SCHEMA, n: rows.length, ids: rows.map(p => typeof p.id === 'string' ? p.id : null), admitted: pg.gate.admitted, missing: pg.gate.missing, fallback: pg.gate.fallback, mode: pg.gate.mode,
    more, rlog, validN: pg.valid.length, ref: pg.ref !== undefined && pg.ref > 0 ? pg.ref : null, prof } as CacheMeta
  return out
}

export function renderPatternsDict(resp: any): { dict: any; ids: string[]; rlog: Record<string, number> } {
  const sorted = sortedRows(resp)
  const rlog: Record<string, number> = {}
  for (const p of sorted) {
    const rl = p.match_factors && typeof p.match_factors === 'object' ? p.match_factors.retrieval_log_id : undefined
    if (truthy(p.id) && isPyInt(rl)) rlog[p.id] = rl
  }
  const processed = sorted.map(hoistAndStrip)
  const ids = processed.filter(p => truthy(p.id) && isValidPatternId(p.id)).map(p => p.id)
  const dict: any = {}
  for (const k of Object.keys(resp)) if (KEEP_TOP.has(k)) dict[k] = resp[k]
  dict.similar_patterns = processed
  dict.count = processed.length
  return { dict, ids, rlog }
}

// what a prompt's summary and title read of EVERY returned row (domain, helpful, confidence, reward, risk), without stripping the rows
export const summaryRows = (resp: any): any[] => sortedRows(resp).map(p => ({ domain: sanitize(p.domain), helpful: p.helpful, confidence: p.confidence,
  cumulative_v15_reward: p.cumulative_v15_reward, isAtRisk: p.isAtRisk }))

// ---------- renderers ----------
// 8.4.12: no fixed char budget. The old BUDGET 9,500 / SEGMENT_BUDGET 3,000 / DOMAIN_CAP 10,000 came from the 10,000-char limit of the command hooks.
// The size rule is the SERVER'S RELEVANCE MODEL, judged over the whole (pre-dedupe) pool in bandit_rank order (the server order, kept by sortedRows):
//   1. PRIMARY (gate_mode 'rerank'): every row that carries a rerank_score is shown, in server order, up to the ceiling; no ratio on top. Rows without a
//      rerank_score are not shown in this mode (they lie after the reranked prefix).
//      rerank_score = `similar_patterns[i].match_factors.rerank_score` (server: api/learning/search.py, `mf["rerank_score"] = cd["_rerank_score"]`, listwise
//      reranker, 0..1, set ONLY on the candidates the reranker scored; an unscored row has no key). A row CARRIES it when the value is a finite number (a
//      JSON number / PyFloat; 0 is a legitimate score; null, NaN, a string or a missing key do not carry it). Measured (prod M39): every applied lesson
//      came from the served rows (rank <= 9) = the reranked prefix; the FINAL score is NOT in match_factors, so the plugin cannot gate on it.
//   2. FALLBACK (gate_mode 'cosine_fallback', the label is kept: it is the trace contract the server reads), when NO valid-id row carries a rerank_score:
//      EVERY valid-id row is shown in server order up to the ceiling; no ratio, no score filter (gate_ratio is null in both modes). Rows without a
//      semantic_score are shown too. The server already bounds relevance; a fixed number here would be a second, client-side relevance rule.
//      (8.4.12 had a 0.95 x first-score filter and a 'top1' mode for a pool without a usable reference; both are gone.)
// Dedupe (the rows still visible) only selects which of the admitted rows are shown now. The ONLY volume bound is CEILING for the whole entry (tag, rows,
// close, framing and hint lines); it keeps a prefix of the admitted rows. No count cap.
// Why the ratio went: prod, 2026-12-16: in fallback searches (reranker did not run, ~8%) the 0.95 ratio kept only 47.5% (29 of 61) of the lessons that were
// later applied. (The 8.4.12 replay had said 67% on censored data.) The earlier measurement stays: without a ratio the fallback pool fills the ceiling in flat bands.
// ADR-001 (docs/technical/ADR-001-language.md, "Mods"): "the client keeps its own 95,000-char guard". The 100,000 chars of one prompt.submit
// entry were measured on Claude Code 2.1.347 only (100,001 is persisted to a file with a preview); 95,000 leaves margin below that
// threshold for every entry kind (prompt.submit, domain shift, agent.spawn, compose section).
export const CEILING = 95000
export const STATE_CAP = CEILING  // the stored re-inject copy has the same ceiling

export type GateMode = 'rerank' | 'cosine_fallback'
export type Gate = { ratio: number | null; admitted: number; fallback: boolean; missing: number; mode: GateMode }

// the score of a row as hoistAndStrip hoists it (match_factors.semantic_score when neither undefined nor null), a finite number or undefined
const rawScore = (p: any): number | undefined => {
  const mf = p.match_factors && typeof p.match_factors === 'object' ? p.match_factors : {}
  const v = mf.semantic_score !== undefined && mf.semantic_score !== null ? mf.semantic_score : undefined
  const x = num(v)
  return x !== undefined && Number.isFinite(x) ? x : undefined
}
const carriesRerank = (p: any): boolean => { const x = num(p.match_factors && typeof p.match_factors === 'object' ? p.match_factors.rerank_score : undefined); return x !== undefined && Number.isFinite(x) }

// the gate over RAW sorted rows (no strip, no sanitize): `rows` = the ADMITTED rows themselves (by row, not by id: two rows with one id are judged apart)
export type Pool = { rows: Set<any>; gate: Gate; valid: any[]; scores: (number | undefined)[]; rer: boolean[]; ref: number | undefined }
export function gateRaw(sortedPool: any[]): Pool {
  const valid = sortedPool.filter(p => isValidPatternId(p.id))
  const scores = valid.map(rawScore), rer = valid.map(carriesRerank)
  const missing = scores.filter(x => x === undefined).length
  const ref = scores.find(x => x !== undefined)
  if (rer.some(Boolean)) {
    const rows = new Set<any>(valid.filter((_, i) => rer[i]))
    return { rows, gate: { ratio: null, admitted: rows.size, fallback: false, missing, mode: 'rerank' }, valid, scores, rer, ref }
  }
  const rows = new Set<any>(valid)
  return { rows, gate: { ratio: null, admitted: rows.size, fallback: false, missing, mode: 'cosine_fallback' }, valid, scores, rer, ref }
}
export type PoolView = { rows: Set<any>; gate: Gate; pool?: Pool; meta?: CacheMeta; prefixRows?: any[] }
export function gateFor(pool: any): PoolView {
  const meta: CacheMeta | undefined = pool._cache
  const sorted = sortedRows(pool)
  if (!meta) { const g = gateRaw(sorted); return { rows: g.rows, gate: g.gate, pool: g } }
  const valid = sorted.filter(p => isValidPatternId(p.id))  // the gate numbers were computed over the WHOLE answer when it was stored
  // the stored rows are the candidates (rows the gate admitted) in rank order, or the one top-one row: every stored valid row is admitted
  return { rows: new Set(valid), gate: { ratio: null, admitted: meta.admitted, fallback: meta.fallback, missing: meta.missing, mode: meta.mode }, meta, prefixRows: valid }
}

// ---------- score_profile (LOG ONLY: numbers, never text, never a rule) ----------
// The relevance log's `search` rows (and the `domain_shift` rows of versions before 8.4.30) say how the scores of the pool fell, to re-derive the rule from the logs. A bounded DIAGNOSTIC window,
// not a rule: one entry [rank, score / ref (4 decimals, null without a valid score), shown 0/1, rerank 0/1] per SHOWN row, `hidden_in_gaps_n` = the pool rows
// not shown that lie between the first and the last shown row (counted, not listed), then the next PROFILE_AFTER pool rows after the last shown one.
// score_ref = the first valid semantic_score (null without one), pool_n = the valid rows.
export const PROFILE_AFTER = 40
const r4 = (x: number) => Math.round(x * 1e4) / 1e4
const ratioOf = (score: number | undefined, ref: number | undefined): number | null => score !== undefined && ref !== undefined && ref > 0 ? r4(score / ref) : null
const rankNum = (p: any): number | null => { const x = rankOf(p); return x !== null && Number.isFinite(x) ? x : null }
export type Profile = { score_ref: number | null; pool_n: number; hidden_in_gaps_n: number; score_profile: [number | null, number | null, 0 | 1, 0 | 1][] }
type Scores = Record<string, [number | null, number | null]>
function profileOfPool(pool: Pool, picked: Set<any>): { profile: Profile; scores: Scores } {
  const sp: Profile['score_profile'] = [], scores: Scores = {}
  let last = -1
  for (let i = pool.valid.length - 1; i >= 0; i--) if (picked.has(pool.valid[i])) { last = i; break }
  let gaps = 0
  for (let i = 0; i <= last; i++) {
    const p = pool.valid[i]
    if (!picked.has(p)) { gaps++; continue }
    const rk = rankNum(p), ra = ratioOf(pool.scores[i], pool.ref)
    sp.push([rk, ra, 1, pool.rer[i] ? 1 : 0])
    if (!(p.id in scores)) scores[p.id] = [rk, ra]
  }
  for (let i = last + 1; i < pool.valid.length && i <= last + PROFILE_AFTER; i++) sp.push([rankNum(pool.valid[i]), ratioOf(pool.scores[i], pool.ref), 0, pool.rer[i] ? 1 : 0])
  return { profile: { score_ref: pool.ref !== undefined && pool.ref > 0 ? r4(pool.ref) : null, pool_n: pool.valid.length, hidden_in_gaps_n: gaps, score_profile: sp }, scores }
}
// a cached pool: `prof` holds the pool rows a hit can show (see CacheMeta); the rows between them are only counted. The same numbers as profileOfPool.
function profileOfCache(meta: CacheMeta, prefixRows: any[], picked: Set<any>): { profile: Profile; scores: Scores } {
  const pair = (e: any): [number | null, number | null] => [num(e[0]) ?? null, num(e[1]) ?? null]  // read back from the cache file: PyFloat -> number
  // pool position of every stored entry; the k-th inPrefix entry is prefixRows[k]
  const pos: number[] = []
  let at = -1, k = 0
  const rowOf: (any | undefined)[] = []
  for (const e of meta.prof) { at += Number(e[4]) + 1; pos.push(at); rowOf.push(e[3] ? prefixRows[k++] : undefined) }
  let lastE = -1, shown = 0
  for (let q = 0; q < meta.prof.length; q++) if (rowOf[q] !== undefined && picked.has(rowOf[q])) { lastE = q; shown++ }
  const sp: Profile['score_profile'] = [], scores: Scores = {}
  const lastPos = lastE >= 0 ? pos[lastE]! : -1
  for (let q = 0; q < meta.prof.length; q++) {
    const e = meta.prof[q]!, r = rowOf[q]
    if (pos[q]! > lastPos + PROFILE_AFTER) break
    const [rk, ra] = pair(e), isShown = r !== undefined && picked.has(r)
    if (pos[q]! <= lastPos && !isShown) continue  // a gap row: counted below
    sp.push([rk, ra, isShown ? 1 : 0, e[2] ? 1 : 0])
    if (isShown && !(r.id in scores)) scores[r.id] = [rk, ra]
  }
  const ref = meta.ref === null ? undefined : num(meta.ref as any)
  return { profile: { score_ref: ref !== undefined && ref > 0 ? r4(ref) : null, pool_n: meta.validN, hidden_in_gaps_n: lastE >= 0 ? lastPos + 1 - shown : 0, score_profile: sp }, scores }
}

// Why only when it adds information: omitted when >= 80 % of the root_cause's distinct tokens (lowercase letters / digits, punctuation
// and case ignored) already occur in the content (measured: most root causes only repeat the content). No tokens -> omitted. A root cause
// with Han / kana / Hangul / Thai / Lao / Khmer / Myanmar letters has no word breaks: there the same 80 % rule counts character bigrams.
const wordsOf = (t: unknown) => String(t ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
const NO_BREAKS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u
const bigrams = (t: unknown) => {
  const cs = Array.from(String(t ?? '').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, '')), out = new Set<string>()
  for (let i = 0; i + 1 < cs.length; i++) out.add(cs[i]! + cs[i + 1]!)
  return out
}
export function whyAdds(root: unknown, content: unknown): boolean {
  const split = NO_BREAKS.test(String(root ?? ''))
  const r = split ? bigrams(root) : new Set(wordsOf(root))
  if (!r.size) return false
  const c = split ? bigrams(content) : new Set(wordsOf(content))
  let hit = 0
  for (const w of r) if (c.has(w)) hit++
  return hit / r.size < 0.8
}

// The text of a lesson can never forge the block: control chars (CR, LF, tab, U+2028 / U+2029, NUL ...) become one space per run, "</" and
// "<ace-patterns" (any case) lose their "<" ("&lt;"), so a lesson can neither close the block nor open a fake one or a fake row. Only strings
// and numbers are text; any other value (an object, an array) is skipped, never "[object Object]".
const CTRL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g
const textOf = (v: unknown): string => typeof v === 'string' || typeof v === 'number' ? String(v).replace(CTRL, ' ').replace(/<(?=\/|ace-patterns)/gi, '&lt;') : ''
const SECTION_CAP = 64  // character cap of the DISPLAYED section label (a display bound, not a count of lessons or a relevance rule)
const sectionOf = (v: unknown) => Array.from(textOf(v).replace(/[\[\]]/g, '')).slice(0, SECTION_CAP).join('').trim()

// compact text of one lesson: id + section + content, then the cause (when it adds information) and the first evidence when present.
// No keys, counters, domain, scores. The id passed the shape check before (no control chars).
// 8.4.18 `when`: the server's optional text per lesson (when it applies). A string only; redacted (lib/redact.ts, as every outbound text), control characters and
// block tags neutralised like the content (textOf), cut at WHEN_CAP code points with an ellipsis (a display bound, not a relevance rule); empty after that = left out.
// It opens the lesson line after the section, so lessonHead (and with it the budget walk, the ceiling and rendered_chars) counts it. Never stored, never traced.
export const WHEN_CAP = 160
const WHEN_IN = 20000  // UTF-16 units read before the redaction (bounds the work on a huge text; far above the 160 shown, so a cut can never fall inside what is shown)
const whenOf = (v: unknown): string => {
  if (typeof v !== 'string') return ''
  let s = v
  if (s.length > WHEN_IN) { s = s.slice(0, WHEN_IN); const i = s.search(/\s\S*$/); if (i > 0) s = s.slice(0, i) }  // the hard cap falls back to the last whitespace: no token is split before the redaction
  const r = redact(textOf(s).trim()).trim()  // redact first, cut after: the shown part is a part of the redacted text
  const cp = Array.from(r)
  if (cp.length <= WHEN_CAP) return r
  let head = cp.slice(0, WHEN_CAP - 1).join('')
  // a cut inside a token drops that partial token (a single Latin token longer than the cap leaves nothing: no when part). A blank-free run of a script
  // written without blanks (Japanese, Chinese, Thai: one run is a whole sentence) keeps its part up to its last character of dense-script text
  // (lib/script.ts denseMask: a dense letter, its marks, dense-script punctuation; never · or a mark on a Latin letter); a token without a dense letter goes whole
  if (/\S/.test(cp[WHEN_CAP - 1]!)) head = head.replace(/\S+$/, part => { if (!hasDense(part)) return ''; const a = Array.from(part), m = denseMask(a); let k = a.length; while (k && !m[k - 1]) k--; return a.slice(0, k).join('') })
  head = head.trimEnd()
  return head ? head + '…' : ''
}
const lessonHead = (p: any) => { const w = whenOf(p.when); return `- ${p.id}${sectionOf(p.section) ? ` [${sectionOf(p.section)}]` : ''} ${w ? `when: ${w} | ` : ''}` }
export function compactLesson(p: any): string {
  const out = [lessonHead(p) + textOf(p.content)]
  if (whyAdds(textOf(p.root_cause), textOf(p.content))) out.push(`  Why: ${textOf(p.root_cause)}`)
  const ev = textOf(Array.isArray(p.evidence) ? p.evidence.find((e: unknown) => typeof e === 'string' || typeof e === 'number') : p.evidence)
  if (ev) out.push(`  Ev: ${ev}`)
  return out.join('\n')
}

const openTag = (tag: string, shown: number, total: number, attrs: string) => `<${tag} shown="${shown}" of="${total}"${attrs ? ' ' + attrs : ''}>`
function credit(pats: any[], rlog: Record<string, number>) {
  const ids = pats.filter(p => truthy(p.id) && isValidPatternId(p.id)).map(p => p.id as string)
  const keep = new Set(ids), out: Record<string, number> = {}
  for (const k of Object.keys(rlog)) if (keep.has(k)) out[k] = rlog[k]!
  return { ids, rlog: out }
}

// gate + pack: `open(shown)` is the first line, `close` the last tag, `tail` what follows it (framing / hint lines); the whole string stays
// <= ceiling (UTF-16 units, so also in code points). The top lesson alone too big: no why / evidence, content cut; never empty.
// `pool` = the response BEFORE dedupe (default: resp itself); a row whose id fails the shape is never rendered (of= still counts it); a row whose id was
// already rendered in this block is not rendered again (the first occurrence wins).
function renderCompact(resp: any, pool: any, open: (shown: number, total: number) => string, close: string, tail: string, ceiling: number) {
  const rows = sortedRows(resp)  // 8.4.12: raw rows; the gate is judged on rank + score BEFORE any row is stripped, only the rows the walk reaches are
  const total: number = rowCount(resp)  // stripped (and sanitized); the count of all rows (of=) is unchanged
  const pv: PoolView = pool === resp && !resp._cache ? (() => { const g = gateRaw(rows); return { rows: g.rows, gate: g.gate, pool: g } })() : gateFor(pool)
  const { rows: ok, gate } = pv
  const build = (blocks: string[]) => `${open(blocks.length, total)}\n${blocks.join('\n')}${blocks.length ? '\n' : ''}${close}${tail}`
  const blocks: string[] = [], picked: any[] = [], pickedRaw = new Set<any>(), pickedIds = new Set<string>()
  let first: any
  const room0 = () => ceiling - (build([]).length + 1 + String(total).length - String(0).length)  // the \n + blocks + \n of a non-empty body; shown <= total digits
  let room = 0, used = 0, started = false, broke = false
  for (const raw of rows) {
    if (!ok.has(raw) || pickedIds.has(raw.id)) continue
    const p = hoistAndStrip(raw)
    if (!started) { started = true; first = p; room = room0() }
    const b = compactLesson(p), cost = b.length + (blocks.length ? 1 : 0)
    if (used + cost > room) { broke = true; break }
    blocks.push(b); picked.push(p); used += cost; pickedRaw.add(raw); pickedIds.add(raw.id)
  }
  if (started && !picked.length) {
    const head = lessonHead(first), content = textOf(first.content)
    let cut = content.slice(0, Math.max(0, room - head.length))
    if (/[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1)
    blocks.push(head + cut); picked.push(first)
    for (const raw of rows) if (ok.has(raw)) { pickedRaw.add(raw); pickedIds.add(raw.id); break }
  }
  // the log ids of the rows that were RENDERED (a later duplicate of an id never overrides the log id of the row shown)
  const rlog: Record<string, number> = {}
  const cm: CacheMeta | undefined = resp._cache
  if (cm) { for (const id of pickedIds) if (id in cm.rlog) rlog[id] = cm.rlog[id]! }
  else for (const raw of pickedRaw) {
    const rl = raw.match_factors && typeof raw.match_factors === 'object' ? raw.match_factors.retrieval_log_id : undefined
    if (truthy(raw.id) && isPyInt(rl)) rlog[raw.id] = rl
  }
  // score_profile + the rank / ratio of every shown row (log only: numbers, no text)
  const prof = pv.pool ? profileOfPool(pv.pool, pickedRaw) : profileOfCache(pv.meta!, pv.prefixRows!, pickedRaw)
  // short: a reduced (cached) response whose prefix ran out before the ceiling while admitted rows exist beyond it: the caller must search afresh
  return { context: picked.length ? build(blocks) : '', ...credit(picked, rlog), patterns: picked, shown: picked.length, total, gate, profile: prof.profile, shownScores: prof.scores, short: !broke && !!cm?.more }
}


// render_patterns for a main / sub-agent / re-inject block
export const renderBudget = (resp: any, tag: string, attrs: string, tail = '', ceiling = CEILING, pool: any = resp) =>
  renderCompact(resp, pool, (n, t) => openTag(tag, n, t, attrs), `</${tag}>`, tail, ceiling)

// the trigger-at-action block: own tag, same gate / compact text / ceiling as the other compact blocks; the attribute comes ONLY from this 3-value set
export const ACTION_OPS = ['read', 'edit', 'run'] as const
export function renderAction(resp: any, op: string, tail = '', ceiling = CEILING, pool: any = resp) {
  const o = (ACTION_OPS as readonly string[]).includes(op) ? op : 'run'
  return renderCompact(resp, pool, () => `<ace-patterns-action op="${o}">`, '</ace-patterns-action>', tail, ceiling)
}
