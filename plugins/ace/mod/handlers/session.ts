import { learnDeferred, recoverDeferred, storeDeferred } from './turn'
// session.start / session.end: the session and its marker at start; at the end the pending self-evals are flushed
// and the session dir is removed unless a detached learn still holds its lock.
import { countUnsent } from '../io/usermsg'
import { rm } from '../io/fs'
import { type HookArgs, type Load, actionTriggerAnnounced, noteSeen, readSeen, deferFile, ensure, noteFolder, pendingFile, pendingFile830, pendingMatches, readState, resolveSession } from '../io/state'
import { startContext } from './context'
import { registerCommands } from '../commands/index'
import { dropRetired } from '../io/retired'
import { autoUpdate } from '../io/update'
import { ORPHAN_MS, enter, markEnded, noteSwallowed, sweepOrphans } from '../io/health'
import { crashNotice } from '../io/life'
import { drainReceipts } from '../io/receipt_queue'
import { unwrittenAtExit } from './show_receipt'
import { endRow, nowIso, relLog } from '../io/log'
import { readJson } from '../io/fs'
import { pyLoads } from '../lib/pyjson'
import { syncStatusline } from '../io/statusline'
import { pruneSearchCache } from '../io/spawn'
import { python } from '../commands/py'
import { endPendingAtExit, lookupHome } from './action_trigger'

export const LEARN_LOCK_MS = 600_000              // learn timeout 300 s + margin

export async function sessionStart($: HookArgs<'session.start'>[0], L: Load, e: HookArgs<'session.start'>[1], next: HookArgs<'session.start'>[2]) {
  const r = await next(e)
  L.interactive = typeof e.isInteractive === 'boolean' ? e.isInteractive : undefined
  try {
    L.sess = await resolveSession($, e.cwd, L)
    if (L.sess) {
      await noteFolder($, L, L.sess)
      // a NEW session begins with no helper seen running; a second start of the same session (a plugin reload or update) keeps the list it has
      if (L.folderCreated === L.sess.sdir && !(await readSeen($, L, L.sess).catch(() => undefined))) await noteSeen($, L, L.sess, [])
      await enter($, L, L.sess)
      if (L.interactive !== false && await actionTriggerAnnounced($, L.sess)) lookupHome($, L)  // ready before the first file step when the announcement is already stored
      await crashNotice($, L, L.sess)  // 8.4.12: an earlier session that never ended: one line, a counter
      const s0 = L.sess
      await sweepOrphans($, s0)  // 8.4.12: orphan session dirs: 7 days, 200 per start
      await sweepSeen($, s0)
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

// reason `unload` (host type file SessionEndReason: this plugin alone was turned off, reloaded, updated or uninstalled, "and the session goes on without
// it"; a fresh load fires session.start again in the same session): only THIS LOAD ends, the conversation and its folder go on. Each step says which it is.
// the host's words (type file: ExitReason of the classic SessionEnd, plus unload); anything else is written as 'unknown'
export const KNOWN_END_REASONS = ['clear', 'resume', 'logout', 'prompt_input_exit', 'other', 'unload'] as const
// the folder goes only where the conversation ends for good or moves to another id; on `other` (a finished -p run, a signal, or Claude Code restarting
// itself under the same id) only for a HEADLESS session and only when this load created the folder (a -p child resuming a live id never removes it):
// thousands of finished -p runs a day would otherwise pile up for the 7-day sweep. Kept on unload, an interactive `other` and an unknown word.
const FINAL_END = new Set(['clear', 'resume', 'logout', 'prompt_input_exit'])
// the marker of a session id seen before (state.ts noteFolder) ages out with the folders' 7-day rule; a file, so its own mtime counts
async function sweepSeen($: any, s: { root: string; pdir: string; sessionId: string }) {
  try {
    const cutoff = await $.clock.now() - ORPHAN_MS
    const old = ((await $.fs.list(s.pdir).catch(() => [])) as any[]).filter(f => f.kind === 'file' && /^seen-/.test(f.name) && f.name !== `seen-${s.sessionId}` && Number(f.mtimeMs) > 0 && Number(f.mtimeMs) < cutoff)
    for (const f of old) await rm($, `${s.pdir}/${f.name}`)  // one call per file: the loader takes no spread argument beside $
  } catch { /* the sweep never blocks the start */ }
}
export async function sessionEnd($: HookArgs<'session.end'>[0], L: Load, e: HookArgs<'session.end'>[1], next: HookArgs<'session.end'>[2]) {
  const s = L.sess ?? await ensure($, L).catch(() => null)
  const reason: string = (KNOWN_END_REASONS as readonly string[]).includes((e as any).reason) ? (e as any).reason : 'unknown'
  const unload = reason === 'unload'
  const createdHere = !!s && L.folderCreated === s.sdir
  const removes = FINAL_END.has(reason) || (reason === 'other' && L.interactive === false && createdHere)
  // 8.4.39: the VERY FIRST step of a session ending: a deferred task goes to the deferred-partial store (one local write). All session.end hooks share the
  // SessionEnd budget (1.5 s unless the user changes it) and the host skips a hook past it; its learn (learnDeferred, below) may be cut off, the next start
  // recovers the file (recoverDeferred). SESSION (not at unload): a deferred task is not finished because the plugin reloads; its deferral is on disk.
  const kept = s && !unload ? await storeDeferred($, L, s) : undefined
  // FIRST, before any step that can run into the host's bound: which end this is and what it intends (will_remove; kept_why only when it keeps the folder).
  // The input names no process or loop (SessionEndInput: reason, sessionId, resume only); interactive (session.start's isInteractive) and created_here
  // are what this load knows about itself. A final end's outcome is its own row, in the finally below.
  if (s) await relLog($, s, { timestamp: await nowIso($), event: 'session_end', reason, will_remove: removes,
    ...(removes ? {} : { kept_why: reason === 'other' && L.interactive === false ? 'not_created_here' : 'reason' }),
    had_folder: await $.fs.exists(s.sdir).catch(() => false), interactive: L.interactive ?? null, created_here: createdHere, session_id: s.sessionId, source: 'mod' }).catch(() => {})
  // one text-free row per session ending: stored | gate_closed | nothing_deferred | error (the task id only where there is a task)
  if (s && kept) await relLog($, s, { timestamp: await nowIso($), event: 'session_end_deferred', outcome: kept.outcome, ...(kept.task ? { task_session_id: kept.task } : {}), session_id: s.sessionId, source: 'mod' }).catch(() => {})
  let removed = false, keptWhy = 'error'
  try { try {
  // votes: nothing here, with no exception. A vote is in the trace queue from its cast on (io/vote.ts queueVote); the queue outlives the session
  // item 1b: the process exits after this; a self-eval still waiting would take its learn with it. Stop waiting, send H2.
  // LOAD (also at unload): these promises live in this load's memory and die with it. Inside the guard: a throw here still leaves the outcome row and next(e)
  for (const p of [...L.pendingLearns]) { p.ctl.abort(); await p.flush().catch(() => false) }
    if (s) {
      // LOAD (also at unload): the pending action answer is held in this load's memory only
      await endPendingAtExit($, L, 4000).catch(() => {})  // a trigger-at-action answer still pending: its task_ended row + empty receipt (a running search: at most 4 s, as the receipt drain below)
      // SESSION (not at unload): the task stored first (above) is learned as a partial trace; a failed or cut-off learn leaves its file for the next start
      if (kept) await learnDeferred($, L, s, kept).catch(() => {})  // 8.4.21
      // SESSION (not at unload): the typed texts stay in their buffer for a later task of this conversation
      if (!unload) await countUnsent($, s).catch(() => {})  // 8.4.21: typed texts that never travelled are counted
      // LOAD (also at unload): mod-ended says this load ended cleanly (no false crash notice for a re-enable after 10 min); the next load's register() resets it
      await markEnded($, L, s, unload ? 'unload' : 'session_end')  // a clean end: the next session.start of this project reads it
      if (!unload) {  // SESSION from here: the end rows and the folder removal
      // A detached learn may still run (it owns its lock): keep the dir until the lock is stale, as ace_session_end.py.
      // 8.4.17: a main task still on disk (and a learn-deferred file) when the session goes ends here: one row per session end (rows only)
      const left = await readState($, s, 'main').catch(() => null)
      const tsid = left?.task_session_id
      if (typeof tsid === 'string' && tsid)
        {
          const deferred = await $.fs.exists(deferFile(s)).catch(() => false)
          await endRow($, L, s, { event: 'session_end_pending', deferred, ...(deferred ? { count: 1 } : {}), task_session_id: tsid })
        }
      // 8.4.18: a queued prompt still waiting in the pending slot ends with the session too (its id never became a task). Typed into a running task (the slot
      // names it: `into`) and never given a turn of its own: it went into that task (task_absorbed). An older slot without `into`: session_end_pending as before
      for (const f of [pendingFile(s), pendingFile830(s)]) {  // 8.3.0 file too
        const pend = await readJson($, f).catch(() => null)
        const pid = (() => { try { return pyLoads(pend?.state)?.task_session_id } catch { return null } })()
        // C744: absorbed only when the host's queued_command for this text was seen in this load (L.absorbSeen); a slot that never reached the task
        // (taken back, turn aborted) ends as session_end_pending
        if (typeof pend?.into === 'string' && pend.into && (L.absorbSeen ?? []).some(x => x.into === pend.into && pendingMatches(pend, x.t))) await endRow($, L, s, { event: 'task_absorbed', task_session_id: pid, into: pend.into, at: 'session_end' })
        else await endRow($, L, s, { event: 'session_end_pending', deferred: false, queued: true, task_session_id: pid })
      }
      L.absorbSeen = undefined  // C744: cleared with the session
      const now = await $.clock.now()
      const entries: any[] = await $.fs.list(s.sdir).catch(() => [])
      let busy = false
      for (const f of entries) {
        if (!/^learn-inflight-.*\.lock$/.test(f.name)) continue
        const st = await $.fs.stat(`${s.sdir}/${f.name}`).catch(() => null)
        if (st && now - st.mtimeMs < LEARN_LOCK_MS) busy = true
      }
      // the folder goes only on a final end (FINAL_END, a headless other this load created); the outcome row is written in the finally
      if (busy) keptWhy = 'busy'
      else if (removes) { keptWhy = 'rm_failed'; removed = (await rm($, s.sdir))?.exitCode === 0 }
      }
    }
  } finally {  // a final end's outcome, exactly one row: removed (rm exit 0) or kept with why busy | error | rm_failed
    if (s && removes) await relLog($, s, { timestamp: await nowIso($).catch(() => null), reason, ...(removed ? { event: 'session_folder_removed' } : { event: 'session_folder_kept', why: keptWhy }),
      session_id: s.sessionId, source: 'mod' }).catch(() => {})
  } } catch { /* never block the exit */ }
  // LOAD (also at unload): bounded sends of receipts due now; what is left stays on disk for the next load or session
  // 8.4.25: the show receipts due now (the hook calls' settled receipts written first: handlers/show_receipt.ts settleCall), LAST and bounded: at most 2 sends,
  // raced against a 4 s deadline (a hung send never holds the exit; the rest waits for the next start). Notes still unwritten then (the race lost, or no
  // session to drain for) are counted: one not_written row per session, so a loss is visible as missing, never as "not used".
  try { const deadline = new Promise<void>(r => { $.clock.after(4000, () => r()) }); await Promise.race([(L.receiptFlush ?? Promise.resolve()).then(() => s ? drainReceipts($, L, s, { force: true, perRun: 2, legacy: true }) : undefined), deadline]) } catch { /* never block the exit */ }
  try { await unwrittenAtExit($, L) } catch { /* never block the exit */ }
  // LOAD (also at unload): this load's memory
  L.tools.clear(); L.toolBytes?.clear(); L.toolBudgetFull?.clear(); L.turnAnchor.clear(); L.spawnPrompts.clear(); L.late.clear(); L.agentTypes.clear(); L.earlyStart.clear()
  L.sess = null
  L.lastBoundTask = undefined  // 8.4.39: the session's last bound task goes with the session
  L.reprobeGen++  // 8.2.4: stops a server_error re-probe chain
  return next(e)
}
