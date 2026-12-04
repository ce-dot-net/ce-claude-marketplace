// Relevance-log rows (ace_relevance_logger) through `$`: the search row builder, timestamps, APPEND_SH appends,
// and the symlink check for files written into the repo-controlled logs dir.
import { readJson, run, writePrivate } from './fs'
import { type Sess } from './state'
import { num, pyDumps } from '../lib/pyjson'
import { APPEND_SH } from '../lib/sh'

// relevance log 'search' row (ace_relevance_logger.log_search_metrics)
export function searchRow(a: { hook: string; sessionId: string; userPrompt: string; query: string; returned: any[];
  injected: any[]; projectId: string; orgId?: string; agentType: string; cohort: string; hookMs: number; nowIso: string; extra?: any }) {
  const conf = a.injected.map(p => num(p.confidence) ?? 0)
  const row: any = {
    timestamp: a.nowIso, event: 'search', hook: a.hook, session_id: a.sessionId, project_id: a.projectId,
    org_id: a.orgId ?? null, agent_type: a.agentType || 'main', user_prompt: a.userPrompt.slice(0, 200),
    search_query: a.query.slice(0, 100), patterns_returned: a.returned.length, patterns_injected: a.injected.length,
    patterns_filtered: a.returned.length - a.injected.length,
    avg_confidence: conf.length ? Math.round(conf.reduce((x, y) => x + y, 0) / conf.length * 1000) / 1000 : 0,
    domains: [...new Set(a.injected.map(p => p.domain).filter(Boolean))].slice(0, 10),  // 8.1.0 audit: what the model got
    top_patterns: a.injected.slice(0, 5).map(p => ({ id: p.id ?? 'unknown', confidence: p.confidence ?? 0, helpful: p.helpful ?? 0,
      harmful: p.harmful ?? 0, domain: p.domain ?? 'unknown', section: p.section ?? 'unknown',
      content: String(p.content ?? '').slice(0, 100) + (String(p.content ?? '').length > 100 ? '...' : ''),
      cumulative_v15_reward: p.cumulative_v15_reward ?? null, isAtRisk: p.isAtRisk ?? null,
      n_hot_pos: p.n_hot_pos ?? null, n_hot_neg: p.n_hot_neg ?? null })),
    render_cohort: a.cohort, hook_ms: a.hookMs,
  }
  return Object.assign(row, a.extra || {})
}

export async function nowIso($: any) { return new Date(await $.clock.now()).toISOString() } // UTC, trailing Z
export function relLog($: any, s: Sess, obj: any) {
  return run($, ['/bin/sh', '-c', APPEND_SH, 'sh', `${s.logs}/ace-relevance.jsonl`, s.logRoot], { stdin: pyDumps(obj) + '\n' })
}
// P6: one text-free `search_skipped` row per prompt / spawn the mod did not search for. `reason` keeps its old values; `skip` is the
// finer one (too_short, machine_prefix, machine_origin, isMeta, no_task_command, workflow_placeholder, fork); `headless` = session.start
// isInteractive false (null = not heard); `skip_n` = this conversation's count of that hook + skip (<sdir>/skip-counts.json).
export async function skipLog($: any, s: Sess, interactive: boolean | undefined, hook: string, reason: string, skip: string, extra: Record<string, unknown> = {}) {
  const f = `${s.sdir}/skip-counts.json`, key = `${hook}:${skip}`
  let n: number | null = null  // ponytail: read-modify-write without a lock, parallel spawns may lose a count; the rows are the record
  try {
    const c = await readJson($, f), counts = c && typeof c === 'object' && !Array.isArray(c) ? c : {}
    n = (num(counts[key]) ?? 0) + 1
    await writePrivate($, f, JSON.stringify({ ...counts, [key]: n }))
  } catch { /* the row still goes out */ }
  return relLog($, s, { timestamp: await nowIso($), event: 'search_skipped', hook, reason, skip, skip_n: n,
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
