// The show receipt: on every context delivery (and on "nothing shown": control arm, fully filtered, no rows) ONE small queue entry per retrieval_id, sent by io/receipt_queue.ts.
// Independent of the learn trace. Never throws, never waits for the send.
import { drainReceipts, receiptDir, receiptFile, receiptNames, receiptRow, RECEIPT_HARD_MAX, RECEIPT_MAX } from '../io/receipt_queue'
import { readJson, run, writePrivate } from '../io/fs'
import { type Load, type Sess, disabled, enqueue, showReceiptAnnounced } from '../io/state'
import { pyDumps } from '../lib/pyjson'
import { logIdsOf } from '../lib/state'
import { isUuid } from '../lib/trace'

export type Origin = 'prompt' | 'agent' | 'late' | 'action' | 'command'
// ids/rlog: what was DELIVERED (the render's ids and their retrieval_log_ids); none = nothing shown. logIds: the same already as log ids (/ace-search).
export async function noteReceipt($: any, L: Load, s: Sess, a: { rid: unknown; origin: Origin; ids?: string[]; rlog?: Record<string, number>; logIds?: unknown[]; delivered?: number; tsid?: string }): Promise<void> {
  try {
    if (!await showReceiptAnnounced($, s) || await disabled($, s) || (await $.env.get('ACE_TRACE_SINK'))?.trim()) return
    if (typeof a.rid !== 'string' || !a.rid) return  // a failed search has none
    if (!isUuid(a.rid)) { await receiptRow($, s, 'skipped', { reason: 'no_uuid', origin: a.origin }); return }  // the server answers 422 to anything else: never sent
    const delivered = a.delivered ?? a.ids?.length ?? 0
    const ids = [...new Set((a.logIds ?? logIdsOf(a.ids ?? [], a.rlog ?? {})).filter((x): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0))].slice(0, delivered)  // positive safe integers only (a bad id is dropped, not the receipt), never more than delivered
    if (delivered > 0 && !ids.length) { await receiptRow($, s, 'skipped', { reason: 'no_log_ids', origin: a.origin }); return }  // shown, but no exact ids: no false "nothing shown"
    const rid = a.rid
    await enqueue(L, `receipt:${s.root}`, async () => {
      const file = receiptFile(s, rid, ids)
      if (await $.fs.exists(file).catch(() => false)) return  // the same pair (id, id set): never again (a sent one stays as a tombstone)
      const names = await receiptNames($, s)
      // the same retrieval id again: a receipt only for ids its earlier entries do not cover (the server unions; the full delivered set is sent)
      const earlier = names.filter(n => n.startsWith(rid + '.'))
      if (earlier.length) {
        const have = new Set<number>()
        for (const n of earlier) for (const x of (await readJson($, `${receiptDir(s)}/${n}`))?.shown_log_ids ?? []) have.add(Number(x))
        if (ids.every(x => have.has(x))) return
      }
      // only PENDING entries can make the queue full (RECEIPT_MAX). Below RECEIPT_MAX files nothing is read (the common case). At the hard stop the
      // OLDEST sent / dead tombstones (by sent_at, else created_at) make room, so a folder of finished work never blocks a receipt; the newest stay.
      let full = false
      if (names.length >= RECEIPT_MAX) {
        let pending = 0
        const tombs: { n: string; at: number }[] = []
        for (const n of names) {
          const e = await readJson($, `${receiptDir(s)}/${n}`)
          if (e?.state === 'pending') pending++
          else if (e?.state === 'sent' || e?.state === 'dead') tombs.push({ n, at: Number(e.sent_at ?? e.created_at) || 0 })
        }
        const over = names.length - RECEIPT_HARD_MAX + 1  // files to remove so the new one keeps the folder at the hard stop
        full = pending >= RECEIPT_MAX || over > tombs.length
        if (!full && over > 0) await run($, ['rm', '-rf', ...tombs.sort((x, y) => x.at - y.at).slice(0, over).map(t => `${receiptDir(s)}/${t.n}`)])  // one rm
      }
      if (full) { await receiptRow($, s, 'dropped', { reason: 'queue_full', origin: a.origin }); return }
      await writePrivate($, file, pyDumps({ v: 1, retrieval_id: rid, shown_log_ids: ids, nothing_shown: !ids.length, origin: a.origin, ...(a.tsid ? { session_id: a.tsid } : {}),
        org: s.org ?? null, project: s.project, state: 'pending', attempts: 0, next_at: 0, created_at: await $.clock.now() }))
      L.receiptIdle = false
      await receiptRow($, s, 'enqueued', { origin: a.origin, ids: ids.length, nothing_shown: !ids.length })
    })
    void drainReceipts($, L, s)  // not awaited: a send never delays the prompt or the tool
  } catch { /* fail-open */ }
}
