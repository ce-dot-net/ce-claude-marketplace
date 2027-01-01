// Shared harness of the mod's `claude plugin test` suite: the in-memory engine (host) and the helpers the
// area files share. Not a *.test.ts file, so the kit runs no test from it.
import { expect as kitExpect, test, mock } from 'claude-code/testing'
// the kit's expect, counting its calls: needs() counts a test as executed only when its body made at least one assertion through this one
let ASSERTS = 0
export const expect: typeof kitExpect = new Proxy(kitExpect, { apply: (t, th, args) => { ASSERTS++; return Reflect.apply(t as any, th, args) } })
import S100 from './fixtures/search_100.ts'
import S8 from './fixtures/search_8.ts'
import SEDGE from './fixtures/search_edge.ts'
import G from './fixtures/golden.ts'
import USED_CASES from './fixtures/used_cases.ts'
import { REJECTION_SYSTEM } from '../lib/rejection.ts'
import { pyLoads } from '../lib/pyjson.ts'
import { renderPatternsDict } from '../lib/render.ts'
import { renderCohort, switchFileFor } from '../lib/cohort.ts'
import { hasSubstantialWork, toolRec } from '../lib/trace.ts'
import { FRAMING_LINE, evalStats, usedPatternIds, toolHaystack } from '../lib/evidence.ts'
import { HINT_LINE } from '../lib/declare.ts'
import { UPDATE_LAUNCHER } from '../lib/update.ts'
import { ACCT_HOME_SH, IS_EXEC_SH, PRIVATE_APPEND_SH, PRIVATE_WRITE_SH, REALPATH_SH, REMOVE_SHADOW_SH, REPO_WRITE_SH, SINK_WRITE_SH, UPDATE_LOCK_SH, CLAIM_SH } from '../lib/sh.ts'
import { statusLine, learnLine } from '../ui/status.ts'
import { flushRejections } from '../handlers/prompt.ts'

// ACE v8.0.0 production mod - `claude plugin test plugins/ace` suite (DESIGN §13.1, §12, §9 G9, §4/C1).
//
// Contract pinned here (the mod under plugins/ace/mod/ must satisfy it):
// - Data root = <HOME>/.claude/plugins/data/<name>-<marketplace> derived from $.plugin.root
//   (.../plugins/cache/<marketplace>/<name>/<ver>), else <name>-inline (a --plugin-dir load, as
//   here). Never $.env.get('CLAUDE_PLUGIN_DATA') (F1: that is the HOST env, not this plugin's).
// - State layout and JSON formats are the Python ones (plugin_data_dir.py, patterns_used_state.py):
//   <root>/projects/<prj>/sessions/<sid>/patterns-used-<main|agentId>.json, domain-last-<agent>.txt,
//   learn-inflight-<agent>.lock, rendered-main.txt, disabled.flag; <root>/pin-backoff;
//   <root>/projects/<prj>/domains.json; relevance rows APPENDED to <cwd>/.claude/data/logs/ace-relevance.jsonl
//   through $.process.run (stdin = one JSON row per line; argv names the log path).
// - ace-cli consumed as-is through $.process.run(['ace-cli', ...], { stdin, env, timeoutMs }).
// - Files are removed through $.process.run with an `rm` (the kit host below emulates it).
// - Goldens come from tests/e2e/mod_reference.py (the Python chain's own render/state writers).

export const defaults = { selfEval: false, held: [] as (() => void)[] }  // set by both.ts for the default-configuration variant; held: self-eval answers it releases
export const HOME = '/home/u', CWD = '/proj', SID = 'sess-1', PRJ = 'prj_t'
export const PROOT = decodeURIComponent(new URL('../..', import.meta.url).pathname).replace(/\/$/, '')  // $.plugin.root
export const LOCAL_CLI = `${PROOT}/node_modules/@ace-sdk/cli/dist/cli.js`
// the ace-cli arguments of a spawn, whichever head resolved it: the bare global name or [node, plugin-local cli.js]
export const cliOf = (argv: string[]): string[] | null => argv[0] === 'ace-cli' ? argv.slice(1) : argv[0] === 'node' && argv[1] === LOCAL_CLI ? argv.slice(2) : null
export const ROOT = `${HOME}/.claude/plugins/data/ace-inline`
export const PDIR = `${ROOT}/projects/${PRJ}`, SDIR = `${PDIR}/sessions/${SID}`
export const REL = `${CWD}/.claude/data/logs/ace-relevance.jsonl`
export const EVAL_REQ = `${CWD}/.claude/data/logs/ace-eval-request.json`
export const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
export const HUMAN = 'please fix the domain shift hook so it injects patterns when reading plugin files'
export const LOCKED = { exitCode: 1, stdout: '', stderr: 'SqliteError: database is locked' }
export const MIN = 60_000

export type SearchAnswer = { exitCode?: number; stdout?: string; stderr?: string; advanceMs?: number; killed?: boolean }
export type Opts = { search?: (argv: string[], stdin?: string) => SearchAnswer; env?: Record<string, string>; files?: Record<string, string>
  engine?: (stdin?: string) => SearchAnswer | Promise<SearchAnswer>; links?: string[]; defaultArm?: boolean
  noDedupe?: boolean  // stage c: the visible set (full-injected.json) is never stored, so every task injects its patterns afresh (suites about votes, not dedupe)
  learnExit?: number; early?: (agentId: string) => Promise<unknown>; beforeWrite?: (path: string) => Promise<unknown>; failRead?: (path: string, n: number) => boolean; sid?: () => string; promptId?: () => string
  afterRead?: (path: string, files: Map<string, string>) => void;  selfEval?: boolean; model?: (req: any) => any; compact?: (files: Map<string, string>) => any
  cli?: (args: string[], stdin?: string) => SearchAnswer | undefined; noSettings?: boolean; ignored?: boolean; root?: string; cwd?: string; noPython?: boolean; python?: string; missingPythons?: string[]; pyVersions?: Record<string, string>; pyThrow?: string[]; tokens?: () => number | undefined
  authHeld?: (args: string[]) => string  // 8.4.0: `ace_trace_queue.py --auth-held` answers (the notice line, or '' = nothing); default ''
  installer?: (args: string[]) => { state: string, detail?: string }  // ace_cli_installer.py answers (8.1.1)
  git?: (argv: string[]) => string | number | undefined | Promise<string | number>  // a number = that exit code, no output  // 8.2.0: git answers (full argv); undefined = the default stub
  realpaths?: Record<string, string>  // REALPATH_SH answers (a symlinked path); default: the path as given
  messages?: () => any[]; mvNoop?: boolean
  refuseAliases?: boolean  // 8.4.5: $.command.register throws for a spec with aliases (an alias another command holds refuses the whole registration)
  queueExit?: number | (() => number)  // 8.4.5: ace_trace_queue.py --enqueue exits with this
  queueEntryAfterFail?: boolean  // 8.4.5: a failing --enqueue (timeout) that had already written the queue entry
  mvFail?: (argv: string[]) => boolean  // 8.4.5: a `mv -n` that exits 1
  queueDrop?: boolean  // 8.4.5: --enqueue exits 0 but writes no queue entry (queue off, rejected meta)
  queueReason?: string  // with queueDrop: the queue's learn_lost row (this reason) on stdout, as ace_trace_queue.py _enqueue prints it
  queueTakenTo?: 'inflight' | 'dead'  // the entry is moved there right after it was written (another session's replay took it before the mod's check)
  queueSilent?: boolean  // the hand-over's stdout row is missing (unreadable): the mod falls back to the file check
  clockThrow?: () => boolean  // $.clock.now throws while this answers true (without the mock clock)
  clockSleepRefused?: boolean  // $.clock.sleep is refused by a hook: the bounded phrase wait cannot be set
  mockClock?: boolean  // 8.2.0: $.clock timers held on mock.clock (h.clock.advance moves them); clock.now follows it
  claimed?: boolean  // 8.1.4: the detached learn child already claimed the trace (the parent's `mv` finds nothing)
  update?: (argv: string[]) => { exitCode?: number; killed?: boolean } | undefined | Promise<{ exitCode?: number; killed?: boolean } | undefined>  // round 4: `<claude> plugin update ...` answers (never really run); round 5: may resolve later
  acctHomeRun?: (res: (exitCode: number, stdout: string, stderr?: string) => any) => any  // the account-home lookup's answer (a failed or pending lookup); default: a passwd line with HOME
  sinkFail?: boolean  // Round 10 / T4: the ACE_TRACE_SINK write fails (SINK_WRITE_SH exit 1)
  statFail?: (path: string) => string | undefined  // 8.4.14: a fs.stat that fails with this message (a non-ENOENT I/O error)
  onClaim?: (claimPath: string) => void  // 8.4.14: runs right after this denial won the debounce claim (another racer acts before its stamp write)
  launcher?: (argv: string[]) => Promise<unknown> | undefined  // the detached update launcher's run answers only when this settles (a test holds it open); default: at once
  onLock?: (lockPath: string) => void  // round 8 L1: runs right after this session took the update lock
  version?: (argv: string[]) => string | null  // round 5 F12: `<path> --version` stdout (null = the call fails); default '2.1.319 (Claude Code)'
  readText?: (path: string) => string  // round 5: the Read tool's model-facing (line-numbered) text
  notExec?: string[]  // round 4b: files that exist but are not executable (IS_EXEC_SH answers 1)
  toolResult?: (e: any) => any  // 8.4.12: the core's tool.call answer for a call (a failed / interrupted / denied tool); undefined = the default stub
  spawnDeny?: boolean  // agent.spawn answers { deny }
  submitAnswer?: (e: any) => any  // what the core's prompt.submit answers instead (a { drop }, a stripped or replaced context)
  submitThrow?: () => boolean  // the core's prompt.submit throws (next(out) of the mod's prompt hook rejects)
  receipt?: (stdin?: string) => SearchAnswer | Promise<SearchAnswer>  // 8.4.25: engine/show_receipt.js answers (the show receipt send); default exit 0
  spawn?: (argv: string[]) => AsyncGenerator<{ stream: 'stdout' | 'stderr', text: string }, { code: number | null, signal: string | null }> }  // $.process.spawn (the streamed device login)
export type Run = { argv: string[]; stdin?: string; env?: Record<string, string>; timeoutMs?: number; files: Set<string> }

// In-memory engine: fs (with mtimes on the mocked clock), env, clock, session, process. Every argv is recorded.
export function host(on0: any, o: Opts = {}) {
  const on = tracked(on0)  // every handler the fake answers counts as activity (see idle() below)
  const T0 = 1_800_000_000_000
  let now = T0
  const files = new Map<string, string>(), mtime = new Map<string, number>()
  const put = (p: string, t: string) => { files.set(p, t); mtime.set(p, now) }
  if (!o.noSettings) put(`${CWD}/.claude/settings.json`, JSON.stringify({ env: { ACE_PROJECT_ID: PRJ, ACE_ORG_ID: 'org_t' } }))
  for (const [k, v] of Object.entries(o.files ?? {})) put(k, v)
  const enqueued: { argv: string[], body?: string }[] = []
  const wrote = new Map<string, string>()  // the last content every private write gave a path, kept after the file is gone (a vote file sent at once)
  const reads: string[] = []   // every fs.read / fs.list path (tests assert what was never touched)
  const debug: string[] = [], registered: string[] = [], regSpecs: any[] = [], runs: Run[] = [], logs: string[] = [], statuses: (string | undefined)[] = [], toasts: string[] = [], envAsked: string[] = [], envSet: [string, string | undefined][] = []
  // §31 default is ACE_RENDER_FULL_PCT=50 (50/50 split); this suite pins the full arm unless defaultArm (its own tests below)
  // item D: the Haiku self-eval is off in this suite unless selfEval (its own tests below): learns stay synchronous
  const selfEval = o.selfEval ?? defaults.selfEval  // both.ts: the default user configuration (self-eval ON, the model answering late)
  const env: Record<string, string> = { HOME, ...(selfEval ? {} : { ACE_SELF_EVAL: '0' }), ...(o.env ?? {}) }  // 8.4.5: no full arm to pin
  const modelCalls: any[] = []
  let spawnN = 0
  const res = (exitCode: number, stdout: string, stderr = '') =>
    ({ value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false } })
  const dflt = (argv: string[]): SearchAnswer => ({ stdout: !argv.includes('--pin-session') ? S8 : S100 })
  const git = (argv: string[]) => argv.includes('--abbrev-ref') ? 'main\n'
    : argv.includes('rev-parse') && argv.includes('HEAD') ? 'abc123\n'
    : argv.includes('--git-dir') ? '.git\n' : argv.includes('--is-inside-work-tree') ? 'true\n' : ''

  on('session.id', () => ({ value: o.sid?.() ?? SID }))  // 8.2.2: sid lets a test switch conversations (/clear)
  if (o.tokens) on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: o.tokens!(), window: 200000 } } }) as any)  // 8.4.5: the context size
  if (o.promptId) on('session.info', () => ({ value: { promptId: o.promptId!() } }) as any)  // 8.4.6: Claude Code's prompt id
  on('session.cwd', () => ({ value: o.cwd ?? o.root ?? CWD }))
  on('session.root', () => ({ value: o.root ?? CWD }))
  on('env.get', (_$: any, e: any) => { envAsked.push(e.name); return { value: env[e.name] } })
  on('env.set', (_$: any, e: any) => { if (e.value === undefined) delete env[e.name]; else env[e.name] = e.value; envSet.push([e.name, e.value]); return { value: {} } })
  const clk = o.mockClock ? mock.clock(on, { now: T0 }) : undefined  // timers ($.clock.after) wait until the test advances it
  if (!clk) on('clock.now', () => { if (o.clockThrow?.()) throw new Error('clock failed'); return { value: now } })
  // with the mock clock a $.state key an OLDER version used ('backfill-run', retired in 8.4.12) is held HERE, so a test can seed it and see it dropped
  let marker: any = null, markerV = 0
  if (clk) {
    on('state.get', { plugin: 'ace', key: 'backfill-run' } as any, () => ({ value: { value: marker, version: markerV } }) as any)
    on('state.set', { plugin: 'ace', key: 'backfill-run' } as any, (_$: any, e: any) => { marker = e.value; markerV++; return { value: { isSet: true, version: markerV } } as any })
  }
  on('fs.exists', (_$: any, e: any) => ({ value: files.has(e.path) || [...files.keys()].some(k => k.startsWith(e.path + '/')) || (/^\/.*python3(\.\d+)?$/.test(e.path) && !(o.missingPythons ?? []).includes(e.path)) }))
  const readN = new Map<string, number>()  // 8.4.17: failRead(path, nth read of that path) = true makes $.fs.read throw (a transient read failure)
  on('fs.read', (_$: any, e: any) => { reads.push(e.path); const n = (readN.get(e.path) ?? 0) + 1; readN.set(e.path, n); if (o.failRead?.(e.path, n)) throw new Error('EIO: ' + e.path); if (!files.has(e.path)) throw new Error('ENOENT: ' + e.path); const v = files.get(e.path); o.afterRead?.(e.path, files); return { value: v } })
  const ver = new Map<string, number>()  // $.fs versions: a write bumps it
  on('fs.write', (_$: any, e: any) => {
    const v = ver.get(e.path) ?? (files.has(e.path) ? 1 : 0)
    put(e.path, e.text); ver.set(e.path, v + 1)  // like Claude Code 2.1.332: { ifVersion } is ignored, a plain write that answers nothing
    return { value: undefined }
  })
  // a directory's own time (the fake has no real directories): an explicit mtime.set(dir, t) if a test set one, else its newest descendant's
  const dirTime = (d: string) => mtime.get(d) ?? Math.max(0, ...[...files.keys()].filter(k => k.startsWith(d + '/')).map(k => mtime.get(k) ?? 0))
  on('fs.list', (_$: any, e: any) => {
    reads.push(e.path)
    const by = new Map<string, any>()  // one entry per name; a symlink wins over a file, a file over a synthesised dir
    const base = e.path + '/'
    // the host contract: size and mtimeMs are a regular file's own and 0 for every other kind (a dir, a link = `other` with isLink); $.fs.stat has those
    for (const k of files.keys()) if (k.startsWith(base)) { const rest = k.slice(base.length); const n = rest.split('/')[0]!
      if (!rest.includes('/')) by.set(n, { name: n, kind: 'file', size: files.get(k)!.length, mtimeMs: mtime.get(k), isLink: false })
      else if (!by.has(n)) by.set(n, { name: n, kind: 'dir', size: 0, mtimeMs: 0, isLink: false }) }
    for (const l of (o.links ?? [])) if (l.slice(0, l.lastIndexOf('/')) === e.path) { const n = l.slice(l.lastIndexOf('/') + 1); by.set(n, { name: n, kind: 'other', size: 0, mtimeMs: 0, isLink: true }) }
    return { value: [...by.values()] }
  })
  on('fs.stat', (_$: any, e: any) => {
    const bad = o.statFail?.(e.path); if (bad) throw new Error(bad)
    if (!files.has(e.path) && [...files.keys()].some(k => k.startsWith(e.path + '/'))) return { value: { kind: 'dir', size: 0, mtimeMs: dirTime(e.path), isLink: false, version: 1 } }
    if (!files.has(e.path)) throw new Error('ENOENT: ' + e.path)
    return { value: { kind: 'file', size: files.get(e.path)!.length, mtimeMs: mtime.get(e.path), isLink: false, version: ver.get(e.path) ?? 1 } }
  })
  on('process.run', (_$: any, e: any) => {
    let argv = [...e.argv] as string[]
    const init = e.init ?? {}
    if ((o.pyThrow ?? []).includes(argv[0]!)) throw new Error(`ace: $.process.run(${argv[0]}) failed: posix_spawn ENOENT`)  // a removed interpreter THROWS, never exit 127
    runs.push({ argv, stdin: init.stdin, env: init.env, timeoutMs: init.timeoutMs, files: new Set(files.keys()) })
    if (argv[0] === 'node' && argv[1] === `${PROOT}/engine/search.js`) {
      const a0 = o.engine ? o.engine(init.stdin) : { exitCode: 3, stderr: 'gate: no_cli' }
      const fin = (a: SearchAnswer) => {
        now += a.advanceMs ?? 0
        if (a.killed) throw new Error('ace: $.process.run(node) aborted: still running after timeoutMs')
        return res(a.exitCode ?? 0, a.stdout ?? '', a.stderr ?? '')
      }
      return a0 instanceof Promise ? a0.then(fin) : fin(a0)  // a held answer: the test settles it later (a search still running)
    }
    if (cliOf(argv)?.[0] === 'search') {
      argv = ['ace-cli', ...cliOf(argv)!]
      const a = (o.search ?? dflt)(argv, init.stdin)
      now += a.advanceMs ?? 0
      if (a.killed) throw new Error('ace: $.process.run(ace-cli) aborted: still running after timeoutMs')
      return res(a.exitCode ?? 0, a.stdout ?? '', a.stderr ?? '')
    }
    if (argv[0] === 'node' && argv[1] === `${PROOT}/engine/show_receipt.js`)
      return Promise.resolve(o.receipt?.(init.stdin)).then((a: SearchAnswer = {}) => {  // may be a promise that never settles (a hung transport)
        if (a.killed) throw new Error('ace: $.process.run(node) aborted: still running after timeoutMs')
        return res(a.exitCode ?? 0, a.stdout ?? '', a.stderr ?? '')
      })
    if (argv[0] === 'sleep') { now += Number(argv[1]) * 1000; return res(0, '') }
    if (o.cli && cliOf(argv)) { const a = o.cli(cliOf(argv)!, init.stdin); if (a) { now += a.advanceMs ?? 0; if (a.killed) throw new Error('ace: $.process.run aborted: still running after timeoutMs'); return res(a.exitCode ?? 0, a.stdout ?? '', a.stderr ?? '') } }
    if (argv.some(a => a.endsWith('/ace_trace_queue.py')) && argv.includes('--auth-held')) return res(0, o.authHeld?.(argv) ?? '')
    if (argv.some(a => a.endsWith('/ace_trace_queue.py')) && argv.includes('--enqueue')) {  // 8.4.1: what was parked; 8.4.5: the queue entry exists afterwards (the real script writes it) unless queueDrop; queueExit = a failing run
      enqueued.push({ argv, body: files.get(argv[argv.indexOf('--enqueue') + (argv.includes('--due-now') ? 2 : 1)]!) })  // --due-now: a vote's hand-over
      const job = JSON.parse(argv[argv.length - 1]!)
      const qx = typeof o.queueExit === 'function' ? o.queueExit() : o.queueExit
      if (qx) { if (o.queueEntryAfterFail) put(`${job.root}/trace-queue/${job.id}.json`, ''); return res(qx, '', 'x') }
      // the queue's own rows on stdout, in the real shape (ace_trace_queue.py _enqueue: timestamp, the _row fields, session_id, source)
      const qrow = (r: any) => JSON.stringify({ timestamp: '2027-01-15T08:00:00Z', ...r, attempts: 1, trace_id: job.id, agent_type: 'main', hook: job.meta?.hook, project_id: job.meta?.project, session_id: job.meta?.session_id, source: 'mod' }) + '\n'
      if (o.queueDrop) return res(0, o.queueReason ? qrow({ event: 'learn_lost', reason: o.queueReason, error_class: 'not_sent' }) : '')
      const entry = `${job.root}/trace-queue/${job.id}.json`
      put(entry, '')
      if (o.queueTakenTo) { put(`${job.root}/trace-queue/${o.queueTakenTo}/${job.id}${o.queueTakenTo === 'inflight' ? '.1800000000' : ''}.json`, ''); files.delete(entry) }  // a replay of another session took it before the check
      if (argv.includes('--due-now') && !o.queueSilent) return res(0, qrow({ event: 'learn_requeued', reason: 'handed_over', error_class: 'not_sent' }))
    }
    if (argv[0] === 'head' && argv[1] === '-c') return files.has(argv[3]!) ? res(0, files.get(argv[3]!)!.slice(0, Number(argv[2]))) : res(1, '')  // 8.4.1: the dead/ entry head
    if (o.installer && argv.some(a => a.endsWith('/ace_cli_installer.py'))) return res(0, JSON.stringify(o.installer(argv.slice(argv.findIndex(a => a.endsWith('/ace_cli_installer.py')) + 1))) + '\n')
    if (argv[1] === '--version' && /python3?(\.\d+)?$/.test(argv[0])) return res(0, `Python ${o.pyVersions?.[argv[0]] ?? '3.13.1'}\n`)
    if (argv[0].endsWith('/scripts/ace-python')) return o.noPython ? res(1, '') : res(0, (o.python ?? '/usr/bin/python3.13') + '\n')
    if (argv[0] === '/bin/sh' && argv[2] === REALPATH_SH) return res(0, o.realpaths?.[argv[4]] ?? argv[4])
    if (argv[0] === '/bin/sh' && argv[2] === REPO_WRITE_SH) { const t = `${argv[4]}/${argv[5]}`; if ((o.links ?? []).some(l => t === l || t.startsWith(l + '/'))) return res(3, ''); put(t, init.stdin ?? ''); if (argv[5] === '.gitignore') put(`${argv[4]}/.gitignore-fixed`, ''); return res(0, '') }
    if (argv[0] === '/bin/sh' && argv[2] === REMOVE_SHADOW_SH) { if ((o.links ?? []).some(l => argv[4] === l || argv[4].startsWith(l + '/'))) return res(3, ''); if (!files.has(argv[4])) return res(5, ''); files.delete(argv[4]); return res(0, '') }  // real sh: tests/test_mod_repo_write_sh.py
    if (argv[0] === '/bin/sh' && argv[2] === UPDATE_LOCK_SH) { if (files.has(argv[4])) return res(1, ''); put(argv[4], ''); o.onLock?.(argv[4]); return res(0, '') }  // atomic mkdir lock; round 8: onLock = another session acts right after
    if (argv[0] === '/bin/sh' && argv[2] === CLAIM_SH) { if (files.has(argv[4])) return res(1, ''); put(argv[4], ''); o.onClaim?.(argv[4]); return res(0, '') }  // exclusive mkdir (the shell: one racer wins)
    if (argv[0] === '/bin/sh' && argv[2] === ACCT_HOME_SH) return o.acctHomeRun ? o.acctHomeRun(res) : res(0, `u:x:501:20:U:${HOME}:/bin/sh\n`)  // acctHomeRun: a failed or pending lookup  // 8.4.21: the OS account home (the consent file's place)
    if (argv[0] === '/bin/sh' && argv[2] === IS_EXEC_SH) return res(files.has(argv[4]) && !(o.notExec ?? []).includes(argv[4]) ? 0 : 1, '')
    if (o.launcher && argv[3] === UPDATE_LAUNCHER) return Promise.resolve(o.launcher(argv)).then(() => res(0, ''))
    if (argv[1] === 'plugin' && argv[2] === 'update') return Promise.resolve(o.update?.(argv)).then((a: any = {}) => { if (a?.killed) throw new Error('ace: $.process.run aborted: still running after timeoutMs'); return res(a?.exitCode ?? 0, 'updated', '') })
    if (argv.length === 2 && argv[1] === '--version') { const v = o.version ? o.version(argv) : '2.1.319 (Claude Code)'; return v === null ? res(1, '') : res(0, v + '\n') }  // round 5 F12
    if (argv[0] === '/bin/sh' && argv[2] === SINK_WRITE_SH) { if (o.sinkFail) return res(1, ''); put(argv[4], init.stdin ?? ''); return res(0, '') }  // F9 (real sh: tests/test_python_sink_round5.py)
    if (argv[0] === '/bin/sh' && argv[2] === PRIVATE_APPEND_SH) { put(argv[4], (files.get(argv[4]) ?? '') + (init.stdin ?? '')); return res(0, '') }  // umask 077 + O_APPEND (real sh: scratchpad check)
    if (argv[0] === '/bin/sh' && argv[2] === PRIVATE_WRITE_SH && o.noDedupe && argv[4].endsWith('/full-injected.json')) return res(0, '')
    if (argv[0] === '/bin/sh' && argv[2] === PRIVATE_WRITE_SH) wrote.set(argv[4], init.stdin ?? '')
    if (argv[0] === '/bin/sh' && argv[2] === PRIVATE_WRITE_SH) { if (o.beforeWrite) return Promise.resolve(o.beforeWrite(argv[4])).then(() => { put(argv[4], init.stdin ?? ''); return res(0, '') }); put(argv[4], init.stdin ?? ''); return res(0, '') }  // umask 077 + rename
    if (o.git && (argv[0] === 'git' || argv[0].endsWith('/git'))) { const a: any = o.git(argv); if (a?.then) return a.then((x: any) => typeof x === 'number' ? res(x, '') : res(0, x)); if (typeof a === 'number') return res(a, ''); if (a !== undefined) return res(0, a) }  // 8.2.0: answers for the bootstrap facts (throws = a spawn failure)
    if ((argv[0] === 'git' || argv[0].endsWith('/git')) && argv.includes('check-ignore')) return res(o.ignored && !files.has(`${argv[2]}/.gitignore-fixed`) ? 0 : 1, '')
    if ((argv[0] === 'git' || argv[0].endsWith('/git')) && argv.includes('--error-unmatch')) return res(1, '')
    if (argv[0] === 'git' || argv[0].endsWith('/git')) return res(0, git(argv))
    if (o.learnExit !== undefined && argv.includes('ace-cli') && argv.includes('learn')) return res(o.learnExit, '')
    if (/(^|\/)mv$/.test(argv[0]!) && argv[1] === '-n' && o.mvFail?.(argv)) return res(1, '')
    if (/(^|\/)mv$/.test(argv[0]!) && argv[1] === '-n' && o.mvNoop) return res(0, '')  // macOS `mv -n`: exit 0 although nothing moved
    if (/(^|\/)mv$/.test(argv[0]!) && argv[1] === '-n') {  // rename(2): the trace hand-over between launcher and child (8.1.4)
      if (o.claimed) files.delete(argv[2])
      if (!files.has(argv[2])) return res(1, '')
      if (files.has(argv[3])) return res(0, '')  // -n: an existing target is never overwritten, and mv still exits 0
      put(argv[3], files.get(argv[2])!); files.delete(argv[2]); return res(0, '')
    }
    if (argv[0] === 'ln' && argv.length === 3) {  // link(2): never replaces an existing name
      if (!files.has(argv[1]) || files.has(argv[2])) return res(1, '')
      put(argv[2], files.get(argv[1])!); return res(0, '')
    }
    if (argv[0] === '/bin/rm' || argv.some(a => /(^|[\s;&|(])rm($|\s)/.test(a) || a === 'rm'))
      for (const a of argv) for (const k of [...files.keys()]) if (k === a || k.startsWith(a + '/')) files.delete(k)
    return res(0, '')
  })
  const spawns: string[][] = []
  on('process.spawn', async function* (_$: any, e: any) {  // a stand-in for a call on $: yields the chunks, returns { value: result }
    spawns.push([...e.argv])
    return { value: o.spawn ? yield* o.spawn([...e.argv]) : { code: 0, signal: null } }
  } as any)
  if (!clk) on('clock.after', () => ({ value: { cancel() {} } }))  // timers never fire without the mock clock
  // without the mock clock a sleep behaves like the real one: it ends after its ms (wall clock) or rejects when its signal aborts; clockSleepRefused: a
  // hook refuses it (the bounded phrase wait cannot be set)
  if (!clk) on('clock.sleep', (_$: any, e: any, ctx: any) => {  // the host passes the abort signal as the THIRD argument (ctx.signal), not on the event
    if (o.clockSleepRefused) throw new Error('sleep refused')
    return fakeSleep(Number(e?.ms) || 0, ctx?.signal ?? e?.options?.signal ?? e?.signal)
  })
  on('ui.log', (_$: any, e: any) => { if (e.to !== 'debug') logs.push(e.text); else debug.push(e.text); return { value: undefined } })
  on('ui.status', (_$: any, e: any) => { statuses.push(e.text); return { value: undefined } })
  on('ui.toast', (_$: any, e: any) => { toasts.push(e.text); return { value: undefined } })
  on('prompt.submit', (_$: any, e: any) => { if (o.submitThrow?.()) throw new Error('core refused the prompt'); return o.submitAnswer ? o.submitAnswer(e) : { text: e.text, context: e.context } })
  on('agent.spawn', async (_$: any, e: any) => {
    const agentId = e.resume?.agentId ?? `agent-${++spawnN}`
    if (o.early) await o.early(agentId)
    if (o.spawnDeny) return { deny: 'blocked by a policy' }  // the core refuses the spawn (the agent never runs)
    return { model: 'claude-haiku-4-5', agentId, seenPrompt: e.prompt }
  })
  on('tool.call', (_$: any, e: any) => o.toolResult?.(e) ?? (e.tool === 'Bash' ? ({ result: { stdout: e.command === 'big' ? 'y'.repeat(30000) : String(e.command).startsWith('git commit') ? '[main abc1234f] msg\n 1 file changed' : 'ok', stderr: '', interrupted: false } })
    : e.tool === 'Edit' || e.tool === 'Write' ? ({ result: { filePath: e.file_path } })
    : ({ result: { type: 'text', file: { content: 'a\nb', filePath: e.file_path } }, ...(e.tool === 'Read' ? { text: o.readText?.(e.file_path) ?? '     1\ta\n     2\tb' } : {}) })))  // round 5 C3: the model-facing text, line-numbered like Read
  on('turn.start', (_$: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', (_$: any, e: any) => ({ text: e.answer }))
  on('prompt.attachment', (_$: any, e: any) => ({ text: e.text }))  // the engine keeps an attachment's text as handed down (typed_text_delivery.test.ts emits queued_command)
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'engine intro', scope: 'shared' }] }))
  on('session.compact', () => o.compact ? o.compact(files) : ({ messages: [{ role: 'user', text: 'summary', toolUses: [] }] }))
  on('model.complete', async (_$: any, e: any) => { modelCalls.push(e)
    if (defaults.selfEval && e.system !== REJECTION_SYSTEM) { await new Promise<void>(r => defaults.held.push(r)); return { value: { isAnswered: true, text: 'ACE_REVIEW: 70% | 1m saved | ok\nACE_USED:', usage: {} } } }  // a late self-eval answer
    return { value: o.model ? await o.model(e) : { isAnswered: false, reason: 'api-error', status: 500, error: 'x' } } })
  if (o.messages) on('session.messages', () => ({ value: o.messages!() }) as any)  // the transcript as $.session.messages() returns it
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  on('session.end', (_$: any, e: any) => ({ sessionId: e.sessionId }))
  on('command.register', (_$: any, e: any) => { if (o.refuseAliases && e.aliases) throw new Error('alias taken'); registered.push(e.name); regSpecs.push(e); return { value: { command: e.name } } })
  on('command.run', () => ({ text: 'core ran' }))
  on('classic.UserPromptSubmit', () => ({}))
  on('classic.Stop', () => ({}))
  on('classic.SubagentStop', () => ({}))

  const isSearch = (r: Run) => cliOf(r.argv)?.[0] === 'search'
  const searches = () => runs.filter(isSearch)
  const learns = () => runs.filter(r => !isSearch(r) && (r.argv.includes('ace-cli') || r.argv.includes(LOCAL_CLI)) && r.argv.includes('learn'))
  const rows = () => runs.filter(r => r.argv.includes(REL) && typeof r.stdin === 'string')
    .flatMap(r => r.stdin!.split('\n').filter(Boolean).map(l => JSON.parse(l)))
  const state = (agent = 'main') => {
    const t = files.get(`${SDIR}/patterns-used-${agent}.json`)
    return t === undefined ? undefined : JSON.parse(t)
  }
  const pin = (r: Run) => { const i = r.argv.indexOf('--pin-session'); return i < 0 ? undefined : r.argv[i + 1] }
  const learnArgv = (r: Run) => r.argv.slice(r.argv.indexOf('ace-cli'))
  const flag = (argv: string[], f: string) => { const i = argv.indexOf(f); return i < 0 ? undefined : argv[i + 1] }
  const trace = (r: Run) => JSON.parse(files.get(flag(learnArgv(r), '--transcript')!)!)
  return { files, mtime, reads, runs, spawns, logs, statuses, toasts, clock: clk!, marker: () => marker, setMarker: (v: any) => { marker = v; markerV++ }, envAsked, envSet, env, registered, regSpecs, debug,
    band: () => { const l = [...debug].reverse().find(x => x.startsWith('ace band ')); return l ? JSON.parse(l.slice(9)) : null },
    pending: () => { const l = [...debug].reverse().find(x => x.startsWith('ace pending ')); return l ? JSON.parse(l.slice(12)) : null }, searches, learns, rows, state, pin, learnArgv, flag, trace, modelCalls,
    advance: (ms: number) => { now += ms }, now: () => now, put, enqueued, wrote }
}

// Claude Code 2.1.311 (the manifest floor) has no `session.info` event (nor spec `aliases` on command.register): a hooks module that
// declares on('session.info') fails to load there. A file whose tests need that calls `probeSessionInfo` in a first test of its own
// (the hooks of a test are fixed at its first `$` call, so the probe cannot share a test) and returns early on the floor when
// `floorHost()` is true. The plugin itself tolerates the absence (handlers/prompt.ts, commands/vote.ts). True only for that exact load error.
// the floor's load error: at least one line, every line exactly the known text (path and line digits vary; the host may repeat the line)
const FLOOR_LINE = /^(HooksError: )?test: hooks module did not load: \S*register\.js:\d+: "session\.info" is not an event; \$ is always spelled \$\.noun\.event\(\.\.\.\) at the call site, on is always on\("<event>", hook\), and next\.to always next\.to\(e, "<tier>"\)$/
export const isFloorLoadError = (m: string): boolean => { const ls = m.split('\n').map(l => l.trim()).filter(Boolean); return ls.length > 0 && ls.every(l => FLOOR_LINE.test(l)) }
let floor = false
export const floorHost = () => floor
export async function probeSessionInfo($: any, on: any): Promise<void> {
  floor = false
  on('session.info', () => ({ value: {} }) as any)
  try { await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any) } catch (e) {
    const m = String((e as any)?.message ?? e)
    // exactly the floor's load error (a bare "session.info" is not an event, naming the generated register.js); any other hooks-load error fails loudly
    floor = isFloorLoadError(m)
    if (!floor && /hooks module did not load/.test(m)) throw e
  }
}
// A test that depends on the host having session.info registers its OWN probe test right before it (its own host, its own result): it passes alone, after
// any other test, and in a file without a shared first "host probe" test. On the floor the body is not run (a printed, counted skip); a probe that did not run is an error.
export const FLOOR_SKIPPED: string[] = []
export const floorTest = (t: any, name: string, fn: ($: any, on: any, floor: boolean) => Promise<unknown>) => {
  let floorOfPair: boolean | undefined
  t(`host probe for: ${name}`, async ($: any, on: any) => { await probeSessionInfo($, on); floorOfPair = floorHost() })
  t(name, async ($: any, on: any) => {
    if (floorOfPair === undefined) throw new Error('floorTest: its own host probe did not run')
    await fn($, on, floorOfPair)
  })
}
export const submit = ($: any, text = HUMAN, kind = 'composer') => $.prompt.submit({ text, wait: false, origin: { kind } } as any)
export const spawn = ($: any, prompt: string, extra: any = {}) => $.agent.spawn({ prompt, description: 'x', subagentType: 'general-purpose',
  fork: false, background: false, tool_use_id: 'toolu_1', parentModel: 'claude-opus', provider: { plugin: 'engine', tier: 'core' }, ...extra } as any)
export const ranked = (text: string) => JSON.parse(text).similar_patterns.map((p: any, i: number) => ({ p, i }))
  .sort((a: any, b: any) => {
    const ra = a.p.match_factors?.bandit_rank ?? null, rb = b.p.match_factors?.bandit_rank ?? null
    if (ra === null || rb === null) return ra === null && rb === null ? a.i - b.i : ra === null ? 1 : -1
    return ra - rb || a.i - b.i
  }).map((x: any) => x.p)
export const shownOf = (ctx: string) => Number(/shown="(\d+)"/.exec(ctx)![1])
// 8.4.5: an injected block = the render + '\n' + FRAMING_LINE + '\n' + HINT_LINE; unhint gives the render (goldens, envelopes)
export const TAIL = '\n' + FRAMING_LINE + '\n' + HINT_LINE
export const unhint = (ctx: string) => { expect(ctx.endsWith(TAIL)).toBe(true); return ctx.slice(0, -TAIL.length) }
export const hinted = (render: string) => render + TAIL
// a domain shift block = the render + '\n' + FRAMING_LINE
export const framed = (render: string) => render + '\n' + FRAMING_LINE
// 8.4.12: the block is compact text (no JSON envelope): the rows as { id, section, content, root_cause?, evidence? } parsed back from it
export const bodyOf = (ctx: string) => {
  const c = ctx.endsWith(TAIL) ? ctx.slice(0, -TAIL.length) : ctx, rows: any[] = []
  for (const l of c.split('\n').slice(1)) {
    const m = /^- (\S+)(?: \[([^\]]*)\])? (.*)$/.exec(l)
    if (m) rows.push({ id: m[1], section: m[2], content: m[3] })
    else if (rows.length && l.startsWith('  Why: ')) rows[rows.length - 1].root_cause = l.slice(7)
    else if (rows.length && l.startsWith('  Ev: ')) rows[rows.length - 1].evidence = [l.slice(6)]
  }
  return { similar_patterns: rows, count: rows.length }
}


export const PLACEHOLDER = 'workflow agent prompt placeholder text'

export const REAL = 'the real workflow task: port ace_domain_shift matcher to TypeScript'



export const dsSearches = (h: any) => h.searches().filter((s: any) => !s.argv.includes('--pin-session'))



export async function mainTask($: any, h: any, tools: any[] = [{ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }, { tool: 'Bash', command: 'pytest -q' }]) {
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  for (const t of tools) await $.tool.call(t as any)
}

export const done = ($: any, answer = 'done', agentId?: string) =>
  $.turn.complete({ answer, durationMs: 5, isAborted: false, turnId: agentId ? 'ta' : 't1', reason: 'answer', ...(agentId ? { agentId } : {}) } as any)


export const execRow = (h: any) => JSON.parse(h.learns()[0]!.argv.find((x: string) => x.includes('"event": "execution"') && x.includes('"learning_sent": true')))

// Host capabilities a test needs (Claude Code 2.1.311, the floor, lacks tool.judge / tool.check / the classic post events). The kit has no skip API
// (no test.skip / skipIf / todo option, and `$` exists only inside a test), so the capability is read inside the test and a missing one is a COUNTED
// skip with a visible line, never a silent return. `capGuard` (one test per file, registered LAST) is red when a host that has the capability ran too few.
// The kit exposes no host version to a test ($.session.version does not exist there), so the guard's independent source is BEHAVIOUR, not a property read:
// it registers a hook for the event and raises it; "the host has it" means the hook fired. A detector (hasCap) that says "absent" then is red.
const CAP_PATH: Record<string, string[]> = { judge: ['tool', 'judge'], check: ['tool', 'check'], post: ['classic', 'PostToolUseFailure'] }
export const CAPS: Record<string, { ran: number; skipped: number }> = { judge: { ran: 0, skipped: 0 }, check: { ran: 0, skipped: 0 }, post: { ran: 0, skipped: 0 } }
const REGISTERED: Record<string, number> = { judge: 0, check: 0, post: 0 }  // needs() tests registered in this file (one file = one child process)
export const hasCap = ($: any, cap: string): boolean => typeof CAP_PATH[cap]!.reduce((o: any, k) => o?.[k], $) === 'function'
// ran counts only a test that made at least one assertion (through helpers.ts expect, which counts its calls); one with none fails
export const needs = (caps: string | string[], t: any) => (name: string, fn: ($: any, on: any) => Promise<unknown>) => {
  const cs = ([] as string[]).concat(caps)
  for (const c of cs) REGISTERED[c]!++
  t(name, async ($: any, on: any) => {
    const miss = cs.filter(c => !hasCap($, c))
    if (miss.length) { for (const c of cs) CAPS[c]!.skipped++; console.log(`SKIPPED (host lacks ${miss.join('+')}): ${name}`); return }
    const asserted = ASSERTS
    await fn($, on)
    if (ASSERTS === asserted) throw new Error(`needs: the test made no assertion (it would count as executed): ${name}`)
    for (const c of cs) CAPS[c]!.ran++
  })
}
// the hooks of a test are fixed at its first $ call: every probe hook is armed first, then the events are raised
const ARM: Record<string, (on: any, hit: () => void) => void> = {
  judge: (on, hit) => on('tool.judge', (() => { hit(); return { decision: 'allow' } }) as any),
  check: (on, hit) => on('tool.check', (() => { hit(); return { decision: 'allow' } }) as any),
  post: (on, hit) => on('classic.PostToolUseFailure', (() => { hit(); return {} }) as any),
}
const RAISE: Record<string, ($: any) => Promise<unknown>> = {
  judge: $ => $.tool.judge({ tool: 'Bash', input: { command: 'probe' }, tool_use_id: 'probe-j' } as any),
  check: $ => $.tool.check({ tool: 'Bash', input: { command: 'probe' }, tool_use_id: 'probe-c' } as any),
  post: $ => $.classic.PostToolUseFailure({ tool_use_id: 'probe-p', tool_name: 'Bash', tool_input: {}, error: 'e', is_interrupt: false } as any),
}
// Throws at registration when no needs() test of its caps was registered before it (the guard reads their counters: it must come last in the file).
export const capGuard = (t: any, mins: Record<string, number>) => {
  for (const cap of Object.keys(mins)) if (!REGISTERED[cap]) throw new Error(`capGuard: no needs() test of capability '${cap}' was registered before it; register capGuard LAST in the file`)
  t(`capability guard: ${Object.keys(mins).join(', ')} ran on a host that has it`, async ($: any, on: any) => {
    const fired: Record<string, boolean> = {}
    for (const cap of Object.keys(mins)) { fired[cap] = false; try { ARM[cap]!(on, () => { fired[cap] = true }) } catch { /* the event does not exist on this host */ } }
    for (const cap of Object.keys(mins)) { try { await RAISE[cap]!($) } catch { /* absent */ } }
    for (const [cap, min] of Object.entries(mins)) {
      console.log(`capability ${cap}: host ${fired[cap] ? 'has' : 'lacks'} it, executed ${CAPS[cap]!.ran}, skipped ${CAPS[cap]!.skipped}`)
      if (!fired[cap]) continue
      expect(hasCap($, cap)).toBe(true)  // the detector agrees with the behaviour
      expect(CAPS[cap]!.ran).toBeGreaterThan(min)
    }
    expect(Object.keys(mins).length).toBeGreaterThan(0)
  })
}

// ONE wait for the whole suite, no guessed duration. Every handler the host fake answers bumps ACT.n (a call the mod made on `$`), and the fake's
// real sleeps (clock.sleep without the mock clock) are counted in ACT.timers. The mod's detached work is a chain of `await $.x()` calls, so when a
// macrotask yield (a 0 ms setTimeout: every microtask ran, nothing waited) sees no new call and no real sleep pending, nothing can still change: that is the
// drain the fake offers. Timers of the mock clock move only when a test advances it (h.clock.advance), so they never count here.
export const ACT = { n: 0, timers: 0, created: 0, aborted: 0, abortedMs: [] as number[] }
// the fake's real sleep (clock.sleep without the mock clock): ends after its ms or rejects when its signal aborts; each timer settles exactly once (an abort
// after it ended changes nothing, the running count never goes below zero); created / aborted are counted
export function fakeSleep(ms: number, sig?: AbortSignal): Promise<{ value: undefined }> {
  return new Promise((ok, no) => {
    if (sig?.aborted) return no(new Error('aborted'))
    ACT.timers++; ACT.created++
    let open = true
    const t = setTimeout(() => { if (!open) return; open = false; ACT.timers--; ACT.n++; ok({ value: undefined }) }, Math.max(0, ms))
    sig?.addEventListener?.('abort', () => { if (!open) return; open = false; clearTimeout(t); ACT.timers--; ACT.aborted++; ACT.abortedMs.push(ms); ACT.n++; no(new Error('aborted')) })
  })
}
const wrapHandler = (fn: any) => fn?.constructor?.name === 'AsyncGeneratorFunction' ? async function* (this: any, ...a: any[]) { ACT.n++; return yield* fn.apply(this, a) }
  : function (this: any, ...a: any[]) {
    ACT.n++
    let r: any
    try { r = fn.apply(this, a) } catch (e) { ACT.n++; throw e }
    return r && typeof r.then === 'function' ? r.then((v: any) => { ACT.n++; return v }, (e: any) => { ACT.n++; throw e }) : (ACT.n++, r)
  }
function tracked(on: any) { return (...args: any[]) => { const i = args.length - 1; if (typeof args[i] === 'function') args[i] = wrapHandler(args[i]); return on(...args) } }
const macro = () => new Promise<void>(r => setTimeout(r, 0))  // the sandbox has only setTimeout (no setImmediate, MessageChannel, queueMicrotask): a 0 ms yield, never a duration
// Returns when `rounds` macrotask yields in a row saw no call and no real sleep pending (cond, if given, is checked first each round: true returns at once).
async function idle(rounds: number, cond?: () => boolean): Promise<boolean> {
  const t0 = Date.now()
  let quietN = 0, last = ACT.n
  for (;;) {
    if (cond?.()) return true
    await macro()
    if (ACT.n !== last || ACT.timers > 0) { last = ACT.n; quietN = 0 } else if (++quietN >= rounds) return !!cond?.()
    if (Date.now() - t0 > 60_000) throw new Error('idle: the mod kept calling the host for 60 s')
  }
}
// Drains the mod's detached work (no wait for a particular thing: use it where the test asserts that something did NOT happen, or has no end row to name).
export const drain = (_h?: any) => idle(10).then(() => undefined)
export const tick = drain
export const quiet = drain
// The clock-driven variant of the old local `settle(h)`: moves the mock clock 1 ms, flushes the rejection queue, drains.
export const settleClock = async (h: any) => { await h.clock.advance(1); await flushRejections(); await drain() }
// Waits until cond() holds. It returns the moment it does; when the mod went quiet (no call, no sleep) and it still does not, it is a HARD error naming what never came.
export const until = async (what: string | (() => string), cond: () => boolean) => {
  if (!await idle(50, cond)) throw new Error(`settle: ${typeof what === 'function' ? what() : what} never came (the mod made no further call)`)
}
// Waits for n learns (a path that sends nothing, parks or skips waits for its own end state with `until`).
export const settle = (h: any, n = 1) => until(() => `${h.learns().length} of ${n} learns`, () => h.learns().length >= n)



export const MALFORMED = ['{"a":1,}', '{"a', '[{"x":"tru', '{"a":1 "b":2}', '[1 2]', '{"a" 1}', '{a:1}', '{"a":"b\\', '[', '{', '"', '{"a":', '[1,', '[1,]']


export const SECOND = 'and also make the second change to the trace builder please'



export const cmd = ($: any, name: string, args: string) =>
  $.prompt.submit({ text: `/${name} ${args}`.trim(), wait: false, origin: { kind: 'composer' }, command: { name, args } } as any)


// 8.4.5: a server switch file of the suite's binding (org_t, PRJ), and a body bound to it (lib/cohort.ts switchFileFor, io/state.ts readSwitch)
export const SW = (file: string) => `${ROOT}/${switchFileFor(file, 'org_t', PRJ)}`
export const bound = (o: object) => JSON.stringify({ ...o, org: 'org_t', project: PRJ })
export const FULL_PCT = SW('render-full-pct.json')

export const withPct = (pct: unknown) => { const o = JSON.parse(S8); o.render_full_pct = pct; return JSON.stringify(o) }


// the last queued vote (of a kind): its feedback, with the local fields its vote_queued row joins to it (task_session_id, reaction_id, path); undefined when none
export const queuedVote = (h: any, kind?: string): any => {
  const q = h.rows().filter((r: any) => r.event === 'vote_queued' && (!kind || r.kind === kind)).pop()
  const e = q && h.enqueued.find((x: any) => JSON.parse(x.argv[x.argv.length - 1]).id === q.trace_id)
  const fb = e ? JSON.parse(e.body).feedback : undefined
  return fb && { ...fb, task_session_id: q.task_session_id, reaction_id: q.reaction_id, path: q.path }
}
// the last queued feedback-only trace: every cast vote goes straight into the queue on its own (io/vote.ts queueVote); {} when none
export const voteTrace = (h: any) => h.enqueued.map((q: any) => JSON.parse(q.body)).filter((t: any) => t.feedback).pop() ?? {}
// a task, a reply to it, the next task: the vote's own trace (the next task's learn trace carries none)
export async function rejectFlow($: any, h: any, prevAnswer: string, reply: () => Promise<unknown>) {
  await mainTask($, h)
  await done($, prevAnswer)
  await reply()
  if (h.clock) { await h.clock.advance(1); await flushRejections() }  // the detached model judge (mock clock hosts; without it no timer fires)
  const v = voteTrace(h)  // taken now: the next task's own prompt is a reaction chance too
  await mainTask($, h)
  await done($, 'did something else')
  expect(h.trace(h.learns()[1]!).feedback).toBeUndefined()  // no learn trace carries a vote
  return v
}

export const st8a = () => { const st8 = JSON.parse(G.state_main_8), a = Object.keys(st8.retrieval_log_ids)[0]; return { a, log: st8.retrieval_log_ids[a] } }

// 8.4.5: the budget block holds ~10 patterns of the shared fixtures; tests that need many injected ids use n tiny ones
export const TINY = (n: number) => JSON.stringify({ retrieval_id: 'ret-tiny', count: n, similar_patterns: Array.from({ length: n }, (_, k) => ({
  id: `ctx-${1000000000 + k}-aaaa`, content: `p${k}`, section: 's', confidence: 0.5, match_factors: { bandit_rank: k + 1, semantic_score: 0.5, retrieval_log_id: 100 + k } })) })
