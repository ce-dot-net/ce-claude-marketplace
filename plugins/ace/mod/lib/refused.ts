// Who refused a tool call. Claude Code hands most refusals to tool.call as a tool error (isError + text), the same shape as a command that ran
// and failed; the verdict is heard earlier, at tool.check (and tool.judge in auto mode), joined by tool_use_id. Per load, bounded, flags only:
// never a reason, a rule or the input. The entry goes when the call's tool.call ends (takeCall).
// The proof a call ran: classic.PostToolUse / PostToolUseFailure for its id (both known on the floor, 2.1.311; a refusal raises neither). tool.run
// would say it too, but it is not an event on the floor: naming it refuses the whole module. Correctness DEPENDS on the host raising the post
// event before tool.call ends, as measured on 2.1.311 and 2.1.358 for a failed shell command; a later one is too late for that step (and is
// dropped: it never re-creates an entry). Where it never comes at all, an error after an ask is 'unknown', without text (the safe side).
export type RefusedBy = 'rule' | 'hook' | 'auto' | 'ask_declined' | 'unknown'
export type CallSeen = { check?: 'allow' | 'deny' | 'ask'; rule?: true; hook?: true; plugin?: true; judgeDeny?: true; ran?: true }
type Mem = { calls?: Map<string, CallSeen>; postSeen?: boolean; callsEnded?: Set<string> }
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
  // the last verdict wins: its flags replace the earlier ones (ran and a judge deny stay: they come from other events). A new call of an ended id starts over.
  if (typeof id === 'string') L.callsEnded?.delete(id)
  put(L, id, c => { delete c.rule; delete c.hook; delete c.plugin; c.check = d; if (d === 'deny') { if (r.rule) c.rule = true; if (r.hook) c.hook = true; if (r.plugin) c.plugin = true } })
}
// tool.judge: only the automatic check's own deny counts (a mod's verdict carries `plugin`)
export function noteJudge(L: Mem, id: unknown, r: any) {
  if (r?.decision === 'deny' && !r.plugin) put(L, id, c => { c.judgeDeny = true })
}
// classic.PostToolUse / PostToolUseFailure: only the id is read. postSeen: this load has heard one (a host that raises them)
export function noteRan(L: Mem, id: unknown) {
  L.postSeen = true
  if (typeof id === 'string' && L.callsEnded?.has(id)) return  // a post event after the call ended leaves nothing behind
  put(L, id, c => { c.ran = true })
}
export function takeCall(L: Mem, id: unknown): CallSeen | undefined {
  if (typeof id !== 'string') return undefined
  L.calls ??= new Map()
  const c = L.calls.get(id)
  L.calls.delete(id)
  const e = L.callsEnded ??= new Set()
  e.add(id)
  if (e.size > CALLS_MAX) e.delete(e.values().next().value!)
  return c
}
// at tool.call's end, for a result without `deny` (another plugin's tool.call deny is 'hook', decided by the caller). undefined = not refused.
// ran: the call ran and failed, an ordinary failed step. An allow (or no verdict) is never refused: an allowed call's own error keeps its text.
// postSeen false (no post event ever heard in this load): an error after an ask cannot be told from an approved command that failed -> 'unknown'.
export function refusedBy(c: CallSeen | undefined, isError: boolean, res: any, postSeen: boolean): RefusedBy | undefined {
  if (!isError || c?.ran || (res && typeof res === 'object' && res.interrupted === true)) return undefined
  if (c?.check === 'deny') return c.plugin ? 'hook' : c.rule ? 'rule' : c.hook ? 'hook' : 'unknown'  // a plugin first: the caller's closed form
  if (c?.check === 'ask' && c.judgeDeny) return 'auto'
  if (c?.check === 'ask') return postSeen ? 'ask_declined' : 'unknown'
  return undefined
}
