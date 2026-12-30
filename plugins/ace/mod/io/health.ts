// Mod health (counts only, never text): hook failures caught by `.catch` (register.ts), silent hot-path swallows, a previous
// session that ended without session.end. Shipped as trace.metadata.mod_health, printed by /ace-doctor. Never throws.
import { rm, run, writePrivate } from './fs'
import { nowIso, relLog } from './log'
import { UPDATE_LOCK_SH } from '../lib/sh'
import type { Load, Sess } from './state'
import { resetProc } from './life'
import { type Parts, PARTS_FILE, PARTS_FILE_MAX, enterPart, newParts, partsFromText, partsRow } from './parts'

export type Health = { failed: Map<string, number>; swallowed: Map<string, number>; stale: number; rows: Set<string>; beat: number; crashShown?: boolean; parts: Parts }  // parts: io/parts.ts fired counters
export const newHealth = (): Health => { resetProc(); return { failed: new Map(), swallowed: new Map(), stale: 0, rows: new Set(), beat: 0, parts: newParts() } }
export const REGISTERED = 'mod-registered', ENDED = 'mod-ended', STALE_NOTED = 'mod-stale-noted', ALIVE = 'mod-alive'
export const BEAT_MS = 120_000                  // the heartbeat of an idle session: its mod rewrites mod-alive
export const STALE_MS = 600_000                 // no heartbeat/activity this long and no mod-ended: suspected stale (never "crashed")
const FAILED_KEYS_MAX = 40, SWALLOW_KEYS_MAX = 20, SCAN_MAX = 50, COUNT_MAX = 9999  // 14 hooks x 2 kinds = 28 fixed keys fit in 40

const bump = (m: Map<string, number>, k: string, max: number) => { if (m.has(k) || m.size < max) m.set(k, Math.min((m.get(k) ?? 0) + 1, COUNT_MAX)) }

// one row per distinct key per session load; the counter always moves
async function once($: any, L: Load, key: string, row: Record<string, unknown>) {
  if (L.health.rows.has(key)) return
  L.health.rows.add(key)
  const s = L.sess
  if (!s) return
  await relLog($, s, { timestamp: await nowIso($), event: row.event, ...row, session_id: s.sessionId, source: 'mod' }).catch(() => undefined)
}
export async function noteHookFailed($: any, L: Load, hook: string, kind: string) {
  try { bump(L.health.failed, `${hook}:${kind}`, FAILED_KEYS_MAX); await once($, L, `f:${hook}:${kind}`, { event: 'mod_hook_failed', hook, kind }) } catch { /* the handler stays neutral */ }
}
export async function noteSwallowed($: any, L: Load, location: string) {
  try { bump(L.health.swallowed, location, SWALLOW_KEYS_MAX); await once($, L, `s:${location}`, { event: 'mod_swallowed', location }) } catch { /* counting never breaks the hook */ }
}
// `.catch` handler of one hook: record, then stay neutral: the result the hook had if it called next, else the hook is absent
export async function caught($: any, L: Load, hook: string, e: any, next: any) {
  await noteHookFailed($, L, hook, next?.error?.kind === 'timeout' ? 'timeout' : 'throw')
  return next?.called ? next(e) : undefined
}
export function healthMeta(L: Load) {
  const h = L.health
  if (!h.failed.size && !h.swallowed.size && !h.stale) return undefined
  return { v: 1, hook_failed: Object.fromEntries(h.failed), swallowed: Object.fromEntries(h.swallowed), stale_suspected: h.stale }
}
// counts by a stream (grep), not a whole-file read: $.fs.read stops at 4 MiB, the log rotates at 50 MiB. Unreadable is not zero.
export async function healthLines($: any, dir: string): Promise<string> {
  const c: Record<string, number> = {}
  let bad = false
  for (const f of ['ace-relevance.jsonl', 'ace-relevance.1.jsonl']) {
    const path = `${dir}/${f}`
    try {
      if (!await $.fs.exists(path)) continue
      const r = await $.process.run(['grep', '-h', '-o', '-E', '"event": ?"mod_(hook_failed|swallowed|stale_suspected)"', path], { timeoutMs: 10_000 })
      if (r.exitCode === 1) continue
      if (r.exitCode !== 0) { bad = true; continue }
      for (const m of String(r.stdout).matchAll(/"mod_(\w+)"/g)) c[m[1]!] = (c[m[1]!] ?? 0) + 1
    } catch { bad = true }
  }
  const n = Object.values(c).reduce((a, b) => a + b, 0)
  const counts = Object.entries(c).map(([k, v]) => `${k} ${v}`).join(', ')
  if (bad) return `mod      ? relevance log unreadable${counts ? `; so far ${counts}` : ''}`
  return n ? `mod      ✗ ${counts} (rows in the relevance log; run claude --debug-file for the engine lines)` : 'mod      ✓ no hook failures, swallows or stale sessions logged'
}

// a kind of work whose rows of the last hour say "dropped" more often than "sent" (by the rows' timestamps): ✗ with both counts, counts only.
// The same stream technique as healthLines (grep -o of the row heads, the newest DROP_TAIL only), never a whole-file read. Rows come from
// receiptRow-shaped writers: timestamp, event, status are the first three keys.
// a pipe's status is tail's (no pipefail in a POSIX sh): grep's own status is printed as the LAST line, inside the pipe, and parsed (1 = no match, 2+ = unreadable)
export const DROP_TAIL = 20_000, DROP_SH = '{ grep -h -o -E "$1" "$2"; echo "grep_status $?"; } | tail -n "$3"'
export async function dropLine($: any, dir: string, nowMs: number, event: string, label: string): Promise<string> {
  let dropped = 0, sent = 0, bad = false
  for (const f of ['ace-relevance.1.jsonl', 'ace-relevance.jsonl']) {
    const path = `${dir}/${f}`
    try {
      if (!await $.fs.exists(path)) continue
      const r = await $.process.run(['/bin/sh', '-c', DROP_SH, 'sh', `"timestamp": ?"[^"]{1,40}", ?"event": ?"${event}", ?"status": ?"(dropped|sent)"`, path, String(DROP_TAIL)], { timeoutMs: 10_000 })
      const st = /grep_status (\d+)\s*$/.exec(String(r.stdout ?? ''))
      if (r.exitCode !== 0 || !st || Number(st[1]) > 1) { bad = true; continue }
      for (const m of String(r.stdout).matchAll(/"timestamp": ?"([^"]{1,40})", ?"event": ?"[a-z_]+", ?"status": ?"(dropped|sent)"/g)) {
        const age = nowMs - Date.parse(m[1]!)
        if (!(age >= 0 && age < 3600_000)) continue  // a future or older row is not counted
        if (m[2] === 'dropped') dropped++; else sent++
      }
    } catch { bad = true }
  }
  const c = `last hour dropped ${dropped} · sent ${sent}`
  return `${label.padEnd(8)} ${bad ? '?' : dropped > sent ? '✗' : '✓'} ${c}${bad ? ' (relevance log unreadable)' : ''}`
}

// the show receipt's visible gap and its "not shown" share, from ONE grep per log file (the newest DROP_TAIL rows, same stream technique as dropLine):
// unwritten = search rows of the last hour (older than a minute: its settle may still be running) that say `receipt: queued` for a (retrieval id, hook call
// id) with no show_receipt row naming that same pair in the tail (the call id tells two calls of one retrieval id apart: a cached answer repeats the id);
// notShown / settled = the hook calls' show_receipt rows of the last hour (enqueued / duplicate / dropped / skipped / not_shown) and how many say not_shown.
// The not-shown share watches the exact comparison of our context with the host's answer: a host that rewraps the context turns every receipt into not_shown.
// null = unreadable. Counts only.
const ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
export const GAP_RX = `"timestamp": ?"[^"]{1,40}", ?"event": ?"[a-z_]+".*"receipt": ?"queued", ?"retrieval_id": ?"${ID}", ?"receipt_call": ?[0-9]{1,17}|"timestamp": ?"[^"]{1,40}", ?"event": ?"show_receipt", ?"status": ?"[a-z_]+", ?"retrieval_id": ?"${ID}", ?"receipt_call": ?[0-9]{1,17}`
export type ReceiptCounts = { unwritten: number; notShown: number; settled: number }
export async function receiptCounts($: any, dir: string, nowMs: number): Promise<ReceiptCounts | null> {
  const queued = new Map<string, number>(), seen = new Set<string>()
  let notShown = 0, settled = 0
  const recent = (t: number) => { const age = nowMs - t; return age >= 0 && age < 3600_000 }
  for (const f of ['ace-relevance.1.jsonl', 'ace-relevance.jsonl']) {
    const path = `${dir}/${f}`
    try {
      if (!await $.fs.exists(path)) continue
      const r = await $.process.run(['/bin/sh', '-c', DROP_SH, 'sh', GAP_RX, path, String(DROP_TAIL)], { timeoutMs: 10_000 })
      const st = /grep_status (\d+)\s*$/.exec(String(r.stdout ?? ''))
      if (r.exitCode !== 0 || !st || Number(st[1]) > 1) return null
      for (const l of String(r.stdout).split('\n')) {
        const w = new RegExp(`"timestamp": ?"([^"]{1,40})", ?"event": ?"show_receipt", ?"status": ?"([a-z_]+)", ?"retrieval_id": ?"(${ID})", ?"receipt_call": ?([0-9]{1,17})`).exec(l)
        if (w) { seen.add(`${w[3]} ${w[4]}`); if (recent(Date.parse(w[1]!))) { settled++; if (w[2] === 'not_shown') notShown++ } continue }
        const q = new RegExp(`"timestamp": ?"([^"]{1,40})".*"receipt": ?"queued", ?"retrieval_id": ?"(${ID})", ?"receipt_call": ?([0-9]{1,17})`).exec(l)
        if (q) queued.set(`${q[2]} ${q[3]}`, Date.parse(q[1]!))
      }
    } catch { return null }
  }
  let unwritten = 0
  for (const [key, t] of queued) { const age = nowMs - t; if (age >= 60_000 && age < 3600_000 && !seen.has(key)) unwritten++ }
  return { unwritten, notShown, settled }
}
export async function unwrittenReceipts($: any, dir: string, nowMs: number): Promise<number | null> { return (await receiptCounts($, dir, nowMs))?.unwritten ?? null }
// the doctor's receipts line: dropLine's counts + unwritten + not shown J of T; ✗ also when not_shown is more than half of at least five settled calls
export function receiptLine(drop: string, c: ReceiptCounts | null): string {
  if (!c) return `${drop} · unwritten ? · not shown ?`
  const bad = c.settled >= 5 && c.notShown * 2 > c.settled
  return `${bad ? drop.replace(/^(\S+\s+)✓ /, '$1✗ ') : drop} · unwritten ${c.unwritten} · not shown ${c.notShown} of ${c.settled}`
}

// registration marker: once per session identity; a resumed dir that kept mod-ended is reset (fresh run). Evidence, never a dependency.
export async function register($: any, s: Sess, version: string) {
  try {
    const ended = await $.fs.exists(`${s.sdir}/${ENDED}`)
    if (!ended && await $.fs.exists(`${s.sdir}/${REGISTERED}`)) return  // a reload of the same run
    if (ended) await rm($, `${s.sdir}/${ENDED}`, `${s.sdir}/${STALE_NOTED}`)
    await $.fs.write(`${s.sdir}/${REGISTERED}`, JSON.stringify({ plugin_version: version, started: await $.clock.now() }))
  } catch { /* never blocks the hook */ }
}
// ended: 'session_end' (a real end) or 'unload' (this load goes, the session may go on in the next load): the load's one mod_parts row
export async function markEnded($: any, L: Load, s: Sess, ended = 'session_end') {
  L.health.beat++  // stops the heartbeat timer
  try { await $.fs.write(`${s.sdir}/${ENDED}`, String(await $.clock.now())) } catch { /* the exit goes on */ }
  try { await relLog($, s, { timestamp: await nowIso($), ...partsRow(L.health.parts, L.health.failed), ended, session_id: s.sessionId, source: 'mod' }) } catch { /* the exit goes on */ }
  await rm($, `${s.sdir}/${PARTS_FILE}`).catch(() => undefined)  // these counts are in the row now: a later stale scan must not write them again
}
async function beat($: any, L: Load, s: Sess) {
  const done = enterPart(L.health?.parts, 'job.heartbeat')
  try { await $.fs.write(`${s.sdir}/${ALIVE}`, String(await $.clock.now())) } catch { /* heartbeat only */ }
  done()
}
// the counts so far, for a session that ends without session.end (staleScan / reloadGap read them): overwritten on every tick, the row body only
async function beatParts($: any, L: Load, s: Sess) {
  try { const { event: _e, ...body } = partsRow(L.health.parts, L.health.failed); await writePrivate($, `${s.sdir}/${PARTS_FILE}`, JSON.stringify({ v: 1, ...body, ...(s.pluginVersion ? { plugin_version: s.pluginVersion } : {}) })) } catch { /* heartbeat only */ }
}
// a session folder's heartbeat counts as its `mod_parts` row, ended no_end; the file goes after it (one row per file). Nothing when there is none.
// The row carries the DEAD session's version from its file (relLog stamps the Sess version: a copy with the file's, none when the file has none).
async function noEndRow($: any, s: Sess, dir: string, sid: string) {
  try {
    const f = `${dir}/${PARTS_FILE}`
    if (!/^[A-Za-z0-9_.-]{1,100}$/.test(sid) || !await $.fs.exists(f)) return
    const size = Number((await $.fs.stat(f).catch(() => null))?.size)
    const body = Number.isFinite(size) && size >= 0 && size <= PARTS_FILE_MAX ? partsFromText(await $.fs.read(f).catch(() => undefined)) : undefined  // over the bound (or no size): never read
    await rm($, f)
    if (body) { const { plugin_version: pv, ...row } = body
      await relLog($, { ...s, pluginVersion: pv }, { timestamp: await nowIso($), event: 'mod_parts', ...row, ended: 'no_end', session_id: sid, source: 'mod' }).catch(() => undefined) }
  } catch { /* detection only */ }
}
function startBeat($: any, L: Load, s: Sess) {
  const gen = ++L.health.beat
  const tick = () => $.clock.after(BEAT_MS, async () => {
    if (L.health.beat !== gen || L.sess?.sdir !== s.sdir) return
    await beat($, L, s); await beatParts($, L, s); tick()
  })
  try { tick() } catch { /* no timer: the marker's own mtimes still age */ }
}
// a session identity became this load's session (session.start, or ensure() after /clear, /resume, a reload without session.start)
export async function enter($: any, L: Load, s: Sess) {
  try {
    await reloadGap($, L, s)
    await register($, s, s.clientId.slice(s.clientId.lastIndexOf('/') + 1))
    await beat($, L, s); startBeat($, L, s)
    await staleScan($, L, s)
  } catch { /* detection only */ }
}
// the SAME session identity started again with no mod-ended and no heartbeat (mod-alive) for STALE_MS: the mod was off in between (a crash unload, then /reload-plugins)
async function reloadGap($: any, L: Load, s: Sess) {
  try {
    if (!await $.fs.exists(`${s.sdir}/${REGISTERED}`) || await $.fs.exists(`${s.sdir}/${ENDED}`)) return
    const now = await $.clock.now()
    const live = Math.max(...await Promise.all([ALIVE, REGISTERED].map(async n => Number((await $.fs.stat(`${s.sdir}/${n}`).catch(() => null))?.mtimeMs) || 0)))
    if (live && now - live >= STALE_MS) { L.health.stale = Math.min(L.health.stale + 1, COUNT_MAX); await noEndRow($, s, s.sdir, s.sessionId) }
  } catch { /* detection only */ }
}
// a sibling session dir of this project: registered, not ended, no heartbeat or activity for STALE_MS -> `mod_stale_suspected`, once
// (an atomic mkdir claims it). Honest wording: an idle session whose mod is gone looks the same as a crashed one.
async function staleScan($: any, L: Load, s: Sess) {
  let dirs: any[] = []
  try { dirs = (await $.fs.list(`${s.pdir}/sessions`)).filter((d: any) => d.kind === 'dir').slice(0, SCAN_MAX) } catch { return }
  const now = await $.clock.now()
  for (const d of dirs) {
    const dir = `${s.pdir}/sessions/${d.name}`
    if (dir === s.sdir) continue
    try {
      const ents = new Map((await $.fs.list(dir)).map((f: any) => [f.name, f]))
      if (!ents.has(REGISTERED) || ents.has(ENDED) || ents.has(STALE_NOTED)) continue
      const live = Math.max(...[REGISTERED, ALIVE].map(n => Number((ents.get(n) as any)?.mtimeMs) || 0))
      if (now - live < STALE_MS) continue
      const claim = await run($, ['/bin/sh', '-c', UPDATE_LOCK_SH, 'sh', `${dir}/${STALE_NOTED}`])
      if (!claim || claim.exitCode !== 0) continue  // another session got it
      L.health.stale = Math.min(L.health.stale + 1, COUNT_MAX)
      await relLog($, s, { timestamp: await nowIso($), event: 'mod_stale_suspected', hook: 'session.start', session_id: s.sessionId, source: 'mod' }).catch(() => undefined)
      await noEndRow($, s, dir, String(d.name))  // its counts up to its last heartbeat, under its own folder name (= its session id)
    } catch { /* one removed or unreadable sibling does not stop the scan */ }
  }
}

// /ace-doctor: dead-letter counts by last_error (counts only, never trace content). The total is the listing; the causes come from the
// newest DEAD_SAMPLE files, ONE shell call (head of each file) under a 5 s deadline, so a big dead/ never costs 200 subprocesses.
export const DEAD_SAMPLE = 50
export const DEAD_HEADS_SH = 'for f in "$@"; do r=$(head -c 1024 "$f" 2>/dev/null | grep -o \'"last_error": *"[a-z_]*"\' | head -1); echo "$r"; done'  // exactly ONE line per file
export async function deadLines($: any, root: string): Promise<string> {
  try {
    const dir = `${root}/trace-queue/dead`
    let listed: any[]
    try { listed = await $.fs.list(dir) } catch (e) { return /ENOENT|no such file|not found/i.test(String(e)) ? 'dead     0' : 'dead     ? (unreadable)' }  // absent = 0, EACCES/I-O = unknown
    const all = listed.filter((f: any) => String(f.name).endsWith('.json') && !f.isLink)
    if (!all.length) return 'dead     0'
    const sample = [...all].sort((a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0)).slice(0, DEAD_SAMPLE)
    let out: string | null = null
    try {
      const r = await $.process.run(['/bin/sh', '-c', DEAD_HEADS_SH, 'sh', ...sample.map(f => `${dir}/${f.name}`)], { timeoutMs: 5000 })
      if (r && r.exitCode === 0) out = String(r.stdout)
    } catch { /* causes unavailable */ }
    if (out === null) return `dead     ${all.length} (causes unavailable)`
    const c: Record<string, number> = {}
    const lines = out.split('\n')
    for (let i = 0; i < sample.length; i++) { const k = /"last_error"\s*:\s*"(\w{1,24})"/.exec(lines[i] ?? '')?.[1] ?? 'unknown'; c[k] = (c[k] ?? 0) + 1 }
    const causes = Object.entries(c).map(([k, v]) => `${k} ${v}`).join(', ')
    return `dead     ${all.length} (${all.length > sample.length ? `newest ${sample.length} sampled: ` : ''}${causes})`
  } catch { return 'dead     ? unreadable' }
}

// 8.4.12: retention of old session dirs, the port of ace_install_cli.sweep_orphans (P-13): every project's sessions/<dir> untouched for 7 days
// (a crashed or locked-out session.end), never the current session, at most 200 per start, one rm. Best-effort; counts nothing, logs nothing.
// 8.4.29: the age is $.fs.stat's (a listing gives a directory mtimeMs 0, so every other session's folder was deleted); a stat that rejects or
// answers no positive time keeps the folder; a folder whose mod-alive / mod-registered marker was touched within 7 days is kept too (a folder's
// own mtime moves only when an entry is added or removed, not when a file in it is rewritten). Known: a session idle 7+ days can still be swept.
export const ORPHAN_MS = 7 * 86_400_000, ORPHAN_MAX = 200
async function isOrphan($: any, dir: string, cutoff: number): Promise<boolean> {
  const t = Number((await $.fs.stat(dir).catch(() => null))?.mtimeMs)
  if (!Number.isFinite(t) || t <= 0 || t >= cutoff) return false
  const ents: any[] | null = await $.fs.list(dir).catch(() => null)  // file entries carry their own mtimeMs; an unreadable folder is kept
  return !!ents && !ents.some(f => (f.name === ALIVE || f.name === REGISTERED) && !(Number(f.mtimeMs) < cutoff))
}
export async function sweepOrphans($: any, s: Sess) {
  try {
    const cutoff = await $.clock.now() - ORPHAN_MS, cur = s.sdir.slice(s.sdir.lastIndexOf('/') + 1), old: string[] = []
    for (const p of (await $.fs.list(`${s.root}/projects`)).filter((d: any) => d.kind === 'dir')) {
      let dirs: any[] = []
      try { dirs = await $.fs.list(`${s.root}/projects/${p.name}/sessions`) } catch { continue }
      for (const d of dirs) {
        if (old.length >= ORPHAN_MAX) break
        const dir = `${s.root}/projects/${p.name}/sessions/${d.name}`
        if (d.kind === 'dir' && !d.isLink && d.name !== cur && await isOrphan($, dir, cutoff)) old.push(dir)
      }
    }
    if (old.length) await run($, ['rm', '-rf', ...old])
  } catch { /* the sweep never blocks the start */ }
}
// 8.4.16: searches whose child crashed AFTER writing its complete answer (the user got the answer): counted from the relevance log
export async function crashAnsweredLine($: any, dir: string): Promise<string | undefined> {
  let n = 0
  for (const f of ['ace-relevance.jsonl', 'ace-relevance.1.jsonl']) {
    try {
      const path = `${dir}/${f}`
      if (!await $.fs.exists(path)) continue
      const r = await $.process.run(['grep', '-c', '-E', '"event": ?"native_crash_after_answer"', path], { timeoutMs: 10_000 })
      if (r.exitCode === 0) n += Number(String(r.stdout).trim()) || 0
    } catch { /* unreadable is not a count */ }
  }
  return n ? `local client ✗ crashed after answering ${n} time${n === 1 ? '' : 's'} (the answer was used); repair pending: it runs at the next session start, /ace-install-cli does it now` : undefined
}
