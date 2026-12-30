// session.compact: the §31 dedupe reset after a main compaction; prompt.compose then adds the task's re-inject copy as its own section
// until the next prompt injects fresh (item A: patterns survive a main compaction natively; not on guarded seats' precompute).
// Every compaction the hook sees (main, sub-agent, any trigger, skipped or not) leaves ONE local row `compaction`, closed fields only (no text).
import { rm } from '../io/fs'
import { nowIso, relLog } from '../io/log'
import { type HookArgs, type Load, disabled, ensure } from '../io/state'
import { reinjectIds } from './compose'

// the host's closed set (SessionCompactTrigger); anything else is logged as 'other'
const TRIGGERS = new Set(['manual', 'auto', 'plugin', 'precompute'])

export async function sessionCompact($: HookArgs<'session.compact'>[0], L: Load, e: HookArgs<'session.compact'>[1], next: HookArgs<'session.compact'>[2]) {
  const r = await next(e)
  let reset = false
  try {
    if (!e.agentId && e.trigger !== 'precompute' && r && !r.skip) {
      const s = await ensure($, L)
      if (s && !(await disabled($, s))) {
        L.compacted = true
        reset = true
        L.ctxTokens = undefined  // 8.4.5: the reset happened here; the next usage reading starts a new baseline (no second reset)
        const fi = `${s.sdir}/full-injected.json`
        if (await $.fs.exists(fi)) await rm($, fi)  // §31 dedupe starts over
      }
    }
  } catch { /* no reset: the next prompt injects fresh anyway */ }
  try {
    const s = await ensure($, L)
    if (s && !(await disabled($, s)))
      await relLog($, s, { timestamp: await nowIso($), event: 'compaction', session_id: s.sessionId, project_id: s.project,
        trigger: TRIGGERS.has(e.trigger as string) ? e.trigger : 'other', agent: !!e.agentId, skipped: !!r?.skip, reset,
        lessons_back: (await reinjectIds($, L, s)).length, source: 'mod' })
  } catch { /* a failed row never breaks the compaction */ }
  return r
}
