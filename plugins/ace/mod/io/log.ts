// Relevance-log rows (ace_relevance_logger) through `$`: the search row builder, timestamps, APPEND_SH appends,
// and the symlink check for files written into the repo-controlled logs dir.
import { run } from './fs'
import { type Sess } from './state'
import { num, pyDumps } from '../lib/pyjson'
import { APPEND_SH } from '../lib/sh'
import { redactSafe } from '../lib/redact'
import { cpSlice } from '../lib/text'
import { isValidPatternId } from '../lib/render'

// relevance log 'search' row (ace_relevance_logger.log_search_metrics)
// user_prompt and search_query: redacted whole (through control characters), then cut to 200 / 100: a secret across a cut leaves no half
export function searchRow(a: { hook: string; sessionId: string; userPrompt: string; query: string; returned: any[];
  injected: any[]; projectId: string; orgId?: string; agentType: string; cohort: string; hookMs: number; nowIso: string; extra?: any }) {
  const conf = a.injected.map(p => num(p.confidence) ?? 0)
  const row: any = {
    timestamp: a.nowIso, event: 'search', hook: a.hook, session_id: a.sessionId, project_id: a.projectId,
    org_id: a.orgId ?? null, agent_type: a.agentType || 'main', user_prompt: cpSlice(redactSafe(a.userPrompt), 200),
    search_query: cpSlice(redactSafe(a.query), 100), patterns_returned: a.returned.length, patterns_injected: a.injected.length,
    patterns_filtered: a.returned.length - a.injected.length,
    avg_confidence: conf.length ? Math.round(conf.reduce((x, y) => x + y, 0) / conf.length * 1000) / 1000 : 0,
    domains: [...new Set(a.injected.map(p => p.domain).filter(Boolean))].slice(0, 10),  // 8.1.0 audit: what the model got
    top_patterns: a.injected.slice(0, 5).map(p => ({ id: p.id ?? 'unknown', confidence: p.confidence ?? 0, helpful: p.helpful ?? 0,
      harmful: p.harmful ?? 0, domain: p.domain ?? 'unknown', section: p.section ?? 'unknown',
      cumulative_v15_reward: p.cumulative_v15_reward ?? null, isAtRisk: p.isAtRisk ?? null,
      n_hot_pos: p.n_hot_pos ?? null, n_hot_neg: p.n_hot_neg ?? null })),
    render_cohort: a.cohort, hook_ms: a.hookMs,
  }
  // 8.4.21: ALL injected lesson ids (valid shape only, injected order, ids only); absent when none is left. No cap: a row is one stdin write to `cat >>`, no argv / line limit.
  const shown = a.injected.map(p => p.id).filter(isValidPatternId)
  if (shown.length) row.shown_ids = shown
  return Object.assign(row, a.extra || {})
}

// 8.4.12: size fields of a render's relevance row (post-release measurement); counts only, never lesson text. rendered_n = rows in the
// block, rendered_chars = the whole injected entry (framing / hint lines included), rendered_est_tokens = chars / 3.6 (an ESTIMATE, integer),
// gate_admitted = rows the gate admitted (gate_mode 'rerank' | 'cosine_fallback'; gate_ratio is null since 8.4.13: the fallback has no ratio), score_missing_n = rows of the pool without a valid score, fallback_top1 = always false since 8.4.13 (the top-one mode is gone; the field stays for the log contract).
export function renderStats(context: string | null | undefined, gate: { ratio: number | null; admitted: number; fallback: boolean; missing?: number; mode?: string | null } | undefined, n: number | undefined, profile?: { score_ref: number | null; pool_n: number; hidden_in_gaps_n?: number; score_profile: unknown[] }) {
  const chars = context?.length ?? 0
  return {  ...(profile ? { score_ref: profile.score_ref, pool_n: profile.pool_n, hidden_in_gaps_n: profile.hidden_in_gaps_n ?? 0, score_profile: profile.score_profile } : {}), rendered_n: n ?? 0, rendered_chars: chars, rendered_est_tokens: Math.floor(chars / 3.6), gate_ratio: gate?.ratio ?? null, gate_mode: gate?.mode ?? null, gate_admitted: gate?.admitted ?? 0, score_missing_n: gate?.missing ?? 0, fallback_top1: gate?.fallback ?? false }
}
// 8.4.18: two fixed top-level fields of a search answer, logged as numbers / a closed value only (never text): empty_reason exactly 'no_use' or exactly 'encode_timeout' / 'scored_too_few' / 'unjudged' (8.4.21: the scorer gave no complete reply) (8.4.19: technical failures on the server, not
// "nothing fitting"; anything else is left out), withheld_zero an integer 0..1e6 (anything else is left out). Absent = absent: nothing is defaulted.
// server 5.15.230: server_ms = the server's own search duration (a finite number 0..600000, stored rounded to an integer), degraded = the server
// answered in a reduced way (exactly true or false). Log row only, never injected or cached. Anything else (or an older server): the field is left out.
export function serverTiming(resp: any): { server_ms?: number; degraded?: boolean } {
  const o: { server_ms?: number; degraded?: boolean } = {}
  try {  // a getter that throws must never break a search
    const m = num(resp?.server_ms)  // a parsed float is boxed (PyFloat): num() unboxes it
    if (m !== undefined && Number.isFinite(m) && m >= 0 && m <= 600_000) o.server_ms = Math.round(m)
    if (resp?.degraded === true || resp?.degraded === false) o.degraded = resp.degraded
  } catch { return {} }
  return o
}
export function serverFields(resp: any): { empty_reason?: 'no_use' | 'encode_timeout' | 'scored_too_few' | 'unjudged'; withheld_zero?: number; server_ms?: number; degraded?: boolean } {
  const o: { empty_reason?: 'no_use' | 'encode_timeout' | 'scored_too_few' | 'unjudged'; withheld_zero?: number; server_ms?: number; degraded?: boolean } = serverTiming(resp)
  const er = resp?.empty_reason
  if (er === 'no_use' || er === 'encode_timeout' || er === 'scored_too_few' || er === 'unjudged') o.empty_reason = er
  const w = resp?.withheld_zero
  if (typeof w === 'number' && Number.isInteger(w) && w >= 0 && w <= 1_000_000) o.withheld_zero = w
  return o
}
export async function nowIso($: any) { return new Date(await $.clock.now()).toISOString() } // UTC, trailing Z
export function relLog($: any, s: Sess, obj: any) {
  return run($, ['/bin/sh', '-c', APPEND_SH, 'sh', `${s.logs}/ace-relevance.jsonl`, s.logRoot], { stdin: pyDumps(s.pluginVersion ? { ...obj, plugin_version: s.pluginVersion } : obj) + '\n' })
}
// 8.4.18: ONE terminal row per task id. Rank (higher wins): 3 a real learn outcome (learn_dispatched / learn_parked / trace_sinked /
// learn_skipped / learn_lost: written by the learn path itself, which reaps the state, so nothing competes after it), 2 task_replaced /
// session_end_pending, 1 turn_dropped (the state stays after it: it is NOT an end). endRow writes a row only when its rank is above the
// one already written for that id in this load: a repeated turn_dropped, or a turn_dropped after a task_replaced, is not written;
// a task_replaced after a turn_dropped is (the later real end supersedes it). A reload starts the memory over (a log reader keeps the highest rank per id).
const END_RANK: Record<string, number> = { turn_dropped: 1, task_replaced: 2, session_end_pending: 2, task_absorbed: 2 }  // task_absorbed: a queued prompt's id taken into the running task (handlers/prompt.ts absorbPending)
export async function endRow($: any, L: { ended?: Map<string, number> }, s: Sess, row: Record<string, unknown> & { event: string }) {
  const id = row.task_session_id, rank = END_RANK[row.event]
  if (typeof id !== 'string' || !id || !rank) return
  const seen = L.ended ??= new Map()
  if ((seen.get(id) ?? 0) >= rank) return
  if (seen.size > 500) seen.clear()
  seen.set(id, rank)
  await relLog($, s, { timestamp: await nowIso($), session_id: s.sessionId, ...row, source: 'mod' }).catch(() => {})
}
// P6: one text-free `search_skipped` row per prompt / spawn the mod did not search for: `reason` names why, `headless` =
// session.start isInteractive false (null = not heard).
export async function skipLog($: any, s: Sess, interactive: boolean | undefined, hook: string, reason: string, extra: Record<string, unknown> = {}) {
  return relLog($, s, { timestamp: await nowIso($), event: 'search_skipped', hook, reason,
    headless: typeof interactive === 'boolean' ? !interactive : null, session_id: s.sessionId, project_id: s.project, ...extra, source: 'mod' })
}
// §24: never write through a symlinked .claude, .claude/data, .claude/data/logs or target (repo-controlled).
export async function logsSafe($: any, s: Sess, name: string): Promise<boolean> {
  for (const [dir, entry] of [[s.logRoot, '.claude'], [`${s.logRoot}/.claude`, 'data'], [`${s.logRoot}/.claude/data`, 'logs'], [s.logs, name]]) {
    const list: any[] = await $.fs.list(dir).catch(() => [])
    if (list.some(f => f.name === entry && f.isLink)) return false
  }
  return true
}
