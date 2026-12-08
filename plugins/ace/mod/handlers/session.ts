// session.start / session.end: the session and its marker at start; at the end the pending self-evals are flushed
// and the session dir is removed unless a detached learn still holds its lock.
import { rm } from '../io/fs'
import { type HookArgs, type Load, ensure, resolveSession, touchMarker } from '../io/state'
import { startContext } from './context'
import { registerCommands } from '../commands/index'
import { resumeBackfill } from '../io/backfill_io'
import { autoUpdate } from '../io/update'
import { enter, markEnded, noteSwallowed } from '../io/health'
import { flushVote } from '../io/vote'
import { nowIso, relLog } from '../io/log'

export const LEARN_LOCK_MS = 600_000              // ace_session_end.py: learn timeout 300 s + margin

export async function sessionStart($: HookArgs<'session.start'>[0], L: Load, e: HookArgs<'session.start'>[1], next: HookArgs<'session.start'>[2]) {
  const r = await next(e)
  L.interactive = typeof e.isInteractive === 'boolean' ? e.isInteractive : undefined
  try {
    L.sess = await resolveSession($, e.cwd, L)
    if (L.sess) {
      await touchMarker($, L, L.sess, await $.clock.now())
      await enter($, L, L.sess)
    }
  } catch { /* the Python chain takes over without a marker */ void noteSwallowed($, L, 'session.start') }
  try { autoUpdate($, L) } catch { /* round 4: below client_policy min, non-interactive only; never blocks the start */ }
  await registerCommands($).catch(() => undefined)
  await resumeBackfill($).catch(() => undefined)  // 8.2.0: a fresh backfill run marker continues (its timers died with the reload)
  await startContext($, L, e.cwd)  // the status call itself runs in the background
  return r
}

export async function sessionEnd($: HookArgs<'session.end'>[0], L: Load, e: HookArgs<'session.end'>[1], next: HookArgs<'session.end'>[2]) {
  const s = L.sess ?? await ensure($, L).catch(() => null)
  // item 1b: the process exits after this; a self-eval still waiting would take its learn with it. Stop waiting, send H2.
  for (const p of [...L.pendingLearns]) { p.ctl.abort(); await p.flush().catch(() => false) }
  try {
    if (s) {
      await flushVote($, L, s).catch(async () => relLog($, s, { timestamp: await nowIso($), event: 'vote_dropped', reason: 'session_end_unflushed', session_id: s.sessionId, source: 'mod' }).catch(() => {}))  // 8.4.5: a pending vote leaves with the session (queued feedback trace), before the dir goes
      await markEnded($, L, s)  // a clean end: the next session.start of this project reads it
      // A detached learn may still run (it owns its lock): keep the dir until the lock is stale, as ace_session_end.py.
      const now = await $.clock.now()
      const entries: any[] = await $.fs.list(s.sdir).catch(() => [])
      let busy = false
      for (const f of entries) {
        if (!/^learn-inflight-.*\.lock$/.test(f.name)) continue
        const st = await $.fs.stat(`${s.sdir}/${f.name}`).catch(() => null)
        if (st && now - st.mtimeMs < LEARN_LOCK_MS) busy = true
      }
      if (!busy) await rm($, s.sdir)
    }
  } catch { /* never block the exit */ }
  L.tools.clear(); L.toolBytes?.clear(); L.toolBudgetFull?.clear(); L.turnAnchor.clear(); L.spawnPrompts.clear(); L.late.clear(); L.agentTypes.clear(); L.earlyStart.clear()
  L.agentEffort.clear(); L.domains = null; L.sess = null; L.markerAt = 0
  L.reprobeGen++  // 8.2.4: stops a server_error re-probe chain
  return next(e)
}
