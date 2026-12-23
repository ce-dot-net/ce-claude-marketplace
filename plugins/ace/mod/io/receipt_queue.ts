// The show receipt queue: one small file per retrieval_id in <root>/show-receipts/, independent of the learn trace queue. Durable (written before any send),
// deduped by file name, bounded (200 files), retried with the trace queue's backoff, dead after 6 attempts. Entries hold ids and counts only (no text, no path).
import { sha256Hex } from '../lib/cohort'
import { pyDumps } from '../lib/pyjson'
import { CLAIM_SH } from '../lib/sh'
import { authHeld } from './auth'
import { readJson, rm, run, writePrivate } from './fs'
import { nowIso, relLog } from './log'
import { sendReceipt } from './receipt_transport'
import type { Load, Sess } from './state'

export const RECEIPT_MAX = 200, MAX_ATTEMPTS = 6, PER_RUN = 5, KEEP_MS = 7 * 86400_000, CLAIM_STALE_MS = 900_000
export const BACKOFF_S = [60, 300, 1800, 7200, 43200]  // after failed attempt 1..5 (the trace queue's)
export const receiptDir = (s: { root: string }) => `${s.root}/show-receipts`
// one file per PAIR (retrieval_id, delivered id set): <id>.<8 hex of the sorted ids' hash>.json
export const receiptFile = (s: { root: string }, rid: string, ids: number[] = []) => `${receiptDir(s)}/${rid}.${sha256Hex([...ids].sort((a, b) => a - b).join(',')).slice(0, 8)}.json`
export async function receiptNames($: any, s: Sess): Promise<string[]> { return ((await $.fs.list(receiptDir(s)).catch(() => [])) as any[]).map(e => String(e.name)).filter(n => n.endsWith('.json')) }
export async function receiptRow($: any, s: Sess, status: string, x: Record<string, unknown>): Promise<void> { await relLog($, s, { timestamp: await nowIso($), event: 'show_receipt', status, ...x, session_id: s.sessionId, source: 'mod' }).catch(() => {}) }

async function attempt($: any, s: Sess, name: string, now: number, seen: { unavailable?: boolean }): Promise<void> {
  const f = `${receiptDir(s)}/${name}`, claim = `${f.slice(0, -5)}.claim`
  if (await $.fs.exists(claim).catch(() => false)) {  // another session sends it; a claim older than 15 min is stale
    const st = await $.fs.stat(claim).catch(() => null)
    if (!st || now - st.mtimeMs < CLAIM_STALE_MS) return
    await rm($, claim)
  }
  const c = await run($, ['/bin/sh', '-c', CLAIM_SH, 'sh', claim])
  if (!c || c.exitCode !== 0) return
  try {
    const e = await readJson($, f)  // fresh, inside the claim
    if (!e || e.state !== 'pending' || !(Number(e.next_at) <= now)) return
    const put = (x: object) => writePrivate($, f, pyDumps({ ...e, ...x }))  // pyDumps: a number read back (PyFloat) must not become {"v":..}
    if (now - Number(e.created_at) >= KEEP_MS) { await put({ state: 'dead', last_error: 'expired' }); await receiptRow($, s, 'dead', { reason: 'expired', origin: e.origin }); return }
    const r = await sendReceipt($, s, { retrieval_id: e.retrieval_id, shown_log_ids: e.shown_log_ids, org: e.org ?? undefined, project: e.project })
    const attempts = Number(e.attempts) + 1
    if (r === 'ok') { await put({ state: 'sent', attempts, sent_at: now }); await receiptRow($, s, 'sent', { origin: e.origin, ids: e.shown_log_ids.length, attempts }); return }
    if (typeof r === 'object' && 'unavailable' in r) {  // exit 3: nothing was sent; one counts-only row per drain
      if (!seen.unavailable) { seen.unavailable = true; await relLog($, s, { timestamp: await nowIso($), event: 'receipt_unavailable', reason: r.unavailable, retrieval_id: e.retrieval_id, session_id: s.sessionId, source: 'mod' }).catch(() => {}) }
      await put({ attempts, next_at: now + BACKOFF_S[Math.min(attempts, 5) - 1]! * 1000, last_error: 'unavailable' }); return
    }
    if (r !== 'retry') { await put({ state: 'dead', attempts, last_error: r.permanent }); await receiptRow($, s, 'dead', { reason: r.permanent, origin: e.origin, attempts }); return }  // 404 / 422: no retry (422 is a bug)
    if (attempts >= MAX_ATTEMPTS) { await put({ state: 'dead', attempts, last_error: 'max_attempts' }); await receiptRow($, s, 'dead', { reason: 'max_attempts', origin: e.origin, attempts }); return }
    await put({ attempts, next_at: now + BACKOFF_S[attempts - 1]! * 1000, last_error: 'retry' })
    await receiptRow($, s, 'failed', { origin: e.origin, attempts })
  } finally { await rm($, claim) }
}
// single flight per load; never throws. Skipped without a count while the token is held or the trace sink is set.
export function drainReceipts($: any, L: Load, s: Sess): Promise<void> {
  if (L.receiptDrain) return L.receiptDrain
  const p = (async () => {
    try {
      if ((await $.env.get('ACE_TRACE_SINK'))?.trim() || await authHeld($, s)) return
      const now = await $.clock.now(), due: { name: string; at: number }[] = []
      for (const name of await receiptNames($, s)) {
        const e = await readJson($, `${receiptDir(s)}/${name}`)
        if (e?.state === 'pending' && Number(e.next_at) <= now) due.push({ name, at: Number(e.created_at) || 0 })
        else if (e && e.state !== 'pending' && now - Number(e.sent_at ?? e.created_at) >= KEEP_MS) await rm($, `${receiptDir(s)}/${name}`)  // tombstones and dead entries go after 7 days
      }
      const seen: { unavailable?: boolean } = {}
      for (const d of due.sort((a, b) => a.at - b.at).slice(0, PER_RUN)) await attempt($, s, d.name, now, seen)
    } catch { /* fail-open */ }
  })().finally(() => { L.receiptDrain = undefined })
  L.receiptDrain = p
  return p
}
