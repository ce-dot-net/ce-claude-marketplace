// Pure state shapes: data-root derivation (plugin_data_dir), patterns-used merge (append_patterns_used),
// reuse-cache keys (ace_search_cache). No `$`, no I/O.
import { sha256Hex } from './cohort'
import { cpSlice } from './text'
import { redactSafe } from './redact'
import { shapeTask } from './paste'
import { isValidPatternId, STATE_CAP } from './render'
import { CONTENT_CAP } from './evidence'
import { num } from './pyjson'

// ---------- plugin_data_dir ----------
export const safeComponent = (c: string | undefined | null): string => {
  const s = String(c ?? '').replace(/[^A-Za-z0-9_.-]/g, '_')
  return s === '' ? 'default' : s === '.' || s === '..' ? '_' : s
}
// F1: a mod reads the HOST env, so the plugin-data variable there may name another plugin. Derive CC's own dir name:
// <config>/plugins/cache/<marketplace>/<name>/<ver> -> <config>/plugins/data/<name>-<marketplace>; else <name>-inline.
export function dataRootFromPluginRoot(home: string, root: string, name: string, configDir?: string): string {
  const m = /^(.*)\/plugins\/cache\/([^/]+)\/([^/]+)\/[^/]+\/?$/.exec(root)
  if (m) return `${m[1]}/plugins/data/${m[3]}-${m[2]}`
  return `${configDir || home + '/.claude'}/plugins/data/${name}-inline`
}

// ---------- patterns_used_state.append_patterns_used: same merge, same key order, same bytes ----------
export const USER_PROMPT_MAX = 200_000  // = TEXT_HARD_CAP_CHARS: the trace's task cap decides, never this store (was 4000)
// 8.4.12: what ONE search showed (its own retrieval_id + the retrieval_log_ids of the rows it rendered, in shown order); undefined when it showed nothing
export type ShownSearch = { retrieval_id: string; log_ids: number[]; cached?: true }  // cached: answered from the local reuse cache (the id is the cached search's)
export const shownUpdate = (retrievalId: unknown, r: { ids: string[]; rlog: Record<string, number> }, cached = false): ShownSearch | undefined => {
  const log_ids = logIdsOf(r.ids, r.rlog)
  return typeof retrievalId === 'string' && retrievalId && log_ids.length ? { retrieval_id: retrievalId, log_ids, ...(cached ? { cached: true as const } : {}) } : undefined
}
// 8.4.12 (log only): the [log id, rank, score ratio] of every row a search showed, from the render's shownScores; stored per retrieval_id in the state
// (mod-only key shown_scores, last) so the learn row can say where each APPLIED lesson ranked. Numbers only; the id is the integer retrieval_log_id.
export type ShownScore = [number, number | null, number | null]
export const shownScoresOf = (r: { ids: string[]; rlog: Record<string, number>; shownScores?: Record<string, [number | null, number | null]> }): ShownScore[] =>
  r.shownScores ? r.ids.filter(id => id in r.rlog && id in r.shownScores!).map(id => [r.rlog[id]!, r.shownScores![id]![0], r.shownScores![id]![1]] as ShownScore) : []
// applied_profile: per applied log id [rank in the pool of the search that showed it, ratio to that search's reference, the first 8 chars of its retrieval_id]
export function appliedProfile(shownScores: unknown, applied: number[]): [number | null, number | null, string][] {
  if (!shownScores || typeof shownScores !== 'object') return []
  const out: [number | null, number | null, string][] = []
  for (const l of applied) for (const [rid, rows] of Object.entries(shownScores as Record<string, ShownScore[]>)) {
    const hit = Array.isArray(rows) ? rows.find(x => x[0] === l) : undefined
    if (hit) { out.push([hit[1], hit[2], rid.slice(0, 8)]); break }
  }
  return out
}
// The host refuses to read a file above 4 MiB (readJson then sees the state as ABSENT: replay and learning lost). A technical limit, not a policy count: the state is
// written below this margin (see updateState).
export const STATE_MAX_BYTES = 3 * 1024 * 1024
// Safety net, not a policy: the host refuses to read a file above 4 MiB (readJson then sees the state as ABSENT: replay and learning lost), so the state is never
// written above STATE_MAX_BYTES. 8.4.11 stored the lesson texts without a bound; a realistic search adds ~160 KB at the worst case (~20 searches per task before 3 MiB).
// Incoming-first (updateState): what the CURRENT task needs from its earlier searches (their texts, shown_searches, ids, log ids, credit) is never shed; the incoming
// update gives up its convenience payload first, then the oldest diagnostic shown_scores. Past that the update is not written (state_overflow).
const u8 = (t: string) => new TextEncoder().encode(t).length
export const stateBytes = u8
// the oldest shown_scores entries (diagnostic only: applied_profile degrades to best-effort) until the state fits; returns how many entries went
export function shedScores(state: any, dump: (s: any) => string, max = STATE_MAX_BYTES): { text: string; dropped: number } {
  let text = dump(state), size = u8(text), dropped = 0
  const sc = state.shown_scores
  if (size > max && sc && typeof sc === 'object' && !Array.isArray(sc)) {
    for (const k of Object.keys(sc)) { if (size <= max) break; size -= u8(dump(sc[k])) + u8(k) + 4; dropped++; delete sc[k] }
    if (!Object.keys(sc).length) delete state.shown_scores
    text = dump(state)
  }
  return { text, dropped }
}
export const logIdsOf = (ids: string[], rlog: Record<string, number>): number[] => ids.filter(id => id in rlog).map(id => rlog[id]!)
export type StateUpdate = { shown?: ShownSearch; scores?: ShownScore[]; renderedShown?: number[]; renderedCredit?: Record<string, number>; renderedContents?: Record<string, string>; expectTask?: string | null; renderedCached?: boolean  // renderedShown: the log ids of the re-inject copy (stored with its retrieval_id as rendered_shown; undefined keeps)
  ids?: string[]; retrievalId?: string | null; rlog?: Record<string, number>; tsid?: string | null
  userPrompt?: string; rendered?: string; hook?: string; parentTaskId?: string; agentType?: string; renderVariant?: string;
  renderControlPct?: number  // 8.4.3: the control share that applied when render_variant was rendered (frozen for the trace)
  contents?: Record<string, string>; evalStats?: { avg_relevance: number; domains: number }
  searchOrg?: string; searchProject?: string
  forkOf?: string
  taskAnswerEnd?: string  // 8.4.22: the last visible answer paragraph before the task's prompt (redacted, taken at typing, only with the gate open) -> trace.task_answer_end
  after?: number  // 8.4.23: the tool steps of the task done when ids were delivered WITH a tool result (the step that carried them counts as done): a NEW id is credited by later steps only; absent = the task start
  continuationOf?: string; continuationSeq?: number  // wake continuation (io/continuation.ts): the original task id and this continuation's number
  machineStretch?: boolean  // a machine stretch (io/continuation.ts): learned only with >= 3 calls and a state-changing one
  stretchOf?: string  // a main stretch: the task that made its launching call, sent or not (io/reaction.ts answer count; never in a trace)
  nonVoter?: boolean  // the task's prompt may not vote (lib/text.ts voterOrigin: sdk, channel, slack-ping, ...): its turn never moves the vote target
  before?: string[]  // the helper ids already running when the task began (io/state.ts readSeen): only a helper NOT in it defers the task
  startHead?: string; promptId?: string; taskOrigin?: string }  // 8.4.6 promptId: Claude Code's prompt_id of the task (the Python Stop's rebind anchor)  // 8.4.6: HEAD at task start ('' = none): the base of git.session_commits  // mod-only: a fork's parent retrieval_id (ACE_FORK_RETRIEVAL_ID=1) -> trace.fork_of  // 8.2.6: the binding the search ran with = where the learn goes
export function mergeState(prior: any, u: StateUpdate): any {
  const p = prior && typeof prior === 'object' && !Array.isArray(prior) ? prior : {}
  const ids: string[] = Array.isArray(p.pattern_ids) ? [...p.pattern_ids] : Array.isArray(prior) ? [...prior] : []
  const was = new Set(ids)
  const have = new Set(ids)  // a set, not includes(): a very large update must not make the merge quadratic
  for (const id of u.ids ?? []) if (isValidPatternId(id) && !have.has(id)) { have.add(id); ids.push(id) }
  const state: any = {
    pattern_ids: ids,
    retrieval_id: u.retrievalId ?? p.retrieval_id ?? null,
    retrieval_log_ids: { ...(p.retrieval_log_ids ?? {}), ...(u.rlog ?? {}) },
    task_session_id: u.tsid ?? p.task_session_id ?? null,
  }
  // full steps: the whole request (patterns_used_state.USER_PROMPT_MAX, same value); round 5 F14: a NEW prompt is redacted on write
  // a message with a paste tag is shaped by lib/paste.ts HERE, where the raw text still exists; any other is stored as before
  const up = !u.userPrompt ? p.user_prompt : shapeTask(u.userPrompt, USER_PROMPT_MAX)?.text ?? cpSlice(redactSafe(u.userPrompt), USER_PROMPT_MAX)  // redacted whole, then cut
  if (up) state.user_prompt = up
  const rc = u.rendered ?? p.rendered_context
  if (rc !== undefined && rc !== null) state.rendered_context = cpSlice(rc, STATE_CAP)
  const he = u.hook ?? p.hook_event_name
  if (he) state.hook_event_name = he
  const pt = u.parentTaskId ?? p.parent_task_id
  if (pt) state.parent_task_id = pt
  const rv = u.renderVariant ?? p.render_variant // §28: the variant ACTUALLY rendered, read back at learn
  if (rv) state.render_variant = rv
  const rcp = u.renderControlPct ?? p.render_control_pct  // 8.4.3: written with render_variant, read back at learn (trace render_control_pct)
  if (typeof rcp === 'number' && Number.isInteger(rcp) && rcp >= 0 && rcp <= 100) state.render_control_pct = rcp
  const pc: Record<string, string> = { ...(p.pattern_contents && typeof p.pattern_contents === 'object' ? p.pattern_contents : {}) }
  for (const [id, t] of Object.entries(u.contents ?? {})) if (isValidPatternId(id) && typeof t === 'string' && t) pc[id] = cpSlice(t, CONTENT_CAP)
  if (Object.keys(pc).length) state.pattern_contents = pc  // §31 (Python writes it after its optional keys too)
  const to = u.taskOrigin ?? p.task_origin  // 8.4.7: a machine-origin task (the kind), never a human prompt
  if (typeof to === 'string' && to) state.task_origin = to
  const sh = u.startHead ?? p.start_head  // 8.4.6 (Python key order: after pattern_contents)
  if (typeof sh === 'string') state.start_head = sh
  const bf = u.before ?? p.before_running  // mod-only
  if (Array.isArray(bf) && bf.every(x => typeof x === 'string')) state.before_running = bf
  const es = u.evalStats ?? p.eval_stats  // self-eval numbers of the task's search, read by Stop (Python key order)
  if (es && typeof es === 'object' && !Array.isArray(es)) state.eval_stats = es
  if (state.retrieval_id) {  // 8.2.6 (Python key order): only a search that produced a retrieval_id binds the learn
    const [so, sp] = u.searchOrg && u.searchProject ? [u.searchOrg, u.searchProject] : [p.search_org, p.search_project]
    if (so && sp) { state.search_org = so; state.search_project = sp }  // a pair or none
  }
  const pi = u.promptId ?? p.prompt_id  // 8.4.6 (Python key order: after search_project): patterns_used_state.load_search_binding's anchor
  if (typeof pi === 'string' && pi) state.prompt_id = pi
  const fo = u.forkOf ?? p.fork_of_retrieval_id  // mod-only (after the Python keys): the fork marker's parent retrieval
  if (fo) state.fork_of_retrieval_id = fo
  const tae = u.taskAnswerEnd ?? p.task_answer_end  // 8.4.22 (mod-only)
  if (typeof tae === 'string' && tae) state.task_answer_end = tae
  // 8.4.12 (mod-only, last): shown_searches = per search what it showed; the same retrieval_id twice = union, order kept. Absent when nothing was shown.
  const ss: ShownSearch[] = Array.isArray(p.shown_searches) ? p.shown_searches.filter((e: any) => e && typeof e.retrieval_id === 'string' && Array.isArray(e.log_ids)).map((e: any) => ({ retrieval_id: e.retrieval_id, log_ids: [...e.log_ids], ...(e.cached === true ? { cached: true as const } : {}) })) : []
  if (u.shown?.retrieval_id && u.shown.log_ids.length) {
    const hit = ss.find(e => e.retrieval_id === u.shown!.retrieval_id)
    if (hit) { for (const x of u.shown.log_ids) if (!hit.log_ids.includes(x)) hit.log_ids.push(x); if (!u.shown.cached) delete hit.cached }  // a fresh search of the same id wins
    else ss.push({ retrieval_id: u.shown.retrieval_id, log_ids: [...u.shown.log_ids], ...(u.shown.cached ? { cached: true as const } : {}) })
  }
  if (ss.length) state.shown_searches = ss
  // 8.4.23 (mod-only): delivered_after = { lesson id: tool steps done at its delivery } for a lesson that arrived with a tool result; the evidence looks at later steps only.
  // The first delivery wins; ids of the task start (and already known ones) have none. Values are kept as read (a pyLoads float stays a float; pyDumps writes it back).
  const da: Record<string, unknown> = {}
  if (p.delivered_after && typeof p.delivered_after === 'object' && !Array.isArray(p.delivered_after))
    for (const [k, v] of Object.entries(p.delivered_after)) { const n = num(v); if (n !== undefined && n > 0 && Number.isFinite(n)) da[k] = v }
  if (typeof u.after === 'number' && u.after > 0) for (const id of u.ids ?? []) if (isValidPatternId(id) && !was.has(id) && !(id in da)) da[id] = u.after
  if (Object.keys(da).length) state.delivered_after = da
  const rs = u.renderedShown !== undefined ? (u.renderedShown.length && state.retrieval_id ? { retrieval_id: state.retrieval_id, log_ids: u.renderedShown, ...(u.renderedCached ? { cached: true as const } : {}) } : undefined) : p.rendered_shown
  if (rs) state.rendered_shown = rs
  const at = u.agentType ?? p.agent_type // mod-only: its turn.complete carries no agent type; Python ignores the key
  if (at) state.agent_type = at
  // 8.4.12 (mod-only, after rendered_shown, log only): shown_scores = { retrieval_id: [[log id, rank, ratio]] } of what the searches showed; union per log id
  // bounded by relevance of use, no count cap: a row stays only while its log id is the LIVE one of its lesson (retrieval_log_ids keeps the newest log id per
  // lesson, and that is what a trace applies); when a later search re-logs a lesson, the old log id is dead and is dropped, and a retrieval with no row left is
  // dropped. Only the touched / affected keys are rebuilt: no clone of the whole map per merge.
  const sc: Record<string, ShownScore[]> = p.shown_scores && typeof p.shown_scores === 'object' && !Array.isArray(p.shown_scores) ? { ...(p.shown_scores as Record<string, ShownScore[]>) } : {}
  const dead = new Set<number>()
  for (const [id, l] of Object.entries(u.rlog ?? {})) { const old = p.retrieval_log_ids?.[id]; if (typeof old === 'number' && old !== l) dead.add(old) }
  if (dead.size) for (const k of Object.keys(sc)) {
    const rows = Array.isArray(sc[k]) ? sc[k]! : []
    if (!rows.some(x => dead.has(x[0]))) continue
    const keep = rows.filter(x => !dead.has(x[0]))
    if (keep.length) sc[k] = keep; else delete sc[k]
  }
  const scRid = u.shown?.retrieval_id ?? (u.scores?.length ? state.retrieval_id : undefined)  // a search that showed nothing fresh still keeps its replayed rows
  if (scRid && u.scores?.length) {
    const cur = Array.isArray(sc[scRid]) ? [...sc[scRid]!] : []
    for (const x of u.scores) if (!cur.some(y => y[0] === x[0])) cur.push([...x] as ShownScore)
    sc[scRid] = cur
  }
  if (Object.keys(sc).length) state.shown_scores = sc
  // mod-only, last: the re-inject copy's own lesson id -> log id (what the replay credits once the copy is shown again); replaced with rendered_shown, else kept
  const rcr = u.renderedShown !== undefined ? (u.renderedShown.length ? u.renderedCredit : undefined) : p.rendered_credit
  if (rcr && typeof rcr === 'object' && !Array.isArray(rcr) && Object.keys(rcr).length) state.rendered_credit = rcr
  // the copy's lesson texts (evidence matching / self-eval after the replay), capped like pattern_contents, and only what pattern_contents does not already hold
  const rco: Record<string, string> = {}
  if (u.renderedShown !== undefined) { if (u.renderedShown.length) for (const [id, t] of Object.entries(u.renderedContents ?? {})) { const n = isValidPatternId(id) && typeof t === 'string' ? cpSlice(t, CONTENT_CAP) : ''; if (n && pc[id] !== n) rco[id] = n } }
  else if (p.rendered_contents && typeof p.rendered_contents === 'object' && !Array.isArray(p.rendered_contents)) for (const [id, t] of Object.entries(p.rendered_contents as Record<string, string>)) if (pc[id] !== t) rco[id] = t
  if (Object.keys(rco).length) state.rendered_contents = rco
  const co = u.continuationOf ?? p.continuation_of, cs = u.continuationSeq ?? p.continuation_seq  // mod-only, last: a continuation state's marker (io/continuation.ts)
  if (typeof co === 'string' && co && Number.isInteger(cs) && cs > 0) { state.continuation_of = co; state.continuation_seq = cs }
  if (u.machineStretch ?? p.machine_stretch) state.machine_stretch = true
  const so = u.stretchOf ?? p.stretch_of
  if (typeof so === 'string' && so) state.stretch_of = so  // mod-only, last, only on a stretch
  if (u.nonVoter ?? p.non_voter) state.non_voter = true  // mod-only, last, only when true: a voter's state is byte-identical to before
  return state
}

// DESIGN §32: ace_search_cache key (sha256 of project \x1f kind \x1f normalized query), same file as the Python chain.
export const REUSE_TTL_MS = 15 * 60_000
// every <task-id>...</task-id> (ASCII case ignored, the shortest one) becomes one space, by indexOf on an ASCII-lowercased copy of the same length:
// a lazy pattern searched to the end from every opener without a closer (251 ms at 100k); an opener with no closer after it ends the loop
function dropTaskIds(q: string): string {
  const low = q.replace(/[A-Z]+/g, x => x.toLowerCase())
  let out = '', at = 0
  for (;;) {
    const i = low.indexOf('<task-id>', at)
    if (i < 0) break
    const j = low.indexOf('</task-id>', i + 9)
    if (j < 0) break
    out += q.slice(at, i) + ' '
    at = j + 10
  }
  return out + q.slice(at)
}
export const normalizeQuery = (q: string) => dropTaskIds(String(q ?? '')).split(/\s+/).filter(Boolean).join(' ').toLowerCase()
// 8.4.12: the org is part of the key (an entry of another org, or an old key without it, never matches and is pruned at its TTL)
export const reuseKey = (org: string | undefined, project: string, kind: string, query: string) => sha256Hex([org ?? '', project, kind, normalizeQuery(query)].join('\x1f'))
export const reuseEnabled = (raw: unknown, kind: string) => (raw == null ? 'subagent' : String(raw)).split(',').map(x => x.trim()).includes(kind)
