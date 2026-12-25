import { endDeferred, recoverDeferred } from './turn'
// session.start / session.end: the session and its marker at start; at the end the pending self-evals are flushed
// and the session dir is removed unless a detached learn still holds its lock.
import { countUnsent } from '../io/usermsg'
import { rm } from '../io/fs'
import { type HookArgs, type Load, deferFile, ensure, pendingFile, pendingFile830, readState, resolveSession } from '../io/state'
import { startContext } from './context'
import { registerCommands } from '../commands/index'
import { dropRetired } from '../io/retired'
import { autoUpdate } from '../io/update'
import { enter, markEnded, noteSwallowed, sweepOrphans } from '../io/health'
import { crashNotice } from '../io/life'
import { drainReceipts } from '../io/receipt_queue'
import { flushVote } from '../io/vote'
import { endRow, nowIso, relLog } from '../io/log'
import { readJson } from '../io/fs'
import { pyLoads } from '../lib/pyjson'
import { syncStatusline } from '../io/statusline'
import { pruneSearchCache } from '../io/spawn'
import { python } from '../commands/py'
import { endPendingAtExit } from './action_trigger'

export const LEARN_LOCK_MS = 600_000              // learn timeout 300 s + margin

export async function sessionStart($: HookArgs<'session.start'>[0], L: Load, e: HookArgs<'session.start'>[1], next: HookArgs<'session.start'>[2]) {
  const r = await next(e)
  L.interactive = typeof e.isInteractive === 'boolean' ? e.isInteractive : undefined
  try {
    L.sess = await resolveSession($, e.cwd, L)
    if (L.sess) {
      await enter($, L, L.sess)
      await crashNotice($, L, L.sess)  // 8.4.12: an earlier session that never ended: one line, a counter
      await sweepOrphans($, L.sess)  // 8.4.12: orphan session dirs: 7 days, 200 per start
      await syncStatusline($, L.sess)  // 8.4.12: an installed statusline copy follows the plugin's script (the deleted ace_install_cli.py did it)
      await pruneSearchCache($, L.sess)  // 8.4.12: entries past the 15-min TTL and orphan .used-* files
    }
  } catch { void noteSwallowed($, L, 'session.start') }
  // the floor (2.1.311) has no tool.judge event (register.ts hears it through a glob): no permission_gate trace there, one log row per session (not the
  // trace's mod_health). $.session.version() is only a STAND-IN probe for that availability (it is absent on the floor too, not a statement about tool.judge): a call on `$` a build lacks throws a TypeError where it is made.
  try { await $.session.version() } catch (err) {
    if (err instanceof TypeError && L.sess) await relLog($, L.sess, { timestamp: await nowIso($), event: 'mod_feature_unavailable', feature: 'tool.judge', note: 'permission_gate trace unavailable on this Claude Code version', session_id: L.sess.sessionId, source: 'mod' }).catch(() => undefined)
  }
  if (L.sess) void drainReceipts($, L, L.sess, { force: true })  // 8.4.25: show receipts an earlier session could not send (not awaited)
  try { autoUpdate($, L) } catch { /* round 4: below client_policy min, non-interactive only; never blocks the start */ }
  // 8.4.12: the trace queue's session start (the old --update-check sweep + --replay rows): the script stays Python (a learn child cannot be a mod), the mod only spawns it
  void python($, 'utils/ace_trace_queue.py', ['--session-start', '--sweep', '--cwd', e.cwd], $.plugin.root, 30_000).catch(() => undefined)
  await registerCommands($).catch(() => undefined)
  await dropRetired($).catch(() => undefined)  // 8.4.12: what an older version left behind is dropped
  await startContext($, L, e.cwd)  // the status call itself runs in the background
  // 8.4.21: a deferred task an earlier session of this project could not send
  try { const s0 = await ensure($, L); if (s0) await recoverDeferred($, L, s0) } catch { /* never block the start */ }
  return r
}

export async function sessionEnd($: HookArgs<'session.end'>[0], L: Load, e: HookArgs<'session.end'>[1], next: HookArgs<'session.end'>[2]) {
  const s = L.sess ?? await ensure($, L).catch(() => null)
  // item 1b: the process exits after this; a self-eval still waiting would take its learn with it. Stop waiting, send H2.
  for (const p of [...L.pendingLearns]) { p.ctl.abort(); await p.flush().catch(() => false) }
  try {
    if (s) {
      await flushVote($, L, s).catch(async () => relLog($, s, { timestamp: await nowIso($), event: 'vote_dropped', reason: 'session_end_unflushed', session_id: s.sessionId, source: 'mod' }).catch(() => {}))  // 8.4.5: a pending vote leaves with the session (queued feedback trace), before the dir goes
      await endPendingAtExit($, L, 4000).catch(() => {})  // a trigger-at-action answer still pending: its task_ended row + empty receipt (a running search: at most 4 s, as the receipt drain below)
      await endDeferred($, L, s).catch(() => {})  // 8.4.21: a deferred task is learned as a partial trace (stored for the next start if it fails)
      await countUnsent($, s).catch(() => {})  // 8.4.21: typed texts that never travelled are counted
      await markEnded($, L, s)  // a clean end: the next session.start of this project reads it
      // A detached learn may still run (it owns its lock): keep the dir until the lock is stale, as ace_session_end.py.
      // 8.4.17: a main task still on disk (and a learn-deferred file) when the session goes ends here: one row per session end (rows only)
      const left = await readState($, s, 'main').catch(() => null)
      const tsid = left?.task_session_id
      if (typeof tsid === 'string' && tsid)
        {
          const deferred = await $.fs.exists(deferFile(s)).catch(() => false)
          await endRow($, L, s, { event: 'session_end_pending', deferred, ...(deferred ? { count: 1 } : {}), task_session_id: tsid })
        }
      // 8.4.18: a queued prompt still waiting in the pending slot ends with the session too (its id never became a task)
      for (const f of [pendingFile(s), pendingFile830(s)]) {  // 8.3.0 file too
        const pend = await readJson($, f).catch(() => null)
        const pid = (() => { try { return pyLoads(pend?.state)?.task_session_id } catch { return null } })()
        await endRow($, L, s, { event: 'session_end_pending', deferred: false, queued: true, task_session_id: pid })
      }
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
  // 8.4.25: the show receipts due now, LAST and bounded: at most 2 sends, raced against a 4 s deadline (a hung send never holds the exit; the rest waits for the next start)
  try { if (s) { const deadline = new Promise<void>(r => { $.clock.after(4000, () => r()) }); await Promise.race([drainReceipts($, L, s, { force: true, perRun: 2 }), deadline]) } } catch { /* never block the exit */ }
  L.tools.clear(); L.toolBytes?.clear(); L.toolBudgetFull?.clear(); L.turnAnchor.clear(); L.spawnPrompts.clear(); L.late.clear(); L.agentTypes.clear(); L.earlyStart.clear()
  L.agentEffort.clear(); L.domains = null; L.sess = null
  L.reprobeGen++  // 8.2.4: stops a server_error re-probe chain
  return next(e)
}
