import { type Cmd, type Kit, json } from './kit'
import { crashAnsweredLine, deadLines, dropLine, healthLines, receiptCounts, receiptLine } from '../io/health'
import { lifeLines } from '../io/life'
import { classify, globalConfigPath, problemLine, readEnv } from '../context/index'
import { cliRun } from '../io/cli'
import { run } from '../io/fs'
import { refreshInterpreter } from '../io/python'
import { installer } from '../io/installer'
import { dataRoot, readSwitch } from '../io/state'
import { CLIENT_POLICY_FILE, clientPolicyLine } from '../lib/cohort'
// Local checks plus one status call: binding (source, path, tried, warnings), CLI, auth/server, global projectId warning.
export const doctor: Cmd = { name: 'doctor', md: 'ace-doctor', description: 'Diagnose binding, CLI, login and server' }
export async function doctorCmd($: any, { c, cli, parts }: Kit): Promise<string> {
    const out: string[] = []
    const cc: any = c
    out.push(cc.bound ? `binding  ✓ ${cc.projectId} (org ${cc.orgId}) via ${cc.source}${cc.path ? ` · ${cc.path}` : ''}`
      : `binding  ✗ ${cc.reason}${cc.path ? ` · ${cc.path}` : ''}`)
    if (!cc.bound && cc.tried) out.push('  tried: ' + cc.tried.map((t: any) => t.path ?? `${t.source}${t.key ? ` (${t.key})` : ''}`).join(', '))
    const env = await readEnv($)
    const g = globalConfigPath(env), gpath = env.HOME && g.startsWith(env.HOME + '/') ? '~' + g.slice(env.HOME.length) : g
    for (const w of cc.warnings ?? []) out.push(`warning  ${w === 'global_project_id_ignored'
      ? `global projectId in ${gpath} is ignored: bind each repo with .ace/config.json` : w}`)
    out.push(`log root ${c.root}`)
    out.push(await logCounts($, `${c.root}/.claude/data/logs`))
    out.push(await healthLines($, `${c.root}/.claude/data/logs`))
    if (parts) { try { out.push(parts()) } catch { /* the other lines stand */ } }  // this load's hooks and jobs: seen, never seen, failed
    out.push(...await lifeLines($, await dataRoot($)))  // 8.4.12: refused process.run, earlier sessions that never ended
    out.push(await deadLines($, await dataRoot($)))
    const root = await dataRoot($), now = await $.clock.now()
    out.push(await deliveryLine($, root, `${c.root}/.claude/data/logs`, now))
    // unwritten (queued, never written) and not shown J of T (the host's answer did not hold our context): one bounded read, the same grep as before
    const rc = await receiptCounts($, `${c.root}/.claude/data/logs`, now)
    out.push(receiptLine(await dropLine($, `${c.root}/.claude/data/logs`, now, 'show_receipt', 'receipts'), rc))  // a dropped receipt was silent for days
    const manifest = await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`).then((t: string) => JSON.parse(t), () => null)
    const pol = cc.bound ? clientPolicyLine(await readSwitch($, root, cc.orgId, cc.projectId, CLIENT_POLICY_FILE), String(manifest?.version ?? ''), now) : undefined
    if (pol) out.push(pol)
    const py = await refreshInterpreter($, root)  // the interpreter of EVERY Python spawn (scripts/ace-python, cached in python_path); this also repairs a stale cache
    out.push(py ? `python   ✓ ${py}` : 'python   ✗ no Python >= 3.10 found: the learn queue helper is needed for the detached learn, the queue, /ace-insights and /ace-graph (none of them runs); install python3.10 or newer')
    const v = await cliRun($, null, ['--version'], { timeoutMs: 10_000 })
    const ai = await installer($, ['--status'], 15_000)  // 8.1.1: the background install of the pinned CLI
    const tool = ai.state === 'unavailable' && /Node >= \d+/.test(ai.detail) ? ai.detail : ''  // 8.2.5: no node/npm
    out.push(v.exitCode === 0 ? `ace-cli  ✓ ${v.stdout.trim().split('\n')[0]}` : `ace-cli  ✗ ${tool || problemLine('cli_missing')}`)
    out.push(`install  auto-install ${ai.state}${ai.detail ? ` (${ai.detail})` : ''}`)
    if (ai.sqlite) out.push(`SQLite cache: ${ai.sqlite}`)  // 8.1.2: off = RAM-only, never a band
    const crashed = await crashAnsweredLine($, `${c.root}/.claude/data/logs`)
    if (crashed) out.push(crashed)
    if (cc.bound && v.exitCode === 0) {
      const s = await cli(['status', '--json'], { timeoutMs: 20_000 })
      const st = classify(s.exitCode, s.stderr, !!s.spawnError, !!s.timeout)
      out.push(st === 'ok' ? `server   ✓ ${json(s)?.playbook?.total_patterns ?? '?'} patterns` : `server   ✗ ${problemLine(st)}`)
    }
    return out.join('\n')
}

// learn retries, failed learns, the context state/source mix, from the repo root's log and its rotation (.1);
// 8.1.3: the outcome rule of the newest execution row (pre-8.1.3 rows carry none)
export async function logCounts($: any, dir: string): Promise<string> {
  let retry = 0, failed = 0, rule: string | undefined
  const ctx: Record<string, number> = {}
  for (const f of ['ace-relevance.jsonl', 'ace-relevance.1.jsonl']) {
    let text = '', fileRule: string | undefined
    try { text = await $.fs.read(`${dir}/${f}`) as string } catch { continue }
    for (const line of text.split('\n')) {
      if (!line.includes('"event"')) continue
      let r: any
      try { r = JSON.parse(line) } catch { continue }
      if (r.event === 'learn_retry') retry++
      if (r.event === 'execution') fileRule = r.outcome_rule ?? 'pre-8.1.3'
      if (r.event === 'execution' && r.learning_sent === false) failed++
      else if (r.event === 'context') { const k = `${r.source}/${r.state}`; ctx[k] = (ctx[k] ?? 0) + 1 }
    }
    rule ??= fileRule
  }
  return `logs     learn retries ${retry} · failed learns ${failed} · binding ${Object.entries(ctx).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}` +
    (rule ? ` · outcome rule ${rule}` : '')
}

// 8.1.4 trace delivery: queue depth and oldest entry, dead/ (kept 7 days), and the
// replayed/expired rows of the last 7 days from the repo root's log (+ .1); when there are any, the oldest never-sent entry
// (sent_at null), the possibly delivered ones within 3 h of the 23 h replay window, and the traces given up, by reason.
export const ageText = (s: number) => s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`
export async function deliveryLine($: any, root: string, logs: string, nowMs: number): Promise<string> {
  const q = `${root}/trace-queue`, now = nowMs / 1000
  const ages: number[] = [], unsent: number[] = []
  let near = 0
  for (const d of [q, `${q}/inflight`]) {
    for (const f of (await $.fs.list(d).catch(() => [])) as any[]) {
      if (f.isLink || !f.name.endsWith('.json')) continue
      try {
        const e = JSON.parse(await $.fs.read(`${d}/${f.name}`))
        if (typeof e.created_at !== 'number') continue
        ages.push(now - e.created_at)
        // null only with its proof (ace_trace_queue._sent_at): else possibly delivered since created_at
        const proven = Array.isArray(e.unsent) && e.unsent[0] === e.attempts && e.unsent[1] === e.next_at
        const sent = e.sent_at === undefined || (e.sent_at === null && !proven) ? e.created_at : e.sent_at
        if (sent === null) unsent.push(now - e.created_at)
        else if (now - sent >= 20 * 3600) near++
      } catch { /* skip */ }
    }
  }
  const dead = ((await $.fs.list(`${q}/dead`).catch(() => [])) as any[]).filter(f => f.name.endsWith('.json')).length
  let replayed = 0, expired = 0
  const lost = new Map<string, string>()  // one per trace: its last word in the log, oldest file first
  let unnamed = 0
  for (const f of ['ace-relevance.1.jsonl', 'ace-relevance.jsonl']) {
    let text = ''
    try { text = await $.fs.read(`${logs}/${f}`) as string } catch { continue }
    for (const line of text.split('\n')) {
      if (!line.includes('learn_') && !line.includes('vote_delivered')) continue
      try {
        const r = JSON.parse(line), t = Date.parse(r.timestamp) / 1000
        if (!(now - t >= 0 && now - t < 7 * 86400)) continue  // a future row is not ours
        if (r.event === 'learn_replayed') replayed++
        else if (r.event === 'learn_expired') expired++
        if (r.event === 'learn_lost' || r.event === 'learn_expired') lost.set(r.trace_id || `?${unnamed++}`, typeof r.reason === 'string' && /^[a-z0-9_]{1,40}$/.test(r.reason) ? r.reason : 'unknown')  // the log sits in the project dir: nothing else is printed  // learn_removed: counted on entering dead/
        else if (['learn_requeued', 'learn_replayed', 'vote_delivered'].includes(r.event)) lost.delete(r.trace_id)  // back, or delivered
      } catch { /* skip */ }
    }
  }
  const old = [...lost.values()].filter(r => r === 'old_version_dropped').length  // C744: an older version's queued trace, dropped, never sent
  const why = new Map<string, number>()
  for (const r of lost.values()) why.set(r, (why.get(r) ?? 0) + 1)
  const reasons = [...why].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([k, v]) => `${k} ${v}`).join(', ')
  return `delivery queue ${ages.length} · oldest ${ages.length ? ageText(Math.max(...ages)) : '-'} · 7d replayed ${replayed} · dead ${dead} · expired ${expired}` +
    (unsent.length ? ` · unsent oldest ${ageText(Math.max(...unsent))}` : '') + (near ? ` · near 23h ${near}` : '') +
    (lost.size ? ` · lost ${lost.size} (${reasons})` : '') +
    (old ? ` · dropped unsent (written by an older version) ${old}` : '')
}
