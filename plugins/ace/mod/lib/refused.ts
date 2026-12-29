// Who refused a tool call. Claude Code hands most refusals to tool.call as a tool error (isError + text), the same shape as a command that ran
// and failed; the verdict is heard earlier, at tool.check (and tool.judge in auto mode), joined by tool_use_id. Per load, bounded, flags only:
// never a reason, a rule or the input. The entry goes when the call's tool.call ends (takeCall).
// tool.run (fires only for an allowed call that is about to run) is NOT heard: no glob hears it and naming it may refuse the whole module on the
// manifest floor (Claude Code 2.1.311, register.ts). So `ran` / runHeard stay unset in production, and an error after an `ask` is 'unknown'.
export type RefusedBy = 'rule' | 'hook' | 'auto' | 'ask_declined' | 'unknown'
export type CallSeen = { check?: 'allow' | 'deny' | 'ask'; rule?: true; hook?: true; plugin?: true; judgeDeny?: true; ran?: true }
type Mem = { calls?: Map<string, CallSeen> }
export const CALLS_MAX = 256

function put(L: Mem, id: unknown, f: (c: CallSeen) => void) {
  if (typeof id !== 'string' || !id) return
  const m = L.calls ??= new Map()
  const c = m.get(id) ?? {}
  f(c)
  m.delete(id); m.set(id, c)
  if (m.size > CALLS_MAX) m.delete(m.keys().next().value!)  // the oldest first: a call that never reached tool.call (another plugin's $.tool.check)
}
// tool.check: `next(e)`'s verdict (rule / hook / plugin say who wrote a deny)
export function noteCheck(L: Mem, id: unknown, r: any) {
  const d = r?.decision
  if (d !== 'allow' && d !== 'deny' && d !== 'ask') return
  put(L, id, c => { c.check = d; if (d === 'deny') { if (r.rule) c.rule = true; if (r.hook) c.hook = true; if (r.plugin) c.plugin = true } })
}
// tool.judge: only the automatic check's own deny counts (a mod's verdict carries `plugin`)
export function noteJudge(L: Mem, id: unknown, r: any) {
  if (r?.decision === 'deny' && !r.plugin) put(L, id, c => { c.judgeDeny = true })
}
export function takeCall(L: Mem, id: unknown): CallSeen | undefined {
  if (typeof id !== 'string' || !L.calls) return undefined
  const c = L.calls.get(id)
  L.calls.delete(id)
  return c
}
// at tool.call's end, for a result without `deny` (another plugin's tool.call deny is 'hook', decided by the caller). undefined = not refused.
// runHeard: tool.run was seen in this load; without it an error after an ask cannot be told from an approved command that failed -> 'unknown'.
export function refusedBy(c: CallSeen | undefined, isError: boolean, res: any, runHeard: boolean): RefusedBy | undefined {
  if (!isError || c?.ran || (res && typeof res === 'object' && res.interrupted === true)) return undefined
  if (c?.check === 'deny') return c.rule ? 'rule' : c.hook || c.plugin ? 'hook' : 'unknown'
  if (c?.judgeDeny) return 'auto'
  if (c?.check === 'ask') return runHeard ? 'ask_declined' : 'unknown'
  return runHeard ? 'unknown' : undefined
}
