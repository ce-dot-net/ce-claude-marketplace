// prompt.submit: the main search -> cohort render -> inject, the patterns-used state, the rejection downvote,
// the status line and session title.
import { python } from '../commands/py'
import { closedError, closedText } from '../lib/clean'
import { readJson, readText, rm, writePrivate } from '../io/fs'
import { endRow, nowIso, relLog, renderStats, searchRow, serverFields, skipLog } from '../io/log'
import { SEARCH_MS, headSha, search, sizeClass } from '../io/spawn'
import { heldSince, noteDeadAuth } from '../io/auth'
import { type Answer, answerGate, castReaction, noteAnswerGate, noteReactionSeen, noteReactionSkipped, readAnswers, readTarget, refuseReaction, resetAnswers, resolveTarget } from '../io/reaction'
import { type Load, type Sess, loadTools, pendingMatches, readSeen, weakRejectionAnnounced, contextDropReset, conversationArm, injects, noteVisible, visibleIds, clearDeferred, dataRoot, clearTools, cohortEnv, deferredAnchor, disabled, downvoteEnabled, ensure, followupMode, followupTargetFile, pendingFollowupFile, notePrompt, pendingFile, pendingFile830, pendingHead, readState, searchOrigin, unresolvedEnabled, updateState, voteScopeEnabled, uuid, type HookArgs } from '../io/state'
import { type Cohort } from '../lib/cohort'
import { FRAMING_LINE, REJECTION_PREV_MAX_AGE_S, evalStats, injectedContents } from '../lib/evidence'
import { HINT_LINE } from '../lib/declare'
import { num, pyDumps, pyLoads } from '../lib/pyjson'
import { WEAK_REJECTION_MIN_CONF, type ModelVerdict, classifyRejection, REJECTION_PROMPT_MAX, rejectionCacheKey, rejectionMinConf } from '../lib/rejection'
import { type Gate, type Profile, fateOf, renderBudget, rowCount, summaryRows, withoutIds } from '../lib/render'
import { type ReceiptCall, THROW, newReceiptCall, prepareForCall, settleCall } from './show_receipt'
import { endPending } from './action_trigger'
import { type ShownScore, type StateUpdate, logIdsOf, mergeState, shownScoresOf, shownUpdate } from '../lib/state'
import { redactSafe, redactedEmpty } from '../lib/redact'
import { LEARNED_MACHINE_ORIGINS, MACHINE_ORIGINS, isMachinePrompt, wrapperOf, cpLen, cps, expandAbbreviations, isNoTaskCommand, originKindWord, skipReason, stripMachineWrapper, voterOrigin } from '../lib/text'
import { searchErrorLine, searchSummary, sessionTitle, statusLine, topDomains } from '../ui/status'
import { humanPart } from '../lib/humanpart'
import { unknownPasteShape } from '../lib/paste'
import { noteUserMessage, queueOwnText, taskAnswerEnd } from '../io/usermsg'
import { closeMachineTask, partialDeferred } from './turn'
import { type StretchStart, agentFrom, jobText, notificationIds, reportText, startStretch } from '../io/continuation'
import { isUuid } from '../lib/trace'
import type { FollowupMode } from '../lib/cohort'

// ace_feedback.on_human_prompt: a rejection of the previous main task -> a downvote of its evidenced ids (straight into the trace queue).
// Every human main prompt logs one text-free row `rejection_check`: chars, failed = the first failing condition in the order prev_stale (no record
// or >= 6 h), empty_ids, switch_off, judge_off, kept_record, too_long_for_judge, no_prev_record / no_target_record; then the judge's verdict
// (model_no / model_error / model_timeout), null = the downvote was queued. All gates run first (no model call when the result could never be
// queued). The judge is one haiku classification (detect_source 'model', never a downvote on doubt; lib/rejection.ts), run from a $.clock.after
// timer (the prompt is never delayed; the downvote is cast when it answers). There is no phrase list and no praise by typed words: an upvote
// comes only from the hand votes (/ace-up, the band key). `source` stays 'mod' (the log origin on every row); the detector is `detect_source`.
const inflight = new Set<Promise<void>>()  // ponytail: module-level (a reload drops them); the tests wait on it
export const flushRejections = () => Promise.all([...inflight]).then(() => undefined)
const classified = new Map<string, { reject: boolean; confidence: number; label: string | null }>()  // same prompt twice in a session: one call
// answers: the answers that ended since the person's previous prompt (io/reaction.ts answerGate): two or more, or one without its own lessons / record,
// and the words vote on nothing (no follow-up, no judge call, no weak / unresolved vote): one reaction_skipped row. undefined = no count (as before).
export async function onRejection($: any, s: Sess, text: string, L?: Load, answers?: Answer[] | 'unreadable') {
  // 8.4.3 server-side follow-up judging: 'shadow' queues the follow-up and keeps the client vote below unchanged; 'live' queues it and,
  // when its gates held, skips the client vote (no judge); 'off' (the default) changes nothing (golden test).
  // live always returns here (no client vote, also when a follow-up gate failed: headless / ACE_REJECTION_MODEL=0 get no signal).
  const rec = await readTarget($, s)
  const reactionId = uuid()  // one reaction chance: a LOCAL join key of its rows and its pending vote (never sent)
  const mode = await followupMode($, s)
  const ag = answerGate(answers, rec)
  // a refused reaction is still a reaction chance: its reaction_seen row first, with target none (words have no target now), then the gate's row
  if (ag) { await noteReactionSeen($, s, reactionId, 'typed', await resolveTarget($, s, undefined, { unresolved: false, taskId: 'optional' }), mode, L?.interactive); await noteAnswerGate($, s, ag, L?.interactive, reactionId); return }
  // the target: io/reaction.ts resolveTarget with this path's rule (unresolved votes allowed; a null task id allowed)
  const t = await resolveTarget($, s, rec, { unresolved: true, taskId: 'optional' })
  await noteReactionSeen($, s, reactionId, 'typed', t, mode, L?.interactive)  // before any judge and before any early return (follow-up mode live)
  if (mode !== 'off') { await queueFollowup($, s, text, L, mode).catch(() => false); if (mode === 'live') return }  // never throws into the vote path
  const ageS = t.age_s ?? undefined, fresh = t.fresh, evidenced = t.evidenced, scopeOn = t.scopeOn, ids = t.ids
  // 8.4.3 unresolved (server capability feedback_unresolved, read only when 8.4.2 would stop at prev_stale / empty_ids): the vote is
  // still detected and goes out without ids, aimed at the record's retrieval_id when it is a UUID (a fresh record only: a stale one is prev_stale), else no target.
  // switch_off stays off. Capability off: the 8.4.2 gate order exactly (golden test).
  const unresolved = t.kind === 'unresolved', target = t.target
  const gate = !fresh && !unresolved ? 'prev_stale' : !ids.length && !unresolved ? 'empty_ids' : !(await downvoteEnabled($, s)) ? 'switch_off' : null
  // S4: headless (-p / SDK, interactive === false) skips the judge like the self-eval does; 8.4.5: a sink session sends nothing learn-related; empty text: nothing to judge
  const modelOk = async () => String(text ?? '').trim() !== '' && L?.interactive !== false && (await $.env.get('ACE_REJECTION_MODEL')) !== '0'
    && !(await $.env.get('ACE_TRACE_SINK'))?.trim()
  // 8.4.3 (save Haiku): with the capability the judge runs only on a record with a valid retrieval_id (so a model vote always has a target)
  const noTarget = unresolved && !target
  // 8.4.3 (prod finding: an untargeted vote books nothing): unresolved rows say whether the vote carries a target and why not. The target
  // is fixed here (castReaction queues it as it is). 'other' is not reachable from here.
  const targetLog: Record<string, unknown> = !unresolved ? {} : target ? { target: true } : { target: false, no_target_reason: rec === undefined ? 'no_prev_record' : 'no_prev_retrieval' }
  // stretch: the record is a stretch's (its launching task's shown ids, scope shown): without vote_scope announced it has no target (vote_scope false in the row)
  const seenTags = { reaction_id: reactionId, target_kind: t.kind, target_state: t.state, ...(t.stretch ? { stretch: true } : {}) }
  // the judge reads at most REJECTION_PROMPT_MAX code points of the text (lib/rejection.ts rejectionPrompt): a longer text, of one line or several,
  // would be judged as if the cut were the whole message, so it is not judged. 8.4.23: a record kept past a task-less answer (kept_past_taskless) is not judged.
  const failed0 = gate ?? (!(await modelOk()) ? 'judge_off' : t.kept ? 'kept_record' : cps(String(text ?? '').trim()).length > REJECTION_PROMPT_MAX ? 'too_long_for_judge'
    : noTarget ? (rec === undefined ? 'no_prev_record' : 'no_target_record') : null)
  const row = (failed: string | null, extra: Record<string, unknown>, nowIsoStr: string) => ({ timestamp: nowIsoStr, event: 'rejection_check',
    chars: [...String(text ?? '')].length, failed, prev_age_s: ageS === undefined ? null : Math.round(ageS), prev_ids: ids.length, session_id: s.sessionId, shown_count: t.shownCount, evidenced_count: evidenced.length, vote_scope: scopeOn,
    detect_source: failed0 === null ? 'model' : null, model_reject: null, model_conf: null, model_ms: null, model_label: null, ...(unresolved ? { unresolved: true, ...targetLog } : {}), ...seenTags, interactive: L?.interactive ?? null, ...extra, source: 'mod' })
  if (failed0 !== null) { await relLog($, s, row(failed0, {}, await nowIso($))); return }
  // the shared steps (session dir, claim, gates, the queue): io/reaction.ts castReaction. The true outcome, in the words of the
  // rejection_check row: null = queued; vote_dropped = dropped by a gate or a failure (its own vote_dropped row says why); else why it was refused.
  // only: the weak rejection's own ids (scope shown, never unresolved)
  const write = async (path: 'model' | 'model_weak', model_conf: number, only?: number[]): Promise<'session_gone' | 'task_downvoted' | 'claim_error' | 'vote_dropped' | null> => {
    const r = await castReaction($, { kind: 'downvote', path, reactionId, model_conf, only }, { s, t, L })
    return r === 'ok' ? null : r.startsWith('dropped:') ? 'vote_dropped' : r === 'session_gone' || r === 'claim_error' ? r : 'task_downvoted'
  }
  // $.clock.after: the native way to run work after the hook returned (the call is no part of this dispatch, so an
  // abandoned dispatch cannot abort it); bounded by REJECTION_MODEL_MS, fails safe. Its vote is sent at once, like every vote (io/reaction.ts castReaction).
  const work = async () => {
    const key = rejectionCacheKey(s.sessionId, rec?.task_session_id, text)
    const t0 = await $.clock.now()
    const hit = classified.get(key)
    const minConf = rejectionMinConf(await $.env.get('ACE_REJECTION_MIN_CONF'))
    const v: ModelVerdict = hit ? { failed: hit.reject && hit.confidence >= minConf ? null : 'model_no', reject: hit.reject, conf: hit.confidence, label: hit.label }
      : await classifyRejection($, text, String(rec?.answer_tail ?? ''), minConf)
    if (!hit && v.reject !== null && v.conf !== null) { classified.set(key, { reject: v.reject, confidence: v.conf, label: v.label ?? null }); if (classified.size > 50) classified.delete(classified.keys().next().value!) }
    const ms = hit ? 0 : Math.round(await $.clock.now() - t0)
    let failed: string | null = v.failed
    if (failed === null) failed = await write('model', Math.round(v.conf! * 100) / 100)
    // weak rejection: a reject verdict with 0.5 <= conf < the strong gate downvotes only the lessons the previous answer DECLARED (the record's local
    // declared_ids), and only while the server announces "weak_rejection". Nothing else changes: the row keeps failed 'model_no'.
    let weak: string | undefined
    if (v.reject === true && v.conf !== null && v.conf >= WEAK_REJECTION_MIN_CONF && v.conf < minConf && v.failed === 'model_no') {
      if (!(await weakRejectionAnnounced($, s))) weak = 'off'
      else {
        const dIds = Array.isArray(rec?.declared_ids) ? rec.declared_ids : [], declared = evidenced.filter(i => dIds.includes(i))
        if (!declared.length) weak = 'no_declared'
        else {
          const w = await write('model_weak', Math.min(Math.floor(v.conf * 100 + 1e-9) / 100, Math.round((Math.round(minConf * 100) / 100 - 0.01) * 100) / 100), declared)  // floored and kept at least 0.01 under the gate: never the strong gate's own value
          weak = w === null ? 'sent' : w === 'vote_dropped' ? 'dropped' : w === 'task_downvoted' ? 'voted' : w
        }
      }
    }
    await relLog($, s, row(failed, { model_reject: v.reject, model_conf: v.conf, model_ms: ms, model_label: v.label ?? null, ...(weak ? { weak } : {}) }, await nowIso($)))
    if (v.reject === true && v.conf !== null && v.conf >= minConf)
      await relLog($, s, { timestamp: await nowIso($), event: 'rejection_detected', downvote_sent: failed === null, detect_source: 'model',
        prev_task: String(rec?.task_session_id ?? '').slice(0, 8) || null, session_id: s.sessionId, ...targetLog, source: 'mod' })
    // a reject verdict under the floor that cast nothing (no weak vote; a weak attempt refused by castReaction wrote its own row)
    if (v.reject === true && v.failed === 'model_no' && !['sent', 'dropped', 'voted', 'session_gone', 'claim_error'].includes(weak ?? ''))
      await refuseReaction($, s, { kind: 'downvote', path: 'model', reactionId }, t, 'below_floor')
  }
  try { $.clock.after(1, () => { const p: Promise<void> = work().catch(() => {}).finally(() => { inflight.delete(p) }); inflight.add(p) }) }
  catch { await relLog($, s, row('model_error', {}, await nowIso($))) }
}
// 8.4.3: the follow-up of the previous main task, for the server to judge (locked contract v1, lib/trace.ts followupField).
// Gates (nothing written when they fail): interactive (headless sends nothing), ACE_REJECTION_MODEL != '0' (no follow-up text leaves the
// machine), a follow-up target (io/state.ts followupTargetFile: the previous main task's FINAL record) younger than 6 h with a UUID
// retrieval_id. Then: one follow-up per previous task
// (own lock last-followup-task, so the client vote lock is untouched), an empty human part sends nothing. The text is the redacted human
// part (lib/humanpart.ts). One text-free `followup_check` row.
async function queueFollowup($: any, s: Sess, text: string, L: Load | undefined, mode: FollowupMode): Promise<boolean> {
  let ids: number[] = []
  const row = async (failed: string | null, extra: Record<string, unknown> = {}) => relLog($, s, { timestamp: await nowIso($), event: 'followup_check', mode, failed,
    prev_ids: ids.length, session_id: s.sessionId, ...extra, source: 'mod' })
  // 8.4.3 (review S3): a gate that stops it logs why. no_target = no target file (no task yet, or the turn after it was aborted, deferred,
  // task-less or still in its self-eval window: the file is gone or not written yet; those cases cannot be told apart here).
  if (L?.interactive === false) { await row('headless'); return false }
  if ((await $.env.get('ACE_REJECTION_MODEL')) === '0') { await row('model_off'); return false }
  const prev = await readJson($, followupTargetFile(s))
  const prevAt = num(prev?.at), now = await $.clock.now()
  if (prevAt === undefined) { await row('no_target'); return false }
  ids = Array.isArray(prev.applied_log_ids) ? prev.applied_log_ids.filter((x: unknown) => Number.isInteger(x)) : []
  if (now / 1000 - prevAt >= REJECTION_PREV_MAX_AGE_S) { await row('stale_target'); return false }
  if (!isUuid(prev?.target_retrieval_id)) { await row('no_uuid'); return false }
  const tsid: string | null = typeof prev?.task_session_id === 'string' && prev.task_session_id ? prev.task_session_id : null
  const lock = `${s.sdir}/last-followup-task`
  if (!(await $.fs.exists(s.sdir))) { await row('session_gone'); return true }
  if (tsid && (await readText($, lock))?.trim() === tsid) { await row('task_sent'); return true }
  const human = humanPart(text)
  if (!human) { await row('empty_human'); return true }
  try { await writePrivate($, pendingFollowupFile(s), JSON.stringify({ text: human, target_retrieval_id: prev.target_retrieval_id, applied_log_ids: ids, ts: new Date(now).toISOString(), target_at: prevAt })) }
  catch { await row('write_failed').catch(() => {}); return true }  // shadow: the client vote below still runs
  if (tsid) await writePrivate($, lock, tsid).catch(() => {})
  await row(null, { sent_chars: [...human].length })
  return true
}
// 8.4.3: shown once per conversation while the follow-up is on and allowed to leave the machine (marker followup_notified).
export const FOLLOWUP_LINE_LIVE = 'ACE: follow-up text (redacted, about 600 characters) goes to the server for rating; off with ACE_REJECTION_MODEL=0.'
export const FOLLOWUP_LINE_SINK = 'ACE: follow-up text stays in the local sink (ACE_TRACE_SINK); nothing goes to the ACE server.'
export const FOLLOWUP_LINE_SHADOW = 'ACE: follow-up text (redacted, about 600 characters) goes to the server for rating (comparison phase, the local rating keeps running); off with ACE_REJECTION_MODEL=0.'
export async function followupNotice($: any, s: Sess, L: Load): Promise<string | null> {
  try {
    const mode = await followupMode($, s)
    if (mode === 'off' || L.interactive === false || (await $.env.get('ACE_REJECTION_MODEL')) === '0') return null
    const marker = `${s.sdir}/followup_notified`
    if (await $.fs.exists(marker)) return null
    await writePrivate($, marker, '1')
    if ((await $.env.get('ACE_TRACE_SINK'))?.trim()) return FOLLOWUP_LINE_SINK  // 8.4.5: the follow-up only rides in the sinked trace (a file)
    return mode === 'live' ? FOLLOWUP_LINE_LIVE : FOLLOWUP_LINE_SHADOW
  } catch { return null }
}
// §13.1 cohort arms; `rendered` = the re-inject copy (C1, <= the 95,000 ceiling). control: search + anchor, nothing injected.
// §28: bucket on the STABLE CC session id (one arm per conversation; subagents share it), never the per-task pin.
// Stage c: the arm is the conversation's stored one (io/state.ts conversationArm); unreadable -> nothing injected (label
// 'unset', no render_variant stored). Dedupe with refill (every arm, main prompts only: `seen` = ids still visible since the
// last compaction): seen ids leave the candidate list BEFORE the render, so the arm packs the next fresh ones in bandit_rank
// order; nothing fresh -> nothing injected (no empty block).
// 8.4.25: a render that shows nothing (control / unreadable arm, zero rows, everything already visible) has NO gate mode: it never ran the gate, so it must not claim 'cosine_fallback'
export type NoGate = Omit<Gate, 'mode'> & { mode: null }
export async function renderArm($: any, L: Load, resp: any, tag: string, attrs: string, s: Sess, seen?: Set<string>) {
  const a = await conversationArm($, L, s)
  const cohort: Cohort | 'unset' = a?.arm ?? 'unset'
  const armName: 'control' | 'treatment' | undefined = a ? (injects(a) ? 'treatment' : 'control') : undefined  // 8.4.25: named on the search row; unreadable = absent
  const controlPct = a?.controlPct ?? 0  // 8.4.3: frozen into the task state with the variant (stage c: the share that decided the arm)
  // `fate`: the relevance log's fate of every returned lesson (lib/render.ts lessonFate): log only, read by the search row and nothing else
  const nothing = (rendered: string, renderedShown: number[] = [], renderedScores: ShownScore[] = [], renderedCredit: Record<string, number> = {}, renderedContents: Record<string, string> = {}, fate: ReturnType<typeof fateOf> = {}) => ({ fate, cohort, renderedScores, renderedCredit, renderedContents, controlPct, context: null as string | null, gate: { ratio: null, admitted: 0, fallback: false, missing: 0, mode: null } as NoGate, arm: armName, ids: [] as string[], rlog: {} as Record<string, number>, patterns: [] as any[], rendered, renderedShown, profile: undefined as Profile | undefined, shownScores: undefined as Record<string, [number | null, number | null]> | undefined })  // a control / empty render logs no profile
  if (!injects(a)) return nothing('', [], [], {}, {}, fateOf(resp, { all: a ? 'held_control_arm' : 'held_arm_unset' }))
  // 8.4.12: every injected block ends with the framing line, then the hint line; both count inside the 95,000-char ceiling of the entry
  // (render.ts). A render that shows zero rows yields nothing: no block, no lines, no stored re-inject copy (each render on its own).
  const tail = '\n' + FRAMING_LINE + '\n' + HINT_LINE
  const pool = resp  // the whole response BEFORE dedupe: the gate (reference, cut) is judged over it, dedupe only selects the rows shown now
  const budgetRender = (r: any) => renderBudget(r, tag, attrs, tail, undefined, pool)
  const textOf = (x: { context: string; shown: number }) => x.shown > 0 && x.context ? x.context : null
  // item 3 / stage c: the re-inject copy (after a compaction) renders the WHOLE response, never the deduped subset
  const all: any[] = resp.similar_patterns || []
  const copy = all.length ? budgetRender(resp) : null  // 8.4.12: the copy's own ids (a replay re-shows exactly these rows, of THIS search)
  const rendered: string = copy ? textOf(copy) ?? '' : '', renderedShown = rendered && copy ? logIdsOf(copy.ids, copy.rlog) : []
  const seenIds = seen ?? new Set<string>()
  resp = withoutIds(resp, seenIds)  // the deduped response shares the pool's one sort (lib/render.ts sortedRows)
  const renderedCredit: Record<string, number> = {}
  if (rendered && copy) for (const x of copy.ids as string[]) if (x in copy.rlog) renderedCredit[x] = copy.rlog[x]!  // the replay's own ids + log ids (applied credit once it is shown again)
  const renderedContents = rendered && copy ? injectedContents(copy.patterns, copy.ids) : {}
  const renderedScores = copy ? shownScoresOf(copy) : []  // the replayed rows (a re-inject after a compaction) keep their score entry too
  if (!rowCount(resp)) return nothing(rendered, renderedShown, renderedScores, renderedCredit, renderedContents, fateOf(pool, { seen: seenIds }))
  // 8.4.12: the same relevance gate for the first block and a later block of a compaction segment, judged over the pool before dedupe
  // (the seen ids only leave the list of rows to show), no SEGMENT_BUDGET.
  const r = budgetRender(resp)
  return { fate: fateOf(pool, { shown: r.ids, seen: seenIds }), cohort, controlPct, arm: armName, context: textOf(r), gate: r.gate, ids: r.ids, rlog: r.rlog, patterns: r.patterns, rendered, renderedShown, renderedScores, renderedCredit, renderedContents, profile: r.profile, shownScores: r.shownScores }
}
// the state keys of a render's arm: none when the arm flag was unreadable (the trace then omits render_variant)
export const armState = (r: { cohort: string; controlPct: number }) => r.cohort === 'unset' ? {} : { renderVariant: r.cohort, renderControlPct: r.controlPct }
// relevance-log label of a render: the arm
export const cohortLabel = (r: { cohort: string }) => r.cohort
// 8.4.0: a rejected token (dead/ entries with last_error 'auth' < 30 min old) is shown ONCE per conversation, from the queue state
// (not the search). The ONE implementation is the Python one (`ace_trace_queue.py --auth-held` prints the line or nothing), so both chains
// say the same words at the same threshold. ponytail: one python spawn per prompt until it has been shown (~30 ms), then none.
// 8.4.1: a held token (io/auth.ts) shows it too, without a count (learns are skipped while held, so dead/ may stay empty); the
// learn child's dead auth entries are turned into the hold first (noteDeadAuth), so this prompt's search already respects it.
export const AUTH_HELD_PREFIX = 'ACE: not logged in, traces are NOT sent'
export const AUTH_HELD_MARKER_LINE = `${AUTH_HELD_PREFIX}. Please run \`ace-cli login\`.`
export async function authHeldNotice($: any, s: Sess, L: { deadSeen?: number } = {}): Promise<string | null> {
  try {
    await noteDeadAuth($, s, L)
    const marker = `${s.sdir}/auth_held_notified`
    const since = await heldSince($, s), key = since === undefined ? null : `hold:${since}`
    const seen = (await readText($, marker))?.trim()
    let line: string | null = null
    if (seen === undefined) {  // the queue's counted line, once per conversation; a failing spawn never suppresses the marker line
      try {
        const out = await python($, 'utils/ace_trace_queue.py', ['--auth-held', '--data-root', await dataRoot($)], $.plugin.root, 15_000)
        if (out.startsWith(AUTH_HELD_PREFIX)) line = out.split('\n')[0] ?? null
      } catch { /* the marker line below still counts */ }
    }
    if (!line && key && seen !== key) line = AUTH_HELD_MARKER_LINE  // once per hold (a new hold = a new mtime shows it again)
    if (!line) return null
    await writePrivate($, marker, key ?? '1')
    return line
  } catch { return null }
}
// 8.4.0: ACE_TRACE_SINK set (not blank) = the traces go to a file and NOTHING is sent: shown once per conversation (marker sink_notified).
// Same text as ace_trace_queue.SINK_LINE (tests/test_auth_held_notice.py guards the parity).
export const SINK_LINE = "ACE: traces go to the local sink (ACE_TRACE_SINK), NOTHING is sent."
export async function sinkNotice($: any, s: Sess): Promise<string | null> {
  try {
    if (!(await $.env.get('ACE_TRACE_SINK'))?.trim()) return null
    const marker = `${s.sdir}/sink_notified`
    if (await $.fs.exists(marker)) return null
    await writePrivate($, marker, '1')
    return SINK_LINE
  } catch { return null }
}
// call: this hook call's own receipt object (handlers/show_receipt.ts): prepared here, settled by promptSubmit once it knows the context went out
export async function onPrompt($: any, L: Load, e: any, call?: ReceiptCall): Promise<any> {
  const s = await ensure($, L)
  if (!s) return e
  const t0 = await $.clock.now()
  const text: string = e.command ? e.command.args : e.text
  // Typed over, or delivered into, a running turn: that turn's next turn.start must not be bound to anything here.
  const midTurn = e.turnId !== undefined
  // 8.4.7: a machine-origin turn of a learned kind (not mid-turn, no command, not meta) is searched and learned like a task, marked non-human:
  // the wrapper tags are stripped, and it never counts as a human prompt (no rejection check, no votes, no self-eval; see handlers/turn.ts)
  // P1: isMeta is set by the engine on every prompt the person does not see as typed, so also on these: it does not decide. A sub-agent's hand-back
  // (<agent-message) is no such task: it is a machine stretch below (P2)
  // a prompt that begins with a declared prefix (ACE_MACHINE_PROMPT_PREFIXES, Sess.extraPrefixes) is skipped as released: skipReason below, every origin
  const machineKind: string | undefined = midTurn || e.command ? undefined
    : e.origin && LEARNED_MACHINE_ORIGINS.has(e.origin.kind) && !(e.isMeta === true && wrapperOf(text) === 'agent_message') ? e.origin.kind : undefined
  const body = machineKind ? stripMachineWrapper(text) : text
  const reason0 = machineKind ? (skipReason(body, s.minChars, s.extraPrefixes) ? 'machine_prompt' : null)
    : e.origin && MACHINE_ORIGINS.has(e.origin.kind) ? 'machine_prompt'
    : e.isMeta ? 'machine_prompt' : e.command && isNoTaskCommand(e.command.name) ? (/^ace([:-]|$)/i.test(e.command.name) ? 'ace_command' : 'no_task_command')
    : skipReason(text, s.minChars, s.extraPrefixes)
  // the skip rules read the raw text; a text that redacts to markers only is not searched (it would send only markers)
  const reason1 = reason0 ?? (redactedEmpty(body, redactSafe(body)) ? 'redacted_empty' : null)  // a control-hidden secret leaves only the marker: not searched
  // a learned-kind machine prompt (peer ...) never replaces a person's task, whatever the partial-trace gate says: a deferred one stays the task its turn's work
  // joins (deferred_task_pending); a person's task whose state is still open (its turn never ended: a reload, a crash) is not overwritten (human_task_open)
  const humanOpen = machineKind ? (st => !!st && !st.task_origin)(await readState($, s, 'main')) : false
  const reason = reason1 ?? (humanOpen ? ((await deferredAnchor($, L, s)) ? 'deferred_task_pending' : 'human_task_open') : null)
  if (!midTurn && !e.command) L.humanPrompt = !machineKind && (reason === null || reason === 'redacted_empty') || reason === 'prompt_too_short'  // 8.3.0 (S1): the Stop of this turn moves the rejection record on
  // a prompt that may not vote never moves, empties or replaces the vote target or the follow-up target (its task state says so too: non_voter, for a deferred learn)
  // (a machine prompt keeps its own handling: it is told by machineKind / machine_prompt, never by this flag)
  const nonVoter = !machineKind && reason !== 'machine_prompt' && !voterOrigin(e.origin)
  if (!midTurn && !e.command) L.nonVoter = nonVoter
  // the person's typed prompt (io/reaction.ts answer count): its words are judged against the answers that ended since the person's PREVIOUS prompt,
  // read here, then the count starts again from this prompt. The turn's opener word goes to its turn end (handlers/turn.ts), which counts the answer.
  // a prompt skipped as machine text (machine_prompt: a declared ACE_MACHINE_PROMPT_PREFIXES opener, a built-in machine prefix) is not the person, whatever its
  // origin: no reset, its turn's opener is its origin kind word (or other), so its answer counts as one something else opened
  const person = !midTurn && !e.command && e.isMeta !== true && reason !== 'machine_prompt' && voterOrigin(e.origin)
  // a command gets its opener only once it opens a task (below): a command that starts no turn (a vote command) leaves none behind for a later turn
  if (!midTurn) L.turnOpener = e.command ? undefined : person ? 'person' : machineKind ?? originKindWord(e.origin)
  const answers = person ? await readAnswers($, s).catch(() => 'unreadable' as const) : undefined  // a read that throws: count unknown, never "no count"
  if (person) await resetAnswers($, L, s)
  if (!midTurn && !e.command && !machineKind && (reason === null || reason === 'prompt_too_short' || reason === 'redacted_empty') && !(await disabled($, s)))
    // only the person's own words are read as a reaction (lib/text.ts voterOrigin); any other origin: one reaction_skipped row, no check, no judge, no vote
    try { if (voterOrigin(e.origin)) await onRejection($, s, text, L, answers); else await noteReactionSkipped($, s, 'typed', e.origin, L.interactive) } catch { /* never break the prompt */ }
  // 8.4.21 C515: every text typed or delivered into a RUNNING turn is counted here, BEFORE any skip (a short correction is below the 12-character minimum);
  // only a composer text with proof of delivery ever reaches the trace (io/usermsg.ts)
  // a person's text typed into a running turn this load saw start that is no running task's: queued below as the own text of the task it opens (or, below
  // the prompt minimum, with no task); an unknown turn (a reload) or a state of another task leave it as before
  const ownMid = midTurn && L.turnAnchor.has(e.turnId) && !e.command && !e.isMeta && e.origin?.kind === 'composer'
  if (midTurn) try { await noteUserMessage($, L, s, e, ownMid && !L.turnAnchor.get(e.turnId) && (reason === null || reason === 'prompt_too_short') && !(await disabled($, s))) } catch { /* never break the prompt */ }
  // 8.4.21: a paste tag in a shape this version does not know (the whole message then travels as a marker): counted, never the text
  if (unknownPasteShape(text) && !(await disabled($, s))) await relLog($, s, { timestamp: await nowIso($), event: 'paste_unknown_shape', session_id: s.sessionId, paste_unknown_shape: 1, mid_turn: midTurn, source: 'mod' }).catch(() => {})
  if (reason) {
    // §16 P2: the <task-notification> of a deferred task continues that task (its turn's tools join its learn)
    let stretch: StretchStart | undefined
    if (!midTurn) {
      let anchor = reason === 'machine_prompt' || reason === 'deferred_task_pending' ? await deferredAnchor($, L, s) : null
      // a machine stretch (io/continuation.ts): a turn OPENED by a task notification (M1) or a sub-agent's hand-back (P2) with no deferred task and no open
      // task state is its own machine task: fresh id, no search, the job / report as text, continuation_of when the launch record knows the launching task
      // a hand-back needs isMeta (the host sets it on every prompt the person did not type) and wins over the notification route (a hand-back delivered as a notification)
      const notif = e.origin?.kind === 'task-notification', handback = wrapperOf(text) === 'agent_message' && e.isMeta === true
      if (!anchor && reason === 'machine_prompt' && !e.command && (notif || handback) && !(await readState($, s, 'main')) && !(await disabled($, s))) {
        const from = handback ? agentFrom(text) : undefined
        stretch = handback ? await startStretch($, L, s, 'peer', reportText(text, from ? L.agentTypes.get(from) : undefined)  /* the known agent type only, never the raw from= */, { agentId: from })
          : await startStretch($, L, s, 'task-notification', jobText(text), notificationIds(text))
        anchor = stretch.tsid
      }
      L.pendingMain = anchor
      L.pendingWhy = anchor ? undefined : 'not_a_wake'  // a turn bound to nothing, for its turn_end row
    }
    // 8.4.21: a short typed decision ('nicht Opus') makes no task: it travels with the next learned trace
    // the same for one typed into a running turn bound to no task (ownMid; its user_message_check row says queued_as_own_text)
    if (reason === 'prompt_too_short' && (!midTurn || (ownMid && !L.turnAnchor.get(e.turnId))) && !e.command && !e.isMeta && e.origin?.kind === 'composer') await queueOwnText($, L, s, text, null).catch(() => {})
    // R1: what kind of prompt this skip was, text-free (booleans and closed words): body_reason = the skip rule on the stripped body
    await skipLog($, s, L.interactive, 'UserPromptSubmit', reason, { origin: e.origin?.kind ?? null, mid_turn: midTurn, is_meta: !!e.isMeta, has_command: !!e.command,
      machine_kind: machineKind ?? null, body_reason: skipReason(stripMachineWrapper(text), s.minChars, s.extraPrefixes), wrapper: wrapperOf(text),
      ...(e.origin?.kind === 'task-notification' ? { tool_use_id_present: !!notificationIds(text).toolUseId } : {}),
      ...(stretch ? { stretch_task_session_id: stretch.tsid, launch_resolved: stretch.resolved, shared: stretch.shared } : e.origin?.kind === 'task-notification' ? { launch_resolved: 'none' } : {}) })
    return e
  }
  if (await disabled($, s)) { if (!midTurn) { L.pendingMain = null; L.pendingWhy = undefined } return e }
  const authHeld = await authHeldNotice($, s, L)
  if (authHeld) $.ui.log(authHeld)
  const sink = await sinkNotice($, s)
  if (sink) $.ui.log(sink)
  const fuLine = await followupNotice($, s, L)
  if (fuLine) $.ui.log(fuLine)
  const tsid = uuid()
  // 8.4.22: the answer on screen when this task's own prompt was typed (gated, redacted); a machine prompt has none. In the state, so a queued, partial, parked or resumed trace keeps it
  const answerEnd = machineKind ? undefined : await taskAnswerEnd($, L, s).catch(() => undefined)
  // 8.4.6: Claude Code's prompt_id, the Python Stop's rebind anchor. Whether session.info() already names THIS prompt at
  // prompt.submit is unverified, so an id equal to the last one seen (merely repeated, not yet updated) is never stored (R4);
  // an id that trails by one prompt every time still changes each prompt and IS stored (CHANGELOG 8.4.6 Known limits).
  // The last id seen lives in the session dir (the task state is reaped at each learn).
  // try/await, not .catch: on the manifest floor (Claude Code 2.1.311) $.session.info throws synchronously, which aborted the prompt (no search)
  let seenPid: string | undefined
  try { const i: any = await $.session.info(); seenPid = typeof i?.promptId === 'string' && i.promptId ? i.promptId : undefined } catch { /* no prompt id */ }
  const lastPid = await readText($, `${s.sdir}/prompt-id-last`)
  const promptId = seenPid && seenPid !== lastPid ? seenPid : undefined
  if (seenPid && seenPid !== lastPid) await $.fs.write(`${s.sdir}/prompt-id-last`, seenPid).catch(() => {})
  // A running task keeps its anchor, tools and state. The new prompt waits on disk: if a turn starts with its text it
  // is its own task (turn.start). If it was delivered into the running turn its work lands in that task's learn, its
  // search goes uncredited (no way to tell the two apart here, and a false credit is worse than none).
  const mainState = midTurn ? await readState($, s, 'main') : undefined
  const running = !midTurn ? undefined : L.turnAnchor.has(e.turnId) ? L.turnAnchor.get(e.turnId) : mainState?.task_session_id
  const defer = !!running && mainState?.task_session_id === running
  // 8.4.17: the visible end of a task that is replaced before its learn (rows only; one row per replaced task: the state / the pending slot it ends is overwritten right after)
  const replaced = (by: string, id: unknown, queued?: boolean) => endRow($, L, s, { event: 'task_replaced', by, task_session_id: id, ...(queued ? { queued: true } : {}) })
  const slotId = (pend: any) => { try { return pyLoads(pend?.state)?.task_session_id } catch { return null } }
  const save = async (u: StateUpdate) => {
    if (!defer) {
      const old = (await readState($, s, 'main'))?.task_session_id
      await updateState($, L, s, 'main', u, true)
      L.absorbSeen = undefined  // C744: a new main task: texts taken into an older task absorb nothing here
      await replaced('human_prompt', old)  // 8.4.18: written only once the state is really replaced (an error before it leaves the old task, whose end is its own)
      endPending($, L)  // a trigger-at-action answer still pending for the old task: one task_ended row when its search ends, never shown
      return
    }
    // round 6: a prefix hash, not the prompt (turn.start only compares); ponytail: one slot, of two queued prompts the first is not learned
    const prev = await readJson($, pendingFile(s))
    if (prev) await endRow($, L, s, { event: 'task_replaced', by: 'pending_slot', task_session_id: slotId(prev), queued: true, into: typeof prev.into === 'string' ? prev.into : running })
    // into: the running task this text was typed into (its end row names it when the text is absorbed, overwritten or still waiting at session end)
    await writePrivate($, pendingFile(s), JSON.stringify({ ...pendingHead(text, pyDumps(mergeState(undefined, u))), into: running }))
    // C744: the host took this text in before its search answered: absorbed now, with its lessons (not lost to a session-end row)
    const head = pendingHead(text, ''), seen = (L.absorbSeen ?? []).find(x => x.into === running && pendingMatches(head, x.t))
    if (seen !== undefined) { L.absorbSeen = (L.absorbSeen ?? []).filter(x => x !== seen); await absorbPending($, L, s, seen.t, 'engine') }
  }
  if (!defer) {
    // a message from another session closes a MACHINE task that is deferred or still open: learned as it stands first (handlers/turn.ts closeMachineTask)
    if (!midTurn && machineKind) await closeMachineTask($, L, s).catch(() => {})
    // 8.4.21: a typed human prompt that drops a deferred task takes it as a partial trace first (gated; otherwise nothing changes)
    if (!midTurn && !machineKind && !e.command && !e.isMeta && e.origin?.kind === 'composer') {
      const went = await partialDeferred($, L, s, text, tsid).catch(() => false)
      // the typed text of this task, kept until the task is learned (then it is its task text) or proven unlearned (then it travels on)
      if (!went) await queueOwnText($, L, s, text, tsid).catch(() => {})
    }
    // typed into a running turn bound to no task (a machine or peer turn this load saw start; a turn whose anchored task lost its state keeps the text in its
    // buffer under that anchor, noteUserMessage): it opens this task, whose
    // own text it is in the same way. Whether it ran on its own or reached that turn is unknown here: learned = its task text, else it travels on (queue)
    else if (ownMid && !L.turnAnchor.get(e.turnId)) await queueOwnText($, L, s, text, tsid).catch(() => {})
    L.pendingMain = tsid
    L.midTurnTask = midTurn ? tsid : undefined  // typed into a running turn bound to no task: its `before` is read again at its own turn start
    L.pendingWhy = undefined
    L.mainSeen = 0
    // a command the PERSON typed that opens a real task (it got this far: not skipped, a task state follows) is the person's prompt: the count starts
    // again and its answer counts as the person's. Decided by the origin and the task, never by command names (a vote / no-task command never gets here).
    if (e.command && !midTurn && e.isMeta !== true && voterOrigin(e.origin)) { L.turnOpener = 'person'; await resetAnswers($, L, s) }
    else if (e.command && !midTurn) L.turnOpener = originKindWord(e.origin)  // another origin's command that opens a task: its own word
    await clearDeferred($, L, s)  // accepted edge (CHANGELOG): a new human prompt before the notification drops the deferred learn
    await clearTools($, L, s, 'main')
    for (const f of [pendingFile(s), pendingFile830(s)]) if (await $.fs.exists(f)) {
      await replaced('pending_removed', slotId(await readJson($, f)), true)  // 8.4.18: a waiting queued prompt is removed by a new human prompt: its end is visible
      await rm($, f)
    }
  }

  // item D: no HTML-comment self-eval request in the conversation while the mod runs (its Haiku self-eval replaces it);
  // a request a Python Stop left (guarded seat, earlier run) is removed, never injected
  const evalFile = `${s.logs}/ace-eval-request.json`
  if (await $.fs.exists(evalFile)) await rm($, evalFile)
  const withEval = (entries: string[]) => {
    const all = [...(e.context ?? []), ...entries]
    return all.length ? { ...e, context: all } : e
  }

  const utext = machineKind ? body : e.text  // the task's own text: the inner text of a machine message
  const query = expandAbbreviations(redactSafe(body))  // a secret or a personal datum in the prompt never leaves in the search query
  const before = await readSeen($, L, s).catch(() => undefined)  // the helper ids already running at this task's start (they never defer it)
  const head = headSha($, s.cwd).catch(() => null)  // 8.4.6: HEAD at task start, read while the search runs ('' = none)
  const origin = await searchOrigin($, L, s)
  const startMs = await $.clock.now()  // the search row's start_ms: this hook's clock (epoch ms) as the search starts
  const sr = await search($, s, query, tsid, SEARCH_MS, tsid, origin, L)  // notePrompt ran first: the count includes this prompt
  if (!sr.resp) {
    await save({ tsid, userPrompt: utext, hook: 'UserPromptSubmit', startHead: (await head) ?? '', before, promptId, taskOrigin: machineKind, nonVoter: nonVoter || undefined, taskAnswerEnd: answerEnd, rendered: '' })  // nothing rendered: no label (§31 omit); '' = no re-inject copy
    await relLog($, s, { timestamp: await nowIso($), event: 'error', hook: 'UserPromptSubmit', location: 'mod.search', budget_ms: SEARCH_MS, size_class: sizeClass(L), ...closedError(sr.error), ...(sr.stderrClosed ?? closedText(sr.stderr)), pin_failed: sr.pinFailed || undefined, pin_ms: sr.pinMs, session_id: s.sessionId, project_id: s.project, task_session_id: tsid, hook_ms: await $.clock.now() - t0, source: 'mod' })
    $.ui.log(searchErrorLine(sr.error, sr.stderr))
    return withEval([])
  }
  await contextDropReset($, L, s)  // 8.4.5: a context drop (a compaction session.compact did not report) starts a new segment
  const r = await renderArm($, L, sr.resp, 'ace-patterns', 'agent-type="main"', s, await visibleIds($, s, 'main'))
  await noteVisible($, L, s, 'main', r.ids)
  await save({ ids: r.ids, retrievalId: sr.resp.retrieval_id || null, rlog: r.rlog, shown: shownUpdate(sr.resp.retrieval_id, r, sr.engine === 'cache'), scores: [...shownScoresOf(r), ...(r.renderedScores ?? [])], renderedShown: r.renderedShown, renderedCredit: r.renderedCredit, renderedContents: r.renderedContents, renderedCached: sr.engine === 'cache', tsid, userPrompt: utext, rendered: r.rendered, hook: 'UserPromptSubmit', startHead: (await head) ?? '', before, promptId, taskOrigin: machineKind, nonVoter: nonVoter || undefined, taskAnswerEnd: answerEnd,
    ...armState(r), contents: injectedContents(r.patterns, r.ids), evalStats: evalStats(r.patterns, sr.resp.similar_patterns || []) })
  const receipt = await prepareForCall($, call, s, { rid: sr.resp.retrieval_id, origin: 'prompt', ids: (r as any).ids ?? [], rlog: (r as any).rlog ?? {}, tsid })  // memory only; promptSubmit settles it
  const returned = sr.resp.similar_patterns || []
  await relLog($, s, searchRow({ hook: 'UserPromptSubmit', sessionId: s.sessionId, userPrompt: utext, query, returned, injected: r.patterns,
    projectId: s.project, orgId: s.org, agentType: 'main', cohort: cohortLabel(r), hookMs: await $.clock.now() - t0, nowIso: await nowIso($),
    extra: { search_ms: sr.ms, start_ms: startMs, budget_ms: SEARCH_MS, pin_ms: sr.pinMs, pin_failed: sr.pinFailed || undefined, pin_skipped: sr.pinSkipped,
      query_len: cpLen(query), searched_origin: e.origin?.kind ?? 'composer', origin: e.origin?.kind ?? null, context_chars: r.context?.length ?? 0, ...renderStats(r.context, r.gate, r.patterns.length, r.profile), ...(r.arm ? { arm: r.arm } : {}), ...serverFields(sr.resp), ...r.fate, task_session_id: tsid, mid_turn: defer || undefined, engine: sr.engine, engine_reason: sr.engineWhy, source: 'mod',
      ...(receipt ? { receipt, retrieval_id: sr.resp.retrieval_id, receipt_call: call!.id } : {}) } }))  // receipt queued + no show_receipt row for the id later = a visible gap (doctor)
  const processed = summaryRows(sr.resp)  // what the summary and the title read of every row; no strip, no second sort
  $.ui.log(statusLine({ injected: r.patterns.length, returned: returned.length, cohort: r.cohort, domains: topDomains(r.patterns) }))
  $.ui.log(searchSummary(processed), { to: 'debug' })
  L.pendingTitle = sessionTitle(processed, await readJson($, `${s.logs}/ace-review-result.json`))
  if (call) call.ctx = r.context ?? ''  // the last step: from here this context is the hook's return
  return withEval(r.context ? [r.context] : [])
}

export async function promptSubmit($: HookArgs<'prompt.submit'>[0], L: Load, e: HookArgs<'prompt.submit'>[1], next: HookArgs<'prompt.submit'>[2]) {
  // 8.2.2 trace origin fields: every prompt counts (machine ones too), before any skip or error
  const s0 = await ensure($, L).catch(() => null)
  if (s0) await notePrompt($, s0, e.origin?.kind)
  if (L.compacted) L.compacted = false
  L.learnedTurns.clear()  // a new prompt begins a new turn: its turn.complete learns once (handlers/turn.ts)
  let out: any = e
  const call: ReceiptCall = newReceiptCall('prompt')
  try { out = await onPrompt($, L, e, call) } catch (err) {
    out = e; call.ctx = undefined  // the original prompt goes on, without the context: nothing was shown
    if (L.sess) await relLog($, L.sess, { timestamp: await nowIso($), event: 'error', hook: 'UserPromptSubmit', location: 'mod.prompt.submit', error: String(err).slice(0, 300), source: 'mod' })
  }
  // this call's receipt is settled with the HOST'S answer (handlers/show_receipt.ts shownBy: no drop, our context still in it), after the hook's last
  // awaited step; never on its awaited path, never another call's note
  let res: any = THROW
  try { res = await next(out); return res } finally { void settleCall($, L, call, res) }
}

// prompt.attachment queued_command (main, the engine's): the host took a queued text INTO the running turn (probe 2026-12-31: the event follows the end of the
// running tool call, no turn.start follows). A waiting pending slot whose text it holds (its head hash, pendingMatches) is ABSORBED by the running task:
// its search joins that task's state as one more search (shown_searches: its own retrieval_id and log ids -> trace shown_by_retrieval, settled by the server;
// its new lessons with delivered_after = the steps done now, so only LATER steps credit them; the running task's own retrieval_id and log ids are kept), the
// slot goes, and the pending id ends in ONE row task_absorbed {into}. Ids only, no consent gate (no text travels). A slot whose search had not finished when
// the text was taken is not there yet: it ends at session end (handlers/session.ts).
export async function absorbPending($: any, L: Load, s: Sess, text: string, origin?: string): Promise<void> {
  if ((origin !== undefined && origin !== 'engine') || L.mainTurn === undefined) return
  if (text.split('\n').some(l => isMachinePrompt(l, s.extraPrefixes))) return  // the same proof rule as a typed text's delivery (io/usermsg.ts noteQueuedCommand): a machine-looking line proves nothing
  const pend = await readJson($, pendingFile(s))
  // C744: the slot is not written yet (its search still runs): remember that the host took this text in; the slot absorbs when it is written
  if (!pend || !pendingMatches(pend, text)) {
    const into = pend ? undefined : (await readState($, s, 'main'))?.task_session_id  // remembered for the running task only
    if (typeof into === 'string' && into) L.absorbSeen = [...(L.absorbSeen ?? []), { t: text, into }].slice(-5)
    return
  }
  let st: any
  try { st = pyLoads(pend.state) } catch { return }
  const host = await readState($, s, 'main'), into = host?.task_session_id, pid = st?.task_session_id
  if (typeof into !== 'string' || !into || typeof pid !== 'string' || !pid || pid === into) return
  const after = (await loadTools($, L, s, 'main').catch(() => [])).length
  const rid = typeof st.retrieval_id === 'string' && st.retrieval_id ? st.retrieval_id : undefined
  const ids: string[] = Array.isArray(st.pattern_ids) ? st.pattern_ids : []
  const had = new Set<string>(Array.isArray(host.pattern_ids) ? host.pattern_ids : [])
  const rl = st.retrieval_log_ids && typeof st.retrieval_log_ids === 'object' ? st.retrieval_log_ids : {}
  const rlog = Object.fromEntries(ids.filter(id => !had.has(id) && Number.isInteger(num(rl[id]))).map(id => [id, num(rl[id])!]))  // the running task's own credit ids stay
  const shown = Array.isArray(st.shown_searches) ? st.shown_searches.find((x: any) => x?.retrieval_id === rid) : undefined
  const scores = rid && Array.isArray(st.shown_scores?.[rid]) ? st.shown_scores[rid] : undefined
  await updateState($, L, s, 'main', { ids, rlog, after, expectTask: into, contents: st.pattern_contents ?? {},
    ...(shown ? { shown: { retrieval_id: shown.retrieval_id, log_ids: (shown.log_ids ?? []).map((x: unknown) => num(x)).filter((x: unknown) => Number.isInteger(x)), ...(shown.cached === true ? { cached: true as const } : {}) } } : {}),
    ...(scores ? { scores } : {}) })
  await rm($, pendingFile(s))
  await endRow($, L, s, { event: 'task_absorbed', task_session_id: pid, into, retrieval_id: rid ?? null, after_step: after })
}
