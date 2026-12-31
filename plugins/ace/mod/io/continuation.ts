// Wake continuation: an agent WOKEN after its task ended (a task notification, a reminder-only line) continues that task instead of opening a new one.
// The last-task record (one file per agent key in the session folder, dies with it) is written in ONE place, reap (handlers/turn.ts), for every task end.
// A continuation (a machine stretch) runs under ONE fresh task id (state, every log row, the trace's session_id); the first task's id lives only in
// continuation_of and in the record. Its task_origin is the machine kind 'task-notification' (a reminder-only wake too), so handlers/turn.ts treats it as a
// machine task: no vote taken, no reaction target, no typed texts, no self-evaluation.
import { readJson, writePrivate } from './fs'
import { type Load, type Sess, clearTools, enqueue, readOrigin, updateState, uuid } from './state'
import { nowIso, relLog } from './log'
import { LEADING_REMINDER, cpSlice, stripMachineWrapper } from '../lib/text'
import { safeComponent as safe } from '../lib/state'

export type WakeKind = 'notification' | 'reminder' | 'none'
export type LastTask = { task_session_id: string; user_prompt: string; parent_task_id?: string; agent_type?: string; task_origin?: string
  render_variant?: string; render_control_pct?: number; interactive?: boolean; prompt_origin?: string; human_prompt_count?: number; ended_at: string; seq: number }
export const ORIGINAL_MAX = 2000, WOKEN_MAX = 600
const FINAL_STATUS = new Set(['completed', 'failed', 'killed', 'stopped'])

// Pure. notification: the host's origin kind 'task-notification' when it gives one (main), else the text's start; reminder: nothing but <system-reminder> blocks.
// Not isMachinePrompt: orchestrator messages (<agent-message, <cross-session-message) stay their own task.
export function wakeKind(text: string, originKind?: string): WakeKind {
  const t = String(text ?? '')
  if (originKind !== undefined ? originKind === 'task-notification' : /^\s*(?:\[system notification|<task-notification)/i.test(t)) return 'notification'
  return t.trim() && !t.replace(LEADING_REMINDER, '') ? 'reminder' : 'none'
}
// Pure. What woke a task, as a CLOSED word: never the notification's own text (its summary names commands and arguments, its output file a path).
// A notification's status only when it is one of the final words.
const wokenWord = (text: string, kind: 'notification' | 'reminder' | 'hand-back', who?: string): string => {
  if (kind === 'reminder') return 'a system reminder'
  // only a known agent type word (the caller passes the type it registered at spawn, never the raw from= attribute) that passes a strict pattern
  if (kind === 'hand-back') return typeof who === 'string' && /^[A-Za-z0-9_:-]{1,64}$/.test(who) ? `a hand-back from ${who}` : 'a hand-back from an agent'
  const st = tagOf(head(text), 'status')
  return st && FINAL_STATUS.has(st) ? `a notification (${st})` : 'a notification'
}
// Pure. The original is used as stored (redacted when stored), cut to 2,000 code points; what woke it is a closed word.
export function continuationText(original: string, waking: string, kind: 'notification' | 'reminder'): string {
  return `Continuation of: ${cpSlice(String(original ?? ''), ORIGINAL_MAX)}\n\nWoken by: ${wokenWord(waking, kind)}`
}
// Pure. The marker of a continuation state.
export function continuationOf(state: any): { task_session_id: string; seq: number } | undefined {
  const id = state?.continuation_of, seq = state?.continuation_seq
  return typeof id === 'string' && id && Number.isInteger(seq) && seq > 0 ? { task_session_id: id, seq } : undefined
}

export const lastTaskFile = (s: Sess, key: string) => `${s.sdir}/last-task-${safe(key)}.json`
export async function readLastTask($: any, s: Sess, key: string): Promise<LastTask | undefined> {
  const r = await readJson($, lastTaskFile(s, key))
  return r && typeof r.task_session_id === 'string' && r.task_session_id && typeof r.user_prompt === 'string' && Number.isInteger(r.seq) ? r : undefined
}
// reap only. A continuation's end keeps the original record and raises seq (continuations chain to the original); any other end replaces it.
// Never throws: a lost record only means the next wake opens its own task, as before.
export async function noteLastTask($: any, L: Load, s: Sess, key: string, state: any): Promise<void> {
  try {
    if (!state || typeof state.task_session_id !== 'string' || !state.task_session_id) return
    if (key === 'main') return  // only a sub-agent's record is read (its wake continues its brief); a main turn's wake is its own stretch
    const ended_at = await nowIso($), c = continuationOf(state)
    if (c) {
      const r = await readLastTask($, s, key)
      if (r?.task_session_id === c.task_session_id) await writePrivate($, lastTaskFile(s, key), JSON.stringify({ ...r, seq: Math.max(r.seq, c.seq), ended_at }))
      return
    }
    const o = await readOrigin($, s).catch(() => ({} as { promptOrigin?: string; humanPromptCount?: number }))
    const rec: LastTask = { task_session_id: state.task_session_id, user_prompt: typeof state.user_prompt === 'string' ? state.user_prompt : '',
      ...(state.parent_task_id ? { parent_task_id: state.parent_task_id } : {}), ...(state.agent_type ? { agent_type: state.agent_type } : {}),
      ...(state.task_origin ? { task_origin: state.task_origin } : {}), ...(state.render_variant ? { render_variant: state.render_variant } : {}),
      ...(typeof state.render_control_pct === 'number' ? { render_control_pct: state.render_control_pct } : {}),
      ...(typeof L.interactive === 'boolean' ? { interactive: L.interactive } : {}),
      ...(o.promptOrigin !== undefined ? { prompt_origin: o.promptOrigin, human_prompt_count: o.humanPromptCount } : {}), ended_at, seq: 0 }
    await writePrivate($, lastTaskFile(s, key), JSON.stringify(rec))
  } catch { /* never breaks a task end */ }
}
export const STRETCH_ORIGIN = 'task-notification'
// A wake (notification / reminder) with NO task state for that key: rebuild the state from the record under a FRESH task id; no lesson ids, no retrieval id,
// no shown searches, no rendered copy, no late search; steps start empty. Returns the new task id, or null (no record: the caller does what it did before).
export async function continueTask($: any, L: Load, s: Sess, key: string, text: string, kind: 'notification' | 'reminder'): Promise<string | null> {
  const r = await readLastTask($, s, key)
  if (!r) return null
  await clearTools($, L, s, key)
  const tsid = uuid()
  await updateState($, L, s, key, { tsid, userPrompt: continuationText(r.user_prompt, text, kind), hook: key === 'main' ? 'UserPromptSubmit' : 'SubagentStart',
    parentTaskId: r.parent_task_id, agentType: r.agent_type, taskOrigin: STRETCH_ORIGIN, renderVariant: r.render_variant, renderControlPct: r.render_control_pct,
    machineStretch: true, continuationOf: r.task_session_id, continuationSeq: r.seq + 1 }, true)
  return tsid
}

// ---------- main machine stretches: the launch record, the job / report text ----------
// The launch record (launches.json in the session folder, text-free: ids and tool names only; it grows with the session and dies with it, no cap: an
// entry aged out would change what is learned): tool_use_id -> { task id, agent key, tool } of the task that made a call that can start background work,
// agent id -> the task that launched the agent, per launching task the stretches made from it (seq), the tasks whose trace was SENT (dispatched or sunk), and
// per stretch the sent launcher it resolved to (parents). continuation_of only ever names a SENT task: a launcher never sent falls back to its own sent
// launcher (a stretch's parent), else to none. A tool_use_id several launches share (a workflow) keeps its first launcher and counts (n). An entry goes only when its job is FINAL:
// a background shell (Bash) notifies once, so its notification with a status (completed / failed / killed / stopped) is final once a stretch consumed it.
// An agent's is never told apart (it notifies "waiting on its own background work" with status completed too, and can be resumed): kept until the session ends.
export const LAUNCHING_TOOLS = new Set(['Agent', 'Task', 'Workflow', 'Bash'])
type Launches = { tools: Record<string, { task_session_id: string; key: string; tool: string; n?: number }>; agents: Record<string, string>; seqs: Record<string, number>; sent: Record<string, number>; parents: Record<string, string> }
export const launchFile = (s: Sess) => `${s.sdir}/launches.json`
// A missing file is an empty record. One that exists but cannot be read or parsed is told apart (readJson would swallow both): one text-free
// launch_record_unreadable row per `why` per load, an empty record for the lookup, and after a READ error no write (writable false): a transient failure must not wipe
// the record. A file that is not JSON or not of the record's shape may be replaced by a fresh record.
const MAPS = ['tools', 'agents', 'seqs', 'sent', 'parents'] as const
async function readLaunches($: any, L: Load, s: Sess): Promise<Launches & { writable: boolean }> {
  const empty = () => ({ tools: {}, agents: {}, seqs: {}, sent: {}, parents: {} })
  const bad = async (why: 'read_error' | 'not_json' | 'bad_shape') => {
    const seen = L.launchUnreadable ??= new Set()
    if (!seen.has(why)) { seen.add(why); await relLog($, s, { timestamp: await nowIso($), event: 'launch_record_unreadable', why, session_id: s.sessionId, source: 'mod' }).catch(() => {}) }
    return { ...empty(), writable: why !== 'read_error' }
  }
  const f = launchFile(s)
  let exists: boolean
  try { exists = !!(await $.fs.exists(f)) } catch { return bad('read_error') }  // a failing check is no proof the file is missing: never write over it
  if (!exists) return { ...empty(), writable: true }
  let text: string
  try { text = String(await $.fs.read(f)) } catch { return bad('read_error') }
  let d: any
  try { d = JSON.parse(text) } catch { return bad('not_json') }
  const isObj = (x: any) => !!x && typeof x === 'object' && !Array.isArray(x)
  if (!isObj(d) || MAPS.some(k => k in d && !isObj(d[k]))) return bad('bad_shape')
  return { tools: d.tools ?? {}, agents: d.agents ?? {}, seqs: d.seqs ?? {}, sent: d.sent ?? {}, parents: d.parents ?? {}, writable: true }
}
async function writeLaunches($: any, s: Sess, d: Launches & { writable: boolean }): Promise<void> {
  if (!d.writable) return
  const { writable: _w, ...rec } = d
  await writePrivate($, launchFile(s), JSON.stringify(rec))
}
// map 'tools': id = tool_use_id, value { task_session_id, key, tool }; map 'agents': id = agent id, value = the launching task id. Never throws.
export async function noteLaunch($: any, L: Load, s: Sess, map: 'tools' | 'agents', id: string, value: { task_session_id: string; key: string; tool: string } | string): Promise<void> {
  if (!id) return
  await enqueue(L, launchFile(s), async () => {
    const d = await readLaunches($, L, s)
    const had: any = map === 'tools' ? d.tools[id] : undefined
    if (had && typeof had === 'object') had.n = (Number.isInteger(had.n) ? had.n : 1) + 1  // shared id: the first launcher stays, counted
    else (d[map] as Record<string, unknown>)[id] = value
    await writeLaunches($, s, d)
  }).catch(() => {})
}
// learn: this task's trace went out. "Sent" means handed to the detached sender or put into the retry queue (or sunk), not proven stored: the server
// resolves continuation_of at read time and tolerates a target that arrives later or never. Never throws.
export async function noteSent($: any, L: Load, s: Sess, tsid: string | undefined): Promise<void> {
  if (!tsid) return
  await enqueue(L, launchFile(s), async () => {
    const d = await readLaunches($, L, s)
    d.sent[tsid] = 1
    await writeLaunches($, s, d)
  }).catch(() => {})
}
export async function isSent($: any, L: Load, s: Sess, tsid: string): Promise<boolean> { return !!(await readLaunches($, L, s).catch(() => undefined))?.sent[tsid] }
// ponytail: ids, job and report are read from the first PARSE_MAX characters (a real notification is a few hundred): bounded, linear, never a throw
export const PARSE_MAX = 65_536
const head = (t: unknown) => String(t ?? '').slice(0, PARSE_MAX)
const tagOf = (t: string, n: string) => { const i = t.indexOf(`<${n}>`); if (i < 0) return undefined; const j = t.indexOf(`</${n}>`, i); return j < 0 ? undefined : t.slice(i + n.length + 2, j).trim() }
const idOf = (t: string, n: string) => { const v = tagOf(t, n); return v && v.length <= 200 && !/[\s<>]/.test(v) ? v : undefined }
// Pure. What a notification names: <tool-use-id>, <task-id> (an agent result names the agent), <agent-id>, <status>.
export function notificationIds(text: string): { toolUseId?: string; taskId?: string; agentId?: string; status?: string } {
  const t = head(text)
  return { toolUseId: idOf(t, 'tool-use-id'), taskId: idOf(t, 'task-id'), agentId: idOf(t, 'agent-id'), status: idOf(t, 'status') }
}
// Pure. The wrapper's from= of a sub-agent hand-back: an id (the agent id in real transcripts, a teammate's name for some), never redacted.
export const agentFrom = (text: string): string | undefined => /^\s*<agent-message\b[^>]{0,400}?\bfrom="([^"]{1,200})"/i.exec(head(text))?.[1]
export const STRETCH_TEXT_MAX = 300
// Pure. A main stretch opened by a notification: what woke it, a closed word (and the final status word), never its summary or output file.
// An empty notification (nothing left after the wrapper) gives no task text, as before.
export function jobText(text: string): string { return stripMachineWrapper(head(text)).trim() ? cpSlice(`Woken by: ${wokenWord(text, 'notification')}`, STRETCH_TEXT_MAX) : '' }
// Pure. A main stretch opened by a sub-agent's hand-back: "Woken by: a hand-back from <known agent type>" or "... from an agent", never the report's text.
export function reportText(_text: string, who: string | undefined): string { return cpSlice(`Woken by: ${wokenWord('', 'hand-back', who)}`, STRETCH_TEXT_MAX) }
// A main machine stretch (a turn opened by a task notification or a sub-agent's hand-back): its own task under a fresh id, a machine task_origin, no search;
// continuation_of only when the launch record resolves the job (seq counts per launching task); a consumed final shell notification removes its entry.
export type StretchStart = { tsid: string; resolved: 'tool' | 'agent' | 'none'; shared: boolean }
export async function startStretch($: any, L: Load, s: Sess, origin: 'task-notification' | 'peer', text: string, ids: { toolUseId?: string; taskId?: string; agentId?: string; status?: string }): Promise<StretchStart> {
  let launcher: string | undefined, raw: string | undefined, seq = 0, resolved: StretchStart['resolved'] = 'none', shared = false
  const tsid = uuid()
  await enqueue(L, launchFile(s), async () => {
    const d = await readLaunches($, L, s)
    const tool = ids.toolUseId ? d.tools[ids.toolUseId] : undefined
    const byTool = tool && typeof tool === 'object' && typeof tool.task_session_id === 'string' ? tool.task_session_id : undefined
    const byAgent = [ids.taskId, ids.agentId].map(k => k ? d.agents[k] : undefined).find(v => typeof v === 'string' && v)
    let t = byTool || byAgent
    raw = t  // the task that made the launching call, sent or not (the answer count resolves through it; continuation_of stays sent-only)
    for (let i = 0; t && !d.sent[t] && i < 64; i++) t = typeof d.parents[t] === 'string' ? d.parents[t] : undefined  // a launcher never sent: its own sent launcher
    if (!t || !d.sent[t]) return
    launcher = t; resolved = byTool ? 'tool' : 'agent'; shared = !!byTool && Number.isInteger(tool!.n) && tool!.n! > 1
    seq = (Number.isInteger(d.seqs[t]) ? d.seqs[t]! : 0) + 1
    d.seqs[t] = seq
    d.parents[tsid] = t
    if (tool?.tool === 'Bash' && ids.status && FINAL_STATUS.has(ids.status)) delete d.tools[ids.toolUseId!]
    await writeLaunches($, s, d)
  }).catch(() => { launcher = undefined; raw = undefined; resolved = 'none'; shared = false })
  await clearTools($, L, s, 'main')
  // no `before`: any running helper defers a stretch (as before), so the wake-up turns of one batch join and are learned once
  await updateState($, L, s, 'main', { tsid, userPrompt: text, hook: 'UserPromptSubmit', taskOrigin: origin, machineStretch: true,
    ...(launcher && seq > 0 ? { continuationOf: launcher, continuationSeq: seq } : {}), ...(raw ? { stretchOf: raw } : {}) }, true)
  return { tsid, resolved, shared }
}
