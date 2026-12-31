// classic.UserPromptSubmit / Stop / SubagentStop: the session title and the background-task deferral (turn.complete carries
// neither). They only record; turn.complete is the ONE place that learns (8.4.12), so a seat where classic.* is filtered (the built-in
// managed-settings guard: Team/Enterprise) learns the same, without the deferral.
import { type HookArgs, type Load } from '../io/state'
import { noteRan } from '../lib/refused'

// Never clobber a custom /rename or --name title.
export async function classicUserPromptSubmit($: HookArgs<'classic.UserPromptSubmit'>[0], L: Load, e: any, next: HookArgs<'classic.UserPromptSubmit'>[2]) {
  const r = await next(e)
  return L.pendingTitle && !e.session_title ? { ...r, sessionTitle: L.pendingTitle } : r
}

// classic.PostToolUse / PostToolUseFailure: the proof a call ran (lib/refused.ts noteRan, the id only); input and result pass through unchanged
export async function classicPostTool(L: Load, e: any, next: (e: any) => Promise<any>) {
  try { noteRan(L, e?.tool_use_id) } catch { /* never breaks the event */ }
  return next(e)
}
export async function classicStop($: HookArgs<'classic.Stop'>[0], L: Load, e: any, next: HookArgs<'classic.Stop'>[2]) {
  // the entries themselves (id as a string, null when it has none): which running helper is the task's own is decided at its turn end (handlers/turn.ts)
  L.stopBg = Array.isArray(e.background_tasks) ? e.background_tasks.filter((b: any) => b && typeof b === 'object')
    .map((b: any) => ({ id: b.id === undefined || b.id === null || b.id === '' ? null : String(b.id), type: String(b.type), status: String(b.status) })) : null
  return next(e)
}

export async function classicSubagentStop($: HookArgs<'classic.SubagentStop'>[0], L: Load, e: any, next: HookArgs<'classic.SubagentStop'>[2]) {
  return next(e)
}
