// Mod health (counts only, never text): hook failures caught by `.catch` (register.ts), silent hot-path swallows, a previous
// session that ended without session.end. Shipped as trace.metadata.mod_health, printed by /ace:doctor. Never throws.
import { nowIso, relLog } from './log'
import type { Load, Sess } from './state'

export type Health = { failed: Map<string, number>; swallowed: Map<string, number>; unclean: number; rows: Set<string> }
export const newHealth = (): Health => ({ failed: new Map(), swallowed: new Map(), unclean: 0, rows: new Set() })
export const REGISTERED = 'mod-registered', ENDED = 'mod-ended', UNCLEAN_NOTED = 'mod-unclean-noted'
export const STALE_MS = 600_000                 // a registered session whose mod-active is older than this (and no clean end) is dead
const KEYS_MAX = 20, COUNT_MAX = 9999

const bump = (m: Map<string, number>, k: string) => { if (m.has(k) || m.size < KEYS_MAX) m.set(k, Math.min((m.get(k) ?? 0) + 1, COUNT_MAX)) }

// one row per distinct key per session load; the counter always moves
async function once($: any, L: Load, key: string, row: Record<string, unknown>) {
  if (L.health.rows.has(key)) return
  L.health.rows.add(key)
  const s = L.sess
  if (!s) return
  await relLog($, s, { timestamp: await nowIso($), event: row.event, ...row, session_id: s.sessionId, source: 'mod' }).catch(() => undefined)
}
export async function noteHookFailed($: any, L: Load, hook: string, kind: string) {
  try { bump(L.health.failed, `${hook}:${kind}`); await once($, L, `f:${hook}:${kind}`, { event: 'mod_hook_failed', hook, kind }) } catch { /* the handler stays neutral */ }
}
export async function noteSwallowed($: any, L: Load, location: string) {
  try { bump(L.health.swallowed, location); await once($, L, `s:${location}`, { event: 'mod_swallowed', location }) } catch { /* counting never breaks the hook */ }
}
// `.catch` handler of one hook: record, then stay neutral: the result the hook had if it called next, else the hook is absent
export async function caught($: any, L: Load, hook: string, e: any, next: any) {
  await noteHookFailed($, L, hook, next?.error?.kind === 'timeout' ? 'timeout' : 'throw')
  return next?.called ? next(e) : undefined
}
export function healthMeta(L: Load) {
  const h = L.health
  if (!h.failed.size && !h.swallowed.size && !h.unclean) return undefined
  return { v: 1, hook_failed: Object.fromEntries(h.failed), swallowed: Object.fromEntries(h.swallowed), unclean_end: h.unclean }
}
export async function healthLines($: any, dir: string): Promise<string> {
  const c: Record<string, number> = {}
  for (const f of ['ace-relevance.jsonl', 'ace-relevance.1.jsonl']) {
    let t = ''
    try { t = await $.fs.read(`${dir}/${f}`) as string } catch { continue }
    for (const line of t.split('\n')) {
      const m = /"event": ?"(mod_hook_failed|mod_swallowed|mod_unclean_end)"/.exec(line)
      if (m) c[m[1]!] = (c[m[1]!] ?? 0) + 1
    }
  }
  const n = Object.values(c).reduce((a, b) => a + b, 0)
  return n ? `mod      ✗ ${Object.entries(c).map(([k, v]) => `${k.slice(4)} ${v}`).join(', ')} (rows in the relevance log; run claude --debug-file for the engine lines)` : 'mod      ✓ no hook failures, swallows or unclean ends logged'
}

// registration marker: written once per session at session.start; session.end marks it clean
export async function register($: any, s: Sess, version: string) {
  try {
    if (await $.fs.exists(`${s.sdir}/${REGISTERED}`)) return
    await $.fs.write(`${s.sdir}/${REGISTERED}`, JSON.stringify({ plugin_version: version, started: await $.clock.now() }))
  } catch { /* the marker is evidence, never a dependency */ }
}
export async function markEnded($: any, s: Sess) { try { await $.fs.write(`${s.sdir}/${ENDED}`, String(await $.clock.now())) } catch { /* the exit goes on */ } }
// the next session.start of the same project: a sibling session dir registered, never cleanly ended, mod-active stale -> once
export async function uncleanEnds($: any, L: Load, s: Sess) {
  try {
    const now = await $.clock.now(), base = `${s.pdir}/sessions`
    for (const d of await $.fs.list(base)) {
      if (d.kind !== 'dir' || `${base}/${d.name}` === s.sdir) continue
      const dir = `${base}/${d.name}`
      const names = new Set((await $.fs.list(dir)).map((f: any) => f.name))
      if (!names.has(REGISTERED) || names.has(ENDED) || names.has(UNCLEAN_NOTED)) continue
      const st = await $.fs.stat(`${dir}/${names.has('mod-active') ? 'mod-active' : REGISTERED}`).catch(() => null)
      if (!st || now - st.mtimeMs < STALE_MS) continue
      await $.fs.write(`${dir}/${UNCLEAN_NOTED}`, '1')
      L.health.unclean++
      await relLog($, s, { timestamp: await nowIso($), event: 'mod_unclean_end', hook: 'session.start', session_id: s.sessionId, source: 'mod' }).catch(() => undefined)
    }
  } catch { /* detection only */ }
}
