// classic.UserPromptSubmit / Stop / SubagentStop: the session title, the Stop effort and the background-task deferral (turn.complete carries
// none of them). They only record; turn.complete is the ONE place that learns (8.4.12), so a seat where classic.* is filtered (the built-in
// managed-settings guard: Team/Enterprise) learns the same, without effort and without the deferral.
import { type HookArgs, type Load } from '../io/state'
import { delegatedRunning } from '../lib/trace'
import { noteRan } from '../lib/refused'

export const effortOf = (e: any): unknown => e.effort && typeof e.effort === 'object' ? e.effort.level : e.effort

// Never clobber a custom /rename or --name title.
export async function classicUserPromptSubmit($: HookArgs<'classic.UserPromptSubmit'>[0], L: Load, e: any, next: HookArgs<'classic.UserPromptSubmit'>[2]) {
  const r = await next(e)
  return L.pendingTitle && !e.session_title ? { ...r, sessionTitle: L.pendingTitle } : r
}

// turn.complete carries no effort; Stop does.
// classic.PostToolUse / PostToolUseFailure: the proof a call ran (lib/refused.ts noteRan, the id only); input and result pass through unchanged
export async function classicPostTool(L: Load, e: any, next: (e: any) => Promise<any>) {
  try { noteRan(L, e?.tool_use_id) } catch { /* never breaks the event */ }
  return next(e)
}
export async function classicStop($: HookArgs<'classic.Stop'>[0], L: Load, e: any, next: HookArgs<'classic.Stop'>[2]) {
  const raw = effortOf(e)
  if (typeof raw === 'string' && raw) L.stopEffort = raw
  L.stopDefer = delegatedRunning(e.background_tasks) ? (e.background_tasks as any[]).map(b => String(b?.type)) : null
  return next(e)
}

export async function classicSubagentStop($: HookArgs<'classic.SubagentStop'>[0], L: Load, e: any, next: HookArgs<'classic.SubagentStop'>[2]) {
  const raw = effortOf(e)
  if (typeof raw === 'string' && raw && e.agent_id) L.agentEffort.set(e.agent_id, raw)
  return next(e)
}
