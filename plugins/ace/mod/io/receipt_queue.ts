// The show receipt queue: one small file per (retrieval_id, id set) in <root>/show-receipts-v2/, independent of the learn trace queue. Durable (written before any send),
// retried with the trace queue's backoff, dead after 6 attempts. Entries hold ids and counts only (no text, no path).
// The STATE IS THE NAME: <base>.json waits; sent -> renamed <base>.sent (kept SENT_KEEP_MS = 1 h: a second identical receipt changes nothing on the server);
// dead -> <base>.dead (kept 7 days). So the prompt path counts and dedupes by one listing and opens no file. Bounds: 200 waiting names (queue_full);
// MARKER_MAX markers, the oldest by the listing's mtime removed by the drain. 8.4.34: the old folder <root>/show-receipts (one .json per entry, sent ones kept
// 7 days, which filled 2,000 files and dropped every receipt) is cleared only by the session-end drain, LEGACY_PER_PASS files per pass; a waiting one is moved here.
import { sha256Hex } from '../lib/cohort'
import { num, pyDumps } from '../lib/pyjson'
import { CLAIM_SH } from '../lib/sh'
import { authHeld } from './auth'
import { readJson, rm, run, writePrivate } from './fs'
import { nowIso, relLog } from './log'
import { sendReceipt } from './receipt_transport'
import { enterPart } from './parts'
import type { Load, Sess } from './state'

export const RECEIPT_MAX = 200, MARKER_MAX = 2000, LEGACY_PER_PASS = 50, SENT_KEEP_MS = 3600_000, MAX_ATTEMPTS = 6, PER_RUN = 5, KEEP_MS = 7 * 86400_000, CLAIM_STALE_MS = 900_000, DRAIN_EVERY_MS = 60_000
const n0 = (x: unknown, d = 0): number => num(x) ?? d  // a number read back through pyLoads may be a PyFloat
export const BACKOFF_S = [60, 300, 1800, 7200, 43200]  // after failed attempt 1..5 (the trace queue's)
export const receiptDir = (s: { root: string }) => `${s.root}/show-receipts-v2`
export const legacyDir = (s: { root: string }) => `${s.root}/show-receipts`
// one name per PAIR (retrieval_id, delivered id set): <id>.<first 8 hex of sha256 of the sorted ids joined by ','>, plus the state suffix.
// The queue's safety rests on "same name = same retrieval id and same id set" (dedupe, rename, the old-folder move); 8 hex = 32 bits, so a collision of two
// id sets of ONE retrieval id is possible but rare: a move into an existing name is checked by content and never removes the old copy then.
export const receiptBase = (rid: string, ids: number[] = []) => `${rid}.${sha256Hex([...ids].sort((a, b) => a - b).join(',')).slice(0, 8)}`
// rm in chunks: one argv never grows past RM_CHUNK paths (a large folder can never exceed the argument limit and skip the sweep)
export const RM_CHUNK = 500
async function rmAll($: any, paths: string[]) { for (let i = 0; i < paths.length; i += RM_CHUNK) await run($, ['rm', '-rf', ...paths.slice(i, i + RM_CHUNK)]) }
const isEntry = (e: any) => !!e && typeof e === 'object' && !Array.isArray(e)
const sameIds = (a: any, b: any) => isEntry(a) && isEntry(b) && a.retrieval_id === b.retrieval_id && JSON.stringify([...(a.shown_log_ids ?? [])].map(Number).sort()) === JSON.stringify([...(b.shown_log_ids ?? [])].map(Number).sort())
const LEFTOVER_MS = 3600_000  // a dot temp file (a write that crashed) older than this goes
async function listing($: any, dir: string): Promise<any[]> { return ((await $.fs.list(dir).catch(() => [])) as any[]).filter(e => e && e.kind === 'file' && !e.isLink) }
export async function receiptNames($: any, s: Sess): Promise<string[]> { return (await listing($, receiptDir(s))).map(e => String(e.name)) }
export async function receiptRow($: any, s: Sess, status: string, x: Record<string, unknown>): Promise<void> { await relLog($, s, { timestamp: await nowIso($), event: 'show_receipt', status, ...x, session_id: s.sessionId, source: 'mod' }).catch(() => {}) }

// <base>.json -> <base>.<state>: one atomic rename (mv -n never replaces a name); a copy left behind (the marker was already there) goes
async function settle($: any, f: string, state: string) {
  const to = `${f.slice(0, -5)}.${state}`
  await run($, ['mv', '-n', f, to])
  if (await $.fs.exists(to).catch(() => false)) await rm($, f)
}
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
    if (!e || e.state !== 'pending' || !(n0(e.next_at, Infinity) <= now)) return
    const put = async (x: any) => {  // pyDumps: a number read back (PyFloat) must not become {"v":..}; a final state is written, then renamed (the name is the state)
      await writePrivate($, f, pyDumps({ ...e, ...x }))
      if (x.state === 'sent' || x.state === 'dead') await settle($, f, x.state)
    }
    if (now - n0(e.created_at, now) >= KEEP_MS) { await put({ state: 'dead', last_error: 'expired' }); await receiptRow($, s, 'dead', { reason: 'expired', origin: e.origin }); return }
    const r = await sendReceipt($, s, { retrieval_id: e.retrieval_id, shown_log_ids: e.shown_log_ids, org: e.org ?? undefined, project: e.project })
    const attempts = n0(e.attempts) + 1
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
// Throttled: at most one drain per DRAIN_EVERY_MS per load (force: session start / end), and none while the last one left nothing pending. perRun: sends per drain.
// the old folder, LEGACY_PER_PASS files per pass (session end only, never the prompt path): a waiting entry is moved into the new queue, everything else is
// removed; an entry an older session holds a fresh claim on is left for a later pass. Empty: the folder goes (rmdir: only when empty).
async function legacyPass($: any, s: Sess, now: number) {
  const dir = legacyDir(s)
  const all: any[] | null = await $.fs.list(dir).catch(() => null)
  if (!all) return
  if (!all.length) { await run($, ['rmdir', dir]); return }
  const byName = new Map(all.map(e => [String(e.name), e])), gone: string[] = []
  const old = (n: string, ms: number) => { const t = Number(byName.get(n)?.mtimeMs); return t > 0 && now - t >= ms }
  for (const n of [...byName.keys()].filter(n => n.startsWith('.')).slice(0, LEGACY_PER_PASS)) if (old(n, LEFTOVER_MS)) gone.push(`${dir}/${n}`)  // a crashed write's temp file
  for (const n of [...byName.keys()].filter(n => !n.endsWith('.claim') && !n.startsWith('.')).slice(0, LEGACY_PER_PASS)) {
    const f = `${dir}/${n}`, claim = `${dir}/${n.replace(/\.json$/, '')}.claim`
    if (n.endsWith('.json') && byName.has(n.slice(0, -5) + '.claim')) {
      const st = await $.fs.stat(claim).catch(() => null)
      if (st && now - st.mtimeMs < CLAIM_STALE_MS) continue  // an older session sends it right now
      gone.push(claim)
    }
    const e = n.endsWith('.json') ? await readJson($, f) : null
    if (e === undefined && !old(n, KEEP_MS)) continue  // cannot be read (maybe for a moment): kept, removed only once 7 days old
    if (isEntry(e) && e.state === 'pending') {
      const to = `${receiptDir(s)}/${n}`
      await run($, ['mkdir', '-p', receiptDir(s)])
      await run($, ['mv', '-n', f, to])
      if (!sameIds(await readJson($, to), e)) continue  // not moved, or the name is taken by another id set: the old copy stays, never lost
      if (!await $.fs.exists(f).catch(() => false)) continue  // moved: nothing left to remove
    }
    gone.push(f)
  }
  for (const n of byName.keys()) if (n.endsWith('.claim') && !byName.has(n.slice(0, -6) + '.json') && gone.length < 2 * LEGACY_PER_PASS) gone.push(`${dir}/${n}`)  // orphan claims
  if (gone.length) await rmAll($, gone)
  if (gone.length >= byName.size) await run($, ['rmdir', dir])  // everything went: the folder too (rmdir: only when empty)
}
export function drainReceipts($: any, L: Load, s: Sess, o: { force?: boolean; perRun?: number; legacy?: boolean } = {}): Promise<void> {
  if (L.receiptDrain) return L.receiptDrain
  const p = (async () => {
    let done = () => {}
    try {
      const now = await $.clock.now()
      if (!o.force && (L.receiptIdle === true || (L.receiptAt !== undefined && now - L.receiptAt < DRAIN_EVERY_MS))) return
      if (!o.force) L.receiptAt = now  // only a delivery's drain is throttled; session start / end are not
      done = enterPart(L.health?.parts, 'job.receipt_drain')  // a drain that runs (past the throttle) is counted (io/parts.ts)
      if ((await $.env.get('ACE_TRACE_SINK'))?.trim()) return
      if (o.legacy) await legacyPass($, s, now)  // before the listing: a waiting old entry moved here is sent in this same drain
      const ents = await listing($, receiptDir(s))
      // markers by the listing alone (never opened): sent after 1 h, dead after 7 days, a marker without a time at once; then the oldest beyond MARKER_MAX
      const age = (e: any) => { const t = Number(e.mtimeMs); return t > 0 ? now - t : Infinity }
      const marks = ents.filter(e => /\.(sent|dead)$/.test(e.name))
      const drop = new Set(marks.filter(e => age(e) >= (e.name.endsWith('.sent') ? SENT_KEEP_MS : KEEP_MS)).map(e => e.name))
      const live = marks.filter(e => !drop.has(e.name)).sort((a, b) => age(a) - age(b))
      for (const e of live.slice(MARKER_MAX)) drop.add(e.name)
      // leftovers: a crashed write's dot temp file older than an hour; a claim without its waiting entry older than the stale time (a claim is a dir: stat)
      for (const e of ents) if (e.name.startsWith('.') && age(e) >= LEFTOVER_MS && Number(e.mtimeMs) > 0) drop.add(e.name)
      const raw: any[] = await $.fs.list(receiptDir(s)).catch(() => [])
      for (const e of raw.filter(e => String(e.name).endsWith('.claim') && !ents.some(x => x.name === String(e.name).slice(0, -6) + '.json')).slice(0, 50)) {
        const st = await $.fs.stat(`${receiptDir(s)}/${e.name}`).catch(() => null)
        if (st && now - Number(st.mtimeMs) >= CLAIM_STALE_MS) drop.add(String(e.name))
      }
      if (drop.size) await rmAll($, [...drop].map(n => `${receiptDir(s)}/${n}`))
      if (await authHeld($, s)) return
      const due: { name: string; at: number }[] = []
      let pending = 0
      for (const { name } of ents.filter(e => e.name.endsWith('.json'))) {
        const f = `${receiptDir(s)}/${name}`
        const e = await readJson($, f) ?? await readJson($, f)  // the drain (detached) is the only reader of waiting entries; one failed read is a second try
        if (isEntry(e) && e.state === 'pending') { pending++; if (n0(e.next_at, Infinity) <= now) due.push({ name, at: n0(e.created_at) }) }
        else if (isEntry(e) && (e.state === 'sent' || e.state === 'dead')) await settle($, f, e.state)  // written but not renamed (a crash in between)
        else if (e !== undefined || await $.fs.exists(f).catch(() => false)) await settle($, f, 'dead')  // no proper entry (null, [], another state) or unreadable twice: set aside, never waiting for good
      }
      const seen: { unavailable?: boolean } = {}
      for (const d of due.sort((a, b) => a.at - b.at).slice(0, o.perRun ?? PER_RUN)) await attempt($, s, d.name, now, seen)
      L.receiptIdle = pending === 0
    } catch { /* fail-open */ } finally { done() }
  })().finally(() => { L.receiptDrain = undefined })
  L.receiptDrain = p
  return p
}
