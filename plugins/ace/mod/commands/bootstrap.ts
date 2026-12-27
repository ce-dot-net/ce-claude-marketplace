import { type Cmd, type Kit, confirm, json } from './kit'
import { cliIds } from '../context/index'
import { run } from '../io/fs'
import { parseBootstrapArgs } from '../lib/bootstrap_args'
export const bootstrap: Cmd = { name: 'bootstrap', md: 'ace-bootstrap', description: 'Build the playbook from the codebase (preview + confirm)', argumentHint: '[mode] [thoroughness] | --mode X --thoroughness Y', bound: true }
const DAYS: Record<string, number> = { light: 30, medium: 90, deep: 180 }  // the CLI's git window per level (--days-back overrides)

// Local, read-only facts of the repo for the preview: argv-only git, a failure is "unbekannt", never an error.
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
// What really leaves the machine (CLI services/initialization.js, commands/bootstrap.js): the first 50 source files with function
// bodies, up to 20 docs and commit diffs, as text blocks, without redaction.
function leaveLine(mode: string | undefined): string {
  if (mode === 'docs-only') return 'Note: up to 20 docs go unredacted to the ACE server, no source code.'
  if (mode === 'git-history') return 'Note: commit messages and diffs go unredacted to the ACE server, no source files.'
  return 'Warning: source function bodies (first 50 source files), docs (up to 20) and commit diffs go unredacted to the ACE server.'
}

export async function bootstrapCmd($: any, { c, args, cli }: Kit): Promise<string> {
    const a = parseBootstrapArgs(args)
    if (!a.ok) return a.usage
    const days = Number(a.flags[a.flags.indexOf('--days-back') + 1]) || (a.level ? DAYS[a.level]! : 90)
    const f = await facts($, c.root, days, cli)
    const warn = [leaveLine(a.mode)]
    if (f.patterns !== null && f.patterns >= 100) warn.push(`Playbook already has ${f.patterns} patterns: online learning is usually better.`)
    if (f.commits !== null && f.commits < 20) warn.push(`Only ${f.commits} commits in the window: online learning is usually better.`)
    const argv = ['bootstrap', '--json', ...(a.mode ? ['--mode', a.mode] : []), ...(a.level ? ['--thoroughness', a.level] : []), ...a.flags, '--repo-path', c.root, ...cliIds(c)]
    return confirm($, { label: 'Start bootstrap', kind: 'cli', argv, report: 'bootstrap',
      preview: [`Bootstrap of ${c.root} into ${(c as any).projectId}: mode ${a.mode ?? 'server default'}, depth ${a.level ?? 'server default'} (merged with the playbook)`,
        ...f.lines, ...warn].join('\n') })
}
