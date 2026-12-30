// Fired counters (counts and names only, never text, ids or paths): per hook of register.ts and per background job, how often it was
// entered, when last, its slowest call. Per-load memory only; the counting path is synchronous and swallows every failure of its own,
// so a hook runs exactly as before. The registered set is named where the hooks are registered (register.ts seed): "registered but never seen" is nameable.
// The heartbeat (io/health.ts) copies the counts into PARTS_FILE of the session folder; session.end and the stale scan write `mod_parts` rows.
export type Part = { n: number; at: number; slow: number }
export type Parts = { reg: Set<string>; seen: Map<string, Part> }
// THE plugin's own names, one list each: the registrations of register.ts (seed(P, HOOKS)), the concrete events the two globs' matchers let
// through, the background jobs. Nothing else is counted, and a heartbeat file naming anything else is invalid.
export const HOOKS = ['session.start', 'session.compact', 'prompt.compose', 'prompt.submit', 'classic.UserPromptSubmit', 'classic.Stop', 'classic.SubagentStop',
  'classic.PostToolUse', 'classic.PostToolUseFailure', 'turn.start', 'agent.spawn', 'tool.call', 'tool.*', 'prompt.*', 'turn.complete', 'session.end', 'command.run', 'ui.render']
export const GLOB_EVENTS = ['tool.check', 'tool.judge', 'prompt.attachment']
export const JOBS = ['job.heartbeat', 'job.receipt_drain', 'job.learn_dispatch', 'job.vote_send']
export const PART_NAMES = [...HOOKS, ...GLOB_EVENTS, ...JOBS]
const OWN = new Set(PART_NAMES)
export const PARTS_FILE = 'mod-parts.json', PARTS_FILE_MAX = 8192
export const NAME_RE = /^[a-zA-Z.*_]{3,40}$/
const KEYS_MAX = 40, COUNT_MAX = 9999, LIST_MAX = 12, SLOW_MAX = 1_000_000  // SLOW_MAX: the reader's limit (partsFromText): a longer call is stored as it
// the counters' clock (wall ms); a test may set now (Date.now is read-only in the test kit)
export const partsClock = { now: (): number => Date.now() }
export const newParts = (): Parts => ({ reg: new Set(JOBS), seen: new Map() })

// one call entered under these names; the returned function records its duration (the slowest one is kept). Never throws.
export function enterPart(P: Parts | undefined, ...names: (string | undefined)[]): () => void {
  try {
    if (!P) return () => {}
    const t0 = partsClock.now(), got: Part[] = []
    for (const k of names) {
      if (typeof k !== 'string' || !OWN.has(k)) continue
      const p = P.seen.get(k) ?? (P.seen.size < KEYS_MAX ? { n: 0, at: 0, slow: 0 } : undefined)
      if (!p) continue
      p.n = Math.min(p.n + 1, COUNT_MAX); p.at = t0
      P.seen.set(k, p); got.push(p)
    }
    return () => { try { const ms = Math.min(partsClock.now() - t0, SLOW_MAX); for (const p of got) if (ms > p.slow) p.slow = ms } catch { /* counting only */ } }
  } catch { return () => {} }
}
// the registered set, named where the hooks are registered (register.ts), before any of them fires
export function seed(P: Parts, names: string[]) { try { for (const n of names) P.reg.add(n) } catch { /* counting only */ } }
// a hook's result passed through untouched (the same value, the same promise); its settling records the duration. Never throws.
export function track<T>(done: () => void, r: T): T {
  try { if (r && typeof (r as any).then === 'function') (r as any).then(done, done); else done() } catch { /* counting only */ }
  return r
}
const failedNames = (failed: Map<string, number>) => new Set([...failed].filter(([, v]) => v > 0).map(([k]) => k.slice(0, k.lastIndexOf(':'))))
const sum = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0)
// the row / heartbeat file body: counts and names of the plugin's own events only. slow_ms = the longest call, the chain below included: a hook
// that awaits next() also waits for every later hook and the host's own work, so it is NOT the hook's own time (no own time is measured).
export function partsRow(P: Parts, failed: Map<string, number>) {
  const parts: Record<string, { n: number; slow_ms: number }> = Object.create(null)
  for (const [k, v] of P.seen) parts[k] = { n: v.n, slow_ms: Math.min(v.slow, SLOW_MAX) }
  const never = [...P.reg].filter(n => !P.seen.has(n)).sort()
  return { event: 'mod_parts', parts, never, registered: P.reg.size, seen: P.reg.size - never.length, failed: sum(failed) }
}
// /ace-doctor: the current load. ✗ only for a part with a caught failure; "never seen" alone is not a fault.
export function partsLine(P: Parts, failed: Map<string, number>): string {
  const r = partsRow(P, failed), bad = [...failedNames(failed)].sort()
  const list = r.never.length > LIST_MAX ? [...r.never.slice(0, LIST_MAX), `+${r.never.length - LIST_MAX} more`] : r.never
  const top = [...P.seen].sort((a, b) => b[1].slow - a[1].slow || (a[0] < b[0] ? -1 : 1))[0]
  return `parts    ${bad.length ? `✗ failed: ${bad.join(', ')} · ` : '✓ '}${r.seen} of ${r.registered} seen since the plugin was loaded in this session` +
    (top ? ` · longest call, the chain below included: ${top[0]} ${top[1].slow} ms` : '') + (list.length ? ` · never seen: ${list.join(', ')}` : '') + ' (a call another plugin answers first never reaches ACE and is not counted)'
}
// a heartbeat file read back (another session's, or this one's from before a crash): only a well-formed body, else nothing
export function partsFromText(t: unknown): (Omit<ReturnType<typeof partsRow>, 'event'> & { plugin_version?: string }) | undefined {
  try {
    if (typeof t !== 'string' || t.length > PARTS_FILE_MAX) return undefined
    const j = JSON.parse(t), int = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1e6
    if (!j || j.v !== 1 || !j.parts || typeof j.parts !== 'object' || Array.isArray(j.parts) || !Array.isArray(j.never)) return undefined
    const parts: Record<string, { n: number; slow_ms: number }> = Object.create(null)
    for (const [k, v] of Object.entries(j.parts) as [string, any][]) {
      if (!OWN.has(k) || !v || !int(v.n) || !int(v.slow_ms)) return undefined
      parts[k] = { n: v.n, slow_ms: v.slow_ms }
    }
    if (Object.keys(parts).length > KEYS_MAX || j.never.length > KEYS_MAX || !j.never.every((n: unknown) => typeof n === 'string' && OWN.has(n))) return undefined
    if (!int(j.registered) || !int(j.seen) || !int(j.failed)) return undefined
    const pv = typeof j.plugin_version === 'string' && /^[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}$/.test(j.plugin_version) ? j.plugin_version : undefined  // as state.ts reads the manifest
    return { parts, never: [...j.never], registered: j.registered, seen: j.seen, failed: j.failed, ...(pv ? { plugin_version: pv } : {}) }
  } catch { return undefined }
}
