// /ace-bootstrap on a cleaned COPY: ace-cli reads the folder it is given and sends what it finds unredacted (functions of the first source
// files, document sections and fenced blocks, dependency names, commit subjects and diffs). So the program never sees the project: it gets a
// private copy that holds only what it reads, every text through redactSafe, and it runs under the network guard (engine/net_guard.cjs).
// C744: the history modes are OFF: ace-cli's history mode reads the real project folder (git log subjects, author names and numstat file
// names, git show added lines, and its project DNA of the folder: @ace-sdk/cli 4.4.7 services/initialization.js:102, :697, commands/bootstrap.js:254-292),
// which no scan here covers in full; only the files part runs, on the copy.
import { cleanName, cleanText } from '../lib/clean'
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
// C744: the extensions a renamed file keeps (the program's source family, documents, data and config); any other tail is cleaned with the name
export const KEEP_EXT = /\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts|md|json|txt|ya?ml|toml)$/i
export const SECRET_NAME = /^(?:\.env(?:\..*)?|.*\.pem|.*\.key|id_rsa.*|id_ed25519.*|id_ecdsa.*|id_dsa.*|.*\.p12|.*\.pfx|.*\.p8|.*\.jks|.*\.ppk|.*\.kdbx|.*\.gpg|.*\.keystore|credentials?.*|secrets?.*|service-account.*\.json|\.npmrc|\.netrc|\.pypirc|\.htpasswd)$/i
// ponytail: redactSafe has no input bound of its own; 200,000 characters per file is a placeholder: the count of the lengths of the
// functions the program picks (and so the bound it supports) is owed. No other limit.
export const MAX_COPY_CHARS = 200_000
export const MAX_DOCS = 20, DOCS_DEPTH = 3, SOURCE_DEFAULT = 50, MAX_WALK = 20_000
export const HISTORY_MODES = ['hybrid', 'both', 'git-history']
// the program's thoroughness presets (@ace-sdk/core types/pattern.js THOROUGHNESS_PRESETS; medium when none is given): always passed explicitly
export const WINDOW: Record<string, { commits: number, days: number }> = { light: { commits: 100, days: 30 }, medium: { commits: 500, days: 90 }, deep: { commits: 1000, days: 180 } }
export const SWEEP_AGE_MS = 60 * 60_000  // a copy older than this is a leftover (a hard kill); a younger one may be another session's run
export type Left = { link: number, secret: number, dot: number, large: number, redaction_failed: number }
export type Plan = { files: { rel: string, text: string }[], left: Left, hidden: number, largeNames: string[], cleanedNames?: string[], walkCut?: number }

// What the copy holds: walked in name order (stable, so the program's choice is reproducible), decided by the listing's lstat
// (a link of any kind is never followed or copied), read and cleaned. `maxSource` = the program's file choice (50, or --max-files).
// C744: a file or folder name the shared cleaning changes is copied under its cleaned form (named in the result that way); never left out
// for its name. `maxWalk`: the entry cap; reaching it is said in the result (walkCut), never a silent stop.
export async function planCopy($: any, root: string, maxSource = SOURCE_DEFAULT, maxWalk = MAX_WALK): Promise<Plan> {
  const left: Left = { link: 0, secret: 0, dot: 0, large: 0, redaction_failed: 0 }
  const largeNames: string[] = []
  const tooLarge = (rel: string) => { left.large++; largeNames.push(cleanText(rel)?.text ?? '[redacted]') }
  const want: { rel: string, out: string, size: number }[] = []
  const cleanedNames: string[] = [], taken = new Set<string>()
  let src = 0, docs = 0, seen = 0, walkCut: number | undefined
  const walk = async (dir: string, rel: string, depth: number, outRel: string) => {
    let list: any[] = []
    try { list = await $.fs.list(dir) } catch { return }
    for (const e of [...list].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (++seen > maxWalk) { walkCut = maxWalk; return }
      const name = String(e.name), r = rel ? `${rel}/${name}` : name
      if (e.isLink) { left.link++; continue }
      if (name.startsWith('.')) { if (SECRET_NAME.test(name)) left.secret++; else left.dot++; continue }
      if (e.kind !== 'dir' && e.kind !== 'file') continue
      if (e.kind === 'file' && SECRET_NAME.test(name)) { left.secret++; continue }
      if (e.kind === 'dir' && SKIP_DIRS.has(name)) continue
      // C744: a renamed FILE keeps its extension when it is on the closed list ('token=[redacted].tsx'), so the program still reads it as what it
      // is; any other tail may be part of the value ('password.Hunter2abc'): then the fully cleaned name
      const ext = e.kind === 'file' ? (KEEP_EXT.exec(name)?.[0] ?? '') : ''
      // C744: the name is the last part of the WHOLE original path through the shared cleaning (the label rule hides a value at any depth below a
      // secret label, and the rest of a label's own name); when the cleaning changed the part count, a neutral name. A clash gets '~k'.
      const pre = outRel ? `${outRel}/` : '', full = cleanName(r), parts = full?.split('/')
      const base = parts && parts.length === r.split('/').length ? parts[parts.length - 1]! : null
      let o = pre + name
      if (base === null) {
        let k = 1; while (taken.has(`${pre}[redacted]~${k}${ext}`)) k++
        o = `${pre}[redacted]~${k}${ext}`; taken.add(o)
      } else if (base !== name) {
        const bx = ext && base.endsWith(ext) ? ext : '', stem = base.slice(0, base.length - bx.length)
        o = pre + base; for (let k = 2; taken.has(o); k++) o = `${pre}${stem}~${k}${bx}`; taken.add(o)
      }
      if (e.kind === 'dir') { if (depth < 30) await walk(`${dir}/${name}`, r, depth + 1, o); continue }
      const top = !rel, isDoc = /\.md$/i.test(name) && r.startsWith('docs/') && r.split('/').length - 1 <= DOCS_DEPTH
      const isSrc = SOURCE_EXT.test(name) && !/\.(?:min|bundle)\.js$/i.test(name)
      if (top && (ROOT_DOCS.includes(name) || DEP_FILES.includes(name))) want.push({ rel: r, out: o, size: e.size })
      else if (isDoc && docs < MAX_DOCS) { docs++; want.push({ rel: r, out: o, size: e.size }) }
      else if (isSrc && src < maxSource) { src++; want.push({ rel: r, out: o, size: e.size }) }
    }
  }
  await walk(root, '', 0, '')
  const files: Plan['files'] = []
  let hidden = 0
  for (const w of want) {
    if (typeof w.size === 'number' && w.size > MAX_COPY_CHARS) { tooLarge(w.out); continue }  // C744: named by its cleaned path
    let raw: string
    try { raw = String(await $.fs.read(`${root}/${w.rel}`)) } catch { left.redaction_failed++; continue }
    if (raw.length > MAX_COPY_CHARS) { tooLarge(w.out); continue }
    const c = cleanText(raw)
    if (!c) { left.redaction_failed++; continue }
    hidden += c.hidden
    files.push({ rel: w.out, text: c.text })
    if (w.out !== w.rel) cleanedNames.push(w.out)  // C744: names cleaned = files actually copied under another name
  }
  return { files, left, hidden, largeNames, cleanedNames, ...(walkCut ? { walkCut } : {}) }
}

// the window of a call: --days-back / --commit-limit, else the level's preset (medium when none)
export function windowOf(argv: string[]): { days: number, commits: number } {
  const w = WINDOW[flag(argv, '--thoroughness') ?? 'medium'] ?? WINDOW.medium!
  return { days: Number(flag(argv, '--days-back')) || w.days, commits: Number(flag(argv, '--commit-limit')) || w.commits }
}

export const leftLine = (p: Plan) => `Copy: ${p.files.length} files copied; left out: ${p.left.link} links, ${p.left.secret} secrets names, ${p.left.dot} dot files or folders, `
  + `${p.left.large} too large${p.largeNames.length ? ` (${p.largeNames.join(', ')})` : ''}, ${p.left.redaction_failed} redaction failed; ${p.hidden} values hidden`
  + `${p.cleanedNames?.length ? `; ${p.cleanedNames.length} names cleaned (${p.cleanedNames.join(', ')})` : ''}.`
  + `${p.walkCut ? ` Walk stopped after ${p.walkCut} entries: the rest of the project was not read.` : ''}`
export const HISTORY_OFF = 'History part: off (it would read the real project folder, not the cleaned copy); only the files part runs.'
export const HISTORY_REFUSED = 'ACE: git-history is off: it would read the real project folder, not the cleaned copy. Use local-files or docs-only.'
export const LOGIN_EXPIRED = 'ACE: bootstrap not run: login expired, please run /ace-login.'

// The run behind the confirm (io/pending.ts): stale copies swept, the history scanned, the copy made, the program run on it under the
// guard from a neutral folder, everything removed in every path. The program's own lines are never shown (they name the folder).
export async function runBootstrap($: any, c: any, p: any): Promise<Done> {
  const argv: string[] = p.argv, root: string = c.root, asked = flag(argv, '--mode') ?? 'hybrid', win = windowOf(argv)
  if (asked === 'git-history') return { ok: false, toast: 'ACE: bootstrap not started', out: HISTORY_REFUSED }
  const mode = HISTORY_MODES.includes(asked) ? 'local-files' : asked  // C744: the history part never runs
  const tmp = `${await dataRoot($)}/tmp`, now = await $.clock.now()
  try {  // leftovers of a hard kill only: never a link, never a copy younger than SWEEP_AGE_MS (another session may be running it)
    for (const e of await $.fs.list(tmp)) {
      if (e.isLink || !String(e.name).startsWith('ace-boot-')) continue
      const st = await $.fs.stat(`${tmp}/${e.name}`).catch(() => null)
      if (st && st.kind === 'dir' && typeof st.mtimeMs === 'number' && now - st.mtimeMs > SWEEP_AGE_MS) await rm($, `${tmp}/${e.name}`)
    }
  } catch { /* no tmp yet */ }
  const lines: string[] = []
  if (HISTORY_MODES.includes(asked) || p.historyOff) lines.push(HISTORY_OFF)  // the preview turned a history mode into the files part
  const id = (globalThis as any).crypto?.randomUUID?.() ?? String(now)
  const work = `${tmp}/ace-boot-${id}`, copy = `${work}/repo`
  const DROP = ['--mode', '--repo-path', '--days-back', '--commit-limit']
  const rest = (a: string[]) => { const o: string[] = []; for (let i = 0; i < a.length; i++) { if (DROP.includes(a[i]!)) { i++; continue } if (a[i] === 'bootstrap' || a[i] === '--json') continue; o.push(a[i]!) } return o }
  const steps: { mode: string, path: string, name: string }[] = [{ mode, path: copy, name: 'Files part' }]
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
