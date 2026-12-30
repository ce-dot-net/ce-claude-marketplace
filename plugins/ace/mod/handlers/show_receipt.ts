// The show receipt: on every context delivery (and on "nothing shown": control arm, fully filtered, no rows) ONE small queue entry per retrieval_id, sent by io/receipt_queue.ts.
// Independent of the learn trace. Never throws, never waits for the send.
import { drainReceipts, receiptBase, receiptDir, receiptNames, receiptRow, RECEIPT_MAX } from '../io/receipt_queue'
import { readJson, writePrivate } from '../io/fs'
import { type Load, type Sess, disabled, enqueue, showReceiptAnnounced } from '../io/state'
import { pyDumps } from '../lib/pyjson'
import { logIdsOf } from '../lib/state'
import { isUuid } from '../lib/trace'

export type Origin = 'prompt' | 'agent' | 'late' | 'action' | 'command'
// ids/rlog: what was DELIVERED (the render's ids and their retrieval_log_ids); none = nothing shown. logIds: the same already as log ids (/ace-search).
export type Note = { rid: unknown; origin: Origin; ids?: string[]; rlog?: Record<string, number>; logIds?: unknown[]; delivered?: number; tsid?: string }
// The gates, without a process start: null = no receipt at all (switch off, disabled, sink, a failed search); skip = a row says why it is never sent; else the
// receipt to write (positive safe integer log ids, never more than delivered).
export type Prepared = { origin: Origin; rid: string; ids: number[]; tsid?: string; skip?: 'no_uuid' | 'no_log_ids' }
export async function prepareReceipt($: any, s: Sess, a: Note): Promise<Prepared | null> {
  try {
    if (!await showReceiptAnnounced($, s) || await disabled($, s) || (await $.env.get('ACE_TRACE_SINK'))?.trim()) return null
    if (typeof a.rid !== 'string' || !a.rid) return null  // a failed search has none
    if (!isUuid(a.rid)) return { origin: a.origin, rid: a.rid, ids: [], skip: 'no_uuid' }  // the server answers 422 to anything else: never sent
    const delivered = a.delivered ?? a.ids?.length ?? 0
    const ids = [...new Set((a.logIds ?? logIdsOf(a.ids ?? [], a.rlog ?? {})).filter((x): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0))].slice(0, delivered)
    if (delivered > 0 && !ids.length) return { origin: a.origin, rid: a.rid, ids: [], skip: 'no_log_ids' }  // shown, but no exact ids: no false "nothing shown"
    return { origin: a.origin, rid: a.rid, ids, ...(a.tsid ? { tsid: a.tsid } : {}) }
  } catch { return null }
}
// the entry and its row. callId (byCall): a hook call's own note (handlers settle it): its rows carry the retrieval id and a same pair already queued says
// `duplicate`, so every such note ends in exactly one row (the doctor's unwritten count). True = past the gates (the point where the drain starts).
async function writeReceipt($: any, L: Load, s: Sess, p: Prepared, callId?: number): Promise<boolean> {
  const byCall = callId !== undefined, tag = byCall ? { retrieval_id: p.rid, receipt_call: callId } : {}
  if (p.skip) { await receiptRow($, s, 'skipped', { ...tag, reason: p.skip, origin: p.origin }); return false }
  const rid = p.rid, ids = p.ids
  await enqueue(L, `receipt:${s.root}`, async () => {
    // ONE listing decides everything: no queue file is opened to count or classify (only the earlier entries of the same retrieval id below)
    const names = await receiptNames($, s), base = receiptBase(rid, ids)
    const dup = async () => { if (byCall) await receiptRow($, s, 'duplicate', { ...tag, origin: p.origin }) }
    if (['.json', '.sent', '.dead'].some(x => names.includes(base + x))) return dup()  // the same pair: waiting, sent within the hour, or dead
    // the same retrieval id again: a receipt only for ids its earlier entries do not cover (the server unions; the full delivered set is sent)
    const earlier = names.filter(n => n.startsWith(rid + '.') && /\.(json|sent|dead)$/.test(n))
    if (earlier.length) {
      const have = new Set<number>()
      for (const n of earlier) for (const x of (await readJson($, `${receiptDir(s)}/${n}`))?.shown_log_ids ?? []) have.add(Number(x))
      if (ids.every(x => have.has(x))) return dup()
    }
    const full = names.filter(n => n.endsWith('.json')).length >= RECEIPT_MAX  // only WAITING names count (markers never block)
    if (full) { await receiptRow($, s, 'dropped', { ...tag, reason: 'queue_full', origin: p.origin }); return }
    await writePrivate($, `${receiptDir(s)}/${base}.json`, pyDumps({ v: 1, retrieval_id: rid, shown_log_ids: ids, nothing_shown: !ids.length, origin: p.origin, ...(p.tsid ? { session_id: p.tsid } : {}),
      org: s.org ?? null, project: s.project, state: 'pending', attempts: 0, next_at: 0, created_at: await $.clock.now() }))
    L.receiptIdle = false
    await receiptRow($, s, 'enqueued', { ...tag, origin: p.origin, ids: ids.length, nothing_shown: !ids.length })
  })
  return true
}
// At the point from which the context is returned whatever happens (the action path): gates, entry, row, drain at once.
export async function noteReceipt($: any, L: Load, s: Sess, a: Note): Promise<void> {
  try {
    const p = await prepareReceipt($, s, a)
    if (p && await writeReceipt($, L, s, p)) void drainReceipts($, L, s)  // not awaited: a send never delays the prompt or the tool
  } catch { /* fail-open */ }
}
// A hook call that hands its context to the host LATER (prompt.submit and agent.spawn through next(out); a tool's late inject and /ace-search through
// their own return): the receipt is prepared during the call (memory only, no file, no row, no process start) in THAT call's own object, and the call
// hands it, with the host's answer, to settleCall. shownBy below is the ONE place where "shown" is decided.
// THE LIMIT: where the host gives an answer (a typed prompt), a receipt needs an answer that is no refusal and still holds our lessons; where the host
// gives none (a sub-agent's start beyond the refusal, the late inject at a tool call's end, the search command), "handed over to the host" is the furthest
// point the plugin can see, and the receipt stands.
// Shown: written then (after the hook), drained. Not shown: discarded with one `show_receipt` row `not_shown` (retrieval id, call, origin; no lesson ids,
// no text). A call's settle writes only its own notes; settles run one after the other (L.receiptFlush); session.end awaits them within its bound.
export type ReceiptCall = { origin: Origin; notes: { s: Sess; p: Prepared }[]; ctx?: string; id: number; settled?: boolean }
// the host's answer as the call has it: the value next(out) resolved to, THROW (next threw / the hook failed before handing over), or NO_ANSWER for the
// origins whose context goes out in the plugin's own return (the host answers nothing about it)
export const THROW = 'throw', NO_ANSWER = 'no_answer_origin'
let seq = 0
const LOAD_ID = Date.now() * 1000  // the hook call's own id: this load's start (ms) * 1000 + a plain increasing counter (no wrap; ~1.8e15, far below 2^53: a safe
// integer for billions of calls), a number (never text); it tells two calls of one retrieval id apart
export const newReceiptCall = (origin: Origin): ReceiptCall => ({ origin, notes: [], id: LOAD_ID + (++seq) })
// ctx: the context the call handed on (set at its last step; '' = a receipt of "nothing shown"; undefined = the call never got there)
export function shownBy(origin: Origin, ctx: string | undefined, answer: unknown): boolean {
  if (ctx === undefined || answer === THROW) return false
  const a: any = answer
  if (origin === 'prompt') return !!a && typeof a === 'object' && !('drop' in a) && (ctx === '' || (Array.isArray(a.context) && a.context.includes(ctx)))  // PromptSubmitResult: { text, context? } | { drop }
  if (origin === 'agent') return !!a && typeof a === 'object' && !a.deny && typeof a.agentId === 'string' && a.agentId !== ''  // AgentSpawnResult: { model, agentId? } | { deny }; no agentId = none started
  if (origin === 'late' || origin === 'command') return answer === NO_ANSWER  // our own return is the furthest point visible
  return false
}
export async function prepareForCall($: any, call: ReceiptCall | undefined, s: Sess, a: Note): Promise<'queued' | undefined> {
  if (!call) return undefined
  const p = await prepareReceipt($, s, a)
  if (!p) return undefined
  call.notes.push({ s, p })
  return p.skip ? undefined : 'queued'
}
export function settleCall($: any, L: Load, call: ReceiptCall, answer: unknown): Promise<void> {
  if (call.settled || !call.notes.length) return L.receiptFlush ?? Promise.resolve()
  call.settled = true
  const shown = shownBy(call.origin, call.ctx, answer)
  const notes = call.notes.splice(0)
  const pend = L.receiptPending ??= new Map()
  if (shown) for (const n of notes) pend.set(n, n.s)
  const p: Promise<void> = (L.receiptFlush ?? Promise.resolve()).then(async () => {
    for (const n of notes) {
      try {
        if (!shown) { await receiptRow($, n.s, 'not_shown', { retrieval_id: n.p.rid, receipt_call: call.id, origin: n.p.origin }); continue }
        if (await writeReceipt($, L, n.s, n.p, call.id)) void drainReceipts($, L, n.s)
      } catch { /* fail-open */ } finally { pend.delete(n) }
    }
  }).catch(() => {}).finally(() => { if (L.receiptFlush === p) L.receiptFlush = undefined })
  return L.receiptFlush = p
}
// session.end: the settles still running are awaited (bounded by the caller); what is still unwritten after that is counted, one row per session
// UP TO: a settle that lost the 4 s race may still finish afterwards (the process lives on): the row never under-counts, it may over-count, so its field
// says `count_up_to`
export async function unwrittenAtExit($: any, L: Load): Promise<void> {
  const by = new Map<Sess, number>()
  for (const s of L.receiptPending?.values() ?? []) by.set(s, (by.get(s) ?? 0) + 1)
  for (const [s, n] of by) await receiptRow($, s, 'not_written', { count_up_to: n })
}
