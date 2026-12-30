import { type Cmd, type Kit, confirm, json } from './kit'
import { cliIds } from '../context/index'
import { run } from '../io/fs'
import { parseBootstrapArgs } from '../lib/bootstrap_args'
import { HISTORY_MODES, HISTORY_UNREAD, SOURCE_DEFAULT, historyRefused, leftLine, planCopy, scanHistory, scanKey, windowOf } from '../io/bootstrap_copy'
export const bootstrap: Cmd = { name: 'bootstrap', md: 'ace-bootstrap', description: 'Build the playbook from the codebase (preview + confirm)', argumentHint: '[mode] [thoroughness] | --mode X --thoroughness Y', bound: true }
const DAYS: Record<string, number> = { light: 30, medium: 90, deep: 180 }  // the CLI's git window per level (--days-back overrides)

// Local, read-only facts of the repo for the preview: argv-only git, a failure is "unknown", never an error.
async function gitOut($: any, root: string, ...a: string[]): Promise<string | null> {
  const r = await run($, ['git', '-C', root, ...a], { timeoutMs: 15_000 })
  return r && r.exitCode === 0 ? String(r.stdout ?? '') : null
}
async function facts($: any, root: string, days: number, cli: Kit['cli']): Promise<{ lines: string[], commits: number | null, patterns: number | null }> {
  const files = (await gitOut($, root, 'ls-files'))?.split('\n').filter(Boolean) ?? null
  const cnt = await gitOut($, root, 'rev-list', '--count', `--since=${days} days ago`, 'HEAD')
  const commits = cnt !== null && /^\d+$/.test(cnt.trim()) ? Number(cnt.trim()) : null
  const st = await cli(['status', '--json']).catch(() => null)
  const total = st && st.exitCode === 0 ? json(st)?.playbook?.total_patterns : undefined
  const patterns = typeof total === 'number' ? total : null
  const lines: string[] = []
  if (files) {
    const ext = new Map<string, number>()
    for (const f of files) { const m = /\.([A-Za-z0-9]+)$/.exec(f.split('/').pop()!); const e = m ? m[1]!.toLowerCase() : '-'; ext.set(e, (ext.get(e) ?? 0) + 1) }
    const top = [...ext].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 5).map(([e, n]) => `${e} ${n}`).join(', ')
    lines.push(`Files: ${files.length} files (${top})`)
    const root1 = ['CLAUDE.md', 'README.md', 'ARCHITECTURE.md'].filter(n => files.includes(n))
    const dd = files.filter(f => /^docs\/[^/]+\.md$/.test(f)).length
    const docs = [...root1, ...(dd ? [`docs/*.md (${dd})`] : [])]
    lines.push(`Docs: ${docs.length ? docs.join(', ') : 'none found'}`)
  } else lines.push('Files: unknown (no git repo?)', 'Docs: unknown')
  lines.push(`Commits: ${commits === null ? 'unknown' : `${commits} commits`} in ${days} days`)
  lines.push(`Playbook now: ${patterns === null ? 'unknown' : `${patterns} patterns`}`)
  return { lines, commits, patterns }
}
// What leaves the machine: the program reads a cleaned copy (io/bootstrap_copy.ts), never the project; the history modes read the real
// history only when a scan of the window found no value.
function leaveLine(mode: string): string {
  const copy = 'the program reads a private cleaned copy (only source files with functions, the root documents, docs/*.md, package.json, requirements.txt; every text redacted; links, dot and secrets files left out) and reaches only the configured ACE server'
  if (mode === 'docs-only') return `Note: ${copy}; docs only, no source code.`
  if (mode === 'git-history') return 'Warning: commit messages and diffs of the window go to the ACE server as they are (the scan found no value in them); no source files.'
  if (mode === 'local-files') return `Note: ${copy}.`
  return `Note: ${copy}. Warning: then commit messages and diffs of the window go as they are (the scan found no value in them).`
}

export async function bootstrapCmd($: any, { c, args, cli }: Kit): Promise<string> {
    const a = parseBootstrapArgs(args)
    if (!a.ok) return a.usage
    const days = Number(a.flags[a.flags.indexOf('--days-back') + 1]) || (a.level ? DAYS[a.level]! : 90)
    const mode = a.mode ?? 'hybrid'  // always passed: the program's own default (hybrid) reads the history
    const f = await facts($, c.root, days, cli)
    const warn: string[] = []
    if (mode !== 'git-history') warn.push(leftLine(await planCopy($, c.root, Number(a.flags[a.flags.indexOf('--max-files') + 1]) || SOURCE_DEFAULT)))
    let historyOk = true, scan: any, historyStop: string | undefined
    if (HISTORY_MODES.includes(mode)) {
      const w = windowOf([...a.flags, ...(a.level ? ['--thoroughness', a.level] : [])])
      const h = await scanHistory($, c.root, w.days, w.commits)
      scan = { key: await scanKey($, c.root, w), values: h.values, complete: h.complete }  // kept in the pending: the run reuses it for the same HEAD and window
      const stop = !h.complete ? HISTORY_UNREAD : h.values > 0 ? historyRefused(h.values) : ''
      if (stop && mode === 'git-history') return `ACE: ${stop} Use local-files or docs-only.`
      if (stop) { historyOk = false; historyStop = stop; warn.push(`History part: ${stop} Only the files part runs.`) }
      else warn.push('History scan: no value found in the window.')
    }
    warn.push(leaveLine(historyOk ? mode : 'local-files'))
    if (f.patterns !== null && f.patterns >= 100) warn.push(`Playbook already has ${f.patterns} patterns: online learning is usually better.`)
    if (f.commits !== null && f.commits < 20) warn.push(`Only ${f.commits} commits in the window: online learning is usually better.`)
    // the preview's stop binds the action: a stopped history part makes the pending local-files
    const argv = ['bootstrap', '--json', '--mode', historyOk ? mode : 'local-files', ...(a.level ? ['--thoroughness', a.level] : []), ...a.flags, '--repo-path', c.root, ...cliIds(c)]
    return confirm($, { label: 'Start bootstrap', kind: 'cli', argv, report: 'bootstrap', ...(scan ? { scan } : {}), ...(historyStop ? { historyStop } : {}),
      preview: [`Bootstrap of ${c.root} into ${(c as any).projectId}: mode ${mode}, depth ${a.level ?? 'server default'} (merged with the playbook)`,
        ...f.lines, ...warn].join('\n') })
}
