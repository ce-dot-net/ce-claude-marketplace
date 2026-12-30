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
import { allowedHosts, guardEnv, guardLine, readGuardCount } from './net_guard'
import type { Done } from './pending'

const flag = (argv: string[], f: string) => { const i = argv.indexOf(f); return i < 0 ? undefined : argv[i + 1] }

// Only the program's JavaScript / TypeScript extractor yields functions, so only these source families are copied.
export const SOURCE_EXT = /\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts)$/i
export const ROOT_DOCS = ['CLAUDE.md', 'README.md', 'ARCHITECTURE.md', 'CONTRIBUTING.md', 'DEVELOPMENT.md', 'TROUBLESHOOTING.md']
export const DEP_FILES = ['package.json', 'requirements.txt']
export const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'target', '__pycache__', 'venv'])  // the program's own ignore list (dot folders go anyway)
// The closed list of secrets names: never copied, whatever the extension
export const SECRET_NAME = /^(?:\.env(?:\..*)?|.*\.pem|.*\.key|id_rsa.*|id_ed25519.*|id_ecdsa.*|id_dsa.*|.*\.p12|.*\.pfx|.*\.p8|.*\.jks|.*\.ppk|.*\.kdbx|.*\.gpg|.*\.keystore|credentials?.*|secrets?.*|service-account.*\.json|\.npmrc|\.netrc|\.pypirc|\.htpasswd)$/i
// ponytail: redactSafe has no input bound of its own; 200,000 characters per file is a placeholder: the count of the lengths of the
// functions the program picks (and so the bound it supports) is owed. No other limit.
export const MAX_COPY_CHARS = 200_000
export const MAX_DOCS = 20, DOCS_DEPTH = 3, SOURCE_DEFAULT = 50, MAX_WALK = 20_000
export const HISTORY_MODES = ['hybrid', 'both', 'git-history']
// the program's thoroughness presets (@ace-sdk/core types/pattern.js THOROUGHNESS_PRESETS; medium when none is given): always passed explicitly
export const WINDOW: Record<string, { commits: number, days: number }> = { light: { commits: 100, days: 30 }, medium: { commits: 500, days: 90 }, deep: { commits: 1000, days: 180 } }
export const PROGRAM_CUT = 1500          // the program cuts a commit's added code at 1,500 characters (services/initialization.js)
export const SWEEP_AGE_MS = 60 * 60_000  // a copy older than this is a leftover (a hard kill); a younger one may be another session's run
export type Left = { link: number, secret: number, dot: number, large: number, redaction_failed: number }
export type Plan = { files: { rel: string, text: string }[], left: Left, hidden: number, largeNames: string[] }

// What the copy holds: walked in name order (stable, so the program's choice is reproducible), decided by the listing's lstat
// (a link of any kind is never followed or copied), read and cleaned. `maxSource` = the program's file choice (50, or --max-files).
export async function planCopy($: any, root: string, maxSource = SOURCE_DEFAULT): Promise<Plan> {
  const left: Left = { link: 0, secret: 0, dot: 0, large: 0, redaction_failed: 0 }
  const largeNames: string[] = []
  const tooLarge = (rel: string) => { left.large++; largeNames.push(cleanText(rel)?.text ?? '[redacted]') }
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
    if (typeof w.size === 'number' && w.size > MAX_COPY_CHARS) { tooLarge(w.rel); continue }
    let raw: string
    try { raw = String(await $.fs.read(`${root}/${w.rel}`)) } catch { left.redaction_failed++; continue }
    if (raw.length > MAX_COPY_CHARS) { tooLarge(w.rel); continue }
    const c = cleanText(raw)
    if (!c) { left.redaction_failed++; continue }
    hidden += c.hidden
    files.push({ rel: w.rel, text: c.text })
  }
  return { files, left, hidden, largeNames }
}

// The history the program would read, scanned with the same redaction: the same commit list (`git log`, one day more than the window passed,
// the same commit limit), then per commit `git show <hash>` (the program's own call; a merge gives a combined diff). Checked: each subject on
// its own, the commit's added lines as ONE text (a two-line value), and that text as the program cuts it. Headers are told from content by
// the hunk state (an added line that starts with `++` is content). values = the texts the redaction changes; complete = false when git
// failed or an output was cut (then the history is not read). ponytail: one `git show` per commit (up to the limit, 1000 at deep).
export function historyValues(show: string): number {
  const lines = show.split('\n'), subject = lines[0] ?? ''
  const added: string[] = []
  let cols = 0  // 0 = not in a hunk; else the number of prefix columns (1 diff, 2+ combined)
  for (const l of lines.slice(1)) {
    if (l.startsWith('diff ')) { cols = 0; continue }
    const m = /^(@{2,}) /.exec(l)
    if (m) { cols = m[1]!.length - 1; continue }
    if (!cols) continue
    const pre = l.slice(0, cols)
    if (pre.includes('+') && !pre.includes('-')) added.push(l.slice(cols))
  }
  const code = added.join('\n')
  const texts = [subject, code, code.substring(0, PROGRAM_CUT), `Bug fix (${subject}):\n\n${code.substring(0, PROGRAM_CUT)}`]
  let n = 0
  for (const t of texts) { if (!t) continue; const c = cleanText(t); n += c ? c.hidden : 1 }
  return n
}
export async function scanHistory($: any, root: string, days: number, commits: number): Promise<{ values: number, complete: boolean }> {
  const r = await run($, ['git', '-C', root, 'log', `--since=${days + 1} days ago`, '--pretty=format:%H', '-n', String(commits)], { timeoutMs: 60_000 })
  if (r && r.exitCode !== 0 && /not a git repository/i.test(String(r.stderr ?? ''))) return { values: 0, complete: true }  // no history: nothing to send
  if (!r || r.exitCode !== 0 || r.isStdoutTruncated) return { values: 0, complete: false }
  let values = 0
  for (const h of String(r.stdout ?? '').split('\n').map(x => x.trim()).filter(x => /^[0-9a-f]{7,64}$/.test(x))) {
    const s = await run($, ['git', '-C', root, 'show', '--no-color', '--no-ext-diff', '--format=%s', h], { timeoutMs: 30_000 })
    if (!s || s.exitCode !== 0 || s.isStdoutTruncated) return { values, complete: false }
    values += historyValues(String(s.stdout ?? ''))
  }
  return { values, complete: true }
}
// the window of a call: --days-back / --commit-limit, else the level's preset (medium when none)
export function windowOf(argv: string[]): { days: number, commits: number } {
  const w = WINDOW[flag(argv, '--thoroughness') ?? 'medium'] ?? WINDOW.medium!
  return { days: Number(flag(argv, '--days-back')) || w.days, commits: Number(flag(argv, '--commit-limit')) || w.commits }
}

export const leftLine = (p: Plan) => `Copy: ${p.files.length} files copied; left out: ${p.left.link} links, ${p.left.secret} secrets names, ${p.left.dot} dot files or folders, `
  + `${p.left.large} too large${p.largeNames.length ? ` (${p.largeNames.join(', ')})` : ''}, ${p.left.redaction_failed} redaction failed; ${p.hidden} values hidden.`
export const historyRefused = (n: number) => `${n} values in the history of the window; history mode not started.`
export const HISTORY_UNREAD = 'The history of the window could not be scanned completely; history mode not started.'
export const LOGIN_EXPIRED = 'ACE: bootstrap not run: login expired, please run /ace-login.'

// The run behind the confirm (io/pending.ts): stale copies swept, the history scanned, the copy made, the program run on it under the
// guard from a neutral folder, everything removed in every path. The program's own lines are never shown (they name the folder).
export async function runBootstrap($: any, c: any, p: any): Promise<Done> {
  const argv: string[] = p.argv, root: string = c.root, mode = flag(argv, '--mode') ?? 'hybrid', win = windowOf(argv)
  const tmp = `${await dataRoot($)}/tmp`, now = await $.clock.now()
  try {  // leftovers of a hard kill only: never a link, never a copy younger than SWEEP_AGE_MS (another session may be running it)
    for (const e of await $.fs.list(tmp)) {
      if (e.isLink || !String(e.name).startsWith('ace-boot-')) continue
      const st = await $.fs.stat(`${tmp}/${e.name}`).catch(() => null)
      if (st && st.kind === 'dir' && typeof st.mtimeMs === 'number' && now - st.mtimeMs > SWEEP_AGE_MS) await rm($, `${tmp}/${e.name}`)
    }
  } catch { /* no tmp yet */ }
  const lines: string[] = []
  let history = HISTORY_MODES.includes(mode)
  if (history) {
    const h = await scanHistory($, root, win.days, win.commits)
    const stop = !h.complete ? HISTORY_UNREAD : h.values > 0 ? historyRefused(h.values) : ''
    if (stop && mode === 'git-history') return { ok: false, toast: 'ACE: bootstrap not started', out: stop }
    if (stop) { lines.push(`History part: ${stop}`); history = false }
  }
  const id = (globalThis as any).crypto?.randomUUID?.() ?? String(now)
  const work = `${tmp}/ace-boot-${id}`, copy = `${work}/repo`
  const DROP = ['--mode', '--repo-path', '--days-back', '--commit-limit']
  const rest = (a: string[]) => { const o: string[] = []; for (let i = 0; i < a.length; i++) { if (DROP.includes(a[i]!)) { i++; continue } if (a[i] === 'bootstrap' || a[i] === '--json') continue; o.push(a[i]!) } return o }
  const steps: { mode: string, path: string, name: string }[] = mode === 'git-history' ? [{ mode, path: root, name: 'History part' }]
    : mode === 'hybrid' || mode === 'both' ? [{ mode: 'local-files', path: copy, name: 'Files part' }, ...(history ? [{ mode: 'git-history', path: root, name: 'History part' }] : [])]
    : [{ mode, path: copy, name: 'Files part' }]
  const results: { name: string, r: any }[] = []
  let refused = 0
  const hosts = new Set<string>()
  try {
    const r0 = await run($, ['/bin/sh', '-c', 'umask 077; mkdir -p "$1" && mkdir "$2" && mkdir "$3"', 'sh', tmp, work, copy], { timeoutMs: 10_000 })
    if (!r0 || r0.exitCode !== 0) return { ok: false, toast: 'ACE: bootstrap not started', out: 'The private copy folder could not be made.' }
    if (steps.some(s => s.path === copy)) {
      const plan = await planCopy($, root, Number(flag(argv, '--max-files')) || SOURCE_DEFAULT)
      for (const f of plan.files) await writePrivate($, `${copy}/${f.rel}`, f.text)
      lines.push(leftLine(plan))
    }
    for (const [i, s] of steps.entries()) {
      const out = `${work}/guard-${i}.json`
      const r = await cliRun($, c, ['bootstrap', '--json', '--mode', s.mode, ...rest(argv), '--days-back', String(win.days), '--commit-limit', String(win.commits), '--repo-path', s.path],
        { timeoutMs: 300_000, cwd: work, env: await guardEnv($, out) })
      results.push({ name: s.name, r })
      const g = await readGuardCount($, out)
      if (g === null) refused = -1; else if (refused >= 0) { refused += g.refused; g.hosts.forEach(h => hosts.add(h)) }
      if (r.exitCode !== 0) break
    }
  } catch {
    lines.push('The bootstrap stopped with an error.')
  } finally {
    await rm($, work)
  }
  lines.push(guardLine(refused < 0 ? null : { refused, hosts: [...hosts] }, await allowedHosts($)))
  const failed = results.find(x => x.r.exitCode !== 0)
  const ok = results.length === steps.length && !failed
  if (failed && (['not_logged_in', 'expired'].includes(classify(failed.r.exitCode, failed.r.stderr ?? '')) || isAuthFailure(String(failed.r.stderr ?? '')))) return { ok, toast: LOGIN_EXPIRED, out: lines.join('\n') }
  const reps = results.map(({ name, r }) => `${steps.length > 1 ? `${name}: ` : ''}${r.exitCode === 0 ? reportLine('bootstrap', String(r.stdout ?? '').trim()) ?? 'Bootstrap done (result not readable).' : `failed (${errorWord(r)})`}`)
  return { ok, toast: `ACE: ${p.label} ${ok ? 'done' : `failed${failed ? ` (${errorWord(failed.r)})` : ''}`}`, out: [...reps, ...lines].join('\n') }
}
// a failed program run as one closed word (never its text: it names the folder)
export function errorWord(r: any): string {
  if (r.timeout) return 'timed out'
  if (r.spawnError) return 'program not found'
  const st = classify(r.exitCode, String(r.stderr ?? ''), !!r.spawnError, !!r.timeout)
  const W: Record<string, string> = { server_error: 'server error', no_access: 'no access', project_not_found: 'project not found', not_logged_in: 'not logged in', expired: 'login expired', cli_missing: 'program not found' }
  return `exit ${r.exitCode ?? 'none'}, ${W[st] ?? 'error'}`
}
