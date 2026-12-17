// session.compact: the §31 dedupe reset after a main compaction; prompt.compose then adds the task's re-inject copy as its own section
// until the next prompt injects fresh (item A: patterns survive a main compaction natively; not on guarded seats' precompute).
import { rm } from '../io/fs'
import { type HookArgs, type Load, disabled, ensure } from '../io/state'

export async function sessionCompact($: HookArgs<'session.compact'>[0], L: Load, e: HookArgs<'session.compact'>[1], next: HookArgs<'session.compact'>[2]) {
  const r = await next(e)
  try {
    if (!e.agentId && e.trigger !== 'precompute' && r && !r.skip) {
      const s = await ensure($, L)
      if (s && !(await disabled($, s))) {
        L.compacted = true
        L.ctxTokens = undefined  // 8.4.5: the reset happened here; the next usage reading starts a new baseline (no second reset)
        const fi = `${s.sdir}/full-injected.json`
        if (await $.fs.exists(fi)) await rm($, fi)  // §31 dedupe starts over
      }
    }
  } catch { /* no reset: the next prompt injects fresh anyway */ }
  return r
}
