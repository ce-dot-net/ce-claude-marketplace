// /ace-bootstrap on a cleaned COPY: ace-cli reads the folder it is given and sends what it finds unredacted (functions of the first source
// files, document sections and fenced blocks, dependency names, commit subjects and diffs). So the program never sees the project: it gets a
// private copy that holds only what it reads, every text through redactSafe, and it runs under the network guard (engine/net_guard.cjs).
// The history modes cannot run on a copy (no .git): a scan of the same window with the same redaction refuses them when it finds a value.
import { cleanText } from '../lib/clean'
import { reportLine } from '../lib/reports'
import { classify } from '../context/index'
import { isAuthFailure } from './auth'
import { cliRun } from './cli'
import { rm, run, writePrivate } from './fs'
import { dataRoot } from './state'
import { guardEnv, guardLine, readGuardCount } from './net_guard'
import type { Done } from './pending'

// Only the program's JavaScript / TypeScript extractor yields functions, so only these source families are copied.
export const SOURCE_EXT = /\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts)$/i
export const ROOT_DOCS = ['CLAUDE.md', 'README.md', 'ARCHITECTURE.md', 'CONTRIBUTING.md', 'DEVELOPMENT.md', 'TROUBLESHOOTING.md']
export const DEP_FILES = ['package.json', 'requirements.txt']
export const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'target', '__pycache__', 'venv'])  // the program's own ignore list (dot folders go anyway)
// The closed list of secrets names: never copied, whatever the extension
export const SECRET_NAME = /^(?:\.env(?:\..*)?|.*\.pem|.*\.key|id_rsa.*|.*\.p12|.*\.pfx|credentials.*|secrets.*|.*\.keystore|\.npmrc|\.netrc|\.pypirc)$/i
// ponytail: redactSafe has no input bound of its own; 200,000 characters per file is a placeholder: the count of the lengths of the
// functions the program picks (and so the bound it supports) is owed. No other limit.
export const MAX_COPY_CHARS = 200_000
export const MAX_DOCS = 20, DOCS_DEPTH = 3, SOURCE_DEFAULT = 50, MAX_WALK = 20_000
export const HISTORY_MODES = ['hybrid', 'both', 'git-history']
export type Left = { link: number, secret: number, dot: number, large: number, redaction_failed: number }
export type Plan = { files: { rel: string, text: string }[], left: Left, hidden: number }

// What the copy holds: walked in name order (stable, so the program's choice is reproducible), decided by the listing's lstat
// (a link of any kind is never followed or copied), read and cleaned. `maxSource` = the program's file choice (50, or --max-files).
export async function planCopy($: any, root: string, maxSource = SOURCE_DEFAULT): Promise<Plan> {
  const left: Left = { link: 0, secret: 0, dot: 0, large: 0, redaction_failed: 0 }
  const want: { rel: string, size: number }[] = []
  let src = 0, docs = 0, seen = 0
  const walk = async (dir: string, rel: string, depth: number) => {
    let list: any[] = []
    try { list = await $.fs.list(dir) } catch { return }
    for (const e of [...list].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (++seen > MAX_WALK) return
      const name = String(e.name), r = rel ? `${rel}/${name}` : name
      if (e.isLink) { left.link++; continue }
      if (name.startsWith('.')) { if (SECRET_NAME.test(name)) left.secret++; else left.dot++; continue }
      if (e.kind === 'dir') { if (!SKIP_DIRS.has(name) && depth < 30) await walk(`${dir}/${name}`, r, depth + 1); continue }
      if (e.kind !== 'file') continue
      if (SECRET_NAME.test(name)) { left.secret++; continue }
      const top = !rel, isDoc = /\.md$/i.test(name) && r.startsWith('docs/') && r.split('/').length - 1 <= DOCS_DEPTH
      const isSrc = SOURCE_EXT.test(name) && !/\.(?:min|bundle)\.js$/i.test(name)
      if (top && (ROOT_DOCS.includes(name) || DEP_FILES.includes(name))) want.push({ rel: r, size: e.size })
      else if (isDoc && docs < MAX_DOCS) { docs++; want.push({ rel: r, size: e.size }) }
      else if (isSrc && src < maxSource) { src++; want.push({ rel: r, size: e.size }) }
    }
  }
  await walk(root, '', 0)
  const files: Plan['files'] = []
  let hidden = 0
  for (const w of want) {
    if (typeof w.size === 'number' && w.size > MAX_COPY_CHARS) { left.large++; continue }
    let raw: string
    try { raw = String(await $.fs.read(`${root}/${w.rel}`)) } catch { left.redaction_failed++; continue }
    if (raw.length > MAX_COPY_CHARS) { left.large++; continue }
    const c = cleanText(raw)
    if (!c) { left.redaction_failed++; continue }
    hidden += c.hidden
    files.push({ rel: w.rel, text: c.text })
  }
  return { files, left, hidden }
}

// The history window the program would read (`git log -p`, argv-only, bounded), scanned with the same redaction: subjects and added lines.
// values = how many the redaction would hide; complete = false when the output was cut or git failed (then the history is refused too).
export async function scanHistory($: any, root: string, days: number, commitLimit?: string): Promise<{ values: number, complete: boolean }> {
  const r = await run($, ['git', '-C', root, 'log', '-p', '--no-color', '--no-ext-diff', `--since=${days} days ago`, ...(commitLimit ? ['-n', commitLimit] : []), '--format=%s'], { timeoutMs: 60_000 })
  if (r && r.exitCode !== 0 && /not a git repository/i.test(String(r.stderr ?? ''))) return { values: 0, complete: true }  // no history: nothing to send
  if (!r || r.exitCode !== 0 || r.isStdoutTruncated) return { values: 0, complete: false }
  let values = 0
  for (const line of String(r.stdout ?? '').split('\n')) {
    if (!line || line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') || line.startsWith('index ') || line.startsWith('@@') || line.startsWith('-') || line.startsWith(' ')) continue
    const c = cleanText(line.startsWith('+') ? line.slice(1) : line)
    values += c ? c.hidden : 1
  }
  return { values, complete: true }
}

export const leftLine = (p: Plan) => `Copy: ${p.files.length} files copied; left out: ${p.left.link} links, ${p.left.secret} secrets names, ${p.left.dot} dot files or folders, `
  + `${p.left.large} too large, ${p.left.redaction_failed} redaction failed; ${p.hidden} values hidden.`
export const historyRefused = (n: number) => `${n} values in the history of the window; history mode not started.`
export const LOGIN_EXPIRED = 'ACE: bootstrap not run: login expired, please run /ace-login.'

const flag = (argv: string[], f: string) => { const i = argv.indexOf(f); return i < 0 ? undefined : argv[i + 1] }
// The run behind the confirm (io/pending.ts): stale copies swept, the history scanned, the copy made, the program run on it under the
// guard from a neutral folder, everything removed in every path. The program's own lines are never shown (they name the folder).
export async function runBootstrap($: any, c: any, p: any): Promise<Done> {
  const argv: string[] = p.argv, root: string = c.root, mode = flag(argv, '--mode') ?? 'hybrid'
  const days = Number(flag(argv, '--days-back')) || ({ light: 30, medium: 90, deep: 180 } as Record<string, number>)[flag(argv, '--thoroughness') ?? ''] || 90
  const tmp = `${await dataRoot($)}/tmp`
  try { for (const e of await $.fs.list(tmp)) if (String(e.name).startsWith('ace-boot-')) await rm($, `${tmp}/${e.name}`) } catch { /* no tmp yet */ }
  const lines: string[] = []
  if (HISTORY_MODES.includes(mode)) {
    const h = await scanHistory($, root, days, flag(argv, '--commit-limit'))
    if (!h.complete) return { ok: false, toast: 'ACE: bootstrap not started', out: 'The history of the window could not be scanned completely; history mode not started. Use local-files or docs-only.' }
    if (h.values > 0) return { ok: false, toast: 'ACE: bootstrap not started', out: historyRefused(h.values) }
  }
  const id = (globalThis as any).crypto?.randomUUID?.() ?? String(await $.clock.now())
  const work = `${tmp}/ace-boot-${id}`, copy = `${work}/repo`
  const rest = (a: string[]) => { const o: string[] = []; for (let i = 0; i < a.length; i++) { if (['--mode', '--repo-path'].includes(a[i]!)) { i++; continue } if (a[i] === 'bootstrap' || a[i] === '--json') continue; o.push(a[i]!) } return o }
  const steps: { mode: string, path: string }[] = mode === 'git-history' ? [{ mode, path: root }]
    : mode === 'hybrid' || mode === 'both' ? [{ mode: 'local-files', path: copy }, { mode: 'git-history', path: root }] : [{ mode, path: copy }]
  let last: any = null, refused = 0
  const hosts = new Set<string>()
  try {
    const r0 = await run($, ['/bin/sh', '-c', 'umask 077; mkdir -p "$1" && mkdir "$2" && mkdir "$3"', 'sh', tmp, work, copy], { timeoutMs: 10_000 })
    if (!r0 || r0.exitCode !== 0) return { ok: false, toast: 'ACE: bootstrap not started', out: 'The private copy folder could not be made.' }
    if (steps.some(s => s.path === copy)) {
      const max = Number(flag(argv, '--max-files')) || SOURCE_DEFAULT
      const plan = await planCopy($, root, max)
      for (const f of plan.files) await writePrivate($, `${copy}/${f.rel}`, f.text)
      lines.push(leftLine(plan))
    }
    for (const [i, s] of steps.entries()) {
      const out = `${work}/guard-${i}.json`
      last = await cliRun($, c, ['bootstrap', '--json', '--mode', s.mode, ...rest(argv), '--repo-path', s.path],
        { timeoutMs: 300_000, cwd: work, env: await guardEnv($, out) })
      const g = await readGuardCount($, out)
      if (g === null) refused = -1; else if (refused >= 0) { refused += g.refused; g.hosts.forEach(h => hosts.add(h)) }
      if (last.exitCode !== 0) break
    }
  } catch {
    lines.push('The bootstrap stopped with an error.')
    last = last ?? { exitCode: null, stdout: '', stderr: '' }
  } finally {
    await rm($, work)
  }
  lines.push(guardLine(refused < 0 ? null : { refused, hosts: [...hosts] }))
  const ok = !!last && last.exitCode === 0
  if (!ok && last && (['not_logged_in', 'expired'].includes(classify(last.exitCode, last.stderr ?? '')) || isAuthFailure(String(last.stderr ?? '')))) return { ok, toast: LOGIN_EXPIRED, out: lines.join('\n') }
  const rep = ok ? reportLine('bootstrap', String(last.stdout ?? '').trim()) ?? 'Bootstrap done (result not readable).' : undefined
  return { ok, toast: `ACE: ${p.label} ${ok ? 'done' : `failed (exit ${last?.exitCode ?? 'none'})`}`, out: [rep, ...lines].filter(Boolean).join('\n') }
}
