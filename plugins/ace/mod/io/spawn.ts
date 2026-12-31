// Engine and ace-cli runner through `$`: search with pin/backoff/budgets, the §32 local reuse cache, git context.
import { noteProcFailure } from './life'
import { rm, run, writePrivate } from './fs'
import { nowIso, relLog } from './log'
import { type Load, type SearchOrigin, type Sess, storeFullPct } from './state'
import { pyDumps, pyLoads, sanitize, sanitizeResp } from '../lib/pyjson'
import { reduceForCache, validCacheMeta } from '../lib/render'
import { authHeld, holdAuth, isAuthFailure, releaseAuth } from './auth'  // 8.4.1: the guard lives in its own leaf module
import { REUSE_TTL_MS, reuseEnabled, reuseKey } from '../lib/state'
import { parseDiffStat } from '../lib/trace'
import { redactSafe } from '../lib/redact'
import { cleanName, closedText } from '../lib/clean'
import { cpSlice } from '../lib/text'
import { serverReachable } from '../handlers/context'

export const SEARCH_MS = 25000, LATE_MS = 17000 // §11 A2: blocking budget per search, retry included (LATE_MS: a sub-agent's late search at its first tool call)
// size class of the last server answer in this load (the pattern count the server returned), for a timeout row; 'unknown' before one
export const sizeClass = (L?: Load) => L?.lastCount === undefined ? 'unknown' : L.lastCount < 10 ? 'small' : L.lastCount < 50 ? 'medium' : 'large'
export const TRANSIENT_5XX = /\b50[234]\b|bad gateway|service unavailable|gateway time-?out/i
export const PIN_SHARE = 0.6                      // of a search budget, for the pinned attempt
export const LAUNCHER_MS = 15_000                 // a loaded machine must not get a live learn's lock and trace removed
export function aceEnv(s: Sess): Record<string, string> {
  const env: Record<string, string> = { ACE_PROJECT_ID: s.project, ACE_CLIENT_ID: s.clientId }
  if (s.org) env.ACE_ORG_ID = s.org
  return env
}
// 8.1.0: --org/--project on every CLI spawn, after the subcommand: the CLI never picks its own binding (4.3.4 reads settings.json).
export const ids = (s: Sess): string[] => [...(s.org ? ['--org', s.org] : []), '--project', s.project]
const AUTH_HELD_RESULT = { resp: null, error: 'not_authenticated', ms: 0, pinFailed: false, pinSkipped: undefined, pinMs: undefined, stderr: '', engine: 'guard', engineWhy: 'auth_held' }
// 8.4.16: a child that dies by SIGSEGV / SIGABRT (exit 139 / 134) after the server answered used to end as "no results" (a better-sqlite3
// module built for another Node, e.g. after the default node went 20 -> 22; the CLI cannot be changed). Only these four are a native crash.
// The CLI would die the same way on a retry, so none follows. The installer's repair (/ace-install-cli, or the session-start check) is separate; nothing here knows its state.
export function crashCode(r: any): number {
  const c: Record<string, number> = { '134': 134, '139': 139, '-6': 134, '-11': 139, SIGABRT: 134, SIGSEGV: 139 }
  return !r ? 0 : c[String(r.exitCode)] ?? c[String(r.signal ?? '')] ?? 0
}
export function crashed(r: any): boolean { return crashCode(r) > 0 }
export const crashMessage = (code: number) => `ACE's local client crashed (exit ${code}). If it keeps happening, run /ace-install-cli: it repairs the native module.`
// The segfault can come AFTER the child wrote its complete answer (seen in the field: 36 rows on stdout, then exit 139). A COMPLETE answer =
// the same shape the success path requires (an object without an `error` key (of any value) that holds a similar_patterns array); a truncated or empty stdout is none.
function crashedAnswer(stdout: unknown): any | null {
  const out = String(stdout ?? '').trim()
  for (const text of [out, out.split('\n').pop() ?? '']) {
    try { const resp = sanitizeResp(pyLoads(text)); if (resp && !Object.hasOwn(resp, 'error') && Array.isArray(resp.similar_patterns)) return resp } catch { /* next */ }
  }
  return null
}
// the crash after a usable answer is only logged (the doctor counts these rows); the user gets the answer
async function noteCrashAfterAnswer($: any, s: Sess, code: number, engine: string) {
  await relLog($, s, { timestamp: await nowIso($), event: 'native_crash_after_answer', exit_code: code, engine, session_id: s.sessionId, project_id: s.project, source: 'mod' }).catch(() => undefined)
}
async function crashResult($: any, code: number, t0: number) {
  return { resp: null, error: 'native_crash', ms: await $.clock.now() - t0, pinFailed: false, pinSkipped: undefined, pinMs: undefined, stderr: crashMessage(code), engine: 'guard', engineWhy: 'native_crash' }
}
// §17/§23: the same order as ace_cli.cli_argv: the plugin-local pinned CLI, else the global `ace-cli` on PATH.
export async function cliHead($: any): Promise<string[]> {
  const js = `${$.plugin.root}/node_modules/@ace-sdk/cli/dist/cli.js`
  return await $.fs.exists(js).catch(() => false) ? ['node', js] : ['ace-cli']
}
// §14: the in-process engine (shared with ace_engine.py); its own gate exits 3 when the core is unusable. ACE_ENGINE=cli opts out.
export async function engineScript($: any, name: string): Promise<string | null> {
  if (String(await $.env.get('ACE_ENGINE') ?? '').toLowerCase() === 'cli') return null
  const p = `${$.plugin.root}/engine/${name}`
  return await $.fs.exists(p).catch(() => false) ? p : null
}
// One engine search: { resp } or { why } (fall back to ace-cli), or { timeout } (no fallback, as ace_cli._search_lib).
export async function engineSearch($: any, s: Sess, script: string, query: string, sid: string | undefined, budgetMs: number, origin: SearchOrigin = {}) {
  const payload: any = { query, org: s.org, project: s.project, session_id: sid }  // 8.4.12: no top_k, the server's adaptive default
  for (const k of Object.keys(payload)) if (!payload[k]) delete payload[k]
  // 8.2.3: false and 0 are values here (headless -p); only unknown (undefined/null) stays out
  for (const [k, v] of Object.entries(origin)) if (v !== undefined && v !== null) payload[k] = v
  let r: any
  try { r = await $.process.run(['node', script], { stdin: JSON.stringify(payload), env: aceEnv(s), timeoutMs: budgetMs }) }
  catch (err) { noteProcFailure($, err); return /ENOENT|not found/i.test(String(err)) ? { why: 'spawn failed: ' + cpSlice(redactSafe(String(err)), 200) } : { timeout: true } }
  if (r.exitCode === 0) {
    const out = String(r.stdout ?? '').trim()
    for (const text of [out, out.split('\n').pop() ?? '']) {  // a core log line before the JSON (8.1.0 audit): the last line
      try { const resp = sanitizeResp(pyLoads(text)); if (resp && Array.isArray(resp.similar_patterns)) return { resp } } catch { /* next */ }
    }
    return { why: 'unexpected output (no similar_patterns list)' }
  }
  if (crashed(r)) { const resp = crashedAnswer(r.stdout); return resp ? { resp, crashAfter: crashCode(r) } : { crash: crashCode(r) } }  // 8.4.16: a complete answer is used; else the CLI would die the same way: no fallback
  return { why: `exit ${r.exitCode}: ${cpSlice(redactSafe(String(r.stderr).trim()), 200)}` }  // redacted whole (through control characters), then cut
}
// ace_cli.run_search + §11 A1: while pin-backoff is young no pin at all; a locked/empty pinned search is re-run ONCE
// without the pin, only within what is left of the blocking budget. Every CLI spawn carries --session-id <task session>
// (cli >= 4.3.1: request field, no sessions.db; capped at 512): `sid` defaults to the pin;
// the engine stdin carries the same `sid` as session_id. 8.2.3: `origin` (interactive / human_prompt_count) reaches only
// the engine's request body; the ace-cli path has no flag for it (deliberate: absent = unknown, the server learns normally).
// 8.2.4: `L` given, a server answer (engine or CLI, never a cache hit) clears a server_error band (handlers/context.ts).
export async function search($: any, s: Sess, query: string, pin: string | undefined, budgetMs: number, sid: string | undefined = pin, origin: SearchOrigin = {}, L?: Load) {
  const t0 = await $.clock.now()
  if (await authHeld($, s)) return AUTH_HELD_RESULT
  let engineWhy: string | undefined = 'no engine'
  const eng = await engineScript($, 'search.js')
  if (eng) {
    let e: any = await engineSearch($, s, eng, query, sid, budgetMs, origin)  // engine never pins: session_id is the task stamp
    // ONE immediate retry on a 502/503/504, only within what is left of the blocking budget (a failed attempt answers fast)
    const left = budgetMs - (await $.clock.now() - t0)
    if ('why' in e && TRANSIENT_5XX.test(e.why) && left >= 2000) e = await engineSearch($, s, eng, query, sid, left, origin)
    if ('crash' in e) return await crashResult($, e.crash, t0)
    const ms = await $.clock.now() - t0
    if ('resp' in e && e.crashAfter) await noteCrashAfterAnswer($, s, e.crashAfter, 'lib')
    if ('resp' in e) { if (L) L.lastCount = e.resp.similar_patterns?.length; await releaseAuth($, s); await storeFullPct($, s, e.resp, true); if (L) await serverReachable($, L).catch(() => undefined) }
    if ('resp' in e) return { resp: e.resp, error: undefined, ms, pinFailed: false, pinSkipped: undefined, pinMs: undefined, stderr: '', engine: 'lib', engineWhy: 'ok' }
    if ('timeout' in e) return { resp: null, error: 'timeout', ms, pinFailed: false, pinSkipped: undefined, pinMs: undefined, stderr: '', engine: 'lib', engineWhy: 'timeout' }
    engineWhy = 'lib failed: ' + e.why
    budgetMs -= ms
    if (budgetMs < 2000) return { resp: null, error: 'timeout', ms, pinFailed: false, pinSkipped: undefined, pinMs: undefined, stderr: e.why.slice(0, 300), engine: 'lib', engineWhy }
  }
  const t1 = await $.clock.now()
  const head = await cliHead($)
  const backoffPath = `${s.root}/pin-backoff`
  let usePin = pin, pinSkipped: string | undefined, pinFailed = false
  if (usePin) {
    const min = Number(await $.env.get('ACE_PIN_BACKOFF_MIN'))
    const age = await $.fs.stat(backoffPath).then((st: any) => t1 - st.mtimeMs, () => Infinity)
    if (age < (Number.isFinite(min) && min > 0 ? min : 5) * 60_000) { usePin = undefined; pinSkipped = 'backoff' }  // 5 min since SDK 4.3.0 (sessions.db index); server team agreed
  }
  const spawn = async (p: string | undefined, timeoutMs: number) => {
    const argv = [...head, 'search', '--stdin', '--json', ...(p ? ['--pin-session', p] : []), ...(sid ? ['--session-id', sid.slice(0, 512)] : []), ...ids(s)]
    try { return { ...(await $.process.run(argv, { stdin: query, env: aceEnv(s), timeoutMs })), threw: '' } }
    catch (err) { noteProcFailure($, err); return { exitCode: -1, stdout: '', stderr: String(err), threw: String(err) } }
  }
  // A pin stuck on the sqlite lock hangs until killed (live: > 25 s), so it only gets a share of the budget:
  // the unpinned re-run must still fit. A killed unpinned search has no time left, so no retry.
  let r: any = await spawn(usePin, usePin ? Math.floor(budgetMs * PIN_SHARE) : budgetMs)
  let crashAfter = 0
  const settle = (x: any) => { const c = crashCode(x); if (!c) return x; if (!crashedAnswer(x.stdout)) return null; crashAfter = c; return { ...x, exitCode: 0 } }  // crashed AFTER a complete answer: a normal result
  const first = settle(r)
  if (!first) return await crashResult($, crashCode(r), t0)  // 8.4.16: no answer, no unpinned re-run: it would die the same way
  r = first
  const cliMissing = /ENOENT|not found/i.test(r.threw)
  const killed = !!r.threw && !cliMissing
  const locked = /database is locked/i.test(r.stderr)
  const killedPin = !!usePin && killed
  const pinMs = usePin ? await $.clock.now() - t1 : undefined   // data for PIN_SHARE (live: 11.9 s, p7: 27-37 s under load)
  if (usePin && locked) await $.fs.write(backoffPath, '')   // only the sticky lock suspends pins globally (p2/p6)
  if (usePin && !cliMissing && (locked || killed || (!r.stdout.trim() && !isAuthFailure(r.stderr)))) {
    pinFailed = true
    const left = budgetMs - (await $.clock.now() - t1)
    if (left >= 2000) r = await spawn(undefined, left) // A2: never overrun the hook budget with a floored retry
    const again = settle(r)
    if (!again) return await crashResult($, crashCode(r), t0)  // 8.4.16: the unpinned re-run crashed too, without an answer
    r = again
  }
  let resp: any = null, error: string | undefined
  if (r.threw) error = /ENOENT|not found/i.test(r.threw) ? 'cli_not_found' : 'timeout'
  else if (r.exitCode !== 0) error = isAuthFailure(r.stderr) ? 'not_authenticated' : /timed? ?out/i.test(r.stderr) ? 'timeout' : 'nonzero_exit'
  else { try { resp = sanitizeResp(pyLoads(r.stdout)) } catch { error = 'json_parse_failed' } }
  if (error === 'not_authenticated') await holdAuth($, s)
  if (resp && resp.error) { error = String(resp.error); resp = null }
  if (resp) { if (L) L.lastCount = resp.similar_patterns?.length; await releaseAuth($, s); await storeFullPct($, s, resp); if (L) await serverReachable($, L).catch(() => undefined) }
  if (crashAfter) await noteCrashAfterAnswer($, s, crashAfter, 'cli')
  // A kill alone may be a slow server. Only a re-run that then answers in less time than the pin was given points
  // at the pin. ponytail: server latency varies, so a false 30-min backoff is possible; a lock probe would need the sqlite path.
  if (killedPin && !r.threw && r.exitCode === 0) await $.fs.write(backoffPath, '')
  return { resp, error, ms: await $.clock.now() - t0, pinFailed, pinSkipped, pinMs, stderr: cpSlice(redactSafe(String(r.stderr)), 300), stderrClosed: closedText(String(r.stderr ?? '')), engine: 'cli', engineWhy }  // the row's stderr_sample: redacted whole, then cut
}
// DESIGN §32: hybrid local reuse of ace_search_cache (SubagentStart only; the main prompt search never reads it).
// A hit = same project, exact normalized query, < 15 min, >= 1 pattern, not yet served to this agent. Server results refresh it.
export const realResp = (r: any) => !!r && !r.error && Array.isArray(r.similar_patterns) && r.similar_patterns.length > 0
async function cacheLog($: any, s: Sess, event: string, x: Record<string, unknown>) {
  await relLog($, s, { timestamp: await nowIso($), event, ...x, session_id: s.sessionId, project_id: s.project, source: 'mod' }).catch(() => undefined)
}
// 8.4.12: the cache dir holds only entries younger than the TTL: pruned at session start and on every write. Deleted: *.json older than
// REUSE_TTL_MS, orphan .used-* files and interrupted-write .w<pid>.tmp leftovers (the Python chain's use marks). No total size cap; other files are left alone.
export async function pruneSearchCache($: any, s: Sess) {
  try {
    const dir = `${s.root}/cache/search`, now = await $.clock.now(), dead: string[] = []
    for (const f of await $.fs.list(dir)) {
      if (f.isLink) continue
      if (f.name.startsWith('.used-') || /^\.w\d+\.tmp$/.test(f.name)) dead.push(`${dir}/${f.name}`)  // a leftover of an interrupted PRIVATE_WRITE_SH write too
      else if (f.name.endsWith('.json')) {
        const m = typeof f.mtimeMs === 'number' ? f.mtimeMs : (await $.fs.stat(`${dir}/${f.name}`)).mtimeMs
        if (now - m > REUSE_TTL_MS) dead.push(`${dir}/${f.name}`)
      }
    }
    if (dead.length) await run($, ['rm', '-rf', ...dead])  // ONE rm call, not one per file on the store path
  } catch { /* the cache is an optimisation */ }
}
// miss reasons (relevance log `search_cache_miss`): absent | expired | used_by_this_agent | empty; a hit logs `search_cache_hit` with cache_age_s
export async function reuseGet($: any, L: Load, s: Sess, kind: string, query: string, agent: string): Promise<any | null> {
  try {
    if (!reuseEnabled(await $.env.get('ACE_LOCAL_REUSE'), kind)) return null
    const key = reuseKey(s.org, s.project, kind, query), path = `${s.root}/cache/search/${key}.json`
    const miss = async (reason: string) => { await cacheLog($, s, 'search_cache_miss', { kind, reason }); return null }
    if (L.reuseUsed.has(`${key}\0${agent}`)) return await miss('used_by_this_agent')
    let st: any
    try { st = await $.fs.stat(path) } catch { return await miss('absent') }
    const ageMs = await $.clock.now() - st.mtimeMs
    if (ageMs > REUSE_TTL_MS) return await miss('expired')
    let resp: any = null
    try { resp = sanitizeResp(pyLoads(await $.fs.read(path) as string)) } catch { /* unreadable: empty */ }
    if (!realResp(resp)) return await miss('empty')
    if (resp._cache !== undefined && !validCacheMeta(resp)) return await miss('schema')  // another layout, truncated or garbage meta: a miss, the search goes to the server
    L.reuseUsed.add(`${key}\0${agent}`)
    await cacheLog($, s, 'search_cache_hit', { kind, cache_age_s: Math.max(0, Math.round(ageMs / 1000)) })
    return resp
  } catch { return null }
}
export async function reuseStore($: any, L: Load, s: Sess, kind: string, query: string, agent: string, resp: any) {
  try {
    if (!realResp(resp) || !reuseEnabled(await $.env.get('ACE_LOCAL_REUSE'), kind)) return
    const key = reuseKey(s.org, s.project, kind, query)
    // the reduced response (lib/render.ts reduceForCache): the rows the gate and the ceiling can reach plus what the rest contributes, not the whole answer
    const text = pyDumps(reduceForCache(resp))
    try { await writePrivate($, `${s.root}/cache/search/${key}.json`, text) } catch (err) {
      await cacheLog($, s, 'search_cache_store_failed', { kind, reason: String((err as any)?.message ?? err).replace(/:.*$/, '').slice(0, 80), bytes: text.length })  // counted, never silent
      return
    }
    for (const u of [...L.reuseUsed]) if (u.startsWith(key + '\0')) L.reuseUsed.delete(u)  // a refresh starts a new use-cycle
    L.reuseUsed.add(`${key}\0${agent}`)
    await cacheLog($, s, 'search_cache_store', { kind })
    await pruneSearchCache($, s)
  } catch { /* the cache is an optimisation */ }
}
export const hitResult = (resp: any) => ({ resp, error: undefined, ms: 0, pinFailed: false, pinSkipped: undefined, pinMs: undefined, stderr: '', engine: 'cache', engineWhy: 'cache_hit' })
// git minimisation (DSGVO): commit_hash (required by the server), timestamp, files_changed, insertions, deletions and commit_is_fix;
// no author, author_email, branch or commit message. Python twin: git_utils.get_git_context (same FIX_RE, ASCII \b).
export const FIX_RE = /\b(revert|fix|fixes|fixed|hotfix|bugfix)\b/i
export const commitIsFix = (subject: string): boolean => FIX_RE.test(subject ?? '')
export { cleanName } from '../lib/clean'  // C744: the one cleaned path (lib/clean.ts), also the trace's file names
export async function gitContext($: any, cwd: string) {
  const git = async (...a: string[]) => run($, ['git', ...a], { cwd })
  const inside = await git('rev-parse', '--is-inside-work-tree')
  if (!inside || inside.exitCode !== 0) return undefined
  const [hash, msg, ts, stat] = await Promise.all([git('rev-parse', 'HEAD'), git('log', '-1', '--format=%s'),
    git('log', '-1', '--format=%aI'), git('diff', '--stat', 'HEAD~1..HEAD')])
  const out = (r: any) => (r && r.exitCode === 0 ? String(r.stdout).trim() : undefined)
  const commit = out(hash)
  if (!commit) return undefined
  // -z: the names as they are (no core.quotePath octal escapes the shared rule could not read), NUL-separated
  let names = await git('diff', '--name-only', '-z', `${commit}~1`, commit)
  if (!names || names.exitCode !== 0) names = await git('show', '--name-only', '-z', '--format=', commit)
  const ctx: any = { commit_hash: commit }
  const set = (k: string, v: string | undefined) => { if (v !== undefined) ctx[k] = v }
  ctx.commit_is_fix = commitIsFix((out(msg) ?? '').split('\n')[0]!)  // the subject itself is never sent
  set('timestamp', out(ts))
  Object.assign(ctx, parseDiffStat(out(stat) ?? ''))
  ctx.files_changed = (names && names.exitCode === 0 ? String(names.stdout ?? '') : '').split('\0').map(n => n.replace(/^\n+/, '')).filter(Boolean).map(cleanName)  // C744: through the shared cleaning
  return ctx
}
// The trace's git at Stop: gitContext + session_commits from the task's start_head (state, '' = no HEAD at task start; absent = no list).
// undefined without a HEAD; never throws (git context is optional). buildTrace drops a git without a commit_hash anyway.
export async function traceGit($: any, cwd: string, startHead: unknown): Promise<any> {
  try {
    const git = await gitContext($, cwd)
    const commits = git && typeof startHead === 'string' ? await sessionCommits($, cwd, startHead || null, git.commit_hash) : undefined
    if (commits) git.session_commits = commits
    return git
  } catch { return undefined }
}
// 8.4.6 git.session_commits: HEAD at task start (task state start_head, handlers/prompt.ts) .. HEAD at Stop. Python twin:
// git_utils.head_sha / session_commits (real-repo parity: tests/test_session_commits.py).
// HEAD's sha, or null (no repo, unborn HEAD, git failed)
export async function headSha($: any, cwd: string): Promise<string | null> {
  const r = await run($, ['git', 'rev-parse', 'HEAD'], { cwd })
  const v = r && r.exitCode === 0 ? String(r.stdout).trim() : ''
  return v || null
}
// The commits HEAD gained in the task, oldest first: start..end when start is an ancestor of end; start null (no repo / unborn
// HEAD at start) = [end]; undefined (send no list) without an end or when start is no ancestor (rebase, reset: never a guess).
export async function sessionCommits($: any, cwd: string, start: string | null, end: string | null | undefined): Promise<string[] | undefined> {
  if (!end) return undefined
  if (!start) return [end]
  const git = (...a: string[]) => run($, ['git', ...a], { cwd })
  const base = await git('merge-base', start, end)
  if (!base || base.exitCode !== 0 || String(base.stdout).trim() !== start) return undefined
  const r = await git('rev-list', '--reverse', `${start}..${end}`)
  return r && r.exitCode === 0 ? String(r.stdout).split('\n').map(x => x.trim()).filter(Boolean) : undefined
}
