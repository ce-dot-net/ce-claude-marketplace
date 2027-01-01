// Session state through `$`: Sess resolution, per-load state (Load), the
// patterns-used / mod-tools / pending / deferral files (queued read-merge-write), cohort env and server switches.
import type { EventName, Hook } from 'claude-code'
import { type Health, enter, newHealth } from './health'
import { appendPrivate, readJson, readText, rm, writePrivate } from './fs'
import { type Cohort, appliedControlPct, renderCohort, sha256Hex, switchFileFor, switchRefreshS, CLIENT_POLICY_FILE, FEEDBACK_DOWNVOTE_FILE, FEEDBACK_UPVOTE_FILE, FOLLOWUP_FILE, UNRESOLVED_FILE, VOTE_SCOPE_FILE, USER_MESSAGES_FILE, serverUserMessages, TASK_ANSWER_END_FILE, serverTaskAnswerEnd, ACTION_TRIGGER_ASYNC_FILE, serverActionTriggerAsync, SHOW_RECEIPT_FILE, serverShowReceipt, REFUSED_BY_FILE, serverRefusedBy, HIDDEN_FAILURE_FILE, serverHiddenFailure, WEAK_REJECTION_FILE, serverWeakRejection, storedWeakRejection, PARTIAL_TRACES_FILE, serverPartialTraces, serverVoteScope, type FollowupMode, serverFollowup, storedFollowup, serverUnresolved, storedUnresolved, FULL_STEPS_FILE, RENDER_CONTROL_PCT_FILE, serverControlPct, storedControlPct, serverFullSteps, storedFullSteps, serverDownvote, serverUpvote, storedDownvote, storedUpvote, validClientPolicy } from '../lib/cohort'
import { nowIso, relLog } from './log'
import { REJECTION_PREV_MAX_AGE_S, type ToolRec } from '../lib/evidence'
import type { CallSeen } from '../lib/refused'
import { num, pyDumps } from '../lib/pyjson'
import { redactSafe } from '../lib/redact'
import { cpSlice } from '../lib/text'
import { type Followup, followupField, fullStepsOn, hardCapBytes, trimPayloads, utf8Len } from '../lib/trace'
import { type StateUpdate, dataRootFromPluginRoot, mergeState, safeComponent as safe, shedScores, STATE_MAX_BYTES } from '../lib/state'
import { type Ctx, type Env, type State, exportEnv, globalConfigPath, machineMapPath, readEnv, resolveContext } from '../context/index'
import { cliRun } from './cli'

export const UNBOUND_RECHECK_MS = 15_000
export type Sess = { sessionId: string; cwd: string; project: string; org?: string; root: string; pdir: string; sdir: string;
  logs: string; logRoot: string; minChars: number; extraPrefixes: string[]; clientId: string; pluginVersion?: string }
export const uuid = (): string => {
  const c: any = (globalThis as any).crypto
  if (c?.randomUUID) return c.randomUUID()
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, ch => {
    const r = Math.random() * 16 | 0; return (ch === 'x' ? r : (r & 3) | 8).toString(16)
  })
}
export async function dataRoot($: any) {
  return dataRootFromPluginRoot(await $.env.get('HOME') ?? '', $.plugin.root, $.plugin.name, await $.env.get('CLAUDE_CONFIG_DIR'))
}
// 8.1.0: the binding comes from the one core (context/), resolved once per load from the env as the session started
// (before the mod exported its own ids). Unbound, refused or invalid: no Sess, every hook steps aside.
export async function resolveContextOnce($: any, L: Load, cwd: string): Promise<Ctx> {
  if (L.ctx && L.ctxCwd === cwd) return L.ctx
  L.env0 ??= await readEnv($)
  L.ctx = await resolveContext($, cwd, L.env0, { dataRoot: await dataRoot($), cli: (argv, o) => cliRun($, null, argv, o) })
  L.ctxCwd = cwd
  L.ctxPrint = L.ctx.bound ? undefined : await bindingPrint($, L, L.ctx, cwd)
  L.ctxCheckAt = await $.clock.now()
  return L.ctx
}
// 8.2.7: size + mtime of the files an unbound resolution depends on (the walked binding files, the repo/main roots'
// .ace/config.json and .claude/settings.json, the global config, the machine remote map): a few stats, no read.
async function bindingPrint($: any, L: Load, c: any, cwd: string): Promise<string> {
  const ps = new Set<string>([...(c.tried ?? []).map((t: any) => t?.path), c.path, globalConfigPath(L.env0 ?? {}), machineMapPath(await dataRoot($))])
  for (const r of [cwd, c.root, c.gitRoot, c.mainRoot]) if (r) { ps.add(`${r}/.ace/config.json`); ps.add(`${r}/.claude/settings.json`) }
  const out: string[] = []
  for (const p of [...ps].filter(x => typeof x === 'string' && x).slice(0, 40))  // ponytail: a 40-path cap; a deeper walk misses its top files
    out.push(await $.fs.stat(p).then((s: any) => `${p}:${s?.size}:${s?.mtimeMs}`, () => `${p}:-`))
  return out.join('\n')
}
// 8.2.7: has an unbound resolution become stale? Only unbound, at most every UNBOUND_RECHECK_MS (force: a command asks now),
// and only when the binding files changed. A bound context is never checked again in this load.
export async function unboundStale($: any, L: Load, force = false): Promise<boolean> {
  const c = L.ctx
  if (!c || c.bound || !L.ctxCwd) return false
  const now = await $.clock.now()
  if (!force && now - (L.ctxCheckAt ?? 0) < UNBOUND_RECHECK_MS) return false
  L.ctxCheckAt = now
  return await bindingPrint($, L, c, L.ctxCwd) !== L.ctxPrint
}
export async function resolveSession($: any, cwd: string, L?: Load): Promise<Sess | null> {
  const c: any = L ? await resolveContextOnce($, L, cwd) : await resolveContext($, cwd, await readEnv($), { dataRoot: await dataRoot($) })
  if (!c.bound) return null
  const project: string = c.projectId, org: string = c.orgId
  const root = await dataRoot($)
  const sessionId = await $.session.id()
  const pdir = `${root}/projects/${safe(project)}`
  const minRaw = Number(await $.env.get('ACE_MIN_PROMPT_CHARS'))
  const extra = String(await $.env.get('ACE_MACHINE_PROMPT_PREFIXES') ?? '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean)
  const manifest = await readJson($, `${$.plugin.root}/.claude-plugin/plugin.json`)
  return { sessionId, cwd, project, org, root, pdir, sdir: `${pdir}/sessions/${safe(sessionId)}`, logs: `${c.root}/.claude/data/logs`, logRoot: c.root,
    minChars: Number.isFinite(minRaw) && minRaw > 0 ? minRaw : 12, extraPrefixes: extra,
    clientId: `claude-code-plugin/${manifest?.version ?? '0.0.0'}`,
    pluginVersion: typeof manifest?.version === 'string' && /^[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}$/.test(manifest.version) ? manifest.version : undefined }  // 8.4.24: on every relevance row (relLog)
}
// Per-load state, created in register (a reload starts over). What a learn needs is on disk: the F-080 state, the tool
// records, a mid-turn prompt. Lost on a reload: the title, in-flight claims, pending late searches.
export type Inflight = { raw: any[]; gone: Set<any> }  // one main learn's taken typed texts (io/usermsg.ts settleTyped)
export type Load = {
  absorbSeen?: { t: string, into: string }[]   // C744: queued_command texts the host took into the running task (into) before their pending slot was written (memory only, at most 5; cleared when a new main task starts and at session end)
  lastCount?: number                            // patterns the newest server answer returned (size_class of a timeout row)
  health: Health                                // io/health.ts: mod_health counters of this load
  sess: Sess | null
  env0: Env | undefined                         // the env as the session started (the core's input; never our own export)
  ctx: Ctx | undefined                          // the core's binding for ctxCwd
  ctxCwd: string | undefined
  ctxPrint?: string                             // 8.2.7: bindingPrint of an unbound ctx (undefined when bound)
  ctxCheckAt?: number                           // 8.2.7: last resolve / staleness check (clock ms)
  refreshing?: Promise<boolean>                 // 8.2.7: the refreshUnbound that is running
  ctxState: State | null | undefined            // verify's state; undefined = not checked yet
  ctxLogged: boolean                            // the one `context` row of this load
  verifying: Promise<unknown> | undefined
  reprobeGen: number                            // 8.2.4: the server_error re-probe chain of this number is the live one (bumped = stopped)
  pendingMain: string | null | undefined        // set by prompt.submit, bound to the next main turn.start
  pendingTitle: string | undefined              // classic.UserPromptSubmit answers it
  learnedTurns: Set<string>                     // turn.complete keys already learned: one learn per turn
  turnAnchor: Map<string, string | null>        // main turnId -> tsid (null = machine turn)
  lastBoundTask?: string                        // 8.4.39: the last task a main turn.start bound in this session (memory only), for the no_state turn_end row
  tools: Map<string, ToolRec[]>                 // write-through cache of mod-tools-<key>.json; key: 'main' or agentId
  calls?: Map<string, CallSeen>                 // lib/refused.ts: tool.check / tool.judge verdict flags and `ran` by tool_use_id, until the call's tool.call ends
  postSeen?: boolean                            // lib/refused.ts: this load heard classic.PostToolUse / PostToolUseFailure
  callsEnded?: Set<string>                      // lib/refused.ts: ids whose tool.call ended (bounded): a late post event is dropped
  toolBudgetFull?: Set<string>                  // round 9 N5: keys whose records cannot be cut further this task
  fullStepsEnv?: boolean                        // round 8 I4: ACE_TRACE_FULL_STEPS, read once per load
  toolBytes?: Map<string, number>               // round 5 F8: running JSON size of tools.get(key)
  spawnPrompts: Map<string, string>             // workflow agentId -> the prompt agent.spawn saw
  placeholders: Set<string>                     // spawn prompts proven to be a workflow's placeholder: no search for them
  late: Map<string, { text: string; form: string }>  // agentId -> the search text (redacted) and its form word: a run whose prompt no hook can rewrite gets its patterns at its first tool call
  agentTypes: Map<string, string>               // agents this load saw spawn (a turn.start of one without state is a wake)
  earlyStart: Map<string, string>               // agentId -> turn.start text, heard before its agent.spawn settled
  reuseUsed: Set<string>                         // §32: `${entry}\0${agent}` already served to that agent
  mainSeen: number                              // item 4: main tool.call events of the current task (diagnostic: tools_mismatch)
  deadSeen?: number                             // 8.4.1: newest trace-queue/dead entry mtime io/auth.ts noteDeadAuth already read
  compacted: boolean                             // item A: a main compaction ran; prompt.compose re-adds the patterns
  ctxTokens?: { sid: string; t: number }        // 8.4.5: the context size ($.session.usage) at the last main prompt, per session id
  stopBg: { id: string | null; type: string; status: string }[] | null  // classic.Stop: the background_tasks entries (id null = none), read at the turn end
  seenKey?: string                              // what the seen file holds for the session now (session id + sorted ids): an unchanged set is not written again
  midTurnTask?: string                          // a task whose prompt was typed into a running turn bound to no task: turn.start reads its `before` again
  seenSid?: string                              // the session id whose list seenRunning holds
  seenRunning?: string[]                        // ids of the running subagent/workflow entries at the last main turn end (also in the session folder); undefined = unknown
  deferred: string | undefined                  // tsid of the main task whose learn waits for its delegated work
  handback: Map<string, string>                 // agentId -> last SubagentHandback message (§16 P1)
  queues: Map<string, Promise<unknown>>         // per state file: parallel hooks read-merge-write in turn
  humanPrompt: boolean                           // 8.3.0: the last main prompt was a human one (a Stop without task state then still moves the rejection record on)
  turnOpener?: string                            // the last main turn-start prompt's opener word ('person', a task_origin / origin kind word): its turn end counts the answer (io/reaction.ts)
  nonVoter?: boolean                             // the last main turn-start prompt may not vote (lib/text.ts voterOrigin): its turn end moves no vote target (task-less, follow-up)
  interactive: boolean | undefined              // item 1a: session.start isInteractive (false: -p / SDK, no Haiku wait); undefined = unknown
  pendingLearns: Set<{ ctl: AbortController; flush: () => Promise<boolean> }>  // item 1b: self-evals session.end must not lose
  turnSeen?: number                              // 8.4.18: main tool.call events of the current main turn (the skip row's `tools`; the record itself is the whole task's)
  acctHome?: string                              // 8.4.21: the OS account home (io/usermsg.ts), resolved once per load
  mainTurn?: string                              // 8.4.21: the main turn in flight (turn.start .. turn.complete): the turn a mid-turn text can be delivered into (io/usermsg.ts)
  umWait?: boolean                               // 8.4.21: this load holds a typed text still waiting for its delivery (tool.call looks at the buffer only then)
  qcHost?: boolean                               // the host raises prompt.attachment queued_command (seen in this session or on this host version): io/usermsg.ts hostDelivers
  umInflight?: Set<Inflight>                   // per main learn: the typed texts it took and has not dispatched yet; gone: those a later turn ran as its own text (io/usermsg.ts)
  receiptAt?: number                             // 8.4.25: when the last receipt drain started (throttle)
  receiptIdle?: boolean                          // 8.4.25: the last drain left nothing pending and nothing was enqueued since
  receiptDrain?: Promise<void>                   // 8.4.25: the show receipt drain in flight (single flight; session.end awaits it)
  receiptFlush?: Promise<void>                   // the last settle of a hook call's receipt notes (handlers/show_receipt.ts settleCall; session.end awaits it)
  receiptPending?: Map<object, Sess>             // notes settled as shown and not yet written (session.end counts them as not_written)
  pendingWhy?: string                            // wake continuation: why the next main turn.start is bound to nothing (no_record / not_a_wake), for its turn_end row
  turnWhy?: Map<string, string>                  // main turnId -> that reason (turn.start .. turn.complete)
  turnAnchorFrom?: Map<string, string>           // main turnId -> where turn.start took its anchor (prompt / pending / state), for the no_task_state row
  folderTurn?: string                            // the main turn in flight when this load last (re)created the session folder (noteFolder)
  reapedMain?: Set<string>                       // main task ids this load reaped (learned, skipped, abstained), for the no_task_state row; memory only
  agentTurnSeen?: Map<string, number>            // agentId -> tool.call events of its current turn (the turn_end row's tools)
  folderCreated?: string                         // the session folder this load created (noteFolder): a headless end removes only a folder it made
  launchUnreadable?: Set<string>                  // the `why` words of launch_record_unreadable rows already written in this load (one row per why; io/continuation.ts)
  localSalt?: Promise<import('./fs').Salt>       // io/fs.ts localValue: the data root's salt, looked up once per load (the in-flight promise, shared)
  ended?: Map<string, number>                    // 8.4.18: task id -> rank of the end row already written in this load (io/log.ts endRow)
}
export async function ensure($: any, L: Load): Promise<Sess | null> {
  if (L.sess && L.sess.sessionId === await $.session.id()) { await noteFolder($, L, L.sess); return L.sess }
  L.sess = await resolveSession($, await $.session.root(), L)  // the session cwd can move to a subdir; the project cannot
  if (L.sess) { await noteFolder($, L, L.sess); await enter($, L, L.sess) }  // /clear, /resume, a reload without session.start: a new identity is registered here
  return L.sess
}
// The session folder's birth leaves a row: when it does not exist, this load creates it (one empty mod-created file) and writes session_folder_created;
// first = false when a marker OUTSIDE the folder (<pdir>/seen-<session id>, empty, aged out by the start-up sweep's 7-day rule) shows this session id
// had a folder before: a live conversation whose folder was removed. Never throws.
export async function noteFolder($: any, L: Load, s: Sess): Promise<void> {
  try {
    if (await $.fs.exists(s.sdir).catch(() => true)) return
    const seen = `${s.pdir}/seen-${safe(s.sessionId)}`, first = !(await $.fs.exists(seen).catch(() => false))
    if (first) await writePrivate($, seen, '').catch(() => {})
    await writePrivate($, `${s.sdir}/mod-created`, '').catch(() => {})
    L.folderCreated = s.sdir
    L.folderTurn = L.mainTurn
    await relLog($, s, { timestamp: await nowIso($), event: 'session_folder_created', session_id: s.sessionId, first, source: 'mod' }).catch(() => {})
  } catch { /* evidence only */ }
}
// 8.2.2: the conversation's origin fields, on disk under the CC session dir (never the task pin): a reload or resume
// keeps them, a /clear (new session id) starts over. Removed with the session dir at session.end.
export const originFile = (s: Sess) => `${s.sdir}/prompt-origin.json`
export async function notePrompt($: any, s: Sess, kind: string | undefined) {
  try {
    const o = await readJson($, originFile(s))
    const origin = typeof o?.origin === 'string' ? o.origin : kind || 'unclassified'  // the first ever seen, never overwritten
    const human = (num(o?.humanPrompts) ?? 0) + (kind === 'composer' || kind === 'bridge' ? 1 : 0)
    await writePrivate($, originFile(s), JSON.stringify({ origin, humanPrompts: human }))
  } catch { /* never break the prompt */ }
}
export async function readOrigin($: any, s: Sess): Promise<{ promptOrigin?: string; humanPromptCount?: number }> {
  const o = await readJson($, originFile(s))
  return typeof o?.origin === 'string' ? { promptOrigin: o.origin, humanPromptCount: num(o.humanPrompts) ?? 0 } : {}
}
// 8.2.3: the same two signals for the POST /patterns/search body (server: headless = interactive===false AND count 0/null).
// Each only when known, never defaulted: a failed origin read leaves the count out, it never turns into 0.
export type SearchOrigin = { interactive?: boolean; human_prompt_count?: number; origin?: 'action' | 'test'; top_k?: number; arm?: 'control' | 'treatment' }
export async function searchOrigin($: any, L: Load, s: Sess): Promise<SearchOrigin> {
  const o: SearchOrigin = {}
  if (typeof L.interactive === 'boolean') o.interactive = L.interactive
  const n = (await readOrigin($, s).catch(() => ({} as { humanPromptCount?: number }))).humanPromptCount
  if (n !== undefined) o.human_prompt_count = n
  return o
}
export const stateFile = (s: Sess, key: string) => `${s.sdir}/patterns-used-${safe(key)}.json`
export async function disabled($: any, s: Sess) {
  return await $.fs.exists(`${s.sdir}/disabled.flag`) || await $.fs.exists(`${s.pdir}/disabled.flag`)
}
export function readState($: any, s: Sess, key: string) { return readJson($, stateFile(s, key)) }
export function enqueue<T>(L: Load, path: string, fn: () => Promise<T>): Promise<T> {
  const job = (L.queues.get(path) ?? Promise.resolve()).then(fn)
  L.queues.set(path, job.catch(() => undefined))
  return job
}
export function updateState($: any, L: Load, s: Sess, key: string, u: StateUpdate, reset = false) {
  const path = stateFile(s, key)
  return enqueue(L, path, async () => {
    const prior = reset ? undefined : await readJson($, path)
    // a merge anchored to a task (the replay of a re-inject copy) is skipped when the state has moved to another task since it was read
    if (u.expectTask !== undefined && (prior?.task_session_id ?? null) !== u.expectTask) return prior
    const state = mergeState(prior, { searchOrg: s.org, searchProject: s.project, ...u })
    // never write a state the host would refuse to read (see lib/state.ts STATE_MAX_BYTES): incoming-first shedding, then the update is dropped whole
    const base = { searchOrg: s.org, searchProject: s.project }
    let st = state, text = pyDumps(st), before = utf8Len(text), size = before
    const shed: string[] = []
    if (size > STATE_MAX_BYTES && u.renderedContents && Object.keys(u.renderedContents).length) {
      st = mergeState(prior, { ...base, ...u, renderedContents: undefined }); text = pyDumps(st); size = utf8Len(text); shed.push('incoming_rendered_contents')
    }
    if (size > STATE_MAX_BYTES && u.contents) {
      const have = (prior && typeof prior.pattern_contents === 'object' && prior.pattern_contents) || {}
      const kept = Object.fromEntries(Object.entries(u.contents).filter(([k]) => k in have))  // first come, first kept: the earlier searches keep their texts
      if (Object.keys(kept).length !== Object.keys(u.contents).length) {
        st = mergeState(prior, { ...base, ...u, renderedContents: shed.length ? undefined : u.renderedContents, contents: kept }); text = pyDumps(st); size = utf8Len(text); shed.push('incoming_pattern_contents')
      }
    }
    if (size > STATE_MAX_BYTES) { const r = shedScores(st, pyDumps); if (r.dropped) { text = r.text; size = utf8Len(text); shed.push(`shown_scores:${r.dropped}`) } }
    if (size > STATE_MAX_BYTES) {  // still unreadable for the host: keep the prior (readable) state, drop this update
      await relLog($, s, { timestamp: await nowIso($), event: 'state_overflow', key, bytes_before: before, bytes_after: size, dropped: ['update', ...shed], session_id: s.sessionId, project_id: s.project, source: 'mod' }).catch(() => undefined)
      return prior
    }
    await writePrivate($, path, text)
    if (shed.length) await relLog($, s, { timestamp: await nowIso($), event: 'state_shed', key, bytes_before: before, bytes_after: size, shed, session_id: s.sessionId, project_id: s.project, source: 'mod' }).catch(() => undefined)
    return state
  })
}
// Round 10 / L2: the new formats (JSONL records, prefix-hash pending) have their own names: an 8.3.0 session with the same id
// (shared data dir) reads only the old names. The old files are still read and cleaned up here.
export const toolsFile = (s: Sess, key: string) => `${s.sdir}/mod-tools-${safe(key)}.jsonl`
export const toolsFile830 = (s: Sess, key: string) => `${s.sdir}/mod-tools-${safe(key)}.json`
export const pendingFile = (s: Sess) => `${s.sdir}/mod-pending-main.v2.json`
export const pendingFile830 = (s: Sess) => `${s.sdir}/mod-pending-main.json`
// round 6: the waiting prompt as sha256 of its first 200 chars (+ length), never as text; turn.start looks for that window in
// its text. ponytail: one hash per position, the first PENDING_SCAN positions only (the prompt sits at or near the start).
export const PENDING_HEAD = 200, PENDING_SCAN = 4096
// the hash sees Unicode NFC with line ends unified (\r\n, \r -> \n): a prompt typed decomposed and its turn text composed compare equal (io/usermsg.ts hashForm);
// a head written before this form still matches a text that NFC and the line ends leave as it is (ASCII without \r)
// only the part a scan can reach is normalised: PENDING_SCAN + PENDING_HEAD hash-form characters come from at most 4x as many raw ones (NFC composes at most a
// few code units into one; \r\n is two). ponytail: a cut inside a combining run at that far end changes only positions beyond the window.
const HEAD_RAW = 4 * (PENDING_SCAN + PENDING_HEAD)
const headForm = (text: string) => text.slice(0, HEAD_RAW).normalize('NFC').replace(/\r\n?/g, '\n')
export const pendingHead = (raw: string, state: string) => { const text = headForm(raw); return { head: sha256Hex(text.slice(0, PENDING_HEAD)), n: Math.min(text.length, PENDING_HEAD), state } }
export function pendingMatches(pend: any, raw: string): boolean {
  if (typeof pend?.text === 'string' && pend.text) return raw.includes(pend.text.slice(0, PENDING_HEAD))  // a file written before round 6
  if (typeof pend?.head !== 'string' || !Number.isInteger(pend.n) || pend.n < 1) return false
  const text = headForm(raw)
  for (let i = 0; i + pend.n <= text.length && i <= PENDING_SCAN; i++) if (sha256Hex(text.slice(i, i + pend.n)) === pend.head) return true
  return false
}
// The file is append-only JSONL (one record per line, each line prefixed with '\n'); a line that is a JSON array is the 8.3.0 format
// (the whole list, rewritten per call) and still reads. Blank and torn lines (a crash mid-append) are skipped.
export function parseToolRecs(text: string): ToolRec[] {
  const out: ToolRec[] = []
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue
    try { const v = JSON.parse(line); if (Array.isArray(v)) out.push(...v); else if (v && typeof v === 'object') out.push(v) } catch { /* torn line */ }
  }
  return out
}
export async function loadTools($: any, L: Load, s: Sess, key: string): Promise<ToolRec[]> {
  const cached = L.tools.get(key)
  if (cached) return cached
  const read = async (f: string) => { try { return parseToolRecs(await $.fs.read(f) as string) } catch { return [] } }
  return [...await read(toolsFile830(s, key)), ...await read(toolsFile(s, key))]  // an 8.3.0 file of this task first
}
// UTF-8 bytes (round 8 W3); 1 MiB below the 4 MiB read limit
export const TOOLS_FILE_MAX = 3 * 1024 * 1024
export const TRIM_TO = 0.75
export function recordTool($: any, L: Load, s: Sess, key: string, rec: ToolRec) {
  return enqueue(L, toolsFile(s, key), async () => {
    const list = [...await loadTools($, L, s, key), rec]  // full steps: no count cap here; the trace's hard byte cap (lib/trace.ts capTrace) bounds it
    L.tools.set(key, list)
    const line = JSON.stringify(rec)
    // F8 + round 6: a running byte budget per key for what stays in memory AND on disk: min(2 x ACE_TRACE_HARD_CAP_BYTES,
    // TOOLS_FILE_MAX). $.fs.read stops at 4 MiB, so the file must stay below it or a reload mid-task reads no step at all.
    const sizes = L.toolBytes ??= new Map()
    let bytes = (sizes.get(key) ?? list.slice(0, -1).reduce((n, r) => n + utf8Len(JSON.stringify(r)) + 1, 0)) + utf8Len(line) + 1  // W3: UTF-8 bytes
    const budget = Math.min(2 * hardCapBytes(await $.env.get('ACE_TRACE_HARD_CAP_BYTES')), TOOLS_FILE_MAX)
    const full = L.toolBudgetFull ??= new Set()
    if (bytes <= budget || full.has(key)) await appendPrivate($, toolsFile(s, key), '\n' + line)  // hot path: O(record), not O(task) per call
    else {  // over: trim the longest payloads, then ONE rewrite of the trimmed list (never an append past the budget)
      const hit = trimPayloads(list, Math.floor(budget * TRIM_TO), bytes)  // round 8 W2: down to 75 %, so the next calls append again
      bytes = list.reduce((n, r) => n + utf8Len(JSON.stringify(r)) + 1, 0)
      await writePrivate($, toolsFile(s, key), list.map(r => JSON.stringify(r)).join('\n'))
      await rm($, toolsFile830(s, key))  // Round 11 / I2: its records are in the rewritten .jsonl now (a reload would read them twice)
      await relLog($, s, { timestamp: new Date(await $.clock.now()).toISOString(), event: 'tool_budget_hit', key, ...hit, bytes_after: bytes, budget, source: 'mod' }).catch(() => {})
      if (bytes > budget) {  // round 9 N5: nothing left to cut (summaries alone): plain appends from now on, logged once per task
        full.add(key)
        // ponytail: the file may then grow past TOOLS_FILE_MAX (tens of thousands of steps); the trace's hard cap still bounds what is sent
        await relLog($, s, { timestamp: new Date(await $.clock.now()).toISOString(), event: 'tool_budget_exhausted', key, bytes, budget, records: list.length, source: 'mod' }).catch(() => {})
      }
    }
    sizes.set(key, bytes)
  })
}
export function takeTools($: any, L: Load, s: Sess, key: string): Promise<ToolRec[]> {
  return enqueue(L, toolsFile(s, key), () => loadTools($, L, s, key))
}
export function clearTools($: any, L: Load, s: Sess, key: string) {
  return enqueue(L, toolsFile(s, key), async () => {
    L.tools.delete(key)
    L.toolBytes?.delete(key)
    L.toolBudgetFull?.delete(key)
    for (const f of [toolsFile(s, key), toolsFile830(s, key)]) if (await $.fs.exists(f)) await rm($, f)
  })
}
// 8.4.5: a server switch of THIS binding (lib/cohort.ts switchFileFor): the text, or undefined when there is none or its stored
// {org, project} is another binding's (a hash collision, a copied file). Writers write only these keyed files.
export async function readSwitch($: any, root: string, org: string | null | undefined, project: string, file: string): Promise<string | undefined> {
  const p = `${root}/${switchFileFor(file, org, project)}`, b = { org: org ?? null, project }
  let text = await readText($, p)
  // MIGRATION (one-shot): the pre-8.4.5 global <root>/<file> goes to the FIRST binding that reads it (same value, same `at`) and is
  // deleted; a later binding finds nothing (default until its own search). Remove once no install can still hold an 8.4.4 file.
  // followup / unresolved were per binding from their start (8.4.3): their pre-hash global files are never read
  if (text === undefined && (file === FOLLOWUP_FILE || file === UNRESOLVED_FILE || file === VOTE_SCOPE_FILE || file === USER_MESSAGES_FILE || file === PARTIAL_TRACES_FILE || file === ACTION_TRIGGER_ASYNC_FILE || file === SHOW_RECEIPT_FILE || file === WEAK_REJECTION_FILE || file === REFUSED_BY_FILE || file === HIDDEN_FAILURE_FILE)) return undefined
  if (text === undefined) {
    const old = await readText($, `${root}/${file}`)
    if (old === undefined) return undefined
    let d: any
    try { d = JSON.parse(old) } catch { /* unusable: dropped below */ }
    if (d && typeof d === 'object' && !Array.isArray(d)) {
      const t = JSON.stringify({ ...d, ...b })
      try { await writePrivate($, p, t) } catch { return undefined }  // keep the old file: the next read retries
      text = t
    }
    await rm($, `${root}/${file}`)
    if (text === undefined) return undefined
  }
  try { const d = JSON.parse(text); return d?.org === b.org && d?.project === b.project ? text : undefined } catch { return undefined }
}
export function sw($: any, s: Sess, file: string) { return readSwitch($, s.root, s.org, s.project, file) }
// A switch is written only when it must be: its value (every field but `at`) changed, its stored `at` is its refresh age old (lib/cohort.ts switchRefreshS:
// a quarter of its reader's window, at most a day) or not a past time, or the file is missing / cannot be parsed. One $.fs.read decides, no process start; a
// write is one private write as before. Without a search a switch lapses at window minus refresh age after the last search at the latest (lib/cohort.ts SWITCH_WINDOW_S).
const canon = (v: unknown) => JSON.stringify(v, (_k, x) => x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : x)
async function writeSwitch($: any, s: Sess, file: string, body: { at: number; [k: string]: unknown }) {
  const p = `${s.root}/${switchFileFor(file, s.org, s.project)}`, { at, ...value } = { ...body, org: s.org ?? null, project: s.project }
  let d: any
  try { d = JSON.parse((await readText($, p)) as string) } catch { /* missing or broken: written */ }
  if (d && typeof d === 'object' && !Array.isArray(d) && typeof d.at === 'number' && d.at <= at && at - d.at < switchRefreshS(file)) {
    const { at: _old, ...stored } = d
    if (canon(stored) === canon(value)) return
  }
  return writePrivate($, p, JSON.stringify({ ...body, org: s.org ?? null, project: s.project }))
}
// The render shares of this binding (8.4.5: no full share any more; ACE_RENDER_FULL_PCT / render_full_pct are ignored).
export async function cohortEnv($: any, s: Sess) {
  let control: string | undefined = await $.env.get('ACE_AB_CONTROL_PCT')  // env > the server's render_control_pct (< 7 days) > 0
  if (control === undefined) {
    const sc = storedControlPct(await sw($, s, RENDER_CONTROL_PCT_FILE), await $.clock.now())
    if (sc !== undefined) control = String(sc)
  }
  return { ACE_AB_CONTROL_PCT: control }
}
// Stage c: the conversation's render arm, decided ONCE (the first injection path that asks, from cohortEnv) and kept as
// <sdir>/render-arm.json {arm, control_pct}: the share that decided it travels with it. Every injection path reads it
// back; unreadable, not an arm, or the write failed -> null = inject nothing (fail closed). Never overwritten, so a
// broken file keeps the conversation closed; the session dir (and the arm) goes with session.end.
export const armFile = (s: Sess) => `${s.sdir}/render-arm.json`
export type Arm = { arm: Cohort; controlPct: number }
export async function readArm($: any, s: Sess): Promise<Arm | null> {
  const d = await readJson($, armFile(s))
  if (!d || typeof d !== 'object' || !['control', 'compact', 'full', 'budget'].includes(d.arm)) return null
  const pct = d.control_pct
  return { arm: d.arm === 'control' ? 'control' : 'budget', controlPct: Number.isInteger(pct) && pct >= 0 && pct <= 100 ? pct : 0 }
}
export function conversationArm($: any, L: Load, s: Sess): Promise<Arm | null> {
  const f = armFile(s)
  return enqueue(L, f, async () => {
    try {
      if (!(await $.fs.exists(f))) {
        // a conversation that already rendered (a lost file, or started before stage c) keeps the arm it rendered with;
        // one with injections on record but no label is not new: closed. Only a fresh conversation draws from the share.
        const main = await readState($, s, 'main'), prior = main?.render_variant
        let rec: { arm: string; control_pct: number } | null
        if (['control', 'compact', 'full', 'budget'].includes(prior)) rec = { arm: prior === 'control' ? 'control' : 'budget',  // 8.4.5: a legacy full / compact arm renders budget
          control_pct: Number.isInteger(main.render_control_pct) ? main.render_control_pct : 0 }
        else if (await $.fs.exists(seenFile(s))) rec = null
        else { const env = await cohortEnv($, s); rec = { arm: renderCohort(s.sessionId, env), control_pct: appliedControlPct(env) } }
        if (!rec) return null
        await writePrivate($, f, JSON.stringify(rec))
      }
    } catch { return null }
    return readArm($, s)
  })
}
export const injects = (a: Arm | null): a is Arm => !!a && a.arm !== 'control'
// §31 / stage c: the ids still visible in a context. main: everything injected since the last compaction
// (<sdir>/full-injected.json, the session.compact hook removes it). A subagent: its own run's injected ids (its state).
export const seenFile = (s: Sess) => `${s.sdir}/full-injected.json`
export async function visibleIds($: any, s: Sess, key: string): Promise<Set<string>> {
  const raw = key === 'main' ? await readJson($, seenFile(s)) : (await readState($, s, key))?.pattern_ids
  return new Set(Array.isArray(raw) ? raw.filter((x: unknown) => typeof x === 'string') : [])
}
// 8.4.5: session.compact does not run on guarded seats and the engine may clear old tool results, so the visible set would
// outlive what the context still holds. A drop of the context by >= 25 % since the last main prompt starts it over. The baseline
// is per session id (a /clear or /resume starts without one), dropped by a successful session.compact (that already reset the
// set) and lost on a reload. ponytail: a size heuristic with known limits until a structured compaction signal exists for user
// mods: `tokens` is the last response's whole input (cache reads and writes included), so clearing large tool results can reset
// the set while the main-prompt blocks remain (a repeat, false positive); growth during the work followed by a compaction that
// lands above the last prompt's size shows no drop (missed reset); a drop between two prompts is seen only at the next one
// (delayed). Where session.compact runs it resets the set itself.
export async function contextDropReset($: any, L: Load, s: Sess) {
  let t: unknown
  try { t = (await $.session.usage())?.context?.tokens } catch { return }
  if (typeof t !== 'number' || !Number.isFinite(t)) return
  const prev = L.ctxTokens?.sid === s.sessionId ? L.ctxTokens.t : undefined
  L.ctxTokens = { sid: s.sessionId, t }
  if (prev !== undefined && prev > 0 && t <= prev * 0.75) await enqueue(L, seenFile(s), async () => { await rm($, seenFile(s)).catch(() => undefined) })
}
export function noteVisible($: any, L: Load, s: Sess, key: string, ids: string[]) {
  if (key !== 'main' || !ids.length) return Promise.resolve()  // a subagent's state already merges them
  const f = seenFile(s)
  return enqueue(L, f, async () => { await writePrivate($, f, JSON.stringify([...new Set([...await visibleIds($, s, 'main'), ...ids])])) })
}
// Every real search persists the valid server switches of THIS binding (latest wins; missing/invalid keeps the stored value). A reuse-cache hit is older and never does.
export async function storeFullPct($: any, s: Sess, resp: any, engine = false) {
  const down = serverDownvote(resp), at = Math.floor(await $.clock.now() / 1000)  // 8.4.5: render_full_pct is ignored (no full arm)
  try { if (down !== undefined) await writeSwitch($, s, FEEDBACK_DOWNVOTE_FILE, { on: down, at }) } catch { /* keep the old value */ }
  const cp = serverControlPct(resp)
  try { if (cp !== undefined) await writeSwitch($, s, RENDER_CONTROL_PCT_FILE, { pct: cp, at }) } catch { /* keep the old value */ }
  const up = serverUpvote(resp)
  try { if (up !== undefined) await writeSwitch($, s, FEEDBACK_UPVOTE_FILE, { on: up, at }) } catch { /* keep the old value */ }
  const fs = serverFullSteps(resp)  // round 5 kill switch: a bool is stored; a non-bool keeps the stored value, logged without it
  try {
    if (typeof fs === 'boolean') await writeSwitch($, s, FULL_STEPS_FILE, { on: fs, at })
    else if (fs === 'invalid') await relLog($, s, { timestamp: new Date(at * 1000).toISOString(), event: 'full_steps_invalid', source: 'mod' })
  } catch { /* keep the old value */ }
  // 8.4.3: followup_judging / feedback_unresolved: every real answer decides, per org/project (the search ran with this session's binding). A present key always
  // counts; an ABSENT key means off only on an ENGINE answer (engine/search.js captures the raw body, so absent = the server did not send
  // it). An ace-cli fallback answer without the key keeps the stored value: an ace-cli on an old core may drop unknown keys.
  const fm = serverFollowup(resp), un = serverUnresolved(resp)
  try { if (fm !== undefined || engine) await writeSwitch($, s, FOLLOWUP_FILE, { mode: fm ?? 'off', at }) } catch { /* keep the old value */ }
  try { if (un !== undefined || engine) await writeSwitch($, s, UNRESOLVED_FILE, { on: un ?? false, at }) } catch { /* keep the old value */ }
  const vs = serverVoteScope(resp)  // 8.4.5: same rule as feedback_unresolved
  try { if (vs !== undefined || engine) await writeSwitch($, s, VOTE_SCOPE_FILE, { on: vs ?? false, at }) } catch { /* keep the old value */ }
  const pt = serverPartialTraces(resp)  // 8.4.21: same rule for partial_traces
  try { if (pt !== undefined || engine) await writeSwitch($, s, PARTIAL_TRACES_FILE, { on: pt ?? false, at }) } catch { /* keep the old value */ }
  const um = serverUserMessages(resp)  // 8.4.21: same rule again
  try { if (um !== undefined || engine) await writeSwitch($, s, USER_MESSAGES_FILE, { on: um ?? false, at }) } catch { /* keep the old value */ }
  const tae = serverTaskAnswerEnd(resp)  // 8.4.22: same rule again
  try { if (tae !== undefined || engine) await writeSwitch($, s, TASK_ANSWER_END_FILE, { on: tae ?? false, at }) } catch { /* keep the old value */ }
  const atr = serverActionTriggerAsync(resp)  // same rule again (the old word action_trigger is ignored: never read, never written)
  try { if (atr !== undefined || engine) await writeSwitch($, s, ACTION_TRIGGER_ASYNC_FILE, { on: atr ?? false, at }) } catch { /* keep the old value */ }
  const sr = serverShowReceipt(resp)  // 8.4.25: same rule again
  try { if (sr !== undefined || engine) await writeSwitch($, s, SHOW_RECEIPT_FILE, { on: sr ?? false, at }) } catch { /* keep the old value */ }
  const rb = serverRefusedBy(resp)  // same rule again
  try { if (rb !== undefined || engine) await writeSwitch($, s, REFUSED_BY_FILE, { on: rb ?? false, at }) } catch { /* keep the old value */ }
  const hf = serverHiddenFailure(resp)  // same rule again
  try { if (hf !== undefined || engine) await writeSwitch($, s, HIDDEN_FAILURE_FILE, { on: hf ?? false, at }) } catch { /* keep the old value */ }
  const wr = serverWeakRejection(resp)  // same rule again
  try { if (wr !== undefined || engine) await writeSwitch($, s, WEAK_REJECTION_FILE, { on: wr ?? false, at }) } catch { /* keep the old value */ }
  if (resp && typeof resp === 'object' && 'client_policy' in resp) {  // 8.1.4 (dormant): invalid -> dropped, reason logged
    const v = validClientPolicy(resp.client_policy)
    try {
      if ('policy' in v) await writeSwitch($, s, CLIENT_POLICY_FILE, { policy: v.policy, at })
      else await relLog($, s, { timestamp: new Date(at * 1000).toISOString(), event: 'client_policy_invalid', reason: v.why, source: 'mod' })
    } catch { /* keep the old value */ }
  }
}
// Round 5: full steps unless env ACE_TRACE_FULL_STEPS is 0/false/off/no (always wins) or the server's stored full_steps:false.
export async function fullStepsEnabled($: any, s: Sess): Promise<boolean> {
  return fullStepsOn(await $.env.get('ACE_TRACE_FULL_STEPS')) && storedFullSteps(await sw($, s, FULL_STEPS_FILE), await $.clock.now())
}
export async function downvoteEnabled($: any, s: Sess): Promise<boolean> {
  const env = await $.env.get('ACE_FEEDBACK_DOWNVOTE')
  if (env === '1' || env === '0') return env === '1'
  return storedDownvote(await sw($, s, FEEDBACK_DOWNVOTE_FILE), await $.clock.now())
}
// env ACE_FEEDBACK_UPVOTE 1/0 > the server's feedback_upvote (when it ever sent one, < 7 days) > the downvote gate.
// Kept for the server contract (feedback_upvote is read and stored as before) while no typed praise exists: nothing calls it now.
export async function upvoteEnabled($: any, s: Sess): Promise<boolean> {
  const env = await $.env.get('ACE_FEEDBACK_UPVOTE')
  if (env === '1' || env === '0') return env === '1'
  return storedUpvote(await sw($, s, FEEDBACK_UPVOTE_FILE), await $.clock.now()) ?? await downvoteEnabled($, s)
}
// 8.4.3: the stored follow-up judging mode (server-only, no env knob)
export async function followupMode($: any, s: Sess): Promise<FollowupMode> { return storedFollowup(await sw($, s, FOLLOWUP_FILE), await $.clock.now()) }
// 8.4.5: the stored vote_scope capability (server `supports`, no env knob): shown-scope AUTOMATIC votes and the vote_scope marker on evidenced votes need it
export async function voteScopeEnabled($: any, s: Sess): Promise<boolean> { return storedUnresolved(await sw($, s, VOTE_SCOPE_FILE), await $.clock.now()) }
// 8.4.21: the stored `supports` announcement "user_messages" (server-only; the local off switch is the config key userMessages: io/usermsg.ts userMessagesGate)
export async function userMessagesAnnounced($: any, s: Sess): Promise<boolean> { return storedUnresolved(await sw($, s, USER_MESSAGES_FILE), await $.clock.now()) }
export async function taskAnswerEndAnnounced($: any, s: Sess): Promise<boolean> { return storedUnresolved(await sw($, s, TASK_ANSWER_END_FILE), await $.clock.now()) }  // 8.4.22
export async function actionTriggerAnnounced($: any, s: Sess): Promise<boolean> { return storedUnresolved(await sw($, s, ACTION_TRIGGER_ASYNC_FILE), await $.clock.now()) }  // 8.4.24
export async function showReceiptAnnounced($: any, s: Sess): Promise<boolean> { return storedUnresolved(await sw($, s, SHOW_RECEIPT_FILE), await $.clock.now()) }  // 8.4.25
export async function refusedByAnnounced($: any, s: Sess): Promise<boolean> { return storedUnresolved(await sw($, s, REFUSED_BY_FILE), await $.clock.now()) }  // lib/refused.ts
export async function hiddenFailureAnnounced($: any, s: Sess): Promise<boolean> { return storedUnresolved(await sw($, s, HIDDEN_FAILURE_FILE), await $.clock.now()) }  // lib/trace.ts hiddenFailure
export async function weakRejectionAnnounced($: any, s: Sess): Promise<boolean> { return storedWeakRejection(await sw($, s, WEAK_REJECTION_FILE), await $.clock.now()) }  // 6 h, write time and send time alike
export async function partialTracesAnnounced($: any, s: Sess): Promise<boolean> { return storedUnresolved(await sw($, s, PARTIAL_TRACES_FILE), await $.clock.now()) }  // 8.4.21
// 8.4.3: the stored feedback_unresolved capability (server-only, no env knob)
export async function unresolvedEnabled($: any, s: Sess): Promise<boolean> { return storedUnresolved(await sw($, s, UNRESOLVED_FILE), await $.clock.now()) }
export const pendingFollowupFile = (s: Sess) => `${s.sdir}/pending-followup.json`
// the task a follow-up may target: written only with a main task's FINAL record (handlers/turn.ts), removed at every human main
// turn.complete before it branches (abort, deferral, a task-less answer leave none); the vote record last-main-applied.json is separate
export const followupTargetFile = (s: Sess) => `${s.sdir}/followup-target.json`
// At the next MAIN trace: the pending follow-up, consumed once. Removed unsent when the privacy gates fail now (ACE_REJECTION_MODEL=0,
// headless: a resumed -p session), when it or its target task is >= 6 h old, when the server withdrew the switch since, or when it fails
// the contract (lib/trace.ts followupField). One whose target is the carrying trace's own retrieval_id stays pending.
export async function takeFollowup($: any, s: Sess, carryingRid: string | null | undefined, L?: Load): Promise<Followup | undefined> {
  const f = pendingFollowupFile(s), d = await readJson($, f)
  if (d === undefined) return undefined
  if (L?.interactive === false || (await $.env.get('ACE_REJECTION_MODEL')) === '0') { await rm($, f); return undefined }
  if (typeof carryingRid === 'string' && d?.target_retrieval_id === carryingRid) return undefined
  await rm($, f)
  const at = Date.parse(typeof d?.ts === 'string' ? d.ts : ''), now = await $.clock.now(), tAt = num(d?.target_at)
  if (!Number.isFinite(at) || now - at >= REJECTION_PREV_MAX_AGE_S * 1000) return undefined
  if (tAt === undefined || now / 1000 - tAt >= REJECTION_PREV_MAX_AGE_S) return undefined
  if ((await followupMode($, s)) === 'off') return undefined
  return followupField(d)
}
// The ids of the subagent/workflow helpers running at the last main turn end (ids only, 0600): a task's `before` (state before_running) is this set at its
// start, so a helper of an EARLIER task never defers it. undefined = unknown (no Stop yet in this folder): the task is decided as before. A session start begins empty.
export const seenRunningFile = (s: Sess) => `${s.sdir}/seen-running.json`
export async function readSeen($: any, L: Load, s: Sess): Promise<string[] | undefined> {
  if (L.seenRunning && L.seenSid === s.sessionId) return L.seenRunning  // the cache holds one session's list: after /clear (a new id, same load) the new folder is read
  const d = await readJson($, seenRunningFile(s)).catch(() => undefined)
  if (!Array.isArray(d) || !d.every((x: unknown) => typeof x === 'string')) return undefined
  L.seenKey = seenKey(s, d); L.seenSid = s.sessionId
  return (L.seenRunning = d)
}
export const SEEN_MAX = 64, SEEN_ID_MAX = 100  // at most this many ids, each at most this long (a longer id is left out: its helper then counts as the task's own, as before)
const seenKey = (s: Sess, ids: string[]) => `${s.sessionId}\0${[...ids].sort().join('\0')}`
export async function noteSeen($: any, L: Load, s: Sess, all: string[]): Promise<void> {
  const ids = all.filter(x => x.length <= SEEN_ID_MAX).slice(0, SEEN_MAX)
  L.seenRunning = ids; L.seenSid = s.sessionId
  const key = seenKey(s, ids)
  if (L.seenKey === key) return
  try { await writePrivate($, seenRunningFile(s), JSON.stringify(ids)); L.seenKey = key } catch { L.seenKey = undefined /* memory still holds it */ }
}
// §16 P2: the deferral survives a mod reload on disk (tsid only).
export const deferFile = (s: Sess) => `${s.sdir}/learn-deferred`
// 8.4.25: the ORIGINAL answer of a delegating task (its first Stop, deferred), kept local (0600, redacted, first 4000 code points) until the task is learned or dropped
export const deferAnswerFile = (s: Sess) => `${s.sdir}/learn-deferred-answer.json`
export const DEFER_ANSWER_MAX = 4000
export async function storeDeferAnswer($: any, s: Sess, tsid: string, answer: string): Promise<void> {
  try {
    const text = cpSlice(redactSafe(String(answer ?? '')), DEFER_ANSWER_MAX)
    if (text.trim()) await writePrivate($, deferAnswerFile(s), pyDumps({ task_session_id: tsid, answer: text, at: await $.clock.now() }))
  } catch { /* fail-open: the old behaviour */ }
}
// the stored answer of THIS task, or undefined (no file, corrupt, another task, wrong shape)
export async function readDeferAnswer($: any, s: Sess, tsid: string): Promise<string | undefined> {
  const d = await readJson($, deferAnswerFile(s))
  return d && d.task_session_id === tsid && typeof d.answer === 'string' && d.answer ? cpSlice(d.answer, DEFER_ANSWER_MAX) : undefined
}
// original answer first; the later answer fills what is left of the limit (cut first)
// the whole text for the token evidence (usedPatternIds caps it itself): original, then the later answer, no cut
export const joinAnswers = (orig: string | undefined, later: string): string => orig ? (later ? orig + '\n' + later : orig) : later
export function combineAnswers(orig: string | undefined, later: string, max = DEFER_ANSWER_MAX): string {
  if (!orig) return later
  const o = cpSlice(orig, max), room = max - [...o].length - 1
  return room > 0 && later ? o + '\n' + cpSlice(later, room) : o
}
export async function deferredAnchor($: any, L: Load, s: Sess): Promise<string | null> {
  const tsid = L.deferred ?? (await readText($, deferFile(s)))?.trim()
  return tsid && (await readState($, s, 'main'))?.task_session_id === tsid ? tsid : null
}
export async function clearDeferred($: any, L: Load, s: Sess) {
  L.deferred = undefined
  if (await $.fs.exists(deferFile(s))) await rm($, deferFile(s))
  if (await $.fs.exists(deferAnswerFile(s)).catch(() => false)) await rm($, deferAnswerFile(s))
}

export type HookArgs<E extends EventName> = Parameters<Hook<E>>
// Per-load state, fresh in each register (a reload starts over).
export function newLoad(): Load {
  return { health: newHealth(), sess: null, env0: undefined, ctx: undefined, ctxCwd: undefined, ctxState: undefined, ctxLogged: false, verifying: undefined, reprobeGen: 0, pendingMain: undefined, pendingTitle: undefined, learnedTurns: new Set(),
    turnAnchor: new Map(), tools: new Map(), spawnPrompts: new Map(), placeholders: new Set(), late: new Map(), agentTypes: new Map(),
    earlyStart: new Map(), queues: new Map(),
    stopBg: null, deferred: undefined, handback: new Map(), reuseUsed: new Set(), compacted: false, mainSeen: 0,
    humanPrompt: false, interactive: undefined, pendingLearns: new Set() }
}
