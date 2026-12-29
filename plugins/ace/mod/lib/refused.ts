// Who refused a tool call. Claude Code hands most refusals to tool.call as a tool error (isError + text), the same shape as a command that ran
// and failed; the verdict is heard earlier, at tool.check (and tool.judge in auto mode), joined by tool_use_id. Per load, bounded, flags only:
// never a reason, a rule or the input. The entry goes when the call's tool.call ends (takeCall).
// The proof a call ran: classic.PostToolUse / PostToolUseFailure for its id (both known on the floor, 2.1.311; a refusal raises neither). tool.run
// would say it too, but it is not an event on the floor: naming it refuses the whole module. Correctness DEPENDS on the host raising the post
// event before tool.call ends, as measured on 2.1.311 and 2.1.358 for a failed shell command; a later one is too late for that step (and is
// dropped: it never re-creates an entry). Where it never comes at all, an error after an ask is an ordinary failed step (as released).
// A person's "no" in the permission dialog is told apart by the host's own words (personDeclined), whatever the verdict or events.
export type RefusedBy = 'rule' | 'hook' | 'auto' | 'ask_declined' | 'ask_unapproved' | 'unknown'
// Claude Code's fixed sentences for a call a person declined (dialog, plan rejection), read from the binaries of 2.1.311 and 2.1.358.
// The model reads the sentence (tool.call r.text); the transcript stores DECLINE_RESULT (r.result).
export const DECLINE_STARTS = ["The user doesn't want to proceed with this tool use", 'Permission for this tool use was denied',
  "The user doesn't want to take this action right now", 'The agent proposed a plan that was rejected by the user'] as const
export const DECLINE_RESULT = 'User rejected tool use'  // the exact stored result (trimmed)
export const DECLINE_BELT = 'the user said:'  // any letter case: what precedes a typed reason
// a form counts only when it BEGINS within the first 400 characters (index 0..399; it may run past the edge): a wrapper in front cannot hide it,
// an ordinary failed command that merely quotes it further down (a log search, a test's output) keeps its text
export const DECLINE_WINDOW = 400
// an interrupted call that DID run (it was stopped while running): not a refusal. It excuses a fixed START only: the exact stored result and
// the belt (a person's typed words) close the call even beside it
export const DECLINE_CORRECTION = 'Correction to the text above: this call was stopped while running'
const LONGEST = Math.max(DECLINE_BELT.length, ...DECLINE_STARTS.map(x => x.length))
const DECLINE_FIELDS = ['text', 'content', 'error', 'message'] as const
const DECLINE_ITEMS = 20
// the strings a structured result carries, bounded: its string items, its string fields above, one level into a `content` array (20 items each)
function strings(v: unknown): string[] {
  if (typeof v === 'string') return [v]
  const fields = (o: any) => o && typeof o === 'object' && !Array.isArray(o) ? DECLINE_FIELDS.map(k => o[k]).filter((x): x is string => typeof x === 'string') : []
  const items = (a: unknown) => Array.isArray(a) ? a.slice(0, DECLINE_ITEMS) : []
  return [...items(v).flatMap(x => typeof x === 'string' ? [x] : fields(x)), ...fields(v),
    ...items((v as any)?.content).flatMap(x => typeof x === 'string' ? [x] : fields(x))]
}
export function personDeclined(...texts: unknown[]): boolean {
  const ts = texts.flatMap(strings)
  const at = (i: number) => i >= 0 && i < DECLINE_WINDOW
  const win = (t: string) => t.slice(0, DECLINE_WINDOW - 1 + LONGEST).replace(/\u2019/g, "'")
  if (ts.some(t => t.trim() === DECLINE_RESULT || at(win(t).toLowerCase().indexOf(DECLINE_BELT)))) return true
  if (ts.some(t => t.includes(DECLINE_CORRECTION))) return false
  return ts.some(t => DECLINE_STARTS.some(x => at(win(t).indexOf(x))))
}
// the local log's per-task counts of refusal classes (tool records' rcls): counts only, absent when none
export function refusedCounts(recs: { rcls?: string }[]): { refused?: Record<string, number> } {
  const c: Record<string, number> = {}
  for (const r of recs) if (r.rcls) c[r.rcls] = (c[r.rcls] ?? 0) + 1
  return Object.keys(c).length ? { refused: c } : {}
}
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
// A person's decline (personDeclined on text / result) wins over everything: 'ask_declined', the closed form.
// ran: the call ran and failed, an ordinary failed step. An allow (or no verdict) is never refused: an allowed call's own error keeps its text.
// An ask nobody approved otherwise: 'ask_unapproved' (text kept). postSeen false (no post event ever heard in this load): an error after an ask
// cannot be told from an approved command that failed -> an ordinary failed step (undefined), as released.
export function refusedBy(c: CallSeen | undefined, isError: boolean, res: any, postSeen: boolean, text?: unknown): RefusedBy | undefined {
  if (!isError) return undefined
  if (personDeclined(text, res)) return 'ask_declined'
  if (c?.ran || (res && typeof res === 'object' && res.interrupted === true)) return undefined
  if (c?.check === 'deny') return c.plugin ? 'hook' : c.rule ? 'rule' : c.hook ? 'hook' : 'unknown'  // a plugin first: the caller's closed form
  if (c?.check === 'ask' && c.judgeDeny) return 'auto'
  if (c?.check === 'ask') return postSeen ? 'ask_unapproved' : undefined
  return undefined
}
