// Render cohort (salted sha256 bucket), trace variant label, server switches (render_full_pct, feedback_downvote).
// Pure: no `$`, no I/O.

// ---------- render_cohort (salt "render:", same bucket as ace_pattern_render) ----------
export function sha256Hex(text: string): string {
  const bytes: number[] = []
  for (const ch of text) { // UTF-8
    const c = ch.codePointAt(0)!
    if (c < 0x80) bytes.push(c)
    else if (c < 0x800) bytes.push(0xc0 | c >> 6, 0x80 | c & 63)
    else if (c < 0x10000) bytes.push(0xe0 | c >> 12, 0x80 | c >> 6 & 63, 0x80 | c & 63)
    else bytes.push(0xf0 | c >> 18, 0x80 | c >> 12 & 63, 0x80 | c >> 6 & 63, 0x80 | c & 63)
  }
  const K: number[] = [], H: number[] = []
  const frac = (x: number) => ((x - Math.floor(x)) * 2 ** 32) | 0
  for (let p = 2, n = 0; n < 64; p++) {
    let prime = true
    for (let d = 2; d * d <= p; d++) if (p % d === 0) { prime = false; break }
    if (!prime) continue
    if (n < 8) H.push(frac(Math.sqrt(p)))
    K.push(frac(Math.cbrt(p))); n++
  }
  const len = bytes.length
  bytes.push(0x80)
  while (bytes.length % 64 !== 56) bytes.push(0)
  for (let i = 7; i >= 0; i--) bytes.push(i >= 4 ? 0 : (len * 8) >>> (i * 8) & 255)
  const rr = (x: number, n: number) => (x >>> n) | (x << (32 - n))
  for (let o = 0; o < bytes.length; o += 64) {
    const w: number[] = []
    for (let i = 0; i < 64; i++) {
      if (i < 16) w[i] = bytes[o + 4 * i]! << 24 | bytes[o + 4 * i + 1]! << 16 | bytes[o + 4 * i + 2]! << 8 | bytes[o + 4 * i + 3]!
      else {
        const a = w[i - 15]!, b = w[i - 2]!
        w[i] = (w[i - 16]! + (rr(a, 7) ^ rr(a, 18) ^ a >>> 3) + w[i - 7]! + (rr(b, 17) ^ rr(b, 19) ^ b >>> 10)) | 0
      }
    }
    let [a, b, c, d, e, f, g, h] = H as [number, number, number, number, number, number, number, number]
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25)) + ((e & f) ^ (~e & g)) + K[i]! + w[i]!) | 0
      const t2 = ((rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0
    }
    ;[a, b, c, d, e, f, g, h].forEach((v, i) => { H[i] = (H[i]! + v) | 0 })
  }
  return H.map(v => (v >>> 0).toString(16).padStart(8, '0')).join('')
}

const pyInt = (v: string | undefined, dflt: number): number | null => {
  if (v === undefined) return dflt
  return /^\s*[+-]?\d+\s*$/.test(v) ? parseInt(v, 10) : null
}
export type Cohort = 'control' | 'budget'
// §31: the trace label is 'budget' | 'control' (stripped, lowercase); anything else is unknown -> undefined (OMIT). 8.4.5: the full
// arm is gone; a task whose state still says 'full' keeps that historical label (handlers/turn.ts learn), nothing new draws it.
export const normalizeVariant = (v: unknown): 'budget' | 'control' | undefined => {
  const t = typeof v === 'string' ? v.trim().toLowerCase() : ''
  return t === 'budget' || t === 'control' ? t : undefined
}
// §31: the variant stored at render time, normalized; never recomputed, never defaulted (a missing label = unknown).
// without a stored label the conversation's arm (server request 2026-11-02) comes from io/state.ts conversationArm (handlers/turn.ts learn)
// ace_pattern_render.render_arm (§31): control below the control share, else budget. 8.4.5: no full arm (ACE_RENDER_FULL_PCT)
// and no compact arm (ACE_AB_COMPACT_PCT) any more; the retiring Python chain still reads both. No conversation id -> budget.
// The control share applied (trace render_control_pct): invalid or negative -> 0 = off, clamped to 100.
export const appliedControlPct = (env: Record<string, string | undefined>): number => {
  const ctrl = pyInt(env.ACE_AB_CONTROL_PCT, 0)
  return ctrl === null || ctrl < 0 ? 0 : Math.min(ctrl, 100)
}
export function renderCohort(sid: string | undefined, env: Record<string, string | undefined>): Cohort {
  if (!sid) return 'budget'
  return parseInt(sha256Hex('render:' + sid).slice(0, 8), 16) % 100 < appliedControlPct(env) ? 'control' : 'budget'
}

// Server control share (search response render_control_pct, int 0-100), persisted per binding {pct, at, org, project}; < 7 days.
export const RENDER_CONTROL_PCT_FILE = 'render-control-pct.json'
export const serverControlPct = (resp: any): number | undefined => validPct(resp?.render_control_pct) ? resp.render_control_pct : undefined
export const storedControlPct = (text: string | undefined, nowMs: number): number | undefined => storedPct(text, nowMs)

// A stored server switch is used while < 7 days old. A stored share {pct, at (epoch s), org, project}: an int 0-100.
const SWITCH_MAX_AGE_S = 7 * 86400
const validPct = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 100
function storedPct(text: string | undefined, nowMs: number): number | undefined {
  try {
    const d = JSON.parse(text as string)
    return validPct(d?.pct) && typeof d.at === 'number' && nowMs / 1000 - d.at < SWITCH_MAX_AGE_S ? d.pct : undefined
  } catch { return undefined }
}

// User rejection as a downvote on the NEXT main task's trace (ace_feedback.py, same list: parity test). A human main
// Server gate for the downvote: search response feedback_downvote (bool), persisted {on, at}; < 7 days; default off.
export const FEEDBACK_DOWNVOTE_FILE = 'feedback-downvote.json'
export const serverDownvote = (resp: any): boolean | undefined => typeof resp?.feedback_downvote === 'boolean' ? resp.feedback_downvote : undefined
export function storedDownvote(text: string | undefined, nowMs: number): boolean {
  try { const d = JSON.parse(text as string); return d?.on === true && typeof d.at === 'number' && nowMs / 1000 - d.at < SWITCH_MAX_AGE_S } catch { return false }
}
// 8.4.3 server-side follow-up judging. Search response followup_judging: exactly "shadow" -> 'shadow' (send trace.followup AND keep
// the client vote), exactly true -> 'live' (trace.followup, no client vote), any other present value -> 'off', absent -> undefined
// (a real server answer without the key withdraws it: io/state.ts stores 'off'). Stored {mode, at, org, project}; only 'shadow' / 'live'
// for THIS org/project, younger than 7 days and not from the future (5 min skew) count; anything else is off. No env knob.
// 8.4.3 (review 2): ONE file per org/project (a short hash of org + NUL + project, no plain names), so a search of project B can never
// switch project A. The pre-hash global files (followup-judging.json, feedback-unresolved.json) are never read: they count as off.
const bindingHash = (org: string | null | undefined, project: string) => sha256Hex(`${org ?? ''}\0${project}`).slice(0, 16)
// 8.4.5: EVERY server switch file is per org/project the same way: <name>-<binding hash>.json, the body carries {org, project}
// (io/state.ts readSwitch / writeSwitch), so B's search never changes A's render shares, vote gates or kill switches.
export const switchFileFor = (file: string, org: string | null | undefined, project: string) => file.replace(/\.json$/, `-${bindingHash(org, project)}.json`)
export const FOLLOWUP_FILE = 'followup-judging.json', UNRESOLVED_FILE = 'feedback-unresolved.json'
// A capability whose MEANING depends on the reader's plugin version is stored under a name that carries the WRITER's version and read only under the
// reader's own (<name>-v<version>-<binding hash>.json): action_trigger (8.4.24-8.4.26 run a blocking action search, the server announces it to >= 8.4.27
// only) and applied_evidence (8.4.26/27 send the class `declared`, 8.4.28 three declared classes). The old name is written only by old sessions.
// Named limit: weak_rejection's vote scope changed in 8.4.28 too, but the Python trace queue reads weak-rejection-<hash>.json by that name: left as it is.
export const VERSIONED_SWITCHES = new Set(['action-trigger.json', 'applied-evidence.json'])
const SAFE_VERSION = /^[0-9A-Za-z.+-]{1,32}$/
export const switchName = (file: string, org: string | null | undefined, project: string, version: string | undefined) =>
  switchFileFor(VERSIONED_SWITCHES.has(file) ? file.replace(/\.json$/, `-v${version && SAFE_VERSION.test(version) ? version : '0.0.0'}.json`) : file, org, project)
// 8.4.5 vote_scope: the search response's `supports` array lists "vote_scope" when the server reads feedback.vote_scope. Same rules as
// feedback_unresolved (stored {on, at, org, project} per binding; storedUnresolved reads it). No env knob. An automatic vote on the shown set needs it.
export const VOTE_SCOPE_FILE = 'vote-scope.json'
export const serverVoteScope = (resp: any): boolean | undefined => !resp || typeof resp !== 'object' || !('supports' in resp) ? undefined : Array.isArray(resp.supports) && resp.supports.includes('vote_scope')
// 8.4.21 C515 user_messages: the search response's `supports` array lists "user_messages" when the server reads trace.user_messages. Same rules as
// vote_scope (stored {on, at, org, project} per binding, read by storedUnresolved). No env knob; the local setting is the key userMessages in .ace/config.json (io/usermsg.ts).
export const USER_MESSAGES_FILE = 'user-messages.json'
export const PARTIAL_TRACES_FILE = 'partial-traces.json'
// 8.4.21: supports contains "partial_traces": the server takes a trace with partial_deferred: true (outcome unknown). Same rules as vote_scope.
export const serverPartialTraces = (resp: any): boolean | undefined => !resp || typeof resp !== 'object' || !('supports' in resp) ? undefined : Array.isArray(resp.supports) && resp.supports.includes('partial_traces')
export const serverUserMessages = (resp: any): boolean | undefined => !resp || typeof resp !== 'object' || !('supports' in resp) ? undefined : Array.isArray(resp.supports) && resp.supports.includes('user_messages')
// 8.4.22: supports contains "task_answer_end": the server reads trace.task_answer_end. Same rules as user_messages (and it needs that gate too).
export const TASK_ANSWER_END_FILE = 'task-answer-end.json'
export const serverTaskAnswerEnd = (resp: any): boolean | undefined => !resp || typeof resp !== 'object' || !('supports' in resp) ? undefined : Array.isArray(resp.supports) && resp.supports.includes('task_answer_end')
// 8.4.24: supports contains "action_trigger": the server answers the extra search at the first relevant tool step (body origin "action"). Same rules as user_messages; no env knob.
export const ACTION_TRIGGER_FILE = 'action-trigger.json'
export const serverActionTrigger = (resp: any): boolean | undefined => !resp || typeof resp !== 'object' || !('supports' in resp) ? undefined : Array.isArray(resp.supports) && resp.supports.includes('action_trigger')
// 8.4.25: supports contains "show_receipt": the server takes POST /retrieval/{id}/shown (rc187). Same rules as action_trigger; no env knob.
export const SHOW_RECEIPT_FILE = 'show-receipt.json'
export const serverShowReceipt = (resp: any): boolean | undefined => !resp || typeof resp !== 'object' || !('supports' in resp) ? undefined : Array.isArray(resp.supports) && resp.supports.includes('show_receipt')
// supports contains "applied_evidence": the server reads trace.applied_evidence (log id -> declared_own | declared_bare | declared_task | self_eval | mentioned | token, lib/declare.ts). Same rules as show_receipt; no env knob.
export const APPLIED_EVIDENCE_FILE = 'applied-evidence.json'
export const serverAppliedEvidence = (resp: any): boolean | undefined => !resp || typeof resp !== 'object' || !('supports' in resp) ? undefined : Array.isArray(resp.supports) && resp.supports.includes('applied_evidence')
// supports contains "weak_rejection": the server takes a downvote with detect_source 'model_weak' (a Haiku reject verdict below the strong gate; declared ids only). Same rules; no env knob.
export const WEAK_REJECTION_FILE = 'weak-rejection.json'
export const serverWeakRejection = (resp: any): boolean | undefined => !resp || typeof resp !== 'object' || !('supports' in resp) ? undefined : Array.isArray(resp.supports) && resp.supports.includes('weak_rejection')
// weak_rejection is a vote switch: it counts only while younger than the vote age limit (6 h), not the 7 days of the other switches (a stale announcement must not let a weak vote go out)
export const WEAK_REJECTION_MAX_AGE_S = 6 * 3600
export function storedWeakRejection(text: string | undefined, nowMs: number): boolean {
  try { const d = JSON.parse(text as string), age = typeof d?.at === 'number' ? nowMs / 1000 - d.at : NaN; return d?.on === true && age < WEAK_REJECTION_MAX_AGE_S && age > -300 } catch { return false }
}
export type FollowupMode = 'off' | 'shadow' | 'live'
export const serverFollowup = (resp: any): FollowupMode | undefined => !resp || typeof resp !== 'object' || !('followup_judging' in resp) ? undefined
  : resp.followup_judging === 'shadow' ? 'shadow' : resp.followup_judging === true ? 'live' : 'off'
const FOLLOWUP_SKEW_S = 300
// 8.4.3 unresolved votes: search response feedback_unresolved, exactly true = on; any other present value = false; absent = undefined
// (io/state.ts then stores false: a real answer without the key is off). Stored {on, at, org, project}, same rules as followup_judging.
export const serverUnresolved = (resp: any): boolean | undefined => !resp || typeof resp !== 'object' || !('feedback_unresolved' in resp) ? undefined : resp.feedback_unresolved === true
// the text comes from io/state.ts readSwitch (the bind check is there)
export function storedUnresolved(text: string | undefined, nowMs: number): boolean {
  try {
    const d = JSON.parse(text as string), age = typeof d?.at === 'number' ? nowMs / 1000 - d.at : NaN
    return d?.on === true && age < SWITCH_MAX_AGE_S && age > -FOLLOWUP_SKEW_S
  } catch { return false }
}
export function storedFollowup(text: string | undefined, nowMs: number): FollowupMode {
  try {
    const d = JSON.parse(text as string), age = typeof d?.at === 'number' ? nowMs / 1000 - d.at : NaN
    return (d?.mode === 'shadow' || d?.mode === 'live') && age < SWITCH_MAX_AGE_S && age > -FOLLOWUP_SKEW_S ? d.mode : 'off'
  } catch { return 'off' }
}
// Round 5 kill switch: search response full_steps (bool), persisted {on, at}, < 7 days. The server can only switch full steps
// OFF: a missing, broken, stale or non-bool file keeps them on (plugin_data_dir.stored_full_steps, same rule).
export const FULL_STEPS_FILE = 'full-steps.json'
export const serverFullSteps = (resp: any): boolean | 'invalid' | undefined =>
  !resp || typeof resp !== 'object' || !('full_steps' in resp) ? undefined : typeof resp.full_steps === 'boolean' ? resp.full_steps : 'invalid'
export function storedFullSteps(text: string | undefined, nowMs: number): boolean {
  try { const d = JSON.parse(text as string); return !(d?.on === false && typeof d.at === 'number' && nowMs / 1000 - d.at < SWITCH_MAX_AGE_S) } catch { return true }
}
// Upvote gate: search response feedback_upvote (bool) when the server sends one, persisted {on, at}, < 7 days. undefined = the
// server never sent it (or it is stale): no switch of its own, the upvote then follows the downvote gate (io/state.ts upvoteEnabled).
export const FEEDBACK_UPVOTE_FILE = 'feedback-upvote.json'
export const serverUpvote = (resp: any): boolean | undefined => typeof resp?.feedback_upvote === 'boolean' ? resp.feedback_upvote : undefined
export function storedUpvote(text: string | undefined, nowMs: number): boolean | undefined {
  try { const d = JSON.parse(text as string); return typeof d?.on === 'boolean' && typeof d.at === 'number' && nowMs / 1000 - d.at < SWITCH_MAX_AGE_S ? d.on : undefined } catch { return undefined }
}

// 8.1.4 client_policy (DORMANT until the server sends it): plugin_data_dir.valid_client_policy / client_policy_state,
// same rules (shared cases: tests-fixtures/client-policy). A search response MAY carry a top-level object
// client_policy {min_plugin_version, recommended_plugin_version, message, url}, stored as {policy, at (epoch s)}, < 7 days.
export const CLIENT_POLICY_FILE = 'client-policy.json'
export const CLIENT_POLICY_KEYS = ['min_plugin_version', 'recommended_plugin_version', 'message', 'url'] as const
const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/
const POLICY_TEXT_MAX = 200
// Cc, Cf, Zl, Zp (controls, bidi/zero-width/BOM, line/paragraph separators): refused, never stripped
const POLICY_BAD_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u
export function validClientPolicy(v: unknown): { policy: Record<string, string> } | { why: string } {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { why: 'not_an_object' }
  const out: Record<string, string> = {}
  for (const k of CLIENT_POLICY_KEYS) {
    if (!(k in (v as any))) continue
    const x = (v as any)[k]
    if (typeof x !== 'string' || [...x].length > POLICY_TEXT_MAX || POLICY_BAD_CHARS.test(x)) return { why: 'bad_' + k }  // code points, as Python len
    if (k.endsWith('_version') && !VERSION_RE.test(x)) return { why: 'bad_' + k }
    if (k === 'url' && (!x.startsWith('https://') || /[\s"'<>\\`]/.test(x))) return { why: 'bad_' + k }
    out[k] = x
  }
  return { policy: out }
}
const ver = (v: unknown): number[] | null => typeof v === 'string' && VERSION_RE.test(v) ? v.split('.').map(Number) : null
const below = (a: number[], b: number[]) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]!; return false }
export function storedClientPolicy(text: string | undefined, nowMs: number): Record<string, string> | undefined {
  try {
    const d = JSON.parse(text as string), v = validClientPolicy(d?.policy)
    return 'policy' in v && typeof d.at === 'number' && nowMs / 1000 - d.at < SWITCH_MAX_AGE_S ? v.policy : undefined
  } catch { return undefined }
}
export function clientPolicyState(text: string | undefined, version: string, nowMs: number): 'min' | 'recommended' | undefined {
  const pol = storedClientPolicy(text, nowMs), mine = ver(version)
  if (!pol || !mine) return undefined
  const mn = ver(pol.min_plugin_version), rec = ver(pol.recommended_plugin_version)
  if (mn && below(mine, mn)) return 'min'
  if (rec && below(mine, rec)) return 'recommended'
  return undefined
}
export const clientPolicyBand = (text: string | undefined, version: string, nowMs: number): string | undefined =>
  clientPolicyState(text, version, nowMs) === 'min' ? `ACE ${version} ist zu alt, bitte /plugin update ausführen` : undefined
export function clientPolicyLine(text: string | undefined, version: string, nowMs: number): string | undefined {
  const st = clientPolicyState(text, version, nowMs), pol = storedClientPolicy(text, nowMs)
  if (!st || !pol) return undefined
  if (st === 'min') return `update   ACE ${version} ist zu alt (min ${pol.min_plugin_version}), bitte /plugin update ausführen`
  return `update   ACE ${version} · empfohlen ${pol.recommended_plugin_version}${pol.message ? `: ${pol.message}` : ''}${pol.url ? ` · ${pol.url}` : ''}`
}
