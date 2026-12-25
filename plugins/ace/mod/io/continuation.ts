// Wake continuation: an agent WOKEN after its task ended (a task notification, a reminder-only line) continues that task instead of opening a new one.
// The last-task record (one file per agent key in the session folder, dies with it) is written in ONE place, reap (handlers/turn.ts), for every task end.
// A continuation (a machine stretch) runs under ONE fresh task id (state, every log row, the trace's session_id); the first task's id lives only in
// continuation_of and in the record. Its task_origin is the machine kind 'task-notification' (a reminder-only wake too), so handlers/turn.ts treats it as a
// machine task: no vote taken, no reaction target, no typed texts, no self-evaluation.
import { readJson, writePrivate } from './fs'
import { type Load, type Sess, clearTools, readOrigin, updateState, uuid } from './state'
import { nowIso } from './log'
import { redact } from '../lib/redact'
import { LEADING_REMINDER, cpSlice, stripMachineWrapper } from '../lib/text'
import { safeComponent as safe } from '../lib/state'

export type WakeKind = 'notification' | 'reminder' | 'none'
export type LastTask = { task_session_id: string; user_prompt: string; parent_task_id?: string; agent_type?: string; task_origin?: string
  render_variant?: string; render_control_pct?: number; interactive?: boolean; prompt_origin?: string; human_prompt_count?: number; ended_at: string; seq: number }
export const ORIGINAL_MAX = 2000, WOKEN_MAX = 600

// Pure. notification: the host's origin kind 'task-notification' when it gives one (main), else the text's start; reminder: nothing but <system-reminder> blocks.
// Not isMachinePrompt: orchestrator messages (<agent-message, <cross-session-message) stay their own task.
export function wakeKind(text: string, originKind?: string): WakeKind {
  const t = String(text ?? '')
  if (originKind !== undefined ? originKind === 'task-notification' : /^\s*(?:\[system notification|<task-notification)/i.test(t)) return 'notification'
  return t.trim() && !t.replace(LEADING_REMINDER, '') ? 'reminder' : 'none'
}
// Pure. The original is used as stored (redacted when stored); the waking part is redacted here (cut 2x first, like log.ts searchRow).
export function continuationText(original: string, waking: string, kind: 'notification' | 'reminder'): string {
  const own = stripMachineWrapper(stripMachineWrapper(waking).replace(LEADING_REMINDER, ''))
  const woken = kind === 'reminder' ? 'a system reminder' : cpSlice(redact(cpSlice(own, 2 * WOKEN_MAX)), WOKEN_MAX)
  return `Continuation of: ${cpSlice(String(original ?? ''), ORIGINAL_MAX)}\n\nWoken by: ${woken}`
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
    continuationOf: r.task_session_id, continuationSeq: r.seq + 1 }, true)
  return tsid
}
