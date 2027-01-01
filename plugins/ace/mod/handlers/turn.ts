// turn.start / turn.complete: task anchors, the learn (Haiku self-eval, F-080 credit, detached launcher), abstain/reap.
import { deepRedact, redactSafe } from '../lib/redact'
import { localValue, readText, rm, run, writePrivate, readJson } from '../io/fs'
import { interpreter } from '../io/python'
import { healthMeta } from '../io/health'
import { enterPart } from '../io/parts'
import { SINK_WRITE_SH } from '../lib/sh'
import { endRow, logsSafe, nowIso, relLog } from '../io/log'
import { LAUNCHER_MS, aceEnv, cliHead, engineScript, ids, traceGit } from '../io/spawn'
import { authHeld, noteDeadAuth } from '../io/auth'
import { type Inflight, type Load, type Sess, noteSeen, readSeen, updateState, combineAnswers, deferAnswerFile, joinAnswers, readDeferAnswer, storeDeferAnswer, conversationArm, clearTools, cohortEnv, fullStepsEnabled, readState, stateFile, takeFollowup, takeTools, followupTargetFile, followupMode, uuid, type HookArgs, clearDeferred, deferFile, deferredAnchor, disabled, enqueue, toolsFile, ensure, pendingFile, pendingFile830, pendingMatches, readOrigin } from '../io/state'
import { appliedControlPct, normalizeVariant, sha256Hex } from '../lib/cohort'
import { APPLIED_LOG_IDS_CAP, type ToolRec, appliedLogIds, shownByRetrieval, shownUnion, parseAceReview, parseUsedIds, selfEvalPrompt, usedPatternIds, afterOf, textHaystack } from '../lib/evidence'
import { DECLARED_CLASSES, NO_DECLARATION, evidenceByLogId, runIntake, weakRejectable, withoutNoneHeader } from '../lib/declare'
import { num, pyDumps, pyLoads } from '../lib/pyjson'
import { answerTail } from '../lib/rejection'
import { appliedProfile, safeComponent as safe } from '../lib/state'
import { isValidPatternId } from '../lib/render'
import { BUDGET_MS, BUDGET_WAITED_MS, staleCheck } from '../lib/stale'
import { FALLBACK_ON_3, OUTCOME_RULE, deferringEntry, buildTrace, hiddenCounts, offStep, recStatus, detachedLearnArgv, hardCapBytes, hasStretchWork, hasSubstantialWork, textCapChars, isTrivialTask, isUuid, learnArgv, reclaimTrace } from '../lib/trace'
import { enqueueVerified } from '../io/vote'
import { hasKeys, keyFields, refusedCounts } from '../lib/refused'
import { countAlias, countAnswer, noteTarget, readCount, readTarget, resetAnswers } from '../io/reaction'
import { learnLine } from '../ui/status'
import { SUBAGENT_QUERY_MAX, cpSlice, dropTrailingSlashes, normWs } from '../lib/text'
import { anchorRun, checkPlaceholder } from './agent'
import { continueTask, continuationOf, isSent, noteLastTask, noteSent, readLastTask, wakeKind } from '../io/continuation'
import { doubleBookedFile, queueOwnText, dropOwnRecords, restoreTyped, snapshotTyped, dropPromoted, dropUserMessages, noteAnswer, queueEntries, takeQueue, withKinds, partialTracesGate, shapeFollowUp, taskAnswerEndOpen, takeDoubleBooked, takeUserMessages, settleTyped, userMessagesGate, writeDoubleBooked, hostDelivers, type Taken } from '../io/usermsg'

// Reap a finished task's state; main keeps rendered-main.txt for the SessionStart compact re-inject (patterns_used_state).
export async function reap($: any, L: Load, s: Sess, key: string, state: any) {
  if (key === 'main') L.mainSeen = 0
  if (key === 'main' && typeof state?.task_session_id === 'string' && state.task_session_id) { const r = L.reapedMain ??= new Set(); if (r.size > 500) r.clear(); r.add(state.task_session_id) }
  // '' = this task's search rendered nothing: the previous task's copy goes too, so a compaction re-inserts nothing
  if (key === 'main' && state?.rendered_context) await writePrivate($, `${s.sdir}/rendered-main.txt`, state.rendered_context)
  if (key === 'main' && state?.rendered_context === '') await rm($, `${s.sdir}/rendered-main.txt`)
  await noteLastTask($, L, s, key, state)  // the ONE writer of the last-task record (io/continuation.ts): every task end, learned or skipped
  await rm($, stateFile(s, key))
  await clearTools($, L, s, key)
  L.late.delete(key)
  if (key === 'main') await dropUserMessages($, L, s, state?.task_session_id, 'task_ended').catch(() => {})  // 8.4.21: a task that ends without a learn takes its typed-text buffer along (counted)
}
// 8.4.5: the ids INJECTED into the task (state pattern_ids through retrieval_log_ids), recorded as `shown_ids` ONLY when nothing was evidenced:
// the fallback of the EXPLICIT vote commands (io/vote.ts). With evidenced ids the record is byte-identical to 8.4.5.
// the vote record's declared_ids: the ids of the record the answer declared on its own account (declared_own / declared_bare, lib/declare.ts weakRejectable),
// the weak rejection's selection. LOCAL only (the record never goes into a trace or a request); omitted when empty
const declaredField = (ev: Record<string, string>, ids: number[]) => {
  const d = ids.filter(i => weakRejectable(ev[String(i)]))
  return d.length ? { declared_ids: d } : {}
}
const shownField = (state: any, applied: number[]) => {
  const ids = applied.length ? [] : appliedLogIds(state?.pattern_ids ?? [], state?.retrieval_log_ids ?? {}).ids
  return ids.length ? { shown_ids: ids } : {}
}
// a turn with a search or shown lessons
const hasLessons = (state: any) => !!state?.retrieval_id || (Array.isArray(state?.pattern_ids) && state.pattern_ids.length > 0)
// a MACHINE turn (task_origin) with a search or shown lessons writes its own record, as a person's task does (its ids by declaration / token evidence, else
// shown; the record carries task_origin): the answer count (io/reaction.ts) decides whether words may use it. A stretch never: it continues its launcher (countTurn).
const machineRecord = (state: any) => typeof state?.task_origin === 'string' && !!state.task_origin && state.machine_stretch !== true && hasLessons(state)
const originField = (state: any) => machineRecord(state) ? { task_origin: state.task_origin as string } : {}
// 8.4.21: the one log row of a main learn that had typed texts: COUNTS only, never text
async function userMessagesRow($: any, s: Sess, typed: (NonNullable<Taken> & { queued?: number }) | undefined, tsid: string | undefined, sent: number, omitted: number, dropped: string | null, kept?: { text: string; pasted_chars?: number; pasted_prose_chars?: number; truncated_chars?: number }[], omittedChars?: number) {
  if (!typed) return
  const c = typed.counts
  await relLog($, s, { timestamp: await nowIso($), event: 'user_messages_attached', session_id: s.sessionId, task_session_id: tsid ?? null, sent, delivered: typed.entries.length, undelivered: typed.undelivered, queued_taken: typed.queued ?? 0,
    not_human: c.not_human, origin_unknown: c.origin_unknown, machine_text: c.machine_text, empty_after_redaction: c.empty_after_redaction, omitted, kinds: c.kinds,
    ...typed.proof, qc_unmatched: c.qc_unmatched ?? 0,  // how the delivered ones were proven (io/usermsg.ts noteQueuedCommand, markDelivered)
    total_chars: (kept ?? []).reduce((n, m) => n + [...m.text].length, 0), omitted_chars: omittedChars ?? 0,
    pasted_chars: (kept ?? []).reduce((n, m) => n + (m.pasted_chars ?? 0), 0), pasted_prose_chars: (kept ?? []).reduce((n, m) => n + (m.pasted_prose_chars ?? 0), 0), truncated_chars: (kept ?? []).reduce((n, m) => n + (m.truncated_chars ?? 0), 0), ...(dropped ? { dropped } : {}), source: 'mod' }).catch(() => {})
}
// true = a learn was dispatched (the detached launcher started); 'later' = it goes out after the self-eval, which logs the line
export async function learn($: any, L: Load, s: Sess, key: string, answer: string, hook: 'Stop' | 'SubagentStop',
  legacySummaryCap = 2000, usedText = answer, anchorId: string | null = null,
  partial?: { follow: { text: string; truncated: boolean; ts: string; answer_end?: string; pasted_chars?: number; pasted_prose_chars?: number; truncated_chars?: number } | null; outcome?: { why?: string; skip?: string }; bare?: boolean },  // outcome: why a partial learn sent nothing (skipped / parked / no_python / not_sent); skip: the skip rule's own word; bare (8.4.39, an aborted sub-agent turn): no retrieval_id, shown searches or applied ids
  deferred?: { answer?: string; evalOk?: boolean; onUnsent?: () => Promise<void>; key?: string },  // key: a stored deferred task's idempotency key (8.4.39)
  noState?: { anchor_from: string | null; anchor_deferred: boolean; session_dir_recreated: boolean }): Promise<boolean | 'later'> {  // noState: a turn end's facts for the no-state row (turnComplete)  // 8.4.25 deferred: the task was delegated; answer = its stored ORIGINAL answer (evalOk: a partial trace may self-eval)  // anchorId: the turn anchor, the task id a missing / unreadable state cannot give
  const t0 = await $.clock.now()
  const agentId = key === 'main' ? undefined : key
  const recs = await takeTools($, L, s, key)
  if (key === 'main' && !recs.length && L.mainSeen > 0)  // item 4: a seen-once anomaly (Stop learned tools: 0 after Bash calls)
    await relLog($, s, { timestamp: await nowIso($), event: 'tools_mismatch', hook: 'Stop', recorded: 0, seen: L.mainSeen, source: 'mod' })
  let state = await readState($, s, key)
  // 8.4.17: readJson swallows every failure, so a state file that EXISTS but read as nothing (a transient read error) is told from a missing one:
  // one retry after a short pause (main Stop only; a sub-agent keeps its behaviour), then 'state_unreadable'
  let unreadable = false
  if (!state && key === 'main' && hook === 'Stop' && await $.fs.exists(stateFile(s, key)).catch(() => false)) {
    await $.clock.sleep(150).catch(() => {})
    state = await readState($, s, key)
    unreadable = !state
  }
  // 8.2.9: every main Stop with a task state first records it with [] ids (skipped tasks stay so; a turn without state, e.g. a
  // task-notification, keeps the previous record): a rejection must hit the task it rejected, never an older one. The real
  // record further down overwrites it once the evidenced ids are known (after the self-eval).
  // 'provisional' lasts only while this learn runs: endTarget (the ONE finalise step: the finally below noteMain until dispatch takes over, then dispatch's
  // own finally) marks the record final if it still names this task as provisional (a skip, a throw, a parked learn, a failed final write)
  let noted = false
  const endTarget = async () => { if (noted) await noteTarget($, s, { final: state?.task_session_id }) }
  const noteMain = async () => {
    // a machine task without lessons never replaces the record (8.4.7); one with lessons does (machineRecord); a prompt that may not vote never does
    if (!partial && key === 'main' && hook === 'Stop' && (!state?.task_origin || machineRecord(state)) && !state?.non_voter && (noted = true))
      await noteTarget($, s, { task_session_id: state?.task_session_id ?? null, applied_log_ids: [], ...shownField(state, []), answer_tail: answerTail(answer), retrieval_id: state?.retrieval_id ?? null, state: 'provisional', ...originField(state) })  // 8.4.3: the target of an unresolved vote (the follow-up target has its own file)
  }
  if (!state) {
    await clearTools($, L, s, key)
    // which path got here (closed words / booleans): anchor_from prompt | pending | state | turn_end (turnStart / turnComplete), anchor_deferred (the deferral
    // marker named the anchor), session_dir_recreated (this turn recreated the session folder), all null when no turn end called (a deferred / peer close,
    // a session end or start); task_ended_before: this load already reaped that task id (memory only: a reload forgets)
    if (hook === 'Stop') await relLog($, s, { timestamp: await nowIso($), event: 'learn_skipped', hook, session_id: s.sessionId, reason: unreadable ? 'state_unreadable' : 'no_task_state', task_session_id: anchorId,
      ...(noState ?? { anchor_from: null, anchor_deferred: null, session_dir_recreated: null }), task_ended_before: !!anchorId && !!L.reapedMain?.has(anchorId), source: 'mod' })
    return false
  }
  // 8.4.21: this task's mid-turn texts, taken out of the buffer now (with the state and the tools): a new prompt may start while a self-eval runs
  // wake continuation (io/continuation.ts): a machine stretch under its own fresh id. Its task_origin keeps it out of everything a person's task does
  // (typed texts, votes, follow-up, reaction target, self-eval: the `machine` / task_origin guards below; a sub-agent never does them)
  const cont = continuationOf(state), contRow = cont ? { continuation_seq: cont.seq } : {}
  let fly: Inflight | undefined  // this learn's tracking of its taken typed texts (io/usermsg.ts settleTyped)
  let typed: Taken = key === 'main' && !state.task_origin ? await takeUserMessages($, L, s, state.task_session_id).catch(() => undefined) : undefined
  // B1: queued NOW, before the self-eval window: a text that starts its own turn meanwhile is found there (dropPromoted); this task's trace never takes it
  if (typed?.raw.length) await queueEntries($, L, s, typed.raw.filter(x => x.step === undefined), 'undelivered', state.task_session_id)
  await noteMain()  // before the self-eval window: a quick rejection then finds [] (empty_ids), never an older task's ids
  // from here to the hand-over to dispatch (which ends the target in its own finally), any end of this learn (a skip, a throw) runs endTarget once
  let handed = false
  try {
  const prompt: string = state.user_prompt ?? ''
  const machine: string | undefined = key === 'main' && typeof state.task_origin === 'string' && state.task_origin ? state.task_origin : undefined  // 8.4.7: a machine-origin task: no votes, no rejection record, no self-eval
  const nonVoter = state.non_voter === true  // its prompt may not vote: it writes neither the vote target nor the follow-up target (everything else as a person's task)
  const agentType: string = agentId ? state.agent_type ?? 'unknown' : 'main'
  // a sub-agent's task is its whole brief; what counts as trivial is decided on its first 500 characters, as when only those were stored
  // a continuation's trivial gate reads the ORIGINAL task text (its record), never the combined text or the waking text
  const subCont = cont && agentId ? cont : undefined  // a sub-agent's continuation reads its record; a main stretch is its own task (the session's values)
  const rec = subCont ? await readLastTask($, s, key).catch(() => undefined) : undefined
  const orig = rec?.task_session_id === cont?.task_session_id ? rec : undefined
  const gatePrompt = subCont ? orig?.user_prompt ?? prompt : prompt
  const gateText = agentId ? cpSlice(gatePrompt, SUBAGENT_QUERY_MAX) : gatePrompt
  // a stretch is learned only with >= 3 calls and a state-changing one; its id must be a fresh uuid, never the first task's (a known session id without a
  // retrieval id would book that session's search rows as shown-not-used): else no trace
  // trivial: the plain-prefix rule with the declared list (ACE_MACHINE_PROMPT_PREFIXES), main and sub-agent alike (as released)
  const skip = !gatePrompt || (!machine && isTrivialTask(gateText, s.extraPrefixes)) ? 'trivial_task' : !(state.machine_stretch === true || cont ? hasStretchWork(recs) : hasSubstantialWork(recs)) ? 'no_substantial_work'
    : cont && (!isUuid(state.task_session_id) || state.task_session_id === cont.task_session_id) ? 'no_fresh_session_id' : null
  const sl = hasKeys(recs) ? await localValue($, L, s.root) : { v: null }  // only with something to hash; once per load (io/fs.ts)
  const keys = () => keyFields(recs, sl.v, sl.why)
  if (skip) {
    await userMessagesRow($, s, typed, state.task_session_id, 0, 0, `learn_skipped:${skip}`)
    if (typed?.raw.length) await queueEntries($, L, s, typed.raw.filter(x => x.step !== undefined), `learn_skipped:${skip}`)
    if (partial?.outcome) { partial.outcome.why = 'skipped'; partial.outcome.skip = skip }
    if (partial) await relLog($, s, { timestamp: await nowIso($), event: 'partial_trace_skipped', session_id: s.sessionId, task_session_id: state.task_session_id ?? null, reason: skip, source: 'mod' }).catch(() => {})
    await reap($, L, s, key, state)
    await relLog($, s, { timestamp: await nowIso($), event: 'learn_skipped', hook, session_id: s.sessionId, reason: skip, tools: agentId ? recs.length : Math.min(L.turnSeen ?? recs.length, recs.length), tools_task: recs.length, ...refusedCounts(recs), ...hiddenCounts(recs), ...keys() /* local log only (lib/refused.ts) */, agent_id: agentId ?? null, task_session_id: state.task_session_id ?? null, ...contRow, ...pointedFields(state, joinAnswers(deferred?.answer, usedText)), source: 'mod' })
    return false
  }
  // 8.4.39: an aborted sub-agent turn's trace books no search rows (the server consumes shown rows): a local copy without them, so no retrieval_id, no
  // shown_by_retrieval, no fork_of and no applied ids (no retrieval log ids); reap and the last-task record keep nothing of these either way
  if (partial?.bare) state = { ...state, retrieval_id: null, shown_searches: undefined, retrieval_log_ids: {}, fork_of_retrieval_id: undefined }
  if (typed?.raw.length) (L.umInflight ??= new Set()).add(fly = { raw: typed.raw, gone: new Set() })  // until dispatch: a turn that runs one of them as its own text takes it (dropPromoted)
  // 8.4.1: a held token (io/auth.ts): nothing goes out. Decided here, before the lock and the Haiku self-eval: no model call, no
  // pending vote taken, no last-main-applied record; the trace (H2 evidence only) is PARKED in the trace queue (--enqueue) and sent
  // by the next good learn's replay. The sink sends nothing anyway: it keeps its trace.
  // 8.4.2: an earlier learn child's 401 (its dead/ auth entry) holds here already, not only on the next prompt
  const sinkSet = !!(await $.env.get('ACE_TRACE_SINK'))?.trim()
  if (!sinkSet) await noteDeadAuth($, s, L)
  const park = !sinkSet && await authHeld($, s)
  const playbook: string[] = state.pattern_ids ?? []
  // 8.4.39: an aborted sub-agent turn (bare) says nothing about any lesson: its trace carries no shown ids (playbook_used, stale_check); kept locally for the rows
  const wireShown: string[] = partial?.bare ? [] : playbook
  const rlog: Record<string, number> = state.retrieval_log_ids ?? {}
  // §31: the label stored at render wins; without one (no search before this trace: a skipped prompt / spawn, a fork, a failed search)
  // the conversation's arm (server request 2026-11-02) through the ONE stage c path (conversationArm: the stored arm, or drawn once and
  // kept; unreadable or closed = no label, nothing recomputed). 8.4.3: the share frozen at render
  const stored = normalizeVariant(state.render_variant)
  const arm = stored ? null : await conversationArm($, L, s)
  // 8.4.5: a task rendered by the removed full arm before the upgrade keeps its historical label (known provenance for the
  // server's online eval; the queue replay keeps it too). New tasks can never be 'full': renderCohort draws none.
  // A task rendered compact before the upgrade sends no label (it was never measured as budget); later renders are budget.
  const legacy = typeof state.render_variant === 'string' ? state.render_variant.trim().toLowerCase() : ''
  const variant = legacy === 'full' ? 'full' : legacy === 'compact' ? undefined : stored ?? normalizeVariant(arm?.arm)
  const controlPct = typeof state.render_control_pct === 'number' ? state.render_control_pct : arm ? arm.controlPct : appliedControlPct(await cohortEnv($, s))
  // 8.4.23: a lesson delivered with a tool result is judged by the tool steps AFTER that one (state delivered_after); a lesson of the task start by all (as before)
  const hays = new Map<number, string>()
  const hayOf = (id: string) => { const n = Math.ceil(afterOf(state.delivered_after, id)); if (!hays.has(n)) hays.set(n, recs.slice(n).map(r => r.hay).filter(Boolean).join('\n')); return hays.get(n)! }
  const late = (id: string) => afterOf(state.delivered_after, id) > 0
  const laterStep = (id: string) => !late(id) || Math.ceil(afterOf(state.delivered_after, id)) < recs.length  // a tool step follows its delivery
  // the final message names an id only counts for a late lesson when a later step exists (no step after the delivery = nothing it could have been used in)
  // a token that is already in the task's own prompt (a sub-agent: its brief) is no evidence of use; the id itself (message or tool step) still is
  const finalMsg = joinAnswers(deferred?.answer, usedText), exclude = normWs(prompt).toLowerCase(), why = new Map<string, 'message' | 'token'>()
  // an id only inside a none declaration line ("Patterns used: None. <id> wasn't relevant") is no message evidence
  const tokenUsed = usedPatternIds(playbook, state.pattern_contents ?? {}, withoutNoneHeader(finalMsg, playbook), hayOf, { msgOk: laterStep, exclude, why })
  // the model (self-eval) credit of a late lesson is accepted only when the LATER steps touch it (its id or one non-generic evidence token); the rest is advisory
  const touchAll = usedPatternIds(playbook, state.pattern_contents ?? {}, undefined, hayOf, { touch: true })  // also the declaration intake's token_any (one pass)
  const touched = new Set(touchAll.filter(late))
  const tsid: string | undefined = state.task_session_id ?? undefined
  // Lock BEFORE anything async (session.end keeps the dir); state and tools are captured, so reap now: a new prompt may
  // start while the self-eval runs.
  const lock = `${s.sdir}/learn-inflight-${safe(key)}.lock`
  await $.fs.write(lock, '')
  await reap($, L, s, key, state)
  // 8.4.6: HEAD at task start (state start_head, the prompt) .. HEAD at THIS Stop, read now, before the (async, up to 15 s) self-eval:
  // a commit landing meanwhile (the next task) is never this task's, neither in session_commits nor as commit_hash
  const git = await traceGit($, s.cwd, state.start_head)
  // stale_check (log only; never rejects). A sub-agent has no start HEAD of its own: its parent task's, else HEAD now
  const main = !state.start_head && agentId ? await readState($, s, 'main') : undefined
  const parentHead = main && state.parent_task_id && main.task_session_id === state.parent_task_id ? main.start_head : undefined
  const headFrom = state.start_head ? 'task' : parentHead ? 'parent' : 'learn'
  // item D / H1: main agent, patterns injected -> the self-eval path, which nobody waits for (see below)
  // the first reason the self-eval is not made, in the order of the `later` condition (null = it is made); the switch is read last, as before
  // a parked learn (park) has no self-eval either, but it writes no execution row, so it has no word here
  const notRun: string | null = partial && !(deferred?.answer && deferred.evalOk) ? 'not_run_partial' : park ? null : machine ? 'not_run_machine'
    : hook !== 'Stop' ? 'not_run_hook' : !playbook.length ? 'not_run_none_shown' : L.interactive === false ? 'not_run_headless'
    : (await $.env.get('ACE_SELF_EVAL')) === '0' ? 'not_run_switch' : null
  const later = notRun === null && !park  // a rejecting call falls back too
  let se: SelfEvalOutcome | undefined  // the self-eval's outcome once it is known; dispatch snapshots it on its first line (unset = the session-end flush sent the learn first)
  let staleDone: object | undefined, leave!: () => void
  const left = new Promise<void>(r => { leave = r })  // session end: the learn stops waiting for the check
  const stale = staleCheck($, L, s.cwd, state.start_head || parentHead || git?.commit_hash, wireShown, state.pattern_contents ?? {}, headFrom,
    later ? BUDGET_MS : BUDGET_WAITED_MS).then(r => (staleDone = r))

  const dispatch = async (modelUsed: string[] | null): Promise<boolean> => {
    const seAt = se  // the row describes what THIS trace is built on: a call settling while it is built changes nothing
    const m = new Set((modelUsed ?? []).filter(id => !late(id) || touched.has(id))), tk = new Set(tokenUsed)  // 8.4.23
    const used = playbook.filter(id => m.has(id) || tk.has(id))  // item H: H1 ∪ H2, injected set, injected order
    const usedIds = used.filter(isValidPatternId).slice(0, 20)  // log row: valid shape only; absent when none is left
    // the local evidence class of each used id (the record's declared_ids, the row's used_evidence): its declared class (the last "Patterns used:" declaration, lib/declare.ts) > self_eval > mentioned (id elsewhere in the final message) > token.
    // The class is a counter from the learn's own per-step haystack (r.hay, the token path's), the task text, the final message and the shown lessons; it never
    // changes which ids are used. Guarded: a throw there is one error row and the learn goes on as if nothing had been declared.
    const { dc, row: declRow, error: declErr } = playbook.length ? runIntake({ task_text: prompt, steps: recs.map((r, k) => ({ step: k + 1, hay: r.hay ?? '' })), final_message: finalMsg,
      shown: playbook.map(id => ({ id, content: state.pattern_contents?.[id] ?? '' })), delivered_after: state.delivered_after, touch_any: touchAll, hayOf }, playbook) : { dc: NO_DECLARATION, row: undefined, error: undefined }
    if (declErr) await relLog($, s, { timestamp: await nowIso($), event: 'error', hook, location: 'mod.declaration', error: declErr, source: 'mod' }).catch(() => {})
    const decl = new Map<string, string>(dc.ids.map(v => [v.id, v.class]))
    // a declared_task id the self-evaluation also named goes as self_eval (the stronger fact); declared_own / declared_bare win as 'declared' did
    const srcOf = (id: string) => { const c = why.get(id) === 'message' ? decl.get(id) : undefined
      return c && !(c === DECLARED_CLASSES.task && m.has(id)) ? c : m.has(id) ? 'self_eval' : why.get(id) === 'message' ? 'mentioned' : 'token' }
    const usedEvidence = { declared: 0, mentioned: 0, self_eval: 0, token: 0 }  // the local row keeps one 'declared' count for the three classes
    const kindOf = (id: string) => { const k = srcOf(id); return ((Object.values(DECLARED_CLASSES) as string[]).includes(k) ? 'declared' : k) as keyof typeof usedEvidence }
    for (const id of used) usedEvidence[kindOf(id)]++
    // the local row only (never the trace): the kind of each id in used_ids, and the shown ids the self-evaluation named as used (valid, capped like used_ids;
    // the row's self_eval_ids is already their COUNT, so the list is self_eval_used_ids)
    const usedKinds = Object.fromEntries(usedIds.map(id => [id, kindOf(id)]))
    const named = new Set(modelUsed ?? []), selfEvalIds = playbook.filter(id => named.has(id) && isValidPatternId(id)).slice(0, 20)
    // one `declaration` row per learn with lessons shown (also without a declaration line: no_line): ids, counts, booleans only
    if (declRow) await relLog($, s, { timestamp: await nowIso($), event: 'declaration', session_id: s.sessionId, task_session_id: tsid ?? null, agent_id: agentId ?? null, agent_type: agentType,
      ...declRow, ...(partial ? { partial: true } : {}), ...(deferred ? { deferred: true } : {}), source: 'mod' }).catch(() => {})
    const source = m.size && tk.size ? 'both' : m.size ? 'model' : tk.size ? 'tokens' : 'none'
    // §31: used only (this agent's own tools, report, self-eval); for the 20-cap Haiku ids first, then H2 ids, injected order
    // no learn trace carries a vote: every vote leaves on its own feedback-only trace (io/vote.ts queueVote, straight from io/reaction.ts castReaction)
    try { return await (async (): Promise<boolean> => {
    // 8.4.3: the pending follow-up (server-side judging), main only, never while parked
    const followup = key === 'main' && !park && !machine && !partial ? await takeFollowup($, s, state.retrieval_id, L) : undefined
    // 8.4.21: the typed texts travel only with every gate open NOW (the server's announcement, the config key userMessages, the privacy switches); never while parked
    const follow = partial?.follow ?? null
    // the queue of unlearned / unproven texts (not for a parked trace): taken BEFORE this task's own undelivered texts are queued for the next one
    const queued = key === 'main' && !park && !machine ? await takeQueue($, L, s, tsid) : undefined
    if (key === 'main' && park && state.task_session_id) await dropOwnRecords($, L, s, state.task_session_id)
    typed = settleTyped(L, fly, typed)
    const pool = [...(typed?.entries ?? []), ...(queued?.entries ?? []), ...(follow ? [{ after_step: recs.length, ...follow, source: 'follow_up_that_dropped_the_deferral' }] : [])]
    const typedT: Taken = typed ?? (pool.length || queued?.dropped ? { entries: [], undelivered: 0, counts: { kinds: {}, not_human: 0, origin_unknown: 0, machine_text: 0, empty_after_redaction: 0 }, raw: [], proof: { proof_host_event: 0, proof_tool_end: 0, inf_dropped: 0, host_known: await hostDelivers($, L, s) } } : undefined)
    const umGate = typedT ? (park ? 'parked' : await userMessagesGate($, L, s)) : null
    const userMessages = typedT && !umGate ? withKinds(pool, await taskAnswerEndOpen($, L, s)).sort((x, y) => String(x.ts).localeCompare(String(y.ts))) : undefined
    const dbl = key === 'main' && !partial ? await takeDoubleBooked($, s, tsid) : undefined
    const { ids: applied, capped } = appliedLogIds([...used.filter(id => m.has(id)), ...used.filter(id => !m.has(id))], rlog, shownUnion(shownByRetrieval(state.shown_searches)))
    // 8.4.12: only the trace carries shown_by_retrieval; the vote record (the next task's feedback.applied_log_ids) and the follow-up target keep the cap
    const evAll = evidenceByLogId(used, rlog, srcOf)  // log id -> label of every used id (local only: the record's declared_ids)
    const wire = applied.slice(0, APPLIED_LOG_IDS_CAP)  // the cap of 20 is the server 5.15.8 protocol rule (> 20 ids in one record = "all shown"), not a relevance count
    // the record a later rejection downvotes ([] too: rejecting a task without evidenced ids sends nothing); 8.4.3: its retrieval_id is
    // the target of a later follow-up (server-side judging)
    // the race of a late final write (a self-evaluation that ends after a newer task's turn): it writes only over its OWN record (the provisional one
    // its learn wrote), never over a newer task's
    if (key === 'main' && !park && (!machine || machineRecord(state)) && !partial && !nonVoter) {
      const cur = await readTarget($, s)
      // a stretch of this task moved the tail while this learn ran (its self-evaluation window): the newer tail and the stretch mark stay
      const st = !!cur && typeof cur === 'object' && cur.stretch === true && typeof cur.answer_tail === 'string'
      if (!cur || typeof cur !== 'object' || cur.task_session_id === (tsid ?? null))
        await noteTarget($, s, { task_session_id: tsid ?? null, applied_log_ids: wire, ...shownField(state, wire), ...declaredField(evAll, wire), answer_tail: st ? cur.answer_tail : answerTail(answer), retrieval_id: state.retrieval_id ?? null, state: 'final', ...originField(state), ...(st ? { stretch: true as const } : {}) })  // also redraws the band's vote row
    }
    if (key === 'main' && !park && !machine && !partial && !nonVoter && hook === 'Stop' && (await followupMode($, s)) !== 'off')  // 8.4.3: the follow-up target, only with the final record, only while follow-ups are on
      await writePrivate($, followupTargetFile(s), JSON.stringify({ target_retrieval_id: state.retrieval_id ?? null, applied_log_ids: wire, task_session_id: tsid ?? null, at: await $.clock.now() / 1000 })).catch(() => {})
    const { trace, success, failed_steps, cap, textCaps } = buildTrace({ userPrompt: prompt, tools: recs, answer, playbookUsed: wireShown, agentType,
      tsid, continuationOf: cont && (!subCont || await isSent($, L, s, cont.task_session_id)) ? cont : undefined /* only a task whose trace was sent */, agentId, parentTaskId: state.parent_task_id, retrievalId: state.retrieval_id ?? undefined, forkOf: agentId ? state.fork_of_retrieval_id ?? undefined : undefined, appliedLogIds: applied, shownSearches: state.shown_searches, evidenceSource: source, followup, userMessages, partialDeferred: !!partial, doubleBookedWith: dbl, userMessagesOmitted: userMessages ? queued?.dropped : undefined,
      taskAnswerEnd: key === 'main' && !machine && state.task_answer_end && await taskAnswerEndOpen($, L, s) ? state.task_answer_end : undefined,  // 8.4.22: the gates again, now
      renderVariant: variant, renderControlPct: controlPct, conversationId: s.sessionId, git, textCap: textCapChars(await $.env.get('ACE_TEXT_HARD_CAP_CHARS')),
      pluginVersion: s.clientId.slice(s.clientId.lastIndexOf('/') + 1), modHealth: healthMeta(L), staleCheck: await Promise.race([stale, left]).then(() => staleDone ?? (wireShown.length ? { reason: 'exit' } : undefined)),
      // a continuation carries the origin fields of the task it continues (its record), never this load's (a reload knows no isInteractive)
      interactive: subCont ? orig?.interactive : L.interactive, taskOrigin: machine ?? (cont ? state.task_origin : undefined), ...(subCont ? { promptOrigin: orig?.prompt_origin, humanPromptCount: orig?.human_prompt_count } : await readOrigin($, s)), hardCap: hardCapBytes(await $.env.get('ACE_TRACE_HARD_CAP_BYTES')), fullSteps: await fullStepsEnabled($, s), legacySummaryCap })
    if (partial) await relLog($, s, { timestamp: await nowIso($), event: 'partial_trace_taken', session_id: s.sessionId, task_session_id: tsid ?? null, steps: recs.length, follow_up: !!follow && !umGate, user_messages: trace.user_messages?.length ?? 0, source: 'mod' }).catch(() => {})
    if (dbl) await relLog($, s, { timestamp: await nowIso($), event: 'double_booked', session_id: s.sessionId, task_session_id: tsid ?? null, with_task_session_id: dbl, source: 'mod' }).catch(() => {})
    if (typedT) await userMessagesRow($, s, { ...typedT, queued: queued?.entries.length ?? 0 }, tsid, userMessages?.length ? (trace.user_messages?.length ?? 0) : 0, trace.user_messages_omitted ?? 0, umGate, trace.user_messages, trace.user_messages_omitted_chars)
    // full steps: how often the hard cap bites (sizes only, never content)
    for (const c of textCaps) await relLog($, s, { timestamp: await nowIso($), event: 'text_cap_hit', hook, session_id: s.sessionId, agent_id: agentId ?? null, task_session_id: tsid ?? null, ...c, source: 'mod' })
    if (cap) await relLog($, s, { timestamp: await nowIso($), event: 'trace_cap_hit', hook, session_id: s.sessionId, agent_id: agentId ?? null, task_session_id: tsid ?? null, ...cap, source: 'mod' })
    const qid = deferred?.key ?? uuid()  // 8.1.4: the trace queue id = the engine's Idempotency-Key = the temp file name; 8.4.39: a stored deferred task's key (a resend keeps it)
    // ACE_TRACE_SINK=file:<absolute dir>: the finished trace (what engine/learn.js POSTs to /traces: retrieval_id and applied_log_ids
    // are already in it) goes to <dir>/ace-trace-<Idempotency-Key>.json and NOTHING is sent: no launcher, no engine, no ace-cli
    // fallback, no queue. A set but invalid value fails closed (nothing sent, logged). Search is untouched.
    const sinkEnv = (await $.env.get('ACE_TRACE_SINK'))?.trim()
    if (sinkEnv) {
      const sinkPath = /^file:(\/.+)$/.exec(sinkEnv)?.[1], dir = sinkPath === undefined ? undefined : dropTrailingSlashes(sinkPath)
      const body = pyDumps(trace), path = dir ? `${dir}/ace-trace-${qid}.json` : null
      let error: string | null = dir ? null : 'invalid_sink'
      if (path) {  // F9: SINK_WRITE_SH never chmods an existing dir
        const r = await run($, ['/bin/sh', '-c', SINK_WRITE_SH, 'sh', path], { stdin: body })
        if (!r || r.exitCode !== 0) error = 'write_failed'
      }
      await rm($, lock).catch(() => {})
      if (!error) await noteSent($, L, s, tsid)  // "sent" (io/continuation.ts noteSent): handed over, not proven stored; the server resolves continuation_of at read time
      await relLog($, s, { timestamp: await nowIso($), event: 'trace_sinked', hook, session_id: s.sessionId, agent_id: agentId ?? null, task_session_id: tsid ?? null,
        trace_id: qid, path, bytes: body.length, steps: trace.trajectory.length, error, ...refusedCounts(recs), ...hiddenCounts(recs), ...keys(), ...contRow, source: 'mod' })
      return !!partial && !error  // a partial trace that reached the sink took its follow-up with it
    }
    const traceFile = `${s.root}/tmp/ace-trace-${qid}.json`
    await writePrivate($, traceFile, pyDumps(trace))
    const row = async (sent: boolean) => ({ timestamp: await nowIso($), event: 'execution', hook, session_id: s.sessionId,
      project_id: s.project, agent_type: agentType, patterns_used_count: playbook.length, pattern_ids: playbook.slice(0, 20), /* log-row size bound (not a relevance rule; the server's 20-id rule is APPLIED_LOG_IDS_CAP) */
      tools_executed: recs.length, ...refusedCounts(recs) /* refusal classes, counts only (lib/refused.ts) */, ...hiddenCounts(recs) /* the host's marks, counts only (lib/trace.ts) */, ...keys() /* local log only: this row rides the launcher's argv to its child, which appends it to the log; never added to the trace */, state_changing_tools: recs.filter(r => ['Edit', 'Write', 'Bash', 'mcp__', 'NotebookEdit'].some(x => r.tool.includes(x))).length,
      success: success ?? null, failed_steps, outcome_rule: OUTCOME_RULE, execution_time_seconds: Math.round((await $.clock.now() - t0) / 10) / 100, learning_sent: sent,
      used_ids_count: used.length, ...(partial ? { partial: true } : {}), ...(deferred ? { deferred: true } : {}), ...(usedIds.length ? { used_ids: usedIds, used_kinds: usedKinds } : {}) /* ids only; log-row size bound like pattern_ids */, ...(selfEvalIds.length ? { self_eval_used_ids: selfEvalIds } : {}), used_source: source, used_evidence: usedEvidence, ...(capped ? { used_ids_capped: true } : {}), ...selfEvalFields(notRun, seAt),
      source: 'mod', agent_id: agentId ?? null, task_session_id: tsid ?? null, render_cohort: variant ? variant : null, ...contRow,
      ...(s.pluginVersion ? { plugin_version: s.pluginVersion } : {}) })  // 8.1.0 audit; plugin_version as relLog adds it: the learn child appends this row itself
    const log = `${s.logs}/ace-relevance.jsonl`
    const python = (await interpreter($, s.root)) ?? ''
    const verbosity = await $.env.get('ACE_VERBOSITY') || 'detailed'
    const cliLearn = [...learnArgv(traceFile, state.retrieval_id ?? undefined, trace.applied_log_ids, verbosity, [...await cliHead($), 'learn']), ...ids(s)]
    const engLearn = await engineScript($, 'learn.js')
    const learnCmd = engLearn  // §14: the engine learns; ace-cli only when it exits 3 (nothing sent)
      ? [...learnArgv(traceFile, state.retrieval_id ?? undefined, trace.applied_log_ids, verbosity, ['node', engLearn]), '--idempotency-key', qid, ...ids(s), FALLBACK_ON_3, ...cliLearn]
      : cliLearn
    const utils = `${$.plugin.root}/shared-hooks/utils`
    const queue = pyDumps({ id: qid, root: s.root, utils, log, cwd: s.logRoot, on: (await $.env.get('ACE_TRACE_QUEUE')) !== '0',
      meta: { org: s.org ?? null, project: s.project, retrieval_id: state.retrieval_id ?? null, applied_log_ids: trace.applied_log_ids, hook,
        agent_type: agentType, session_id: s.sessionId } })
    if (!python.trim()) {  // no Python >= 3.10: the launcher and the queue both need it, so nothing is spawned and nothing can be queued
      await rm($, lock, traceFile)  // no child will clean up
      if (partial?.outcome) partial.outcome.why = 'no_python'
      await relLog($, s, await row(false))
      await relLog($, s, { timestamp: await nowIso($), event: 'learn_lost', reason: 'no_python', error_class: 'not_sent', attempts: 0, trace_id: qid, task_session_id: tsid ?? null,
        agent_type: agentType, hook, project_id: s.project, session_id: s.sessionId, source: 'mod' })
      return false
    }
    if (park) {  // the launcher's reclaim path entry point: error class not_sent (requeue), never dead/ auth, so it renews no hold
      const q = await enqueueVerified($, s, python, utils, traceFile, queue, qid)
      const enqueued = q.exit0
      await rm($, lock, traceFile)
      // the proof of a queued trace is its entry (exit 0 also when the queue is off, the meta invalid or the result maybe_sent), as on the non-park path
      if (q.entry) await noteSent($, L, s, tsid)  // queued = "sent" (handed over, not proven stored), as for any learn
      if (partial?.outcome) partial.outcome.why = q.entry ? 'parked' : 'not_sent'
      await relLog($, s, { timestamp: await nowIso($), event: 'learn_parked', reason: 'auth_held', hook, session_id: s.sessionId, agent_id: agentId ?? null,
        agent_type: agentType, task_session_id: tsid ?? null, trace_id: qid, enqueued, used_source: source, source: 'mod' })
      if (!enqueued) await relLog($, s, { timestamp: await nowIso($), event: 'learn_lost', reason: 'enqueue_failed',
        error_class: 'not_sent', attempts: 1, trace_id: qid, task_session_id: tsid ?? null, agent_type: agentType, hook, project_id: s.project, session_id: s.sessionId, source: 'mod' })
      return false
    }
    const argv = detachedLearnArgv({ learnArgv: learnCmd,
      trace: traceFile, lock, log, rowOk: pyDumps(await row(true)), rowFail: pyDumps(await row(false)), errLog: `${s.root}/logs/ace-hook-errors.log`, python,
      retryRow: pyDumps({ event: 'learn_retry', hook, session_id: s.sessionId, conversation_id: s.sessionId, task_session_id: tsid ?? null,
        agent_id: agentId ?? null, source: 'mod', ...(s.pluginVersion ? { plugin_version: s.pluginVersion } : {}) }), cwd: s.logRoot, queue })
    const dispatched = enterPart(L.health?.parts, 'job.learn_dispatch')  // io/parts.ts: the launcher spawn
    const spawned = await run($, argv!, { env: aceEnv(s), timeoutMs: LAUNCHER_MS })
    dispatched()
    let sent = !!spawned && spawned.exitCode === 0
    if (!spawned || spawned.exitCode !== 0) {
      // 8.1.4: the launcher may have started the child before it failed or was killed at LAUNCHER_MS; removing the
      // trace here was the ENOENT race. Claim it by rename first: success = no child has it (nothing was sent), so it
      // is queued; failure = the child owns it, and writes the rows and releases the lock itself.
      const parked = await reclaimTrace((argv: string[]) => run($, argv), traceFile)
      sent = !parked  // no parked trace: the child owns it
      if (parked) {
        const q = await enqueueVerified($, s, python, utils, parked, queue, qid)
        sent = q.entry  // exit 0 without an entry (queue off, invalid meta) is no delivery; an entry after a timeout is
        await rm($, lock, parked)
        await relLog($, s, await row(false))
        if (!q.exit0 && !q.entry) await relLog($, s, { timestamp: await nowIso($), event: 'learn_lost', reason: 'enqueue_failed',
          error_class: 'not_sent', attempts: 1, trace_id: qid, task_session_id: tsid ?? null, agent_type: agentType, hook, project_id: s.project, session_id: s.sessionId, source: 'mod' })
      }
    }
    if (sent) await noteSent($, L, s, tsid)  // "sent": handed to the detached sender or put into the retry queue, not proven stored (io/continuation.ts noteSent)
    else if (partial?.outcome) partial.outcome.why = 'not_sent'
    await relLog($, s, { timestamp: await nowIso($), event: 'learn_dispatched', hook, session_id: s.sessionId, agent_id: agentId ?? null,
      agent_type: agentType, task_session_id: tsid ?? null, parent_task_id: state.parent_task_id ?? null, retrieval_id: state.retrieval_id ?? null,
      applied_log_ids_count: trace.applied_log_ids.length, applied_log_ids: trace.applied_log_ids.filter(Number.isInteger).slice(0, APPLIED_LOG_IDS_CAP) /* 8.4.39: the sent ids, ids only, [] when none */, patterns_used: playbook.length, tools_executed: recs.length, success: success ?? null, spawn_exit: spawned?.exitCode ?? null,
      used_source: source, ...(trace.applied_log_ids.length && state.shown_scores ? { applied_profile: appliedProfile(state.shown_scores, trace.applied_log_ids) } : {}), ...contRow, source: 'mod' })
    return partial ? sent : !!spawned && spawned.exitCode === 0  // a queued partial trace will be sent: its follow-up is in it
    })() } finally { if (fly) L.umInflight?.delete(fly); await endTarget() }  // settleTyped removes it too: a throw before it never leaves it
  }

  // item D / H1: main agent, patterns injected -> a Haiku self-eval (review + evidenced ids) before the learn goes out.
  // Not awaited: the turn ends now; a failed or timed-out call falls back to the token evidence (H2). item 3: the
  // "learning sent" line goes out once the learn really did, with the review's parts (none at 0% or without one).
  // item 1a: non-interactive (-p, SDK): the process may exit right after this turn, so no wait; H2 only.
  if (later) {
    handed = true
    // item 1b: session.end flushes a still-pending chain with H2 ids; whichever comes first dispatches, once.
    // the entry stays until the learn is out: a session end after the self-eval answered waits for that send, not for the check
    let sending: Promise<boolean> | undefined, dispatched: boolean | undefined
    const p = { ctl: new AbortController(), flush: () => { leave(); return sending ?? once(null) } }
    const once = (ids: string[] | null): Promise<boolean> => {
      if (sending) return Promise.resolve(false)
      return sending = dispatch(ids).then(r => { dispatched = r; return r }).finally(() => L.pendingLearns.delete(p))
    }
    L.pendingLearns.add(p)
    // full steps off by either switch: the model sees the off-form step labels too (records taken with the env switch on hold the full ones)
    const evalRecs = await fullStepsEnabled($, s) ? recs : recs.map(r => { const [action, result] = offStep(r.tool, recStatus(r), r.action, r.result); return { ...r, action, result } })
    void selfEval($, s, gateText, combineAnswers(deferred?.answer, answer), playbook, state.pattern_contents ?? {}, evalRecs, p.ctl.signal, state.delivered_after).catch(() => null)
      .then(async m => {
        se = m?.outcome ?? { word: 'failed' }  // a throw after the call (review file write) was null before too
        if (!(await once(m?.ids ?? null))) { if (dispatched === false && deferred?.onUnsent) await deferred.onUnsent().catch(() => {}); return }  // a delayed partial dispatch that failed gives the typed follow-up back
        const rv = m?.review
        $.ui.log(learnLine(rv && Number(rv.quality_pct) > 0 ? rv : { time_saved: rv?.time_saved }))
      })
      .catch(async err => { await rm($, lock).catch(() => {}); await relLog($, s, { timestamp: await nowIso($), event: 'error', hook, location: 'mod.self_eval', error: String(err).slice(0, 300), source: 'mod' }) })
    return 'later'
  }
  handed = true
  return dispatch(null)
  } finally { if (!handed) { if (fly) L.umInflight?.delete(fly); await endTarget() } }
}
export const SELF_EVAL_MS = 15_000
// the self-eval's outcome for the execution row, text-free: a fixed word, the call's wall time, how many shown ids the answer named (before
// dispatch's late / touched filter), the model id the host reports. timeout = the call resolved 'aborted' (lib/rejection.ts reads it the same way)
export type SelfEvalOutcome = { word: 'answered' | 'answered_none' | 'unparsable' | 'timeout' | 'failed'; ms?: number; named?: number; model?: string }
export const selfEvalFields = (notRun: string | null, o: SelfEvalOutcome | undefined) => notRun ? { self_eval: notRun } : !o ? { self_eval: 'flushed' }
  : { self_eval: o.word, ...(o.ms !== undefined ? { self_eval_ms: o.ms } : {}), ...(o.named !== undefined ? { self_eval_ids: o.named } : {}), ...(o.model ? { self_eval_model: o.model } : {}) }
// ids: null when the call did not answer (as the null result before: the learn falls back to the token evidence); behaviour unchanged
export async function selfEval($: any, s: Sess, task: string, answer: string, ids: string[], contents: Record<string, string>, recs: ToolRec[],
  signal?: AbortSignal, after?: unknown): Promise<{ ids: string[] | null; review: any; outcome: SelfEvalOutcome }> {
  // the row's timing: Date.now (no host call: the model call must start before the first await, inside the hook, as before)
  const t0 = Date.now(), ms = () => Math.max(0, Date.now() - t0)
  let r: any
  try { r = await $.model.complete({ model: 'haiku', effort: 'low', timeoutMs: SELF_EVAL_MS, prompt: selfEvalPrompt({ task, answer, ids, contents, tools: recs, after }) }, { signal }) }
  catch { return { ids: null, review: undefined, outcome: { word: 'failed', ms: ms() } } }
  const took = ms()
  if (!r?.isAnswered || typeof r.text !== 'string') return { ids: null, review: undefined, outcome: { word: r?.reason === 'aborted' ? 'timeout' : 'failed', ms: took } }
  const used = parseUsedIds(r.text, ids), model = typeof r.model === 'string' && r.model ? r.model.slice(0, 64) : undefined
  const outcome: SelfEvalOutcome = { word: !/ACE_USED:/.test(r.text) ? 'unparsable' : used.length ? 'answered' : 'answered_none', ms: took, named: used.length, ...(model ? { model } : {}) }
  const review = parseAceReview(r.text)
  if (review && await logsSafe($, s, 'ace-review-result.json')) await $.fs.write(`${s.logs}/ace-review-result.json`, pyDumps(review))
  return { ids: used, review, outcome }
}
// Interrupted, refused, or ended by an API error (StopFailure in place of Stop): no outcome to credit (v7.1.3 orphan ruling).
// a task that ends without a learn: the shown lessons its answer's own words point to, by the learn's own token test (lib/evidence.ts usedPatternIds, the
// answer as the haystack; a token in the task's own prompt is no evidence). Everything is already in memory (the state, the answer): no read, no process
// start. Ids and counts only: pointed_ids (valid ids, at most 20, as the execution row's used_ids), pointed_n (all of them), shown_n (patterns_used_count's number).
// This is the token test on the ANSWER text, not the learn's own evidence (which reads the tool steps and credits): an answer that quotes the shown lesson block
// points to those lessons, by design; the row is diagnostic.
export function pointedFields(state: any, answer: string): { shown_n: number; pointed_n: number; pointed_ids?: string[] } {
  const shown: string[] = Array.isArray(state?.pattern_ids) ? state.pattern_ids : []
  if (!shown.length) return { shown_n: 0, pointed_n: 0 }
  const ids = usedPatternIds(shown, state.pattern_contents ?? {}, answer, textHaystack(answer), { exclude: normWs(state.user_prompt ?? '').toLowerCase() })
  const valid = ids.filter(isValidPatternId).slice(0, 20)
  return { shown_n: shown.length, pointed_n: ids.length, ...(valid.length ? { pointed_ids: valid } : {}) }
}
export async function abstain($: any, L: Load, s: Sess, key: string, state: any, reason: string, hook: string, answer = '') {
  await reap($, L, s, key, state)
  if (state) await relLog($, s, { timestamp: await nowIso($), event: 'learn_skipped', hook, session_id: s.sessionId, reason: `turn_${reason}`, agent_id: key === 'main' ? null : key, task_session_id: state.task_session_id ?? null, ...pointedFields(state, answer), source: 'mod' })
}

// A promoted prompt's state was written when the prompt WAITED: the helpers seen running at the turn end since then (its predecessor's Stop) are not its own either.
// Its before_running is read again now; unreadable = removed (unknown: the task decides as before).
async function promotedState($: any, L: Load, s: Sess, text: string): Promise<string> {
  try {
    const st = pyLoads(text)
    if (!st || typeof st !== 'object' || Array.isArray(st)) return text
    const cur = await readSeen($, L, s).catch(() => undefined)
    if (cur) st.before_running = cur; else delete st.before_running
    return pyDumps(st)
  } catch { return text }
}
export async function turnStart($: HookArgs<'turn.start'>[0], L: Load, e: HookArgs<'turn.start'>[1], next: HookArgs<'turn.start'>[2]) {
  for (const k of L.learnedTurns) if (k.startsWith(`${e.agentId ?? 'main'}:`)) L.learnedTurns.delete(k)  // a turn.start begins that agent's next turn: its turn.complete learns once
  try {
    if (e.agentId === undefined) {
      L.turnSeen = 0
      L.mainTurn = e.turnId  // 8.4.21: the turn a typed text can be delivered into
      let anchor: string | null | undefined = L.pendingMain
      let from = 'prompt'  // where the anchor came from: prompt (bound by prompt.submit in this load), pending (a waiting prompt promoted here), state (the main state on disk)
      if (anchor === undefined) { // no prompt.submit bound: a prompt that waited for this turn, else what is on disk (hot reload)
        from = 'state'
        const s = await ensure($, L)
        const pend = s && (await readJson($, pendingFile(s)) ?? await readJson($, pendingFile830(s)))  // Round 10 / L2: an 8.3.0 file too
        if (s && pend && pendingMatches(pend, e.text)) {
          from = 'pending'
          // the deferred task it would overwrite is learned first, as for a typed prompt (handlers/prompt.ts): partial trace (gated), its state is reaped.
          // No text goes with it ('' = no follow-up, no double booking): a turn start carries no origin, so nothing here says a person typed the promoted
          // text; it stays the new task's own text (already queued under the new id, dropPromoted below)
          await dropPromoted($, L, s, e.text, pyLoads(pend.state)?.task_session_id ?? null).catch(() => {})  // before the old task's partial learn: this text is the new task's own
          const cur = await readState($, s, 'main')
          if (cur && !(await partialTracesGate($, L, s)) && (await deferredAnchor($, L, s)) === cur.task_session_id)
            await (cur.task_origin ? closeMachineTask($, L, s) : partialDeferred($, L, s, '', pyLoads(pend.state)?.task_session_id ?? '')).catch(() => {})
          // 8.4.18: the promoted prompt overwrites the main state: the task it overwrites (a deferred one) ends here, visibly
          const old = (await readState($, s, 'main'))?.task_session_id
          await endRow($, L, s, { event: 'task_replaced', by: 'promoted_pending', task_session_id: old })
          await enqueue(L, stateFile(s, 'main'), async () => writePrivate($, stateFile(s, 'main'), await promotedState($, L, s, pend.state)))
          await rm($, pendingFile(s), pendingFile830(s))
          await clearTools($, L, s, 'main')
          L.mainSeen = 0
          const pst = pyLoads(pend.state), tsid = pst?.task_session_id
          anchor = typeof tsid === 'string' && tsid ? tsid : null  // never store undefined: undefined means "this load never heard the turn"
          // the person's text typed while a turn ran opened its OWN turn: this moment is the person's last typed prompt, the count restarts EMPTY (the reaction
          // belongs to the answer to their own words). A text delivered INTO the running turn never gets here: no reset. A waiting prompt of a non-voter
          // (non_voter) or a machine origin (task_origin) never resets.
          if (anchor && !pst?.non_voter && !pst?.task_origin) { L.turnOpener = 'person'; await resetAnswers($, L, s) }
        } else anchor = (s && (await readState($, s, 'main'))?.task_session_id) ?? null
      }
      // a prompt typed into a running turn bound to no task: helpers that turn started since its `before` was read are not its own either
      if (anchor && anchor === L.midTurnTask) { const s0 = await ensure($, L), cur = s0 && await readSeen($, L, s0).catch(() => undefined); if (s0 && cur) await updateState($, L, s0, 'main', { before: cur, expectTask: anchor }) }
      L.midTurnTask = undefined
      L.turnAnchor.set(e.turnId, anchor as string | null)
      if (anchor) L.lastBoundTask = anchor as string  // 8.4.39: the no_state turn_end row names it (last_bound_task_id)
      { const f = L.turnAnchorFrom ??= new Map(); if (f.size > 500) f.clear(); f.set(e.turnId, from) }
      // a turn bound to nothing: why, for its turn_end row (the prompt said it; a load that never heard the prompt reads the turn's text)
      if (anchor === null) { const w = L.turnWhy ??= new Map(); if (w.size > 500) w.clear(); w.set(e.turnId, L.pendingWhy ?? (wakeKind(e.text) === 'none' ? 'not_a_wake' : 'no_record')) }
      L.pendingMain = undefined
      L.pendingWhy = undefined
      if (e.text) { const s0 = await ensure($, L); if (s0) await dropPromoted($, L, s0, e.text, (anchor as string | null) ?? null) }  // a waiting text that IS this turn's text is its task's own
    } else {
      L.agentTurnSeen?.set(e.agentId, 0)
      const s = await ensure($, L)
      const prompt = L.spawnPrompts.get(e.agentId)
      if (s && prompt !== undefined) {
        L.spawnPrompts.delete(e.agentId)
        await checkPlaceholder($, L, s, e.agentId, prompt, e.text)
      } else if (s && !(await readState($, s, e.agentId))) {
        const kind = wakeKind(e.text), type = L.agentTypes.get(e.agentId)
        // woken by its own notification or a reminder after its task ended: it continues that task (io/continuation.ts; the agent type comes from the record,
        // so this works after a reload too). Anything else (an orchestrator's message) stays its own task, as before.
        if (kind !== 'none' && !(await disabled($, s)) && await continueTask($, L, s, e.agentId, e.text, kind)) { /* continued */ }
        else if (type === undefined) L.earlyStart.set(e.agentId, e.text)
        else if (e.text && !(await disabled($, s))) {  // a teammate woken by a message: no agent.spawn, and its last run's state is reaped
          const parent = await readState($, s, 'main')
          await anchorRun($, L, s, e.agentId, e.text, undefined, type, parent?.task_session_id ?? undefined)
        }
      }
    }
  } catch { /* bookkeeping never breaks a turn */ }
  return next(e)
}

// The answer count (io/reaction.ts): this MAIN answer ended. opener: the turn's prompt ('person' = the person's own typed prompt); after a reload (no
// opener) a task without task_origin and without non_voter is the person's. Not counted: the person's own aborted or task-less turn (count 0: the aborted
// / kept record as before). A notification or hand-back STRETCH whose launching task is a counted answer is NOT a further answer: it continues that task,
// and its record is the launcher's (the launcher's task id, so the per-task claim keeps one vote per launching task; the launcher's shown ids from its
// count entry, scope shown; the stretch's answer as the tail the judge reads). The reason: a stretch of a task carries the same lessons, so a vote reaches
// the same lessons whichever of the two answers the person means. Any later exception to the count must pass that same test (all counted answers have
// the same lesson set). A launcher unknown, gone or not counted: the stretch is a further answer (it has no lessons of its own). An aborted stretch writes
// nothing. Never throws into the turn end (the caller guards it).
async function countTurn($: any, L: Load, s: Sess, e: any, anchor: string | null | undefined, state: any): Promise<void> {
  const opener = L.turnOpener; L.turnOpener = undefined
  const own = anchor && state?.task_session_id === anchor ? state : undefined
  // a turn nothing identified (no prompt event bound to it, e.g. a short text the host runs as its own turn): 'other', never a machine word, counted, no reset
  const by: string = own?.task_origin || opener || (own && !own.non_voter ? 'person' : 'other')
  const ended = e.reason === 'answer' && !e.isAborted
  if (by === 'person' && (!ended || !anchor)) return
  // the stretch's launching task for the COUNT: the task that made its launching call (state stretch_of, sent or not: a launcher whose learn was skipped or
  // whose trace is not sent yet still counts), else continuation_of; a launcher that is itself a stretch of a counted task resolves through its alias
  const lid = own?.machine_stretch ? (typeof own.stretch_of === 'string' && own.stretch_of ? own.stretch_of : continuationOf(own)?.task_session_id) : undefined
  if (lid) {
    const c0 = await readCount($, s), c = c0 === 'unreadable' ? undefined : c0, answers = c?.answers ?? []  // unreadable: no launcher found, the answer is counted (after the marker)
    const root = answers.some(a => a.task === lid) ? lid : c?.aliases[lid]
    const li = root ? answers.findIndex(a => a.task === root) : -1, launcher = answers[li]
    if (launcher) {
      if (typeof own.task_session_id === 'string' && own.task_session_id) await countAlias($, L, s, own.task_session_id, launcher.task!)
      // only a launcher whose lessons are a vote target: the person's task or a machine task with its own record (never a prompt that may not vote, never a
      // launcher without lessons). Its own record stays as it is (ids, declared ids, retrieval id, state, time): only the tail follows, plus the stretch mark.
      // No record names it any more (replaced or never written): one from its count entry (shown ids, scope shown, no retrieval id), unless the record is a
      // NEWER counted answer's (the key votes on the last answer that has a record): then it is left alone.
      if (ended && launcher.lessons && (launcher.by === 'person' || launcher.rec)) {
        const cur = await readTarget($, s), curTask = cur && typeof cur === 'object' ? cur.task_session_id : undefined
        if (curTask === launcher.task) await noteTarget($, s, { tail: answerTail(e.answer ?? ''), stretch: true })
        else if (!answers.slice(li + 1).some(a => !!a.task && a.task === curTask))
          await noteTarget($, s, { task_session_id: launcher.task, applied_log_ids: [], ...(launcher.shown?.length ? { shown_ids: launcher.shown } : {}),
            answer_tail: answerTail(e.answer ?? ''), retrieval_id: null, state: 'final', task_origin: own.task_origin, stretch: true, ...(launcher.at !== undefined ? { at: launcher.at } : {}) })  // the launcher's answer time: a stale launcher stays stale
      }
      return
    }
  }
  const shown = own ? appliedLogIds(own.pattern_ids ?? [], own.retrieval_log_ids ?? {}).ids : []
  const a = { by, task: anchor ?? null, lessons: !!own && hasLessons(own), rec: !!own && machineRecord(own) && !own.non_voter, ...(shown.length ? { shown } : {}), at: await $.clock.now() / 1000 }
  await countAnswer($, L, s, a)
}

export async function turnComplete($: HookArgs<'turn.complete'>[0], L: Load, e: HookArgs<'turn.complete'>[1], next: HookArgs<'turn.complete'>[2]) {
  const res = await next(e)
  // the main turn_end row's opener, read before countTurn takes it: the closed set 'person' | a PromptOrigin kind word (lib/text.ts PROMPT_ORIGIN_KINDS:
  // composer, bridge, sdk, task-notification, scheduled-trigger, peer, peer-send-message, projects-relay, channel, coordinator, observer, observer-activity,
  // auto-continuation, unclassified, slack-ping, plugin; the learned machine kinds are among them) | 'other' (handlers/prompt.ts, the promoted prompt above);
  // null = no prompt opened this turn in this load (a reload, a command that opened no task). A sub-agent's row has none.
  const opener = (e as any).agentId === undefined ? L.turnOpener ?? null : undefined
  let s: Sess | null = null
  let line: string | undefined  // item 2: shown beneath the answer when this hook dispatched the main learn
  // the ONE text-free turn_end row of this turn end (written after the branches, also where no other row is written). attached: own (the turn's own task),
  // deferred (the notification turn of a deferred task), open_state (a task state on disk the turn is not bound to keeps the steps), machine_stretch (a main
  // turn opened by a task notification or a sub-agent's hand-back: its own machine task, io/continuation.ts), continuation (a woken sub-agent's stretch),
  // cleared (the turn's steps are dropped). reason, when cleared (and aborted on a deferred task's aborted turn, which keeps the deferral): not_a_wake (a turn that opens no task: a short reply, a reminder-only line),
  // no_record (a wake whose prompt this load never heard, so no stretch was made), disabled, aborted, anchor_mismatch (a turn bound to another task than the
  // one on disk), no_state (the turn's task state is already gone: reaped, or a sub-agent no hook anchored), error (the hook threw before its row was set)
  let te: { task_session_id: string | null; attached: 'own' | 'deferred' | 'open_state' | 'machine_stretch' | 'continuation' | 'cleared'; tools: number; continuation_seq?: number; reason?: string; last_bound_task_id?: string | null; aborted_sent?: boolean; foreign_running?: number; bg_rule?: 'own' | 'no_before' | 'no_id' | 'no_task' } | undefined
  let foreignRunning = 0, bgRule: 'own' | 'no_before' | 'no_id' | 'no_task' | undefined
  const seqOf = (st: any) => { const c = continuationOf(st); return c ? { continuation_seq: c.seq } : {} }
  // a task's own turn: a main machine stretch says machine_stretch, a woken sub-agent continuation, anything else own
  const ownOf = (st: any, main: boolean): 'machine_stretch' | 'continuation' | 'own' => main && st?.machine_stretch ? 'machine_stretch' : continuationOf(st) ? 'continuation' : 'own'
  try {
    s = await ensure($, L)
    if (!s) return res
    const agentId = (e as any).agentId as string | undefined
    // ONE learn per turn: classic.Stop / classic.SubagentStop only record the background-task deferral; turn.complete is the learner. This in-memory
    // key catches a second turn.complete of the same turn within one load; it does NOT survive a reload. The real double-learn protection is learn() reaping
    // the task's state first (reap, above): a second call finds no state and sends nothing.
    const turnKey = e.turnId === undefined ? undefined : `${agentId ?? 'main'}:${e.turnId}`
    if (turnKey !== undefined) { if (L.learnedTurns.has(turnKey)) return res; if (L.learnedTurns.size > 500) L.learnedTurns.clear(); L.learnedTurns.add(turnKey) }
    if (agentId === undefined) {
      const review = parseAceReview(e.answer)
      if (review && await logsSafe($, s, 'ace-review-result.json')) await $.fs.write(`${s.logs}/ace-review-result.json`, pyDumps(review))
      const state = await readState($, s, 'main')
      // undefined = this load never heard the turn start (reload): the task on disk is that turn's. null = machine turn.
      const anchor = L.turnAnchor.has(e.turnId) ? L.turnAnchor.get(e.turnId) : state?.task_session_id
      const anchorFrom = L.turnAnchor.has(e.turnId) ? L.turnAnchorFrom?.get(e.turnId) ?? null : 'turn_end'  // turn_end: the task on disk now
      L.turnAnchor.delete(e.turnId); L.turnAnchorFrom?.delete(e.turnId)
      if (L.mainTurn === e.turnId) L.mainTurn = undefined
      if (e.reason === 'answer' && !e.isAborted) await noteAnswer($, L, s, e.answer).catch(() => {})
      // only the task's OWN helpers defer it: a running helper whose id was already running when the task began (state before_running, from the ids seen at the earlier
      // main turn end) is another task's. Unknown (an entry without an id, no `before`) decides as before; a turn bound to no task (no_task) defers nothing of its own.
      const bg = L.stopBg; L.stopBg = null
      let running: string[] | null = null, ownN: number | undefined, foreignN: number | undefined
      if (bg) {
        const live = bg.filter(deferringEntry)
        if (live.length) {
          running = bg.map(b => b.type)
          bgRule = !(state && anchor && state.task_session_id === anchor) ? 'no_task' : !live.every(b => b.id !== null) ? 'no_id' : !Array.isArray(state.before_running) ? 'no_before' : 'own'
          if (bgRule === 'own') {
            const before = new Set<string>(state.before_running)
            const own = live.filter(b => !before.has(b.id!))
            ownN = own.length; foreignN = live.length - own.length; foreignRunning = foreignN
            running = own.length ? own.map(b => b.type) : null
          }
        }
        await noteSeen($, L, s, live.filter(b => b.id !== null).map(b => b.id!))
      }
      // 8.3.0 (S1): a main answer to a HUMAN prompt that made no task (a short "warum?") is what a following reply reacts to: it replaces the
      // rejection record (no ids), so that reply cannot downvote the task before. A task-notification turn keeps the record (humanPrompt false).
      const human = L.humanPrompt; L.humanPrompt = false
      // a turn whose prompt may not vote (lib/text.ts voterOrigin; the task's state says non_voter): it moves, empties or replaces neither target
      const nonVoter = !!L.nonVoter || (!!anchor && state?.task_session_id === anchor && state?.non_voter === true); L.nonVoter = false
      // the person's own turn (read before countTurn takes the opener): only it removes or replaces the follow-up target; a machine turn, a stretch and a
      // non-voter's turn never touch it. After a reload (no opener) a task of the person's own (no task_origin, no non_voter) is the person's.
      const ownSt = anchor && state?.task_session_id === anchor ? state : undefined
      const personTurn = L.turnOpener === 'person' || (L.turnOpener === undefined && !!ownSt && !ownSt.task_origin && !ownSt.non_voter)
      try { await countTurn($, L, s, e, anchor, state) } catch { /* the count never skips the turn end */ }
      const tools = L.turnSeen ?? 0, why = L.turnWhy?.get(e.turnId)
      L.turnWhy?.delete(e.turnId)
      // 8.4.3: a human turn ends the old follow-up target before anything branches (only this turn's final record may set a new one)
      if (personTurn && !nonVoter && (human || e.reason !== 'answer' || e.isAborted || running) && await $.fs.exists(followupTargetFile(s)).catch(() => false))  // no rm process when there is none
        await rm($, followupTargetFile(s)).catch(() => {})
      // 8.4.23: a task-less answer does NOT replace a FRESH (< 6 h from the task's own `at`) record of a real main task: ids, shown_ids, retrieval_id,
      // task_session_id and `at` stay the task's, so a hand vote (/ace-up, /ace-down, the band key) still votes on it (it was dropped as empty_ids). Only
      // answer_tail follows the latest answer, and kept_past_taskless marks the record: handlers/prompt.ts then does not judge typed words on it (kept_record). Stale or task-less records are replaced as before; a real task's record has no flag.
      if (!anchor && human && !nonVoter && e.reason === 'answer' && !e.isAborted) await noteTarget($, s, { taskless: answerTail(e.answer) })
      if (!anchor || (state && state.task_session_id !== anchor)) {
        if (anchor && state) {
          // 8.4.19: a turn anchored to ANOTHER task than the state's (the notification turn of a deferred task a promoted prompt overtook) is not the state task's
          // turn: no turn_dropped for the state's task and, once that task's own turn has started, its tool records stay (the anchored task's own end is its row, once: endRow).
          // Its own turn not started yet (a prompt replaced the state mid-turn): what is recorded now is still this turn's, it goes as before.
          await endRow($, L, s, { event: 'turn_dropped', why: 'anchor_mismatch', task_session_id: anchor })
          const keep = [...L.turnAnchor.values()].includes(state.task_session_id)
          if (!keep) await clearTools($, L, s, 'main')
          te = keep ? { task_session_id: state.task_session_id, attached: 'open_state', tools, ...seqOf(state) } : { task_session_id: anchor, attached: 'cleared', tools, reason: 'anchor_mismatch' }
        } else {
          // 8.4.17: a turn that is not this task's drops its tools; a state on disk makes it the visible end of that turn (a pure machine turn with no state writes nothing)
          if (typeof state?.task_session_id === 'string' && state.task_session_id)
            await endRow($, L, s, { event: 'turn_dropped', why: 'anchor_mismatch', task_session_id: state.task_session_id })
          // 8.4.18: the tool records are the TASK's (until its learn reaps the state): a turn that is not the task's (a machine turn, a short
          // human "ok") leaves them alone while a task state is on disk
          if (anchor || !state) await clearTools($, L, s, 'main')
          te = state ? { task_session_id: state.task_session_id ?? null, attached: 'open_state', tools, ...seqOf(state) }
            : { task_session_id: null, attached: 'cleared', tools, reason: await disabled($, s) ? 'disabled' : why ?? 'not_a_wake' }
        }
      }
      else if (e.reason !== 'answer' || e.isAborted) {
        // an interrupted / refused / failed human task is what a reaction now answers (not the task before it): its target, state aborted (a machine task writes none)
        try { if (state && !state.task_origin && !state.non_voter) await noteTarget($, s, { task_session_id: state.task_session_id ?? null, applied_log_ids: [], ...shownField(state, []), answer_tail: answerTail(e.answer ?? ''), retrieval_id: state.retrieval_id ?? null, state: 'aborted' }) } catch { /* building the target never skips the turn end */ }
        // the deferred task's own later turn: deferral and state stay (it ends later: notification, typed prompt, session end)
        if (anchor && (await deferredAnchor($, L, s)) === anchor) te = { task_session_id: anchor, attached: 'deferred', tools, reason: 'aborted' }
        else {
          te = { task_session_id: anchor ?? null, attached: 'cleared', tools, reason: 'aborted' }
          await clearDeferred($, L, s); await abstain($, L, s, 'main', state, e.reason, 'Stop', String(e.answer ?? ''))
        }
      }
      else if (running && state) {  // §16 P2: state, tools and F-080 ids stay for the Stop after the notification
        te = { task_session_id: anchor, attached: (await deferredAnchor($, L, s)) === anchor ? 'deferred' : ownOf(state, true), tools, ...seqOf(state) }
        L.deferred = anchor
        await $.fs.write(deferFile(s), anchor)
        if (!(await readDeferAnswer($, s, anchor).catch(() => undefined))) await storeDeferAnswer($, s, anchor, e.answer)  // 8.4.25: the ORIGINAL answer, once: a re-delegating turn never overwrites it
        // the background window: a reaction now answers THIS task (a human task only), state deferred: no evidenced ids yet; the shown ones, this turn's answer
        // tail, the task's retrieval id. A re-deferral of the same task moves only answer_tail (ids, retrieval id, `at`, state stay). Its deferred learn writes
        // the real record over it (provisional, then final).
        try {
          if (!state.task_origin && !state.non_voter) await noteTarget($, s, (await readTarget($, s))?.task_session_id === anchor ? { tail: answerTail(e.answer) }
            : { task_session_id: anchor, applied_log_ids: [], ...shownField(state, []), answer_tail: answerTail(e.answer), retrieval_id: state.retrieval_id ?? null, state: 'deferred' })
        } catch { /* building the target never skips the deferral (its row, the defer file) */ }
        const types: Record<string, number> = {}
        for (const t of running) types[t] = (types[t] ?? 0) + 1
        await relLog($, s, { timestamp: await nowIso($), event: 'learn_deferred', hook: 'Stop', session_id: s.sessionId, types, ...(ownN !== undefined ? { own_n: ownN, foreign_n: foreignN } : {}), task_session_id: anchor, source: 'mod' })
      } else {
        const wasDeferred = !!anchor && (await deferredAnchor($, L, s)) === anchor
        const stored = wasDeferred ? await readDeferAnswer($, s, anchor!).catch(() => undefined) : undefined
        // no state: the facts of this turn end for learn's no-state row, read before the deferral is cleared. deferredAnchor needs the state, so the raw marker;
        // ensure() above recreates a missing session folder, so "does it exist" is always yes here: whether THIS turn recreated it is the fact
        const noState = state ? undefined : { anchor_from: anchorFrom, anchor_deferred: (L.deferred ?? (await readText($, deferFile(s)))?.trim()) === anchor,
          session_dir_recreated: e.turnId !== undefined && L.folderTurn === e.turnId }
        await clearDeferred($, L, s)
        te = !state ? { task_session_id: anchor ?? null, attached: 'cleared', tools, reason: 'no_state', last_bound_task_id: L.lastBoundTask ?? null }
          : { task_session_id: anchor ?? null, attached: wasDeferred ? 'deferred' : ownOf(state, true), tools, ...seqOf(state) }
        if ((await learn($, L, s, 'main', e.answer, 'Stop', undefined, undefined, anchor ?? null, undefined, wasDeferred ? { answer: stored } : undefined, noState)) === true) line = learnLine(review)
      }
    } else {
      const handback = L.handback.get(agentId)  // §16 P1: the delivered report, not the closing line
      L.earlyStart.delete(agentId); L.handback.delete(agentId)
      const tools = L.agentTurnSeen?.get(agentId) ?? 0, st = await readState($, s, agentId)
      L.agentTurnSeen?.delete(agentId)
      const aborted = e.reason !== 'answer' || e.isAborted
      te = aborted ? { task_session_id: st?.task_session_id ?? null, attached: 'cleared', tools, reason: 'aborted' }
        : st ? { task_session_id: st.task_session_id ?? null, attached: ownOf(st, false), tools, ...seqOf(st) }
        : await disabled($, s) ? { task_session_id: null, attached: 'cleared', tools, reason: 'disabled' }
        : { task_session_id: null, attached: 'cleared', tools, reason: 'no_state', last_bound_task_id: L.lastBoundTask ?? null }  // 8.4.39: the session's last bound main task, apart from task_session_id
      // 8.4.39: an errored / aborted sub-agent turn with the partial-trace gate open is learned once, now, through the partial path (its own work gate in learn,
      // outcome unknown, bare: no retrieval / shown / applied ids); learn reaps the state and the tool records first, so a resend or a later resume has none of them
      if (aborted && st && !(await partialTracesGate($, L, s))) {
        const outcome: { why?: string; skip?: string } = {}
        const r = await learn($, L, s, agentId, handback || String(e.answer ?? ''), 'SubagentStop', handback ? 4000 : 2000,
          [handback, e.answer].filter(Boolean).join('\n'), null, { follow: null, outcome, bare: true })
        te.aborted_sent = r !== false || outcome.why === 'parked'
      }
      else if (aborted) await abstain($, L, s, agentId, st, e.reason, 'SubagentStop', String(e.answer ?? ''))
      else await learn($, L, s, agentId, handback || e.answer, 'SubagentStop', handback ? 4000 : 2000,  // the cap only when full steps are off
        [handback, e.answer].filter(Boolean).join('\n'))  // §31: handback report + closing message, as ace_after_task
    }
  } catch (err) {
    te ??= { task_session_id: null, attached: 'cleared', tools: 0, reason: 'error' }  // thrown before its row was set: still exactly one turn_end
    if (s) await relLog($, s, { timestamp: await nowIso($), event: 'error', hook: 'Stop', location: 'mod.turn.complete', error: String(err).slice(0, 300), source: 'mod' }).catch(() => {})
  }
  if (te && foreignRunning) te.foreign_running = foreignRunning
  if (te && bgRule) te.bg_rule = bgRule
  if (s && te) await relLog($, s, { timestamp: await nowIso($), event: 'turn_end', session_id: s.sessionId, agent_id: ((e as any).agentId as string | undefined) ?? null, ...te, ...(opener !== undefined ? { opener } : {}), source: 'mod' }).catch(() => {})
  return line ? { ...res, text: line } : res
}

// 8.4.21 C516: a new HUMAN prompt (composer) arrives while a task is deferred: BEFORE the deferral is dropped and the state overwritten, the deferred task is learned once
// as a partial trace (everything since its start, outcome unknown). Claim first: the deferral is cleared before anything is awaited, so a notification arriving
// meanwhile finds nothing (exactly once). Gate closed or nothing deferred: today's behaviour (the caller drops the deferral).
export async function partialDeferred($: any, L: Load, s: Sess, text: string, newTsid: string): Promise<boolean> {  // true = the text went with the partial trace
  if (await partialTracesGate($, L, s)) return false
  const anchor = await deferredAnchor($, L, s)
  if (!anchor) return false
  const stored = await readDeferAnswer($, s, anchor).catch(() => undefined)  // before the deferral is cleared (it removes the file)
  await clearDeferred($, L, s)
  const follow = await shapeFollowUp($, L, s, text)
  if (follow) await writeDoubleBooked($, s, newTsid, anchor)
  const ok = await learn($, L, s, 'main', '', 'Stop', undefined, '', anchor, { follow }, { answer: stored, evalOk: L.interactive !== false, onUnsent: async () => { if (follow) { await queueOwnText($, L, s, text, newTsid); await rm($, doubleBookedFile(s)) } } })
  if (ok === false && follow) await rm($, doubleBookedFile(s))  // nothing was sent: the next task is not double booked ('later' = the self-eval is pending, the follow-up goes with that trace)
  return ok !== false && !!follow
}

// A message from another session opens a turn while the main state is a MACHINE task (deferred or still open): that task is neither replaced silently nor
// joined: it is learned as it stands first, through the partial-trace path above (its steps so far, outcome unknown, partial_deferred), then the new task
// starts. Its sub-agents' later notifications then resolve to that sent task. A person's task never reaches here (handlers/prompt.ts: deferred_task_pending /
// human_task_open). Partial-trace capability off: the existing code has no other shape for an unfinished task (a normal trace would claim an outcome), so it is
// replaced as before (nothing sent). One text-free machine_task_closed_by_peer row either way.
export async function closeMachineTask($: any, L: Load, s: Sess): Promise<void> {
  const st = await readState($, s, 'main')
  if (!st?.task_origin || typeof st.task_session_id !== 'string' || !st.task_session_id) return
  // the deferral must be THIS task's: a deferral on disk that names another task hands over no stored answer and is not cleared by this function
  // (anchor_mismatch: true on the row); the new prompt's path right after clears every deferral (handlers/prompt.ts clearDeferred), as it did before
  const rawDefer = L.deferred ?? (await readText($, deferFile(s)).catch(() => undefined))?.trim()
  const deferredId = await deferredAnchor($, L, s), mismatch = !!rawDefer && !deferredId
  const tools = (await takeTools($, L, s, 'main')).length
  // sent: the partial learn was dispatched or queued; why: no_work (an open task that did nothing yet), the partial-trace gate's own word, error (the learn
  // threw), below_gate (a machine stretch under its gate: dropped), skipped / parked / no_python / not_sent (what the learn did)
  const row = async (sent: boolean, why?: string, skip_reason?: string) => relLog($, s, { timestamp: await nowIso($), event: 'machine_task_closed_by_peer', was: deferredId ? 'deferred' : 'open',
    task_session_id: st.task_session_id, tools, sent, ...(why ? { why } : {}), ...(skip_reason ? { skip_reason } : {}), ...(mismatch ? { anchor_mismatch: true } : {}), session_id: s.sessionId, source: 'mod' }).catch(() => {})
  if (!deferredId && !tools) { await row(false, 'no_work'); return }
  const gate = await partialTracesGate($, L, s)
  if (gate) { await row(false, gate); return }
  const stored = deferredId ? await readDeferAnswer($, s, deferredId).catch(() => undefined) : undefined
  if (deferredId) await clearDeferred($, L, s)
  const outcome: { why?: string; skip?: string } = {}
  let r: boolean | 'later'
  try { r = await learn($, L, s, 'main', '', 'Stop', undefined, '', st.task_session_id, { follow: null, outcome }, deferredId ? { answer: stored } : undefined) }
  catch { await row(false, 'error'); return }
  const sent = r !== false || outcome.why === 'parked'
  // a machine stretch's skip names its rule: below_gate for its work gate (lib/trace.ts hasStretchWork), else the rule's own word (trivial_task,
  // no_fresh_session_id); any other machine task says skipped, the rule as skip_reason
  const why = outcome.why === 'skipped' && st.machine_stretch ? (outcome.skip === 'no_substantial_work' ? 'below_gate' : outcome.skip ?? 'skipped') : outcome.why
  await row(sent, why === 'parked' ? 'parked' : sent ? undefined : why ?? 'not_sent', outcome.why === 'skipped' && !st.machine_stretch ? outcome.skip : undefined)
}

// 8.4.21 C516: a session that ends with a deferred task. The task is first STORED (0600, in the project's data dir: the state and tool records the learn needs, what the
// normal pending state holds), then learned at once as a partial trace; the file goes when the learn returned (sent, queued or nothing to send). A learn that failed or a
// hook that was cut off leaves it for the next session start of the SAME project (recoverDeferred). Typed texts are not stored with it (counted as unsent at end).
export const deferredDir = (s: Sess) => `${s.pdir}/deferred-partial`
// 8.4.39: split in two. storeDeferred is the FIRST step of session.end (a local write; all session.end hooks share the 1.5 s SessionEnd budget and the host
// skips a hook past it); learnDeferred runs where the old endDeferred ran and may be cut off: the stored file is then recovered at the next start.
export type DeferredStore = { outcome: 'stored' | 'gate_closed' | 'nothing_deferred' | 'error'; task?: string; file?: string; answer?: string; key?: string }
export async function storeDeferred($: any, L: Load, s: Sess): Promise<DeferredStore> {
  let anchor: string | null = null
  try {
    if (await partialTracesGate($, L, s)) { await rm($, deferAnswerFile(s)).catch(() => {}); return { outcome: 'gate_closed' } }  // the stored original answer must not linger (the deferral marker stays: the end row counts it)
    anchor = await deferredAnchor($, L, s)
    const state = anchor ? await readState($, s, 'main') : undefined
    if (!anchor || !state) return { outcome: 'nothing_deferred' }
    const file = `${deferredDir(s)}/${safe(anchor)}.json`
    const answer = await readDeferAnswer($, s, anchor).catch(() => undefined)
    const key = uuid()  // 8.4.39: made once at store time: the send right after and any resend by recoverDeferred carry it (the server drops the duplicate)
    await writePrivate($, file, pyDumps({ org: s.org ?? null, project: s.project, session_id: s.sessionId, task: anchor, idempotency_key: key, state, ...(answer ? { answer } : {}), at: await $.clock.now(), tools: await takeTools($, L, s, 'main'), typed: await snapshotTyped($, L, s, anchor) }))
    await clearDeferred($, L, s)
    return { outcome: 'stored', task: anchor, file, answer, key }
  } catch { return { outcome: 'error', ...(anchor ? { task: anchor } : {}) } }  // the deferral stays: session_end_pending counts it
}
export async function learnDeferred($: any, L: Load, s: Sess, d: DeferredStore): Promise<void> {
  if (d.outcome !== 'stored' || !d.task || !d.file) return
  try {
    await learn($, L, s, 'main', '', 'Stop', undefined, '', d.task, { follow: null }, { answer: d.answer, key: d.key })  // session end: token evidence only, no model wait
    await run($, ['/bin/rm', '-f', d.file])
  } catch (err) {
    await relLog($, s, { timestamp: await nowIso($), event: 'deferred_partial_stored', session_id: s.sessionId, task_session_id: d.task, count: 1, source: 'mod' }).catch(() => {})
    throw err
  }
}
// session.start: a stored deferred task of THIS project is learned once, claimed by a rename first (`mv -n` exits 0 on macOS also when it moved nothing: the result is
// checked). Unreadable, older than 7 days, switched off = dropped and counted; a claim left behind for over an hour (a killed start) is dropped and counted too.
// a stored step is cleaned again before it leaves: its action and result through redactSafe, its input and output through deepRedact (today's rules, the
// home folder included; a record written by an older version had neither)
const recleanText = (x: any) => !x || typeof x !== 'object' ? x : { ...x, ...Object.fromEntries(['text', 'head', 'full', 'answer_end'].filter(k => typeof x[k] === 'string').map(k => [k, redactSafe(x[k])])) }
const recleanTyped = (t: any) => !t || typeof t !== 'object' ? t : { ...t, ...(Array.isArray(t.entries) ? { entries: t.entries.map(recleanText) } : {}), ...(Array.isArray(t.records) ? { records: t.records.map(recleanText) } : {}) }
const reclean = (r: any) => !r || typeof r !== 'object' ? r : { ...r, ...(typeof r.action === 'string' ? { action: redactSafe(r.action) } : {}),
  ...(typeof r.result === 'string' ? { result: redactSafe(r.result) } : {}), ...('input' in r ? { input: deepRedact(r.input) } : {}), ...('output' in r ? { output: deepRedact(r.output) } : {}) }
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
// a stored record without a usable key (8.4.38 wrote none) gets one derived from org, project, task and file name, uuid-shaped: every recovery of it sends
// the same key, and two projects never share one.
// Only the engine carries it: ace-cli 4.4.7 has no key option, so a send over ace-cli (ACE_ENGINE=cli, no engine, or its fallback) goes without one.
export const recordKey = (org: string | null | undefined, project: string, task: string, name: string) => { const h = sha256Hex(`ace-deferred\0${org ?? ''}\0${project}\0${task}\0${name}`)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${'89ab'[parseInt(h[16]!, 16) & 3]}${h.slice(17, 20)}-${h.slice(20, 32)}` }
export const DEFERRED_MAX_AGE_MS = 7 * 86_400_000, CLAIM_STALE_MS = 3_600_000
export async function recoverDeferred($: any, L: Load, s: Sess): Promise<void> {
  const dir = deferredDir(s)
  const list: any[] = await $.fs.list(dir).catch(() => [])
  const drop = async (file: string, reason: string) => { await run($, ['/bin/rm', '-f', file]); await relLog($, s, { timestamp: await nowIso($), event: 'deferred_partial_dropped', reason, count: 1, session_id: s.sessionId, source: 'mod' }).catch(() => {}) }
  for (const f of list) {
    const claimed = /\.claim(?:-(\d+))?$/.exec(f.name)
    if (claimed && await $.clock.now() - Number(claimed[1] ?? f.mtimeMs) > CLAIM_STALE_MS) await drop(`${dir}/${f.name}`, 'stale_claim')
  }
  for (const { name } of list) {
    if (!name.endsWith('.json')) continue
    const file = `${dir}/${name}`
    const d: any = await readJson($, file)
    if (!d || typeof d.task !== 'string' || !d.task || !d.state || !Array.isArray(d.tools)) { await drop(file, 'corrupt'); continue }
    const at = Number(num(d.at))
    if (!(await $.clock.now() - at < DEFERRED_MAX_AGE_MS)) { await drop(file, 'expired'); continue }  // also while the gate stays closed or headless
    if (d.project !== s.project || (d.org ?? null) !== (s.org ?? null)) continue  // another binding: not ours to send
    const gate = await partialTracesGate($, L, s)
    if (gate === 'switch_off' || gate === 'disabled') { await drop(file, gate); continue }  // consent withdrawn: the data goes
    if (gate || await readState($, s, 'main')) return  // not announced / headless / a task is already here: a later start
    const claim = `${file}.claim-${Math.floor(await $.clock.now())}`
    const mv = await run($, ['/bin/mv', '-n', file, claim])
    if (!mv || mv.exitCode !== 0 || !(await $.fs.exists(claim)) || await $.fs.exists(file)) continue
    const state = { ...d.state }
    for (const k of ['user_prompt', 'task_answer_end']) if (typeof state[k] === 'string') state[k] = redactSafe(state[k])  // 8.4.38: cleaned again
    delete state.rendered_context  // no re-insert of the old session's patterns after a compaction
    try {
      await writePrivate($, stateFile(s, 'main'), pyDumps(state))
      await clearTools($, L, s, 'main')
      await writePrivate($, toolsFile(s, 'main'), d.tools.map((r: unknown) => pyDumps(reclean(r))).join('\n'))  // 8.4.38: cleaned again (a record of an older version)
      await restoreTyped($, L, s, recleanTyped(d.typed))
      const from = typeof d.session_id === 'string' && d.session_id ? d.session_id : s.sessionId
      const stored = typeof d.answer === 'string' && d.answer ? cpSlice(d.answer, 4000) : undefined
      const key = typeof d.idempotency_key === 'string' && UUID_RE.test(d.idempotency_key) ? d.idempotency_key : recordKey(s.org, s.project, d.task, name)  // an older file has none
      await learn($, L, { ...s, sessionId: from }, 'main', '', 'Stop', undefined, '', d.task, { follow: null }, { answer: stored, key })
      await run($, ['/bin/rm', '-f', claim])
    } catch (err) {
      await run($, ['/bin/mv', '-n', claim, file])
      throw err
    }
  }
}
