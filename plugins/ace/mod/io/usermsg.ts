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
import { ANSWER_END_MAX, USER_MESSAGE_TEXT_MAX, USER_MESSAGES_MAX, USER_MESSAGES_TOTAL_MAX } from '../lib/trace'
import { rejectionProbe } from '../lib/evidence'
import { classifyRejection, rejectionMinConf } from '../lib/rejection'
import { pendingFile } from './state'

export const userMsgFile = (s: Sess) => `${s.sdir}/user-messages-main.json`
type Entry = { task: string; turn: string; ts: number; text: string; truncated: boolean; head: string; n: number; step?: number; pasted?: number; prose?: number; tc?: number; answer_end?: string }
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
export const USER_MESSAGES_LINE = 'ACE: Mit userMessages gehen geschwärzt an den Server: Texte, die du tippst (in einen laufenden Turn, kurze Texte und Texte von Turns, die nicht gelernt werden), und bei einer Beschwerde das Ende der Antwort, auf die sie sich bezieht (je Text höchstens 8.000 Zeichen). Ausschalten: "userMessages" aus ~/.config/ace/config.json entfernen.'
async function noticeOnce($: any, s: Sess) {
  const marker = `${s.root}/user-messages-notice-v2`  // v2: the line now names the queued texts and the answer end: seen again after the old one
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
const TAG = /<pasted_content\b([^>]*)>([\s\S]*?)(?:<\/pasted_content\b[^>]*>|$)/g
const ANY_TAG = /<\/?pasted_content\b[^>]*>/g
const tagsOf = (x: string) => (x.match(ANY_TAG) ?? []).join('|')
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
    // kept PROSE stays marked exactly as Claude Code writes it (server rule: a quote is the person's only outside the mark); a missing close tag is added
    return { text: text.replace(TAG, (_m, attrs: string, inner: string) => isProse(inner) ? (prose += [...inner].length, `<pasted_content${attrs}>${inner}</pasted_content${attrs}>`) : mark(inner)), pasted, prose }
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
// the first n code points without half a marker or half a tag at the end
function cleanCut(marked: string, n: number): string {
  let cut = cps(marked).slice(0, n).join('')
  const open = cut.lastIndexOf('[')
  if (open >= 0 && !cut.includes(']', open) && MARKER_AT.test(marked.slice(open))) cut = cut.slice(0, open)
  const lt = cut.lastIndexOf('<')
  if (lt >= 0 && !cut.includes('>', lt) && /^<\/?pasted_content\b/.test(marked.slice(lt))) cut = cut.slice(0, lt)
  return cut
}
// the cut to `max` code points: it never leaves an unclosed paste. Inside one, the inner text is shortened and the matching close tag re-added WITHIN the limit; a paste
// that would keep no inner text goes whole. kept = how many code points of the text survived (the re-added tag not counted).
export function cutMarked(marked: string, max: number): { text: string; kept: number } {
  let n = max
  for (;;) {
    const cut = cleanCut(marked, n)
    const tags = [...cut.matchAll(ANY_TAG)], last = tags.at(-1)
    if (!last || last[0].startsWith('</')) return { text: cut, kept: cps(cut).length }
    const close = `</pasted_content${/^<pasted_content\b([^>]*)>/.exec(last[0])![1]}>`
    const room = max - cps(close).length
    if (cps(cut).length > room) { n = room; continue }
    if (cut.length === last.index! + last[0].length) { const before = cut.slice(0, last.index); return { text: before, kept: cps(before).length } }
    return { text: cut + close, kept: cps(cut).length }
  }
}
// redact FIRST, then mark pastes, then cut to 8,000 code points; the cut never ends inside a marker
export function shape(raw: string): { text: string; truncated: boolean; truncated_chars: number; pasted: number; prose: number } | null {
  let red = redact(raw), before = 0
  // redaction ran over a tag (a `password:` in front of a paste eats it): never send half a mark. Every paste becomes the marker BEFORE redacting instead.
  if (tagsOf(red) !== tagsOf(raw)) red = redact(raw.replace(TAG, (_m, _a: string, inner: string) => { before += [...inner].length; return PASTE_MARK([...inner].length) }))
  if (!red.trim() || redactedEmpty(raw, red)) return null
  const done = markPastes(red)
  const marked = done.text, prose = done.prose, pasted = done.pasted + before
  // nothing but markers and punctuation left: no words of his own
  if (!/[\p{L}\p{N}]/u.test(marked.replace(ANY_TAG, ' ').replace(/\[(?:redacted(?::[^\]\s]*)?|pasted block, \d+ chars)\]/g, ' '))) return null
  const c = cps(marked)
  if (c.length <= USER_MESSAGE_TEXT_MAX) return { text: marked, truncated: false, truncated_chars: 0, pasted, prose }
  const { text, kept } = cutMarked(marked, USER_MESSAGE_TEXT_MAX)
  return { text, truncated: true, truncated_chars: c.length - kept, pasted, prose }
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
    if (shaped && !count) { const h = pendingHead(raw, ''); const end = await lastAnswerEnd($, s); b.entries.push({ ...(end ? { answer_end: end } : {}),  task: anchor, turn: e.turnId, ts: now, text: shaped.text, truncated: shaped.truncated, head: h.head, n: h.n, ...(shaped.pasted ? { pasted: shaped.pasted } : {}), ...(shaped.prose ? { prose: shaped.prose } : {}), ...(shaped.truncated ? { tc: shaped.truncated_chars } : {}) }); L.umWait = true }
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

// turn.start (main) with a text: a waiting text that IS this turn's text is this task's own text, not a message of the ended turn. It moves to the queue under the NEW
// task id (dropped there when that task is learned: no double booking; sent once as own_turn_unlearned when it is not). The same for a queued undelivered one.
export function dropPromoted($: any, L: Load, s: Sess, text: string, task: string | null): Promise<void> {
  return enqueue(L, userMsgFile(s), async () => {
    let moved: Rec[] = []
    if (await $.fs.exists(userMsgFile(s))) {
      const b = await readBuf($, s)
      const hit = b.entries.filter(x => x.step === undefined && pendingMatches({ head: x.head, n: x.n }, text))
      if (hit.length) {
        b.entries = b.entries.filter(x => !hit.includes(x))
        L.umWait = b.entries.some(x => x.step === undefined)
        await writeBuf($, s, b)
        moved = hit.map(x => asRec(x, task, 'own_turn_unlearned'))
      }
    }
    const q = await readQueue($, s)
    const mine = q.records.filter(r => r.source === 'midturn_undelivered' && pendingMatches({ head: r.head, n: r.n }, text))
    for (const r of mine) { r.task = task; r.source = 'own_turn_unlearned' }
    if (!moved.length && !mine.length) return
    q.records.push(...moved)
    await writeQueue($, s, q)
    await row($, s, { event: 'user_message_promoted', count: moved.length + mine.length })
  })
}

export type Taken = { entries: { after_step: number; text: string; truncated: boolean; ts: string; pasted_chars?: number; pasted_prose_chars?: number; truncated_chars?: number }[]; undelivered: number; counts: Counts; raw: Entry[] } | undefined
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
    return { entries: mine.filter(x => x.step !== undefined).sort((a, c) => a.ts - c.ts).map(x => ({ after_step: x.step!, text: x.text, truncated: x.truncated, ts: new Date(x.ts).toISOString(), ...(x.answer_end ? { answer_end: x.answer_end } : {}), ...(x.pasted ? { pasted_chars: x.pasted } : {}), ...(x.prose ? { pasted_prose_chars: x.prose } : {}), ...(x.tc ? { truncated_chars: x.tc } : {}) })),
      undelivered: mine.filter(x => x.step === undefined).length, counts: counts ?? emptyCounts(), raw: mine }
  })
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
export type Rec = { task: string | null; from?: string; ts: number; turn?: string; text: string; truncated: boolean; head: string; n: number; source: 'own_turn_unlearned' | 'midturn_undelivered'; pasted?: number; prose?: number; tc?: number; answer_end?: string }
type Queue = { records: Rec[]; dropped: number }
const asRec = (x: Entry, task: string | null, source: Rec['source']): Rec => ({ task, ts: x.ts, turn: x.turn, text: x.text, truncated: x.truncated, head: x.head, n: x.n, source,
  ...(x.pasted ? { pasted: x.pasted } : {}), ...(x.prose ? { prose: x.prose } : {}), ...(x.tc ? { tc: x.tc } : {}), ...(x.answer_end ? { answer_end: x.answer_end } : {}) })
async function readQueue($: any, s: Sess): Promise<Queue> {
  const d = await readJson($, queueFile(s))
  return { records: Array.isArray(d?.records) ? d.records : [], dropped: Number.isInteger(d?.dropped) ? d.dropped : 0 }
}
async function writeQueue($: any, s: Sess, q: Queue) {
  const size = (r: Rec) => [...r.text].length + [...(r.answer_end ?? '')].length
  q.records.sort((a, b) => a.ts - b.ts)
  // the newest record of a task still to be decided (learned = its own text, never sent from here) does not push an unlearned one out
  const counted = () => q.records.at(-1)?.task ? q.records.slice(0, -1) : q.records
  while (counted().length > USER_MESSAGES_MAX || (counted().length > 1 && counted().reduce((n, r) => n + size(r), 0) > USER_MESSAGES_TOTAL_MAX)) { q.records.shift(); q.dropped++ }
  if (!q.records.length && !q.dropped) await rm($, queueFile(s))
  else await writePrivate($, queueFile(s), JSON.stringify(q))
}
// the last paragraph of the newest main answer (redacted), kept only while the gate is open: what a following complaint hits
export const lastAnswerFile = (s: Sess) => `${s.sdir}/last-answer.json`
// redact the WHOLE text first: a secret spanning a blank line (a PEM key) must never be split and leak in part; then split, take the last paragraph, cut
function lastParagraph(text: string): string | undefined {
  const para = redact(String(text ?? '')).split(/\n\s*\n/).map(x => x.trim()).filter(Boolean).pop() ?? ''
  const end = cps(para).slice(-ANSWER_END_MAX).join('')
  return end.trim() ? end : undefined
}
export async function noteAnswer($: any, L: Load, s: Sess, answer: string) {
  if (await userMessagesGate($, L, s)) return
  const end = lastParagraph(answer)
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
      if (m?.role === 'assistant' && typeof m.text === 'string' && m.text.trim()) return lastParagraph(m.text)
    }
  } catch { /* no transcript on this host */ }
  const d = await readJson($, lastAnswerFile(s))
  return typeof d?.end === 'string' && d.end ? d.end : undefined
}
// a typed first prompt (composer, not mid-turn): queued with its task id (null = no task, e.g. below the prompt minimum)
export async function queueOwnText($: any, L: Load, s: Sess, raw: string, task: string | null): Promise<void> {
  if (await userMessagesGate($, L, s)) return
  const x = shape(raw)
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
// kind of every entry, with the EXISTING rejection detector: the phrase probe, else the model judge under its own gates (ACE_REJECTION_MODEL, headless, sink).
// A complaint keeps answer_end; a note does not carry it.
export async function withKinds($: any, L: Load, entries: any[]): Promise<any[]> {
  const model = L.interactive !== false && (await $.env.get('ACE_REJECTION_MODEL')) !== '0' && !(await $.env.get('ACE_TRACE_SINK'))?.trim()
  const minConf = rejectionMinConf(await $.env.get('ACE_REJECTION_MIN_CONF'))
  return Promise.all(entries.map(async m => {
    const probe = rejectionProbe(m.text)
    let complaint = !!probe.matched
    if (!complaint && model && !probe.tooLong) {
      const v = await classifyRejection($, m.text, m.answer_end ?? '', minConf)
      complaint = v.reject === true && v.conf !== null && v.conf >= minConf
    }
    const { answer_end, ...rest } = m
    return complaint ? { ...rest, kind: 'complaint', ...(answer_end ? { answer_end } : {}) } : { ...rest, kind: 'note' }
  }))
}
