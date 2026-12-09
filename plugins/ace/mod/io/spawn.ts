// Engine and ace-cli runner through `$`: search with pin/backoff/budgets, the §32 local reuse cache, git context.
import { run, writePrivate } from './fs'
import { type Load, type SearchOrigin, type Sess, storeFullPct } from './state'
import { pyDumps, pyLoads, sanitize } from '../lib/pyjson'
import { authHeld, holdAuth, isAuthFailure, releaseAuth } from './auth'  // 8.4.1: the guard lives in its own leaf module
import { REUSE_TTL_MS, reuseEnabled, reuseKey } from '../lib/state'
import { parseDiffStat } from '../lib/trace'
import { serverReachable } from '../handlers/context'

export const SEARCH_MS = 25000, DOMAIN_MS = 17000 // §11 A2: blocking budget per search, retry included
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
export async function engineSearch($: any, s: Sess, script: string, query: string, sid: string | undefined, topK: number | undefined, budgetMs: number, origin: SearchOrigin = {}) {
  const payload: any = { query, org: s.org, project: s.project, session_id: sid, top_k: topK }
  for (const k of Object.keys(payload)) if (!payload[k]) delete payload[k]
  // 8.2.3: false and 0 are values here (headless -p); only unknown (undefined/null) stays out
  for (const [k, v] of Object.entries(origin)) if (v !== undefined && v !== null) payload[k] = v
  let r: any
  try { r = await $.process.run(['node', script], { stdin: JSON.stringify(payload), env: aceEnv(s), timeoutMs: budgetMs }) }
  catch (err) { return /ENOENT|not found/i.test(String(err)) ? { why: 'spawn failed: ' + String(err).slice(0, 200) } : { timeout: true } }
  if (r.exitCode === 0) {
    const out = String(r.stdout ?? '').trim()
    for (const text of [out, out.split('\n').pop() ?? '']) {  // a core log line before the JSON (8.1.0 audit): the last line
      try { const resp = sanitize(pyLoads(text)); if (resp && Array.isArray(resp.similar_patterns)) return { resp } } catch { /* next */ }
    }
    return { why: 'unexpected output (no similar_patterns list)' }
  }
  return { why: `exit ${r.exitCode}: ${String(r.stderr).trim().slice(0, 200)}` }
}
// ace_cli.run_search + §11 A1: while pin-backoff is young no pin at all; a locked/empty pinned search is re-run ONCE
// without the pin, only within what is left of the blocking budget. Every CLI spawn carries --session-id <task session>
// (cli >= 4.3.1: request field, no sessions.db; capped at 512): `sid` defaults to the pin, domain shift passes it unpinned;
// the engine stdin carries the same `sid` as session_id. 8.2.3: `origin` (interactive / human_prompt_count) reaches only
// the engine's request body; the ace-cli path has no flag for it (deliberate: absent = unknown, the server learns normally).
// 8.2.4: `L` given, a server answer (engine or CLI, never a cache hit) clears a server_error band (handlers/context.ts).
export async function search($: any, s: Sess, query: string, pin: string | undefined, topK: number | undefined, budgetMs: number, sid: string | undefined = pin, origin: SearchOrigin = {}, L?: Load) {
  const t0 = await $.clock.now()
  if (await authHeld($, s)) return AUTH_HELD_RESULT
  let engineWhy: string | undefined = 'no engine'
  const eng = await engineScript($, 'search.js')
  if (eng) {
    let e: any = await engineSearch($, s, eng, query, sid, topK, budgetMs, origin)  // engine never pins: session_id is the task stamp
    // ONE immediate retry on a 502/503/504, only within what is left of the blocking budget (a failed attempt answers fast)
    const left = budgetMs - (await $.clock.now() - t0)
    if ('why' in e && TRANSIENT_5XX.test(e.why) && left >= 2000) e = await engineSearch($, s, eng, query, sid, topK, left, origin)
    const ms = await $.clock.now() - t0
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
    const argv = [...head, 'search', '--stdin', '--json', ...(p ? ['--pin-session', p] : []), ...(sid ? ['--session-id', sid.slice(0, 512)] : []), ...(topK ? ['--top-k', String(topK)] : []), ...ids(s)]
    try { return { ...(await $.process.run(argv, { stdin: query, env: aceEnv(s), timeoutMs })), threw: '' } }
    catch (err) { return { exitCode: -1, stdout: '', stderr: String(err), threw: String(err) } }
  }
  // A pin stuck on the sqlite lock hangs until killed (live: > 25 s), so it only gets a share of the budget:
  // the unpinned re-run must still fit. A killed unpinned search has no time left, so no retry.
  let r: any = await spawn(usePin, usePin ? Math.floor(budgetMs * PIN_SHARE) : budgetMs)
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
  }
  let resp: any = null, error: string | undefined
  if (r.threw) error = /ENOENT|not found/i.test(r.threw) ? 'cli_not_found' : 'timeout'
  else if (r.exitCode !== 0) error = isAuthFailure(r.stderr) ? 'not_authenticated' : /timed? ?out/i.test(r.stderr) ? 'timeout' : 'nonzero_exit'
  else { try { resp = sanitize(pyLoads(r.stdout)) } catch { error = 'json_parse_failed' } }
  if (error === 'not_authenticated') await holdAuth($, s)
  if (resp && resp.error) { error = String(resp.error); resp = null }
  if (resp) { if (L) L.lastCount = resp.similar_patterns?.length; await releaseAuth($, s); await storeFullPct($, s, resp); if (L) await serverReachable($, L).catch(() => undefined) }
  // A kill alone may be a slow server. Only a re-run that then answers in less time than the pin was given points
  // at the pin. ponytail: server latency varies, so a false 30-min backoff is possible; a lock probe would need the sqlite path.
  if (killedPin && !r.threw && r.exitCode === 0) await $.fs.write(backoffPath, '')
  return { resp, error, ms: await $.clock.now() - t0, pinFailed, pinSkipped, pinMs, stderr: String(r.stderr).slice(0, 300), engine: 'cli', engineWhy }
}
// DESIGN §32: hybrid local reuse of ace_search_cache (domain-shift + SubagentStart only; the main prompt search never reads it).
// A hit = same project, exact normalized query, < 15 min, >= 1 pattern, not yet served to this agent. Server results refresh it.
export const realResp = (r: any) => !!r && !r.error && Array.isArray(r.similar_patterns) && r.similar_patterns.length > 0
export async function reuseGet($: any, L: Load, s: Sess, kind: string, query: string, agent: string): Promise<any | null> {
  try {
    if (!reuseEnabled(await $.env.get('ACE_LOCAL_REUSE'), kind)) return null
    const key = reuseKey(s.project, kind, query), path = `${s.root}/cache/search/${key}.json`
    if (L.reuseUsed.has(`${key}\0${agent}`)) return null
    const st = await $.fs.stat(path)
    if (await $.clock.now() - st.mtimeMs > REUSE_TTL_MS) return null
    const resp = sanitize(pyLoads(await $.fs.read(path) as string))
    if (!realResp(resp)) return null
    L.reuseUsed.add(`${key}\0${agent}`)
    return resp
  } catch { return null }
}
export async function reuseStore($: any, L: Load, s: Sess, kind: string, query: string, agent: string, resp: any) {
  try {
    if (!realResp(resp) || !reuseEnabled(await $.env.get('ACE_LOCAL_REUSE'), kind)) return
    const key = reuseKey(s.project, kind, query)
    await writePrivate($, `${s.root}/cache/search/${key}.json`, pyDumps(resp))
    for (const u of [...L.reuseUsed]) if (u.startsWith(key + '\0')) L.reuseUsed.delete(u)  // a refresh starts a new use-cycle
    L.reuseUsed.add(`${key}\0${agent}`)
  } catch { /* the cache is an optimisation */ }
}
export const hitResult = (resp: any) => ({ resp, error: undefined, ms: 0, pinFailed: false, pinSkipped: undefined, pinMs: undefined, stderr: '', engine: 'cache', engineWhy: 'cache_hit' })
// git minimisation (DSGVO): commit_hash (required by the server), timestamp, files_changed, insertions, deletions and commit_is_fix;
// no author, author_email, branch or commit message. Python twin: git_utils.get_git_context (same FIX_RE, ASCII \b).
export const FIX_RE = /\b(revert|fix|fixes|fixed|hotfix|bugfix)\b/i
export const commitIsFix = (subject: string): boolean => FIX_RE.test(subject ?? '')
export async function gitContext($: any, cwd: string) {
  const git = async (...a: string[]) => run($, ['git', ...a], { cwd })
  const inside = await git('rev-parse', '--is-inside-work-tree')
  if (!inside || inside.exitCode !== 0) return undefined
  const [hash, msg, ts, stat] = await Promise.all([git('rev-parse', 'HEAD'), git('log', '-1', '--format=%s'),
    git('log', '-1', '--format=%aI'), git('diff', '--stat', 'HEAD~1..HEAD')])
  const out = (r: any) => (r && r.exitCode === 0 ? String(r.stdout).trim() : undefined)
  const commit = out(hash)
  if (!commit) return undefined
  let names = await git('diff', '--name-only', `${commit}~1`, commit)
  if (!names || names.exitCode !== 0) names = await git('show', '--name-only', '--format=', commit)
  const ctx: any = { commit_hash: commit }
  const set = (k: string, v: string | undefined) => { if (v !== undefined) ctx[k] = v }
  ctx.commit_is_fix = commitIsFix((out(msg) ?? '').split('\n')[0]!)  // the subject itself is never sent
  set('timestamp', out(ts))
  Object.assign(ctx, parseDiffStat(out(stat) ?? ''))
  ctx.files_changed = (out(names) ?? '').split('\n').filter(Boolean)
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
