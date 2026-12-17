// "Never silently nothing" (8.4.12): what a mod can still say. (a) A refused $.process.run (an organization policy; docs plugins/mods/admin) shows ONE line and
// a status per load and a doctor line. A policy that leaves the whole hooks module out cannot be seen from here: no mod code runs then.
// (b) A mod unloaded after repeated worker crashes (docs plugins/mods/troubleshoot) cannot speak once it is gone: the NEXT start says that an earlier
// session did not end cleanly, keeps a counter and a last-crash marker in the data root, and /ace-doctor shows both. Counts only, never text.
import type { Load, Sess } from './state'

export const PROC = { refused: 0, shown: false }
export const resetProc = () => { PROC.refused = 0; PROC.shown = false }
// a refusal names a policy; a timeout is something else. Heuristic on the engine's message text: the exact refusal text is not documented.
export const isRefusal = (err: unknown): boolean => { const m = String((err as any)?.message ?? err); return /refus|polic|not allowed|forbidden|blocked|denied/i.test(m) && !/timeoutMs|still running/.test(m) }
export function noteProcFailure($: any, err: unknown) {
  if (!isRefusal(err)) return
  PROC.refused++
  if (PROC.shown) return
  PROC.shown = true
  try {
    $.ui.log('ACE ▼ cannot start programs ($.process.run refused, organization policy?): search, learning and the queue are off. /ace-doctor says more.')
    $.ui.status('ACE ▼ process refused')
  } catch { /* the notice never throws into the caller */ }
}

export const CRASH_FILE = (root: string) => `${root}/mod-crash.json`
// a session start that found sessions which never ended (health.staleScan / a reload after a gap): one line, once per load, and the marker
export async function crashNotice($: any, L: Load, s: Sess) {
  try {
    if (!L.health.stale || L.health.crashShown) return
    L.health.crashShown = true
    const prior = JSON.parse(await $.fs.read(CRASH_FILE(s.root)).catch(() => '{}'))
    const count = (Number(prior.count) || 0) + L.health.stale
    await $.fs.write(CRASH_FILE(s.root), JSON.stringify({ count: Math.min(count, 9999), last_at: await $.clock.now() }))
    $.ui.log('ACE ▼ an earlier session did not end cleanly: the ACE mod may have been unloaded after crashes there (its learning can be missing). /reload-plugins restarts a mod that is off.')
  } catch { /* detection only */ }
}
export async function lifeLines($: any, root: string): Promise<string[]> {
  const out = [PROC.refused ? `process  ✗ $.process.run refused ${PROC.refused} time${PROC.refused === 1 ? '' : 's'} since this load (organization policy?): search, learning and the queue cannot run`
    : 'process  ✓ no $.process.run refusal since this load']
  try {
    const c = JSON.parse(await $.fs.read(CRASH_FILE(root)))
    const age = Math.max(0, Math.floor((await $.clock.now() - Number(c.last_at)) / 86_400_000))
    out.push(`crash    ${Number(c.count) || 0} earlier session${Number(c.count) === 1 ? '' : 's'} ended without session.end (last ${age}d ago): the mod may have been unloaded after crashes`)
  } catch { out.push('crash    none') }
  return out
}
