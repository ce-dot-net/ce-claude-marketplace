// Who refused a tool call. Claude Code hands most refusals to tool.call as a tool error (isError + text), the same shape as a command that ran
// and failed; the verdict is heard earlier, at tool.check (and tool.judge in auto mode), joined by tool_use_id. Per load, bounded, flags only:
// never a reason, a rule or the input. The entry goes when the call's tool.call ends (takeCall).
// The proof a call ran: classic.PostToolUse / PostToolUseFailure for its id (both known on the floor, 2.1.311; a refusal raises neither). tool.run
// would say it too, but it is not an event on the floor: naming it refuses the whole module. Correctness DEPENDS on the host raising the post
// event before tool.call ends, as measured on 2.1.311 and 2.1.358 for a failed shell command; a later one is too late for that step (and is
// dropped: it never re-creates an entry). Where it never comes at all, an error after an ask is an ordinary failed step (as released).
// A person's "no" in the permission dialog is told apart by the host's own words (personDeclined), whatever the verdict or events.
import { sha256Hex } from './cohort'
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
// Matching is LINEAR: the window's slice is first stripped of zero-width / BOM marks and its whitespace runs (Unicode spaces, newlines)
// collapsed to one space, then searched with one plain case-insensitive literal per form (' is any apostrophe variant). No pattern with a
// repeated class next to another one: such a pattern takes seconds on a few hundred marks, and a hook that overruns its budget is skipped.
// A space of a form is optional (one optional class between literals, nothing to backtrack over): a mark that was the only separator
// between two words is gone after the strip, and the fused words still match.
// The window counts on the normalised slice, whose positions are never later than the original's: a form that begins within the first
// 400 characters of the original counts; one that begins a little later behind marks or space runs counts too (the safe side).
const ZW = '\\u200B\\u200C\\u200D\\u2060\\uFEFF'
const ZWS = new RegExp(`[${ZW}]`, 'g')
const norm = (t: string) => t.replace(ZWS, '').replace(/[\s\u0085\u180E]+/g, ' ')  // NEL and the Mongolian vowel separator are no \\s in JS
const plain = (p: string) => new RegExp([...p].map(c => c === ' ' ? '\\s?' : c === "'" ? "['\\u2019\\u2018\\u02BC\\u2032]" : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(''), 'i')
const BELT = plain(DECLINE_BELT), STARTS = DECLINE_STARTS.map(plain)
const CORRECTION_MAX = 200_000  // code units; up to 83 strings of a structured result are read, each searched whole at most once
// ponytail: the window's slice plus a 400-unit tail, so a form that begins before 400 is seen even padded by whitespace or marks; a form
// stretched past the tail by thousands of spaces is missed
const win = (t: string) => norm(t.slice(0, 2 * DECLINE_WINDOW + LONGEST))
const inWin = (rx: RegExp, t: string) => { const m = rx.exec(win(t)); return !!m && m.index < DECLINE_WINDOW }
// Not taken, on purpose: rule A reads only errored calls (in 283 real refused rows of three days every one was an error), and a structured
// result only through the bounded fields of strings() above.
export function personDeclined(...texts: unknown[]): boolean {
  const ts = texts.flatMap(strings)
  // first, and never excused: the exact stored result (zero-width marks removed, trimmed) and the belt within the window
  if (ts.some(t => (t.length <= 200 && t.replace(ZWS, '').trim() === DECLINE_RESULT) || inWin(BELT, t))) return true
  // the correction of an interrupted call excuses a fixed start, only when its string carries the belt nowhere
  // the whole-text search is bounded: a text over CORRECTION_MAX is never excused (its start, if one is in the window, closes the call)
  if (ts.some(t => t.length <= CORRECTION_MAX && t.includes(DECLINE_CORRECTION) && !BELT.test(norm(t)))) return false
  return ts.some(t => STARTS.some(rx => inWin(rx, t)))
}
// the local log's per-task counts of refusal classes (tool records' rcls): counts only, absent when none
export function refusedCounts(recs: { rcls?: string }[]): { refused?: Record<string, number> } {
  const c: Record<string, number> = {}
  for (const r of recs) if (r.rcls) c[r.rcls] = (c[r.rcls] ?? 0) + 1
  return Object.keys(c).length ? { refused: c } : {}
}
// The local log's "what failed" of one task, by the step's recovery key (lib/trace.ts stepKey: `Bash:<command family>`, `file:<redacted path>`, or the
// tool name; a record without one counts by its tool name, as taskOutcome does). failed_keys: steps that failed (not refused, not interrupted); refused_keys:
// steps with a refusal class (rcls), counted apart and never among failed, `by` = class -> count of the key's refused steps (n is their total). Per key, in
// the order it first failed / was refused: n = how often, rec = a LATER step with the same key ended ok, last = the task's last step with this key failed /
// was refused. At most KEY_CAP entries; *_n = the true number of keys when cut. Absent when none.
// k = the first 12 hex digits of SHA-256(<salt> + "\n" + "failed-keys-v1" + "\n" + <key>). salt = the data root's own random value (io/fs.ts localValue:
// `<data root>/local-salt`, its own file, never sent, 0600): the same call gives the same k in later tasks and sessions on this data root, and another k on another
// machine, so a low-variety key (a command family) cannot be guessed from a hash seen in the process list or in a shared log. No salt (the value could not
// be read or created): the entries are LEFT OUT (never an unsalted hash), only the counts failed_keys_n / refused_keys_n stay.
// The fields are written to the local relevance log only, never sent (no trace, no search, no receipt, no vote).
export const KEY_CAP = 20
export const KEY_LABEL = 'failed-keys-v1'
type KeyEntry = { k: string; n: number; rec: boolean; last: boolean; t?: number; by?: Record<string, number> }
type KeyRec = { tool: string; key?: string; failed?: boolean; denied?: true; intr?: true; seen?: true; rcls?: string; end_ms?: number }
const keyKind = (r: KeyRec) => r.rcls ? 'refused' : r.failed && !r.denied && !r.intr ? 'failed' : null
// whether the task has anything to hash: the salt is looked up only then (handlers/turn.ts)
export const hasKeys = (recs: KeyRec[]) => recs.some(r => keyKind(r) !== null)
// why: the closed word written as keys_omitted beside the counts when there is no salt ('no_salt' unless the caller knows it was 'no_random')
export function keyFields(recs: KeyRec[], salt: string | null, why: 'no_salt' | 'no_random' = 'no_salt'): {
  failed_keys?: KeyEntry[]; failed_keys_n?: number; refused_keys?: KeyEntry[]; refused_keys_n?: number; keys_omitted?: 'no_salt' | 'no_random' } {
  const groups = { failed: new Map<string, KeyEntry>(), refused: new Map<string, KeyEntry>() }
  for (const r of recs) {
    const key = r.key ?? r.tool
    const kind = keyKind(r)
    const ok = !kind && r.seen && !r.denied && !r.intr && !r.failed
    for (const [g, m] of Object.entries(groups)) {
      const e = m.get(key)
      if (g === kind) {
        const x = e ?? { k: salt ? sha256Hex(`${salt}\n${KEY_LABEL}\n${key}`).slice(0, 12) : '', n: 0, rec: false, last: true }
        x.n++; x.last = true
        if (typeof r.end_ms === 'number' && Number.isFinite(r.end_ms)) x.t = r.end_ms; else delete x.t  // the LATEST such step's end (epoch ms); no time = no t
        if (kind === 'refused') { const by = x.by ??= {}; by[r.rcls!] = (by[r.rcls!] ?? 0) + 1 }
        m.set(key, x)
      } else if (e) { e.last = false; if (ok) e.rec = true }
    }
  }
  const out: ReturnType<typeof keyFields> = {}
  for (const [g, m] of Object.entries(groups) as ['failed' | 'refused', Map<string, KeyEntry>][]) {
    if (!m.size) continue
    if (!salt) { out[`${g}_keys_n`] = m.size; out.keys_omitted = why; continue }
    out[`${g}_keys`] = [...m.values()].slice(0, KEY_CAP)
    if (m.size > KEY_CAP) out[`${g}_keys_n`] = m.size
  }
  return out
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
