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
// drain false: the caller starts the drain itself (flushReceipts). True = the note got past its gates (the point where the drain starts).
export async function noteReceipt($: any, L: Load, s: Sess, a: Note, drain = true): Promise<boolean> {
  try {
    if (!await showReceiptAnnounced($, s) || await disabled($, s) || (await $.env.get('ACE_TRACE_SINK'))?.trim()) return false
    if (typeof a.rid !== 'string' || !a.rid) return false  // a failed search has none
    if (!isUuid(a.rid)) { await receiptRow($, s, 'skipped', { reason: 'no_uuid', origin: a.origin }); return false }  // the server answers 422 to anything else: never sent
    const delivered = a.delivered ?? a.ids?.length ?? 0
    const ids = [...new Set((a.logIds ?? logIdsOf(a.ids ?? [], a.rlog ?? {})).filter((x): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0))].slice(0, delivered)  // positive safe integers only (a bad id is dropped, not the receipt), never more than delivered
    if (delivered > 0 && !ids.length) { await receiptRow($, s, 'skipped', { reason: 'no_log_ids', origin: a.origin }); return false }  // shown, but no exact ids: no false "nothing shown"
    const rid = a.rid
    await enqueue(L, `receipt:${s.root}`, async () => {
      // ONE listing decides everything: no queue file is opened to count or classify (only the earlier entries of the same retrieval id below)
      const names = await receiptNames($, s), base = receiptBase(rid, ids)
      if (['.json', '.sent', '.dead'].some(x => names.includes(base + x))) return  // the same pair: waiting, sent within the hour, or dead
      // the same retrieval id again: a receipt only for ids its earlier entries do not cover (the server unions; the full delivered set is sent)
      const earlier = names.filter(n => n.startsWith(rid + '.') && /\.(json|sent|dead)$/.test(n))
      if (earlier.length) {
        const have = new Set<number>()
        for (const n of earlier) for (const x of (await readJson($, `${receiptDir(s)}/${n}`))?.shown_log_ids ?? []) have.add(Number(x))
        if (ids.every(x => have.has(x))) return
      }
      const full = names.filter(n => n.endsWith('.json')).length >= RECEIPT_MAX  // only WAITING names count (markers never block)
      if (full) { await receiptRow($, s, 'dropped', { reason: 'queue_full', origin: a.origin }); return }
      await writePrivate($, `${receiptDir(s)}/${base}.json`, pyDumps({ v: 1, retrieval_id: rid, shown_log_ids: ids, nothing_shown: !ids.length, origin: a.origin, ...(a.tsid ? { session_id: a.tsid } : {}),
        org: s.org ?? null, project: s.project, state: 'pending', attempts: 0, next_at: 0, created_at: await $.clock.now() }))
      L.receiptIdle = false
      await receiptRow($, s, 'enqueued', { origin: a.origin, ids: ids.length, nothing_shown: !ids.length })
    })
    if (drain) void drainReceipts($, L, s)  // not awaited: a send never delays the prompt or the tool
    return true
  } catch { /* fail-open */ return false }
}
// The prompt hook notes its receipt in memory only (no file, no row, no process start on its awaited path); promptSubmit calls flushReceipts once
// the hook's last awaited step is done, also when the hook failed after the note. The flush writes every noted receipt (the same noteReceipt: the
// entry is on disk before its drain can claim it), then starts the drain. Flushes run one after the other; session.end awaits the last one.
export function queueReceipt(L: Load, s: Sess, a: Note) { (L.receiptNotes ??= []).push({ s, a }) }
export function flushReceipts($: any, L: Load): Promise<void> {
  const notes = L.receiptNotes?.splice(0) ?? []
  if (!notes.length) return L.receiptFlush ?? Promise.resolve()
  const p: Promise<void> = (L.receiptFlush ?? Promise.resolve()).then(async () => {
    for (const { s, a } of notes) if (await noteReceipt($, L, s, a, false)) void drainReceipts($, L, s)
  }).catch(() => {}).finally(() => { if (L.receiptFlush === p) L.receiptFlush = undefined })
  return L.receiptFlush = p
}
