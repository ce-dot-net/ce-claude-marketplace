// 8.4.21 C515: text a human types into a RUNNING turn becomes part of that task's trace (`user_messages`), at the step where it was DELIVERED.
//
// Probe (Claude Code 2.1.347 / 2.1.353, research/harness/b847/n3_lessons/step2/probe/RESULT.md): a typed text fires prompt.submit ONCE, at TYPING,
// with origin.kind 'composer' and turnId present (midTurn). Then either (case 2) it is delivered into the running turn at the next tool result, or
// (case 3, typed after the last tool result) the turn ends first and the text becomes its OWN turn: a turn.start with that text, and no second
// prompt.submit. A mod cannot tell the two apart at prompt.submit.
//
// PROOF OF DELIVERY (the only way an entry is ever attached): a MAIN tool.call of the SAME turn (L.mainTurn === the entry's turnId) that ENDED after the
// typing time. Nothing else proves it: a text that has no such tool step when the turn ends is `undelivered` (counted, never attached), and a
// turn.start that carries the waiting text drops the entry (it is that turn's own task text: no double booking).
// Not used as proof (unverified, G4): turn.step / model request events: the mod does not subscribe to events the manifest floor may lack.
// HOST PROOF (8.4.32): where the host raises `prompt.attachment` of type `queued_command` (the engine injecting a queued text into the running turn, one per
// delivered text: register.ts hears it through the `prompt.*` glob, so a floor host without the event loads the module), that event is the ONLY proof: the
// tool end proves nothing there, a text without its event stays waiting and is the task text of its own turn. A host is known to raise it once one was seen
// in this session (any origin, any loop) or on this host version in this data root (hostDelivers). Before that the tool end marks a step as before, flagged
// `inf`; the learn drops an `inf` step once the host is known (the event of an absorbed text comes before its turn ends). A host never seen raising it: today's rule.
//
// Redact FIRST (the same function as the task text), THEN cut to 2,000 code points. The buffer holds redacted, cut text only (a private 0600 write),
// bound to the running task; log rows carry counts only, never text.
import { readJson, rm, run, writePrivate } from './fs'
import { nowIso, relLog } from './log'
import { acctHome, ACCT_HOME_SH } from '../lib/sh'
import { PENDING_SCAN, type Inflight, type Load, type Sess, disabled, fullStepsEnabled, enqueue, loadTools, partialTracesAnnounced, pendingHead, pendingMatches, readState, taskAnswerEndAnnounced, userMessagesAnnounced } from './state'
import { redactSafe, redactedEmpty } from '../lib/redact'
import { type Shaped, shapeText } from '../lib/paste'
import { cps, dropTrailingSlashes, isMachinePrompt, skipReason } from '../lib/text'
import { USER_MESSAGE_TEXT_MAX, USER_MESSAGES_MAX, USER_MESSAGES_TOTAL_MAX } from '../lib/trace'
import { pendingFile } from './state'
import { sha256Hex } from '../lib/cohort'

export const userMsgFile = (s: Sess) => `${s.sdir}/user-messages-main.json`
type Entry = { task: string; turn: string; ts: number; text: string; truncated: boolean; head: string; n: number; full?: string; len?: number; step?: number; inf?: 1; hp?: 1; pasted?: number; prose?: number; tc?: number; answer_end?: string }
type Counts = { kinds: Record<string, number>; not_human: number; origin_unknown: number; machine_text: number; empty_after_redaction: number; qc_unmatched?: number }
type Buf = { entries: Entry[]; counts: Record<string, Counts> }
const emptyCounts = (): Counts => ({ kinds: {}, not_human: 0, origin_unknown: 0, machine_text: 0, empty_after_redaction: 0 })
async function readBuf($: any, s: Sess): Promise<Buf> {  // function declarations: the host follows `$` only into those
  const d = await readJson($, userMsgFile(s))
  return { entries: Array.isArray(d?.entries) ? d.entries : [], counts: d?.counts && typeof d.counts === 'object' ? d.counts : {} }
}
async function writeBuf($: any, s: Sess, b: Buf) {
  if (!b.entries.length && !Object.keys(b.counts).length) await rm($, userMsgFile(s))
  else await writePrivate($, userMsgFile(s), JSON.stringify(b))
}
async function row($: any, s: Sess, x: Record<string, unknown>) {
  await relLog($, s, { timestamp: await nowIso($), session_id: s.sessionId, ...x, source: 'mod' }).catch(() => {})
}

// CONSENT comes from a place the USER controls and a project cannot steer:
//  * `userMessages: true` in <OS account home>/.config/ace/config.json. The home is the passwd entry of the current uid (lib/sh.ts ACCT_HOME_SH), NEVER $HOME,
//    XDG_CONFIG_HOME or ACE_CONFIG_PATH: a project can set those through the env block of its settings files. Unresolvable home, missing file, malformed file or a
//    value that is not exactly true = off (fail closed). No env variable.
//  * The OPT-OUT (`userMessages: false`) is looked up in EVERY .ace/config.json from the cwd up to the git root, in the git root and in the main checkout, whatever the
//    binding source is (settings file, env, remote map, repo file, flag). A file that exists but cannot be read or parsed, or is not a JSON object, is off as well.
//    A repository can therefore never grant consent, only withdraw it. The same function serves the partial trace and the own-turn queue.
export function userMessagesConfigOn($: any, L: Load, s: Sess): Promise<boolean> { return consentOn($, L, s, 'userMessages') }
// 8.4.21 C516: the partial trace holds the SAME data as a normal trace of that task, so it needs NO opt-in: only an explicit `partialTraces: false` (the user's own
// file, or any repo .ace/config.json) switches it off; a repo can never switch it back on. A user file that exists but cannot be read or parsed, or an unresolvable
// account home, is off (the opt-out could not be honoured). The typed texts inside it stay under `userMessages: true`.
export async function partialTracesConfigOn($: any, L: Load, s: Sess): Promise<boolean> {
  const home = await accountHome($, L)
  if (!home) return false
  const f = `${home}/.config/ace/config.json`
  try {
    if (await $.fs.exists(f)) {
      const j = JSON.parse(await $.fs.read(f))
      if (!j || typeof j !== 'object' || Array.isArray(j) || ('partialTraces' in j && j.partialTraces !== true)) return false
    }
  } catch { return false }
  return !(await repoOptedOut($, L, s.cwd, 'partialTraces'))
}
async function consentOn($: any, L: Load, s: Sess, key: string): Promise<boolean> {
  const home = await accountHome($, L)
  if (!home) return false
  try { if (JSON.parse(await $.fs.read(`${home}/.config/ace/config.json`))?.[key] !== true) return false } catch { return false }
  return !(await repoOptedOut($, L, s.cwd, key))
}
export async function accountHome($: any, L: Load): Promise<string | null> {
  if (L.acctHome !== undefined) return L.acctHome
  const r = await run($, ['/bin/sh', '-c', ACCT_HOME_SH], { timeoutMs: 5000 })  // run() never throws (null on failure)
  const home = r && r.exitCode === 0 ? acctHome(r.stdout) : null
  if (home) L.acctHome = home  // a failed lookup is retried next time (never cached as "no home")
  return home
}
async function repoOptedOut($: any, L: Load, cwd: string, key: string): Promise<boolean> {
  const c: any = L.ctx
  const top: string | undefined = c?.gitRoot ?? c?.root ?? undefined
  const dirs = new Set<string>()
  let d = dropTrailingSlashes(cwd) || '/'
  for (let i = 0; i < 64; i++) {  // cwd up to the repo root (an unbound or non-git session: the cwd alone)
    dirs.add(d)
    if (!top || d === top || d === '/' || !d.startsWith(top + '/')) break
    d = d.slice(0, d.lastIndexOf('/')) || '/'
  }
  for (const x of [c?.gitRoot, c?.root, c?.mainRoot]) if (typeof x === 'string' && x) dirs.add(x)
  for (const dir of dirs) {
    const f = `${dir === '/' ? '' : dir}/.ace/config.json`
    let exists: boolean
    try { exists = await $.fs.exists(f) } catch { return true }
    if (!exists) continue
    try {
      const j = JSON.parse(await $.fs.read(f))
      if (!j || typeof j !== 'object' || Array.isArray(j) || (key === 'partialTraces' ? key in j && j[key] !== true : j[key] === false)) return true
    } catch { return true }
  }
  return false
}
// the gate of the partial trace: the server's "partial_traces" announcement AND the user's partialTraces consent AND not disabled / headless
export async function partialTracesGate($: any, L: Load, s: Sess): Promise<string | null> {
  if (await disabled($, s)) return 'disabled'
  if (L.interactive === false) return 'headless'
  if (!(await partialTracesConfigOn($, L, s))) return 'switch_off'
  if (!(await partialTracesAnnounced($, s))) return 'not_announced'
  return null
}
// the correcting prompt that dropped a deferral, shaped like any user_messages entry (null while the user_messages gate is closed or nothing of his own is left)
export async function shapeFollowUp($: any, L: Load, s: Sess, text: string): Promise<{ text: string; truncated: boolean; ts: string; answer_end?: string; pasted_chars?: number; pasted_prose_chars?: number; truncated_chars?: number } | null> {
  if (await userMessagesGate($, L, s)) return null
  const x = shape(text, await textMax($, s))
  if (!x) return null
  await noticeOnce($, s).catch(() => {})
  const end = await lastAnswerEnd($, s)  // like every entry: what was on screen when he typed
  return { text: x.text, truncated: x.truncated, ts: new Date(await $.clock.now()).toISOString(), ...(end ? { answer_end: end } : {}), ...(x.pasted ? { pasted_chars: x.pasted } : {}), ...(x.prose ? { pasted_prose_chars: x.prose } : {}), ...(x.truncated ? { truncated_chars: x.truncated_chars } : {}) }
}
// the next task's trace names the double booking: {task: the new task, with: the deferred task whose partial trace carried the same text}
export const doubleBookedFile = (s: Sess) => `${s.sdir}/double-booked.json`
export async function writeDoubleBooked($: any, s: Sess, task: string, withTask: string) { await writePrivate($, doubleBookedFile(s), JSON.stringify({ task, with: withTask })) }
export async function takeDoubleBooked($: any, s: Sess, task: string | undefined): Promise<string | undefined> {
  if (!task) return undefined
  const d = await readJson($, doubleBookedFile(s))
  if (d?.task !== task || typeof d?.with !== 'string') return undefined
  await rm($, doubleBookedFile(s))
  return d.with
}
// a machine prompt of a learned kind never replaces a deferred HUMAN task while the partial trace is on (the typed task stays the one that is learned)
export async function deferredHumanPending($: any, L: Load, s: Sess, anchor: string | null): Promise<boolean> {
  if (!anchor || (await readState($, s, 'main'))?.task_origin) return false
  return (await partialTracesGate($, L, s)) === null
}

// the one-time notice (per user, marker in the data root): what travels and how to turn it off; never any text
export const USER_MESSAGES_LINE = 'ACE: with userMessages these go redacted to the server: texts you type (into a running turn, short texts and texts of turns that are not learned; at most 8,000 characters per text), and with each of your messages the last paragraphs of Claude\'s answer before it (at most 400 characters). To turn it off: remove "userMessages" from ~/.config/ace/config.json.'
async function noticeOnce($: any, s: Sess) {
  const marker = `${s.root}/user-messages-notice-v3`  // v3: the answer paragraph goes with EVERY message (not only a complaint): seen again after the old one
  if (await $.fs.exists(marker).catch(() => true)) return
  await writePrivate($, marker, '1')
  $.ui.log(USER_MESSAGES_LINE)
}
// the privacy gates and the server's announcement: null = the field may travel. Checked when buffering and again at learn.
export async function userMessagesGate($: any, L: Load, s: Sess): Promise<string | null> {
  if (await disabled($, s)) return 'disabled'
  if (L.interactive === false) return 'headless'
  if (!(await userMessagesConfigOn($, L, s))) return 'switch_off'
  if ((await $.env.get('ACE_REJECTION_MODEL')) === '0') return 'model_off'
  if (!(await userMessagesAnnounced($, s))) return 'not_announced'
  return null
}

// full steps off: a parked trace may be replayed by the Python queue, which cuts at 2,000 without knowing tags: nothing longer is stored
async function textMax($: any, s: Sess): Promise<number> { return await fullStepsEnabled($, s) ? USER_MESSAGE_TEXT_MAX : 2000 }
// redact, mark the pastes, cut to `max` code points: lib/paste.ts. null = nothing of his own is left (only markers, punctuation, redactions): not sent
function shape(raw: string, max: number): Shaped | null {
  const x = shapeText(raw, max)
  return x.own ? x : null
}

// prompt.submit (mid-turn only, before any skip): counts every one, buffers a human text
// own: handlers/prompt.ts queues this text as the own text of the task it opens (a turn bound to no running task): its row says queued_as_own_text
export async function noteUserMessage($: any, L: Load, s: Sess, e: any, own = false): Promise<void> {
  const raw: string = typeof e.text === 'string' ? e.text : ''
  const anchor = L.turnAnchor.has(e.turnId) ? L.turnAnchor.get(e.turnId) : (await readState($, s, 'main'))?.task_session_id
  const rawKind = e.origin?.kind
  const kind = typeof rawKind === 'string' && rawKind ? rawKind.replace(/[^a-z0-9_-]/gi, '').slice(0, 40) || 'invalid' : undefined
  const gate = await userMessagesGate($, L, s)
  let reason: string | null = !anchor ? (own && !gate && shape(raw, await textMax($, s)) ? 'queued_as_own_text' : 'no_running_task')
    : kind === undefined ? 'origin_unknown'
    : kind !== 'composer' ? 'not_human'
    : e.command ? 'command' : e.isMeta ? 'meta'
    : skipReason(raw, 0, s.extraPrefixes) === 'machine_prompt' ? 'machine_text'  // extra safety: a machine wrapper stays out even with origin composer
    : null
  if (!reason && gate) reason = gate
  const now = await $.clock.now()
  const shaped = reason ? null : shape(raw, await textMax($, s))
  if (!reason && !shaped) reason = 'empty_after_redaction'
  const recs = await loadTools($, L, s, 'main').catch(() => [])
  await row($, s, { event: 'user_message_check', kept: !reason, reason, origin_kind: kind ?? null, chars_raw: [...raw].length, chars_kept: shaped ? [...shaped.text].length : 0,
    truncated: !!shaped?.truncated, truncated_chars: shaped?.truncated_chars ?? 0, pasted_chars: shaped?.pasted ?? 0, pasted_prose_chars: shaped?.prose ?? 0, steps_at_arrival: recs.length, task_session_id: anchor ?? null })
  if (!anchor || gate) return  // nothing is stored while a gate is closed
  if (shaped) await noticeOnce($, s).catch(() => {})  // before the first text is buffered
  const count = reason && ['origin_unknown', 'not_human', 'machine_text', 'empty_after_redaction'].includes(reason) ? reason as keyof Counts : null
  if (!count && !shaped) return
  await enqueue(L, userMsgFile(s), async () => {
    const b = await readBuf($, s)
    const foreign = b.entries.filter(x => x.task !== anchor).length
    b.entries = b.entries.filter(x => x.task === anchor)  // a newer task: an older one's leftovers are dropped, counted
    for (const k of Object.keys(b.counts)) if (k !== anchor) delete b.counts[k]
    if (foreign) await row($, s, { event: 'user_messages_dropped', why: 'other_task', count: foreign, task_session_id: anchor })
    const c = b.counts[anchor] ??= emptyCounts()
    if (count) { (c[count] as number)++; if (count !== 'machine_text' && count !== 'empty_after_redaction' && kind) c.kinds[kind] = (c.kinds[kind] ?? 0) + 1 }
    if (shaped && !count) { const h = pendingHead(raw, ''); const end = await lastAnswerEnd($, s); b.entries.push({ ...(end ? { answer_end: end } : {}),  task: anchor, turn: e.turnId, ts: now, text: shaped.text, truncated: shaped.truncated, head: h.head, n: h.n, full: fullOf(s, raw), len: hashForm(raw).length, ...(shaped.pasted ? { pasted: shaped.pasted } : {}), ...(shaped.prose ? { prose: shaped.prose } : {}), ...(shaped.truncated ? { tc: shaped.truncated_chars } : {}) }); L.umWait = true }
    await writeBuf($, s, b)
  })
}

// tool.call (main) ended at `endMs` with `steps` records now: every waiting entry of THIS turn that was typed before it is delivered at this step
// (a host that raises queued_command: no inference at all; one not yet known to: the step is flagged `inf`, takeUserMessages drops it once the host is known)
export function markDelivered($: any, L: Load, s: Sess, endMs: number, steps: number): Promise<void> {
  return enqueue(L, userMsgFile(s), async () => {
    if (await hostDelivers($, L, s)) return
    const b = await readBuf($, s)
    let hit = false
    for (const x of b.entries) if (x.step === undefined && x.turn === L.mainTurn && endMs > x.ts) { x.step = steps; x.inf = 1; hit = true }
    L.umWait = b.entries.some(x => x.step === undefined)
    if (hit) await writeBuf($, s, b)
  })
}

// prompt.attachment queued_command: the host injected a queued text into a running turn. It proves the host raises the event (marked for the session and,
// with a known version, for this host version), and, on main while a main turn runs, the delivery of the ONE waiting typed text OF THAT TURN it carries (the
// longest such, then the oldest), at the step count now (after the tool results it follows); that entry is flagged `hp` (its step is the event's, not a
// tool end's: the two are not comparable). The ENGINE'S REAL FRAMING IS UNVERIFIED: the typed text must be one or more WHOLE lines of the attachment text
// (a stretch starting at the text start or after a line break and ending at the text end or before one); anything else, and every attachment with a line the
// mod's machine check knows (isMachinePrompt: a notification, a peer or agent message, a reminder), proves nothing. An unmatched text is simply not proven:
// it stays waiting (a missed proof sends it once later; a false one is the fault this rule removes). Main events that prove nothing while texts of the
// running turn wait are counted (qc_unmatched, never text).
// LIMIT: the event carries no turn id, delivery id or time, and the host asks again for stored attachments on a resume or when a plugin newly hooks the type.
// A re-ask outside a running main turn, or of a text no entry of the running turn has, proves nothing; one whose text equals a text typed into the running
// turn and still waiting proves it (indistinguishable by anything the event carries).
const QC = 'host-queued-command'
async function hostVersion($: any): Promise<string | undefined> {
  try { const v = String((await $.session.version())?.version ?? '').replace(/[^0-9A-Za-z.-]/g, '').slice(0, 80); return v || undefined } catch { return undefined }  // a host without session.version
}
// read once per load (a version read and two marker checks); the load's own first event sets it true
export async function hostDelivers($: any, L: Load, s: Sess): Promise<boolean> {
  if (L.qcHost !== undefined) return L.qcHost
  const v = await hostVersion($)
  const known = await $.fs.exists(`${s.sdir}/${QC}`).catch(() => false) || (!!v && await $.fs.exists(`${s.root}/${QC}-${v}`).catch(() => false))
  return L.qcHost ??= !!known
}
// the starts of the stretches (in the hash form `text`) that are this typed text as whole lines: compared only at line starts, ending at a line end,
// at most one hash per line (bounded by PENDING_SCAN positions)
function stretches(s: Sess, x: Entry, text: string): number[] {
  const out: number[] = []
  if (!x.full || !x.len) return out
  for (let i = 0, n = 0; i + x.len <= text.length && n <= PENDING_SCAN; n++) {
    const e = i + x.len
    if ((e === text.length || text[e] === '\n') && fullOf(s, text.slice(i, e)) === x.full) out.push(i)
    const nl = text.indexOf('\n', i)
    if (nl < 0) break
    i = nl + 1
  }
  return out
}
// origin: only the engine's own delivery proves (PromptAttachmentOrigin knows engine, hook, plugin; a queued delivery is the engine's, any other or unknown kind
// proves nothing; an absent origin is the engine's as the host puts back one left out). One event may carry several waiting texts, each on its own lines:
// each is proven, the longest first, then the oldest, and a line is used once (two identical texts need two stretches).
export async function noteQueuedCommand($: any, L: Load, s: Sess, text: string, main: boolean, origin?: string): Promise<void> {
  if (!L.qcHost) {
    L.qcHost = true
    await writePrivate($, `${s.sdir}/${QC}`, '1').catch(() => {})
    const v = await hostVersion($)
    if (v) await writePrivate($, `${s.root}/${QC}-${v}`, '1').catch(() => {})
  }
  if (!main || L.mainTurn === undefined || !(await $.fs.exists(userMsgFile(s)))) return
  const machine = (origin !== undefined && origin !== 'engine') || text.split('\n').some(l => isMachinePrompt(l, s.extraPrefixes))
  const form = text.normalize('NFC').replace(/\r\n?/g, '\n')  // the hash form (len is counted in it)
  const steps = (await loadTools($, L, s, 'main').catch(() => [])).length
  await enqueue(L, userMsgFile(s), async () => {
    const b = await readBuf($, s)
    const waiting = b.entries.filter(x => (x.step === undefined || x.inf) && x.turn === L.mainTurn)
    if (!waiting.length) return
    const used: [number, number][] = []
    let hit = 0
    if (!machine) for (const x of [...waiting].sort((a, c) => (c.len ?? 0) - (a.len ?? 0) || a.ts - c.ts)) {
      const at = stretches(s, x, form).find(i => !used.some(([a, e]) => i < e && a < i + x.len!))
      if (at === undefined) continue
      used.push([at, at + x.len!]); x.step = steps; delete x.inf; x.hp = 1; hit++
    }
    if (!hit) { const c = b.counts[waiting[0]!.task] ??= emptyCounts(); c.qc_unmatched = (c.qc_unmatched ?? 0) + 1 }
    L.umWait = b.entries.some(x => x.step === undefined)
    await writeBuf($, s, b)
  })
}

// turn.start (main) with a text: a waiting text that IS this turn's text is this task's own text, not a message of the ended turn. It moves to the queue under the NEW
// task id (dropped there when that task is learned: no double booking; sent once as own_turn_unlearned when it is not). The same for a queued undelivered one.
// Its own turn proves it never arrived in the turn it was typed into, so this holds also for a text marked delivered (a call that was already running when it
// was typed and ended after it marks a step, yet the host may run it as its own turn), but only for a turn whose WHOLE trimmed text is that text (`full`, the
// sha256 of the session id and the trimmed raw text, fullOf): a later prompt that merely contains a short delivered "continue" never takes it. A text without a step keeps the head match.
// Taken from the buffer, from a learn still in flight (umInflight, taken before its self-eval: settleTyped drops it there) and from the queue (a step-marked text
// of a skipped task waits there with no task). Never re-queued under the task it was taken from (a short text with no pending slot binds its turn to that
// same task: there it stays, else that task's learn would drop it as its own text and it would be sent zero times).
// the hash is salted with the session id (a short typed secret is not guessable from the 0600 files); only compared within the session that wrote it
// The hash (only the hash: nothing stored or sent changes) is taken over Unicode NFC with line ends unified (\r\n, \r -> \n), trimmed: the same text typed
// decomposed and framed composed by the engine, or with other line ends, compares equal (a count on real transcripts: 396 of 396 absorbed texts are whole lines
// of their attachment text in that form). An entry hashed before this form (8.4.31 and older) has no `len`: never proven by an event, queued, sent once.
const hashForm = (text: string) => text.normalize('NFC').replace(/\r\n?/g, '\n').trim()
const fullOf = (s: Sess, text: string) => sha256Hex(`${s.sessionId}\n${hashForm(text)}`)
const ownTurnOf = (s: Sess, x: { step?: number; head: string; n: number; full?: string }, text: string) => x.step === undefined ? pendingMatches({ head: x.head, n: x.n }, text) : !!x.full && x.full === fullOf(s, text)
export function dropPromoted($: any, L: Load, s: Sess, text: string, task: string | null): Promise<void> {
  return enqueue(L, userMsgFile(s), async () => {
    const late: Entry[] = []
    for (const f of L.umInflight ?? []) for (const x of f.raw) if (x.step !== undefined && x.task !== task && !f.gone.has(x) && ownTurnOf(s, x, text)) { f.gone.add(x); late.push(x) }
    let moved: Rec[] = late.map(x => asRec(x, task, 'own_turn_unlearned'))
    if (await $.fs.exists(userMsgFile(s))) {
      const b = await readBuf($, s)
      const hit = b.entries.filter(x => x.task !== task && ownTurnOf(s, x, text))
      if (hit.length) {
        b.entries = b.entries.filter(x => !hit.includes(x))
        L.umWait = b.entries.some(x => x.step === undefined)
        await writeBuf($, s, b)
        moved = [...moved, ...hit.map(x => asRec(x, task, 'own_turn_unlearned'))]
      }
    }
    const q = await readQueue($, s)
    const mine = q.records.filter(r => r.from !== task && (r.source === 'midturn_undelivered' ? pendingMatches({ head: r.head, n: r.n }, text) : !r.task && !!r.turn && !!r.full && r.full === fullOf(s, text)))
    for (const r of mine) { r.task = task; r.source = 'own_turn_unlearned' }
    if (!moved.length && !mine.length) return
    q.records.push(...moved)
    await writeQueue($, s, q)
    await row($, s, { event: 'user_message_promoted', count: moved.length + mine.length })
  })
}

// proof: how the delivered ones were proven at the take (host event / tool end), tool-end steps dropped because the host is known, whether it is known
export type Proof = { proof_host_event: number; proof_tool_end: number; inf_dropped: number; host_known: boolean }
export type Taken = { entries: { after_step: number; text: string; truncated: boolean; ts: string; pasted_chars?: number; pasted_prose_chars?: number; truncated_chars?: number }[]; undelivered: number; counts: Counts; raw: Entry[]; proof: Proof } | undefined
// learn (main): take this task's entries out of the buffer (delivered ones, the undelivered count, the counters); the task's buffer is gone
export function takeUserMessages($: any, L: Load, s: Sess, task: string | undefined): Promise<Taken> {
  return enqueue(L, userMsgFile(s), async () => {
    if (!task || !(await $.fs.exists(userMsgFile(s)))) return undefined
    const b = await readBuf($, s)
    const mine = b.entries.filter(x => x.task === task), counts = b.counts[task]
    if (!mine.length && !counts) return undefined
    const known = await hostDelivers($, L, s)
    let dropped = 0
    if (known) for (const x of mine) if (x.inf) { delete x.step; delete x.inf; dropped++ }  // a tool end inferred it before the host was known: no proof
    const proof: Proof = { proof_host_event: mine.filter(x => x.hp && x.step !== undefined).length, proof_tool_end: mine.filter(x => !x.hp && x.step !== undefined).length, inf_dropped: dropped, host_known: known }
    b.entries = b.entries.filter(x => x.task !== task); delete b.counts[task]
    L.umWait = b.entries.some(x => x.step === undefined)
    await writeBuf($, s, b)
    return { entries: mine.filter(x => x.step !== undefined).sort((a, c) => a.ts - c.ts).map(x => ({ after_step: x.step!, text: x.text, truncated: x.truncated, ts: new Date(x.ts).toISOString(), ...(x.answer_end ? { answer_end: x.answer_end } : {}), ...(x.pasted ? { pasted_chars: x.pasted } : {}), ...(x.prose ? { pasted_prose_chars: x.prose } : {}), ...(x.tc ? { truncated_chars: x.tc } : {}) })),
      undelivered: mine.filter(x => x.step === undefined).length, counts: counts ?? emptyCounts(), raw: mine, proof }
  })
}

// dispatch (main): the taken texts that are still this task's: a turn that started since the take with one of them as its text took it (dropPromoted).
// fly: this learn's own tracking record (one per learn), removed here
export function settleTyped(L: Load, fly: Inflight | undefined, t: Taken): Taken {
  if (!fly) return t
  L.umInflight?.delete(fly)
  if (!t) return t
  const gone = t.raw.filter(x => fly.gone.has(x)).map(x => `${new Date(x.ts).toISOString()}\n${x.text}`)
  return gone.length ? { ...t, entries: t.entries.filter(m => !gone.includes(`${m.ts}\n${m.text}`)) } : t
}
// reap / abstain: a task that ends without a learn: its typed texts wait in the queue for the next learned trace
export async function dropUserMessages($: any, L: Load, s: Sess, task: string | undefined, why: string): Promise<void> {
  const t = await takeUserMessages($, L, s, task)
  if (t?.raw.length) await queueEntries($, L, s, t.raw, why)
}

// ---------- the bounded per-session queue (8.4.21): typed texts of turns that are not learned, and texts with no delivery proof ----------
// One 0600 file in the session dir (it survives a mod reload). A record names the task whose OWN text it is (null = none): it is dropped when that task is learned
// (it was the task text) and waits while that task is still alive. The newest 10 records / 24,000 code points are kept, the rest is counted.
export const queueFile = (s: Sess) => `${s.sdir}/user-messages-queue.json`
export type Rec = { task: string | null; from?: string; ts: number; turn?: string; text: string; truncated: boolean; head: string; n: number; full?: string; source: 'own_turn_unlearned' | 'midturn_undelivered'; pasted?: number; prose?: number; tc?: number; answer_end?: string }
type Queue = { records: Rec[]; dropped: number }
const asRec = (x: Entry, task: string | null, source: Rec['source']): Rec => ({ task, ts: x.ts, turn: x.turn, text: x.text, truncated: x.truncated, head: x.head, n: x.n, ...(x.full ? { full: x.full } : {}), source,
  ...(x.pasted ? { pasted: x.pasted } : {}), ...(x.prose ? { prose: x.prose } : {}), ...(x.tc ? { tc: x.tc } : {}), ...(x.answer_end ? { answer_end: x.answer_end } : {}) })
async function readQueue($: any, s: Sess): Promise<Queue> {
  const d = await readJson($, queueFile(s))
  return { records: Array.isArray(d?.records) ? d.records : [], dropped: Number.isInteger(d?.dropped) ? d.dropped : 0 }
}
async function writeQueue($: any, s: Sess, q: Queue) {
  const size = (r: Rec) => [...r.text].length
  q.records.sort((a, b) => a.ts - b.ts)
  // the newest record of a task still to be decided (learned = its own text, never sent from here) does not push an unlearned one out
  const counted = () => q.records.at(-1)?.task ? q.records.slice(0, -1) : q.records
  // 8.4.22: over the total, answer_end goes first (oldest first), never one of his texts
  let total = counted().reduce((n, r) => n + size(r) + [...(r.answer_end ?? '')].length, 0)
  for (const r of counted()) { if (total <= USER_MESSAGES_TOTAL_MAX) break; if (r.answer_end) { total -= [...r.answer_end].length; delete r.answer_end } }
  while (counted().length > USER_MESSAGES_MAX || (counted().length > 1 && counted().reduce((n, r) => n + size(r), 0) > USER_MESSAGES_TOTAL_MAX)) { q.records.shift(); q.dropped++ }
  if (!q.records.length && !q.dropped) await rm($, queueFile(s))
  else await writePrivate($, queueFile(s), JSON.stringify(q))
}
// the end of the newest main answer (redacted, lastParagraphs), kept only while the gate is open: what a following message reacts to
export const lastAnswerFile = (s: Sess) => `${s.sdir}/last-answer.json`
// redact the WHOLE text first: a secret spanning a blank line (a PEM key) must never be split and leak in part; then split and pick (lastParagraphs)
// 8.4.22 latency: an answer over ANSWER_TAIL characters is not redacted whole (an 800 KB answer took ~40 ms). The rule, fail-closed (null = no answer paragraph):
// trailing whitespace goes first; blank-line runs are collapsed (same paragraphs). The window starts at the first paragraph start inside the last ANSWER_TAIL
// characters and must hold at least one WHOLE paragraph before the last one (redaction context: no picked paragraph ever starts the window).
// No such break, or a block that may have begun before the window (an unclosed PEM header, an odd number of ``` fences, an indented first line): null.
const ANSWER_TAIL = 8000
function lastChars(text: string): { win: string; cut: boolean } | null {
  const s = text.trimEnd()  // not a trailing-whitespace pattern: it retried from every start inside a whitespace run that a letter ends (node 16.4 s at 100k; bun's replace skips that, its exec/test do not)
  if (s.length <= ANSWER_TAIL) return { win: s, cut: false }
  const t = s.replace(/\n[ \t\r]*(?:\n[ \t\r]*)+/g, '\n\n')
  if (t.length <= ANSWER_TAIL) return { win: t, cut: false }
  const last = t.lastIndexOf('\n\n'), br = t.indexOf('\n\n', t.length - ANSWER_TAIL)
  if (br < 0 || br >= last) return null  // the last paragraph starts before the window, or would start it
  const before = t.slice(0, br), win = t.slice(br + 2)
  if (/^[ \t]/.test(win) || before.lastIndexOf('-----BEGIN') > before.lastIndexOf('-----END') || (before.match(/^[ \t]*```/gm)?.length ?? 0) % 2) return null
  return { win, cut: true }
}
// 8.4.22: answer_end / task_answer_end = as many WHOLE paragraphs from the end as fit into ANSWER_END_PICK code points (joined with a blank line, markdown as it is),
// at least the last one; a last paragraph over that keeps its tail. The question a person answers often sits before a short sign-off line. In a cut window the
// first window paragraph is never picked (it is the redaction context of the rest).
export const ANSWER_END_PICK = 400
export function lastParagraphs(text: string): string | undefined {
  const w = lastChars(String(text ?? ''))
  if (w === null) return undefined
  const paras = redactSafe(w.win).split(/\n\s*\n/).map(x => x.trim()).filter(Boolean)
  const pool = w.cut ? paras.slice(1) : paras
  if (!pool.length) return undefined
  let end = cps(pool.at(-1)!).slice(-ANSWER_END_PICK).join(''), n = cps(end).length
  for (let i = pool.length - 2; i >= 0; i--) {
    const k = cps(pool[i]!).length + 2
    if (n + k > ANSWER_END_PICK) break
    end = pool[i] + '\n\n' + end; n += k
  }
  return end.trim() && !redactedEmpty(null, end) ? end : undefined  // only redaction markers left: nothing
}
export async function noteAnswer($: any, L: Load, s: Sess, answer: string) {
  if (await userMessagesGate($, L, s)) return
  const end = lastParagraphs(answer)
  if (end) await writePrivate($, lastAnswerFile(s), JSON.stringify({ end }))
}
// answer_end = the last VISIBLE assistant text before the typing time, of whichever turn (the running one if it already showed text): $.session.messages(), read
// at typing. Where the host has no transcript (or it shows no assistant text) the last finished main answer (noteAnswer) is used. Whether the running turn's text
// is already in messages() is not verified.
async function lastAnswerEnd($: any, s: Sess): Promise<string | undefined> {
  try {
    const list: any = await $.session.messages()
    for (let i = (list?.length ?? 0) - 1; i >= 0; i--) {
      const m = list[i]
      if (m?.role === 'assistant' && typeof m.text === 'string' && m.text.trim()) return lastParagraphs(m.text)
    }
  } catch { /* no transcript on this host */ }
  const d = await readJson($, lastAnswerFile(s))
  return typeof d?.end === 'string' && d.end ? d.end : undefined
}
// 8.4.22 trace.task_answer_end: the answer before the task's OWN prompt, taken at typing (prompt.submit) into the task state. Only with every user_messages gate open
// and the server's "task_answer_end" announcement; both are checked again at learn (handlers/turn.ts). A machine prompt has none (the caller).
export async function taskAnswerEnd($: any, L: Load, s: Sess): Promise<string | undefined> {
  return await taskAnswerEndOpen($, L, s) ? lastAnswerEnd($, s) : undefined
}
export async function taskAnswerEndOpen($: any, L: Load, s: Sess): Promise<boolean> { return !(await userMessagesGate($, L, s)) && await taskAnswerEndAnnounced($, s) }
// a typed first prompt (composer, not mid-turn): queued with its task id (null = no task, e.g. below the prompt minimum)
export async function queueOwnText($: any, L: Load, s: Sess, raw: string, task: string | null): Promise<void> {
  if (await userMessagesGate($, L, s)) return
  const x = shape(raw, await textMax($, s))
  if (!x) return
  await noticeOnce($, s).catch(() => {})
  const ts = await $.clock.now(), end = await lastAnswerEnd($, s), h = pendingHead(raw, '')
  await enqueue(L, userMsgFile(s), async () => {
    const q = await readQueue($, s)
    q.records.push({ task, ts, text: x.text, truncated: x.truncated, head: h.head, n: h.n, source: 'own_turn_unlearned', ...(x.pasted ? { pasted: x.pasted } : {}), ...(x.prose ? { prose: x.prose } : {}), ...(x.truncated ? { tc: x.truncated_chars } : {}), ...(end ? { answer_end: end } : {}) })
    await writeQueue($, s, q)
  })
}
// entries of a task that is not learned (delivered ones: own_turn_unlearned) or without delivery proof (midturn_undelivered, position unknown)
export async function queueEntries($: any, L: Load, s: Sess, entries: Entry[], why: string, from?: string): Promise<void> {  // from: the task whose own trace must not take them
  if (!entries.length) return
  await enqueue(L, userMsgFile(s), async () => {
    const q = await readQueue($, s)
    q.records.push(...entries.map(x => ({ ...asRec(x, null, x.step === undefined ? 'midturn_undelivered' : 'own_turn_unlearned'), ...(from ? { from } : {}) })))
    await writeQueue($, s, q)
  })
  const unknown = entries.filter(x => x.step === undefined).length
  if (unknown) await row($, s, { event: 'user_messages_queued_position_unknown', why, count: unknown })
}
// the learn of `task` takes what waits: its own text is dropped (it is the task text), records of a still alive task stay
export function takeQueue($: any, L: Load, s: Sess, task: string | undefined): Promise<{ entries: any[]; dropped: number } | undefined> {
  return enqueue(L, userMsgFile(s), async () => {
    if (!(await $.fs.exists(queueFile(s)))) return undefined
    const q = await readQueue($, s)
    const alive = new Set<unknown>([(await readState($, s, 'main'))?.task_session_id])
    const pend = await readJson($, pendingFile(s))
    try { alive.add(JSON.parse(pend?.state ?? 'null')?.task_session_id) } catch { /* no pending id */ }
    const own = q.records.filter(r => task && r.task === task)
    const take = q.records.filter(r => !own.includes(r) && !(r.task && alive.has(r.task)) && !(task && r.from === task))
    const dropped = q.dropped
    q.records = q.records.filter(r => !own.includes(r) && !take.includes(r))
    q.dropped = 0
    await writeQueue($, s, q)
    return { dropped, entries: take.map(r => ({ ...(r.source === 'midturn_undelivered' ? { position_unknown: true } : { after_step: 0 }), text: r.text, truncated: r.truncated, ts: new Date(r.ts).toISOString(), source: r.source,
      ...(r.turn ? { turn_id: r.turn } : {}), ...(r.pasted ? { pasted_chars: r.pasted } : {}), ...(r.prose ? { pasted_prose_chars: r.prose } : {}), ...(r.tc ? { truncated_chars: r.tc } : {}), ...(r.answer_end ? { answer_end: r.answer_end } : {}) })) }
  })
}
// a PARKED learn takes nothing from the queue, but the task's own prompt is in the parked trace as its task text: its record goes
export function dropOwnRecords($: any, L: Load, s: Sess, task: string): Promise<void> {
  return enqueue(L, userMsgFile(s), async () => {
    if (!(await $.fs.exists(queueFile(s)))) return
    const q = await readQueue($, s)
    q.records = q.records.filter(r => r.task !== task)
    await writeQueue($, s, q)
  })
}
// (b) a deferred task stored at session end keeps its typed texts while consent is on: already redacted and cut, the same limits; consent off = nothing
export async function snapshotTyped($: any, L: Load, s: Sess, task: string): Promise<{ entries: Entry[]; records: Rec[]; dropped: number } | undefined> {
  if (await userMessagesGate($, L, s)) return undefined
  const q = await readQueue($, s), entries = (await readBuf($, s)).entries.filter(x => x.task === task)
  return entries.length || q.records.length ? { entries, records: q.records, dropped: q.dropped } : undefined
}
export async function restoreTyped($: any, L: Load, s: Sess, t: any): Promise<void> {
  if (!t || (await userMessagesGate($, L, s))) return  // consent withdrawn meanwhile: the texts go with the file
  await enqueue(L, userMsgFile(s), async () => {
    const b = await readBuf($, s), q = await readQueue($, s)
    if (Array.isArray(t.entries)) b.entries.push(...t.entries)
    if (Array.isArray(t.records)) q.records.push(...t.records)
    q.dropped += Number.isInteger(t.dropped) ? t.dropped : 0
    await writeBuf($, s, b)
    await writeQueue($, s, q)
  })
}
// session end: what never travelled is counted (no text)
export async function countUnsent($: any, s: Sess): Promise<void> {
  const n = (await readQueue($, s)).records.length + (await readBuf($, s)).entries.length
  if (n) await row($, s, { event: 'user_messages_unsent_at_end', count: n })
}
// every attached text is a note (no complaint label: typed words are not judged here). 8.4.22: a note keeps its answer_end only while the server
// announces task_answer_end (`notesEnd`, checked by the caller at learn): a server without it never sees answer_end.
export const withKinds = (entries: any[], notesEnd = false): any[] => entries.map(({ answer_end, ...rest }) => ({ ...rest, kind: 'note', ...(notesEnd && answer_end ? { answer_end } : {}) }))
