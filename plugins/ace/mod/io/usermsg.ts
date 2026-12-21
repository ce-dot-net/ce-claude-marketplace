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
import { readJson, rm, writePrivate } from './fs'
import { nowIso, relLog } from './log'
import { type Load, type Sess, disabled, enqueue, loadTools, pendingHead, pendingMatches, readState, userMessagesAnnounced } from './state'
import { redact, redactedEmpty } from '../lib/redact'
import { cps, skipReason } from '../lib/text'
import { USER_MESSAGE_TEXT_MAX } from '../lib/trace'

export const userMsgFile = (s: Sess) => `${s.sdir}/user-messages-main.json`
type Entry = { task: string; turn: string; ts: number; text: string; truncated: boolean; head: string; n: number; step?: number }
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

// The setting: `userMessages: true` in the repo's .ace/config.json (the binding file the session was bound from; no env variable). Default off.
// Limit: a session bound from settings.json / the remote map has no such file: off.
async function configOn($: any, L: Load): Promise<boolean> {
  const c: any = L.ctx
  if (!c?.bound || c.source !== 'repo_file' || typeof c.path !== 'string' || !c.path) return false
  try { return JSON.parse(await $.fs.read(c.path))?.userMessages === true } catch { return false }
}
// the privacy gates and the server's announcement: null = the field may travel. Checked when buffering and again at learn.
export async function userMessagesGate($: any, L: Load, s: Sess): Promise<string | null> {
  if (await disabled($, s)) return 'disabled'
  if (L.interactive === false) return 'headless'
  if (!(await configOn($, L))) return 'switch_off'
  if ((await $.env.get('ACE_REJECTION_MODEL')) === '0') return 'model_off'
  if (!(await userMessagesAnnounced($, s))) return 'not_announced'
  return null
}

// redact, then cut; never ends inside a [redacted...] marker
export function shape(raw: string): { text: string; truncated: boolean } | null {
  const red = redact(raw)
  if (!red.trim() || redactedEmpty(raw, red)) return null
  const c = cps(red)
  if (c.length <= USER_MESSAGE_TEXT_MAX) return { text: red, truncated: false }
  let cut = c.slice(0, USER_MESSAGE_TEXT_MAX).join('')
  const open = cut.lastIndexOf('[')
  if (open >= 0 && !cut.includes(']', open) && /^\[redacted(?::[^\]\s]*)?\]/.test(red.slice(open))) cut = cut.slice(0, open)
  return { text: cut, truncated: true }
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
    truncated: !!shaped?.truncated, steps_at_arrival: recs.length, task_session_id: anchor ?? null })
  if (!anchor || gate) return  // nothing is stored while a gate is closed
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
    if (shaped && !count) { const h = pendingHead(raw, ''); b.entries.push({ task: anchor, turn: e.turnId, ts: now, text: shaped.text, truncated: shaped.truncated, head: h.head, n: h.n }); L.umWait = true }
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

export type Taken = { entries: { after_step: number; text: string; truncated: boolean; ts: string }[]; undelivered: number; counts: Counts } | undefined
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
    return { entries: mine.filter(x => x.step !== undefined).sort((a, c) => a.ts - c.ts).map(x => ({ after_step: x.step!, text: x.text, truncated: x.truncated, ts: new Date(x.ts).toISOString() })),
      undelivered: mine.filter(x => x.step === undefined).length, counts: counts ?? emptyCounts() }
  })
}

// reap / abstain: a task that ends without a learn takes its buffer with it (counted)
export async function dropUserMessages($: any, L: Load, s: Sess, task: string | undefined, why: string): Promise<void> {
  const t = await takeUserMessages($, L, s, task)
  if (t && (t.entries.length || t.undelivered)) await row($, s, { event: 'user_messages_dropped', why, count: t.entries.length + t.undelivered, task_session_id: task ?? null })
}
