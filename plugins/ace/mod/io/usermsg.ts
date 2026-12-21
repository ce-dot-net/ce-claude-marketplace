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
//
// Redact FIRST (the same function as the task text), THEN cut to 2,000 code points. The buffer holds redacted, cut text only (a private 0600 write),
// bound to the running task; log rows carry counts only, never text.
import { readJson, rm, run, writePrivate } from './fs'
import { nowIso, relLog } from './log'
import { acctHome, ACCT_HOME_SH } from '../lib/sh'
import { type Load, type Sess, disabled, enqueue, loadTools, partialTracesAnnounced, pendingHead, pendingMatches, readState, userMessagesAnnounced } from './state'
import { redact, redactedEmpty } from '../lib/redact'
import { cps, skipReason } from '../lib/text'
import { USER_MESSAGE_TEXT_MAX } from '../lib/trace'

export const userMsgFile = (s: Sess) => `${s.sdir}/user-messages-main.json`
type Entry = { task: string; turn: string; ts: number; text: string; truncated: boolean; head: string; n: number; step?: number; pasted?: number; prose?: number; tc?: number }
type Counts = { kinds: Record<string, number>; not_human: number; origin_unknown: number; machine_text: number; empty_after_redaction: number }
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
// 8.4.21: the partial trace for deferred tasks shares the rule with its own key family member `partialTraces`
export function partialTracesConfigOn($: any, L: Load, s: Sess): Promise<boolean> { return consentOn($, L, s, 'partialTraces') }
async function consentOn($: any, L: Load, s: Sess, key: string): Promise<boolean> {
  const home = await accountHome($, L)
  if (!home) return false
  try { if (JSON.parse(await $.fs.read(`${home}/.config/ace/config.json`))?.[key] !== true) return false } catch { return false }
  return !(await repoOptedOut($, L, s.cwd, key))
}
async function accountHome($: any, L: Load): Promise<string | null> {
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
  let d = cwd.replace(/\/+$/, '') || '/'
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
      if (!j || typeof j !== 'object' || Array.isArray(j) || j[key] === false) return true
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
export async function shapeFollowUp($: any, L: Load, s: Sess, text: string): Promise<{ text: string; truncated: boolean; ts: string; pasted_chars?: number; pasted_prose_chars?: number; truncated_chars?: number } | null> {
  if (await userMessagesGate($, L, s)) return null
  const x = shape(text)
  if (!x) return null
  await noticeOnce($, s).catch(() => {})
  return { text: x.text, truncated: x.truncated, ts: new Date(await $.clock.now()).toISOString(), ...(x.pasted ? { pasted_chars: x.pasted } : {}), ...(x.prose ? { pasted_prose_chars: x.prose } : {}), ...(x.truncated ? { truncated_chars: x.truncated_chars } : {}) }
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
export const USER_MESSAGES_LINE = 'ACE: Texte, die du in einen laufenden Turn tippst, gehen geschwärzt (höchstens 8.000 Zeichen je Text) mit der Aufgabe zur Bewertung an den Server. Ausschalten: "userMessages" aus ~/.config/ace/config.json entfernen.'
async function noticeOnce($: any, s: Sess) {
  const marker = `${s.root}/user-messages-notice`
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

// Pasted blocks. Two layers behind ONE function (markPastes):
//  layer 1: Claude Code writes a paste into the transcript as <pasted_content id="..">..</pasted_content>; when the event text carries that tag, ONLY the tagged blocks are pastes.
//  layer 2 (text without the tag): a fenced ``` block, or a run of 6+ consecutive lines that look like console / code / stack-trace output (the heuristic of
//  research/.../step2/lengths2.py paste_chars).
// A pasted block that reads as HIS OWN SENTENCES (dictation arrives as a paste) stays his text (counted in pasted_prose_chars); code, logs and output become ONE marker
// `[pasted block, N chars]` at the same position (counted in pasted_chars). Not verified: whether the mod's prompt.submit text carries the tag (a probe is running).
// ponytail: layer 2 is a line-shape heuristic (indented `at x (`, `File "`, `$ `, box drawing, diff headers, a line over 160 chars): a long pasted prose line inside a run counts as paste.
// the real shape (probe 2026-12): open <pasted_content id="N">, close </pasted_content id="N"> (the close tag carries the id too); a missing close tag runs to the end of the text
const TAG = /<pasted_content\b[^>]*>([\s\S]*?)(?:<\/pasted_content\b[^>]*>|$)/g
const FENCE = /```[\s\S]*?```/g
const PASTE_LINE = /^\s*(\$ |[A-Za-z_.]+Error|Traceback|at \S+ \(|\s+at |File "|[a-z]+@[a-z-]+[: ]|[│├└┌─┐┘]|\d+\s*[|:]\s|diff --git|@@ |[+-]{3} )/
const PASTE_MARK = (n: number) => `[pasted block, ${n} chars]`
// prose test (THE threshold): at least 5 words and fewer than 8 % of the characters are symbols or digits (code, paths, brackets, operators, numbers); a ``` block is never prose.
// False positives (read as prose, kept): a log or output made of plain words ("Starting server ... done"), a pasted chat message. False negatives (replaced): his own
// pasted sentences with many URLs / paths / version numbers (>= 8 % symbols and digits), and very short pastes (< 5 words).
export const PROSE_MAX_SYMBOL_SHARE = 0.08, PROSE_MIN_WORDS = 5
export function isProse(block: string): boolean {
  if (block.includes('```')) return false
  const n = [...block].length, words = (block.match(/\p{L}+/gu) ?? []).length
  const sym = (block.match(/[\d{}[\]()<>=;/\\|_*#$@~^&%+`"']/g) ?? []).length
  return words >= PROSE_MIN_WORDS && n > 0 && sym / n < PROSE_MAX_SYMBOL_SHARE
}
export function markPastes(text: string): { text: string; pasted: number; prose: number } {
  let pasted = 0, prose = 0
  const mark = (s: string) => { pasted += [...s].length; return PASTE_MARK([...s].length) }
  if (TAG.test(text)) {
    TAG.lastIndex = 0
    return { text: text.replace(TAG, (_m, inner: string) => isProse(inner) ? (prose += [...inner].length, inner) : mark(inner)), pasted, prose }
  }
  const out: string[] = []
  let block: string[] = []
  const flush = () => { if (block.length >= 6) out.push(mark(block.join('\n'))); else out.push(...block); block = [] }
  for (const seg of text.replace(FENCE, m => mark(m)).split('\n')) {
    if (PASTE_LINE.test(seg) || seg.length > 160) block.push(seg); else { flush(); out.push(seg) }
  }
  flush()
  return { text: out.join('\n'), pasted, prose }
}
const MARKER_AT = /^\[(?:redacted(?::[^\]\s]*)?|pasted block, \d+ chars)\]/
// redact FIRST, then mark pastes, then cut to 8,000 code points; the cut never ends inside a marker
export function shape(raw: string): { text: string; truncated: boolean; truncated_chars: number; pasted: number; prose: number } | null {
  const red = redact(raw)
  if (!red.trim() || redactedEmpty(raw, red)) return null
  const { text: marked, pasted, prose } = markPastes(red)
  // nothing but markers and punctuation left: no words of his own
  if (!/[\p{L}\p{N}]/u.test(marked.replace(/\[(?:redacted(?::[^\]\s]*)?|pasted block, \d+ chars)\]/g, ' '))) return null
  const c = cps(marked)
  if (c.length <= USER_MESSAGE_TEXT_MAX) return { text: marked, truncated: false, truncated_chars: 0, pasted, prose }
  let cut = c.slice(0, USER_MESSAGE_TEXT_MAX).join('')
  const open = cut.lastIndexOf('[')
  if (open >= 0 && !cut.includes(']', open) && MARKER_AT.test(marked.slice(open))) cut = cut.slice(0, open)
  return { text: cut, truncated: true, truncated_chars: c.length - cps(cut).length, pasted, prose }
}

// prompt.submit (mid-turn only, before any skip): counts every one, buffers a human text
export async function noteUserMessage($: any, L: Load, s: Sess, e: any): Promise<void> {
  const raw: string = typeof e.text === 'string' ? e.text : ''
  const anchor = L.turnAnchor.has(e.turnId) ? L.turnAnchor.get(e.turnId) : (await readState($, s, 'main'))?.task_session_id
  const rawKind = e.origin?.kind
  const kind = typeof rawKind === 'string' && rawKind ? rawKind.replace(/[^a-z0-9_-]/gi, '').slice(0, 40) || 'invalid' : undefined
  let reason: string | null = !anchor ? 'no_running_task'
    : kind === undefined ? 'origin_unknown'
    : kind !== 'composer' ? 'not_human'
    : e.command ? 'command' : e.isMeta ? 'meta'
    : skipReason(raw, 0, s.extraPrefixes) === 'machine_prompt' ? 'machine_text'  // extra safety: a machine wrapper stays out even with origin composer
    : null
  const gate = await userMessagesGate($, L, s)
  if (!reason && gate) reason = gate
  const now = await $.clock.now()
  const shaped = reason ? null : shape(raw)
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
    if (shaped && !count) { const h = pendingHead(raw, ''); b.entries.push({ task: anchor, turn: e.turnId, ts: now, text: shaped.text, truncated: shaped.truncated, head: h.head, n: h.n, ...(shaped.pasted ? { pasted: shaped.pasted } : {}), ...(shaped.prose ? { prose: shaped.prose } : {}), ...(shaped.truncated ? { tc: shaped.truncated_chars } : {}) }); L.umWait = true }
    await writeBuf($, s, b)
  })
}

// tool.call (main) ended at `endMs` with `steps` records now: every waiting entry of THIS turn that was typed before it is delivered at this step
export function markDelivered($: any, L: Load, s: Sess, endMs: number, steps: number): Promise<void> {
  return enqueue(L, userMsgFile(s), async () => {
    const b = await readBuf($, s)
    let hit = false
    for (const x of b.entries) if (x.step === undefined && x.turn === L.mainTurn && endMs > x.ts) { x.step = steps; hit = true }
    L.umWait = b.entries.some(x => x.step === undefined)
    if (hit) await writeBuf($, s, b)
  })
}

// turn.start (main) with a text: a waiting entry that is this turn's own text is no message of the ended turn
export function dropPromoted($: any, L: Load, s: Sess, text: string): Promise<void> {
  return enqueue(L, userMsgFile(s), async () => {
    if (!(await $.fs.exists(userMsgFile(s)))) return
    const b = await readBuf($, s)
    const keep = b.entries.filter(x => x.step !== undefined || !pendingMatches({ head: x.head, n: x.n }, text))
    if (keep.length === b.entries.length) return
    const count = b.entries.length - keep.length
    b.entries = keep
    L.umWait = keep.some(x => x.step === undefined)
    await writeBuf($, s, b)
    await row($, s, { event: 'user_message_promoted', count })
  })
}

export type Taken = { entries: { after_step: number; text: string; truncated: boolean; ts: string; pasted_chars?: number; pasted_prose_chars?: number; truncated_chars?: number }[]; undelivered: number; counts: Counts } | undefined
// learn (main): take this task's entries out of the buffer (delivered ones, the undelivered count, the counters); the task's buffer is gone
export function takeUserMessages($: any, L: Load, s: Sess, task: string | undefined): Promise<Taken> {
  return enqueue(L, userMsgFile(s), async () => {
    if (!task || !(await $.fs.exists(userMsgFile(s)))) return undefined
    const b = await readBuf($, s)
    const mine = b.entries.filter(x => x.task === task), counts = b.counts[task]
    if (!mine.length && !counts) return undefined
    b.entries = b.entries.filter(x => x.task !== task); delete b.counts[task]
    L.umWait = b.entries.some(x => x.step === undefined)
    await writeBuf($, s, b)
    return { entries: mine.filter(x => x.step !== undefined).sort((a, c) => a.ts - c.ts).map(x => ({ after_step: x.step!, text: x.text, truncated: x.truncated, ts: new Date(x.ts).toISOString(), ...(x.pasted ? { pasted_chars: x.pasted } : {}), ...(x.prose ? { pasted_prose_chars: x.prose } : {}), ...(x.tc ? { truncated_chars: x.tc } : {}) })),
      undelivered: mine.filter(x => x.step === undefined).length, counts: counts ?? emptyCounts() }
  })
}

// reap / abstain: a task that ends without a learn takes its buffer with it (counted)
export async function dropUserMessages($: any, L: Load, s: Sess, task: string | undefined, why: string): Promise<void> {
  const t = await takeUserMessages($, L, s, task)
  if (t && (t.entries.length || t.undelivered)) await row($, s, { event: 'user_messages_dropped', why, count: t.entries.length + t.undelivered, task_session_id: task ?? null })
}
