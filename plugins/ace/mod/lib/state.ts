// Pure state shapes: data-root derivation (plugin_data_dir), patterns-used merge (append_patterns_used),
// reuse-cache keys (ace_search_cache). No `$`, no I/O.
import { LAYOUT_A_VALUES, sha256Hex } from './cohort'
import { cpSlice } from './text'
import { redact } from './redact'
import { isValidPatternId, STATE_CAP } from './render'
import { CONTENT_CAP } from './evidence'

// ---------- plugin_data_dir ----------
export const safeComponent = (c: string | undefined | null): string => {
  const s = String(c ?? '').replace(/[^A-Za-z0-9_.-]/g, '_')
  return s === '' ? 'default' : s === '.' || s === '..' ? '_' : s
}
// S3 handover: exactly one chain learns a Stop / SubagentStop. Whichever sees it first claims it in stop-claim-<key>.json
// (the mod's classic.* hook in Claude Code's chain [managed hooks, hooks modules, settings hooks as core], else the
// Python Stop); the other steps aside, whatever the gap between them. The id names THIS stop by the fields both read
// from the same stdin; STOP_CLAIM_MAX_S only bounds a claim's life. Python twin: plugin_data_dir.stop_claim.
export const STOP_CLAIM_MAX_S = 600
const field = (v: unknown) => typeof v === 'string' ? v : ''
export const stopClaimKey = (e: any): string => e?.hook_event_name === 'SubagentStop' ? `agent-${safeComponent(field(e.agent_id))}` : 'main'
export const stopClaimId = (e: any): string =>
  sha256Hex(['session_id', 'hook_event_name', 'agent_id', 'prompt_id', 'last_assistant_message'].map(k => field(e?.[k])).join('\x1f'))
export const STOP_OVERLAP_S = 10  // a matching claim of this chain younger than this is a concurrent duplicate's, not a later stop's
// The file operations the claim needs (the mod: $.fs + ln / mv / rm; the race test: node:fs).
export type ClaimFs = {
  read(path: string): Promise<string | undefined>
  link(text: string, path: string): Promise<'ok' | 'exists' | 'error'>  // exclusive create with the whole content (temp file + link(2))
  move(from: string, to: string): Promise<boolean>                     // rename(2) to a fresh name; true = moved
  remove(path: string): Promise<void>
}
const liveClaim = (raw: string | undefined, id: string, nowS: number): any => {
  let c: any
  try { c = raw === undefined ? null : JSON.parse(raw) } catch { c = null }
  return c && c.id === id && typeof c.chain === 'string' && typeof c.at === 'number' && nowS - c.at < STOP_CLAIM_MAX_S ? c : null
}
// true = this chain learns the stop. Exclusive in both chains, same rules (Python twin: plugin_data_dir.stop_claim):
// no claim: link ours (a race's loser re-reads the winner's); the other chain's live claim on this stop: step aside and
// consume it (the stdin has no per-stop id, so an identical later stop must start from none); our chain's: ours when
// taken with our nonce or older than STOP_OVERLAP_S (a later identical stop), else a concurrent duplicate's; another stop's or a stale claim:
// one racer moves it to a tomb, then claims. Unwritable: the mod steps aside (the Python chain learns on the same failure).
// nonce: the claimant's identity (the mod: one per load, so its own earlier claim is recognised; Python: one per process).
export async function acquireStop(fs: ClaimFs, path: string, e: any, nowS: number, chain: string, nonce: string): Promise<boolean> {
  const id = stopClaimId(e), mine = JSON.stringify({ id, chain, at: nowS, by: nonce })
  for (let i = 0; i < 3; i++) {
    const raw = await fs.read(path)
    if (raw === undefined) {
      const r = await fs.link(mine, path)
      if (r !== 'exists') return r === 'ok' || chain !== 'mod'
      continue
    }
    const c = liveClaim(raw, id, nowS)
    if (c) {
      if (c.chain !== chain) { await fs.remove(path); return false }
      return c.by === nonce || nowS - c.at >= STOP_OVERLAP_S  // our own earlier claim (same nonce) or old enough: a later stop
    }
    const tomb = `${path}.tomb-${nonce}`
    if (await fs.move(path, tomb)) {
      const moved = await fs.read(tomb)
      if (moved !== undefined && moved !== raw) await fs.link(moved, path)  // a fresh claim landed between the read and the move: put it back
      await fs.remove(tomb)
    }
  }
  return chain !== 'mod'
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
export type StateUpdate = { ids?: string[]; retrievalId?: string | null; rlog?: Record<string, number>; tsid?: string | null
  userPrompt?: string; rendered?: string; hook?: string; parentTaskId?: string; agentType?: string; renderVariant?: string; renderLayout?: string | null
  renderControlPct?: number  // 8.4.3: the control share that applied when render_variant was rendered (frozen for the trace)
  contents?: Record<string, string>; evalStats?: { avg_relevance: number; domains: number }
  searchOrg?: string; searchProject?: string
  forkOf?: string
  startHead?: string; promptId?: string }  // 8.4.6 promptId: Claude Code's prompt_id of the task (the Python Stop's rebind anchor)  // 8.4.6: HEAD at task start ('' = none): the base of git.session_commits  // mod-only: a fork's parent retrieval_id (ACE_FORK_RETRIEVAL_ID=1) -> trace.fork_of  // 8.2.6: the binding the search ran with = where the learn goes
export function mergeState(prior: any, u: StateUpdate): any {
  const p = prior && typeof prior === 'object' && !Array.isArray(prior) ? prior : {}
  const ids: string[] = Array.isArray(p.pattern_ids) ? [...p.pattern_ids] : Array.isArray(prior) ? [...prior] : []
  for (const id of u.ids ?? []) if (isValidPatternId(id) && !ids.includes(id)) ids.push(id)
  const state: any = {
    pattern_ids: ids,
    retrieval_id: u.retrievalId ?? p.retrieval_id ?? null,
    retrieval_log_ids: { ...(p.retrieval_log_ids ?? {}), ...(u.rlog ?? {}) },
    task_session_id: u.tsid ?? p.task_session_id ?? null,
  }
  // full steps: the whole request (patterns_used_state.USER_PROMPT_MAX, same value); round 5 F14: a NEW prompt is redacted on write
  const up = u.userPrompt ? redact(cpSlice(u.userPrompt, USER_PROMPT_MAX)) : p.user_prompt
  if (up) state.user_prompt = up
  const rc = u.rendered ?? p.rendered_context
  if (rc !== undefined && rc !== null) state.rendered_context = cpSlice(rc, STATE_CAP)
  const he = u.hook ?? p.hook_event_name
  if (he) state.hook_event_name = he
  const pt = u.parentTaskId ?? p.parent_task_id
  if (pt) state.parent_task_id = pt
  const rv = u.renderVariant ?? p.render_variant // §28: the variant ACTUALLY rendered, read back at learn
  if (rv) state.render_variant = rv
  const rl = u.renderLayout === undefined ? p.render_layout : u.renderLayout  // layout-a arm: set only when it ACTUALLY rendered; null = rendered without it (clears), undefined = keep
  if (typeof rl === 'string' && LAYOUT_A_VALUES.includes(rl)) state.render_layout = rl
  const rcp = u.renderControlPct ?? p.render_control_pct  // 8.4.3: written with render_variant, read back at learn (trace render_control_pct)
  if (typeof rcp === 'number' && Number.isInteger(rcp) && rcp >= 0 && rcp <= 100) state.render_control_pct = rcp
  const pc: Record<string, string> = { ...(p.pattern_contents && typeof p.pattern_contents === 'object' ? p.pattern_contents : {}) }
  for (const [id, t] of Object.entries(u.contents ?? {})) if (isValidPatternId(id) && typeof t === 'string' && t) pc[id] = cpSlice(t, CONTENT_CAP)
  if (Object.keys(pc).length) state.pattern_contents = pc  // §31 (Python writes it after its optional keys too)
  const sh = u.startHead ?? p.start_head  // 8.4.6 (Python key order: after pattern_contents)
  if (typeof sh === 'string') state.start_head = sh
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
  const at = u.agentType ?? p.agent_type // mod-only: its turn.complete carries no agent type; Python ignores the key
  if (at) state.agent_type = at
  return state
}

// DESIGN §32: ace_search_cache key (sha256 of project \x1f kind \x1f normalized query), same file as the Python chain.
export const REUSE_TTL_MS = 15 * 60_000
export const normalizeQuery = (q: string) => String(q ?? '').replace(/<task-id>[\s\S]*?<\/task-id>/gi, ' ').split(/\s+/).filter(Boolean).join(' ').toLowerCase()
export const reuseKey = (project: string, kind: string, query: string) => sha256Hex([project, kind, normalizeQuery(query)].join('\x1f'))
export const reuseEnabled = (raw: unknown, kind: string) => (raw == null ? 'domain,subagent' : String(raw)).split(',').map(x => x.trim()).includes(kind)
