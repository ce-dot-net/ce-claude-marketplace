// prompt.submit: the main search -> cohort render -> inject, the patterns-used state, the rejection downvote,
// the status line and session title.
import { python } from '../commands/py'
import { readJson, readText, rm, writePrivate } from '../io/fs'
import { endRow, nowIso, relLog, renderStats, searchRow, serverFields, skipLog } from '../io/log'
import { SEARCH_MS, headSha, search, sizeClass } from '../io/spawn'
import { heldSince, noteDeadAuth } from '../io/auth'
import { type Answer, type Refusal, answerGate, castReaction, noteAnswerGate, noteReactionSeen, noteReactionSkipped, readAnswers, readTarget, refuseReaction, resetAnswers, resolveTarget } from '../io/reaction'
import { type Load, type Sess, weakRejectionAnnounced, contextDropReset, conversationArm, injects, noteVisible, visibleIds, clearDeferred, dataRoot, clearTools, cohortEnv, deferredAnchor, disabled, downvoteEnabled, ensure, followupMode, followupTargetFile, pendingFollowupFile, notePrompt, pendingFile, pendingFile830, pendingHead, readState, searchOrigin, unresolvedEnabled, updateState, upvoteEnabled, voteScopeEnabled, uuid, type HookArgs } from '../io/state'
import { type Cohort } from '../lib/cohort'
import { FRAMING_LINE, REJECTION_PREV_MAX_AGE_S, evalStats, injectedContents, messageHead, rejectionProbe, upvoteProbe } from '../lib/evidence'
import { HINT_LINE } from '../lib/declare'
import { num, pyDumps, pyLoads } from '../lib/pyjson'
import { WEAK_REJECTION_MIN_CONF, type ModelVerdict, classifyApproval, classifyRejection, REJECTION_PROMPT_MAX, rejectionCacheKey, rejectionMinConf } from '../lib/rejection'
import { type Gate, type Profile, domainsSummary, renderBudget, rowCount, summaryRows, withoutIds } from '../lib/render'
import { noteReceipt } from './show_receipt'
import { endPending } from './action_trigger'
import { type ShownScore, type StateUpdate, logIdsOf, mergeState, shownScoresOf, shownUpdate } from '../lib/state'
import { redact, redactedEmpty } from '../lib/redact'
import { LEARNED_MACHINE_ORIGINS, MACHINE_ORIGINS, wrapperOf, cps, domainNames, expandAbbreviations, isDeclaredRelay, isNoTaskCommand, originKindWord, relayEligible, skipReason, stripMachineWrapper, voterOrigin } from '../lib/text'
import { searchErrorLine, searchSummary, sessionTitle, statusLine, topDomains } from '../ui/status'
import { humanPart } from '../lib/humanpart'
import { unknownPasteShape } from '../lib/paste'
import { noteUserMessage, queueOwnText, taskAnswerEnd } from '../io/usermsg'
import { closeMachineTask, partialDeferred } from './turn'
import { type StretchStart, agentFrom, jobText, notificationIds, reportText, startStretch } from '../io/continuation'
import { isUuid } from '../lib/trace'
import type { FollowupMode } from '../lib/cohort'

// ace_feedback.on_human_prompt: a rejection of the previous main task -> a downvote of its evidenced ids (straight into the trace queue).
// 8.2.9: every human main prompt also logs one text-free row `rejection_check` for the server team's detection measurement:
// {matched phrase | null, blocked phrase (a guard dropped it) | null, chars, failed: the first failing condition in the cheap-first
// order too_long, prev_stale (no record or >= 6 h), empty_ids, switch_off, no_phrase; null = the downvote was queued}.
// 8.3.0: language-independent. All gates run first (so no model call when the result could never be queued); then a phrase hit
// is the free fast-path (detect_source 'phrase'), else one haiku classification (detect_source 'model', failed model_no /
// model_error / model_timeout, never a downvote on doubt). The model call runs from a $.clock.after timer (the prompt is never delayed; the
// downvote is cast when it answers, from that detached work). ACE_REJECTION_MODEL=0 = phrases only.
// `source` stays 'mod' (the log origin on every row); the detector is `detect_source`.
const inflight = new Set<Promise<void>>()  // ponytail: module-level (a reload drops them); the tests wait on it
export const flushRejections = () => Promise.all([...inflight]).then(() => undefined)
const approved = new Map<string, Awaited<ReturnType<typeof classifyApproval>>>()  // 8.4.5: the same prompt twice in a session: one upvote judgment
const classified = new Map<string, { reject: boolean; confidence: number; label: string | null }>()  // same prompt twice in a session: one call
// Upvote (mod-only), PHRASE ONLY: the same gates (<= 300 chars, previous task < 6 h with ids), its own switch (upvoteEnabled) and
// evidence.upvoteProbe (the message is nothing but an approval). No model upvote: real haiku found no real approval the phrase missed,
// and a shared prompt cost downvote precision, so the classifier stays the 8.3.0 one. A rejection phrase, a bare acknowledgement
// (also emoji-only) or a phrase hit blocked by other words never upvotes; an upvote phrase hit skips the downvote model
// (rejection_check failed 'upvote_phrase'). The per-task claim (io/reaction.ts claimDir) covers BOTH directions: one feedback per task. One text-free
// `upvote_check` row whenever an upvote phrase was seen.
// origin: the prompt's e.origin; the caller reads a reaction only from a voter origin (lib/text.ts voterOrigin)
// answers: the answers that ended since the person's previous prompt (io/reaction.ts answerGate): two or more, or one without its own lessons / record,
// and the words vote on nothing (no follow-up, no phrase, no judge call, no weak / unresolved vote): one reaction_skipped row. undefined = no count (as before).
export async function onRejection($: any, s: Sess, text: string, L?: Load, origin?: unknown, answers?: Answer[]) {
  // 8.4.3 server-side follow-up judging: 'shadow' queues the follow-up and keeps the client vote below unchanged; 'live' queues it and,
  // when its gates held, skips the client vote (no phrase probe, no Haiku); 'off' (the default) changes nothing (golden test).
  // live always returns here (no client vote, also when a follow-up gate failed: headless / ACE_REJECTION_MODEL=0 get no signal).
  const rec = await readTarget($, s)
  const reactionId = uuid()  // one reaction chance: a LOCAL join key of its rows and its pending vote (never sent)
  const mode = await followupMode($, s)
  const ag = answerGate(answers, rec)
  // a refused reaction is still a reaction chance: its reaction_seen row first, with target none (words have no target now), then the gate's row
  if (ag) { await noteReactionSeen($, s, reactionId, 'typed', await resolveTarget($, s, undefined, { unresolved: false, taskId: 'optional' }), mode, L?.interactive); await noteAnswerGate($, s, ag, L?.interactive, reactionId); return }
  const { matched, blocked, tooLong } = rejectionProbe(text)
  // the target: io/reaction.ts resolveTarget with this path's rule (unresolved votes allowed unless the message is too long; a null task id allowed)
  const tgt = await resolveTarget($, s, rec, { unresolved: !tooLong, taskId: 'optional' })
  await noteReactionSeen($, s, reactionId, 'typed', tgt, mode, L?.interactive)  // before any judge and before any early return (follow-up mode live)
  if (mode !== 'off') { await queueFollowup($, s, text, L, mode).catch(() => false); if (mode === 'live') return }  // never throws into the vote path
  const up = upvoteProbe(text)
  // 8.2.9 rows: a too-long message is never matched against the record (its row fields stay empty, no capability is read for it)
  const t = tooLong ? await resolveTarget($, s, undefined, { unresolved: false, taskId: 'optional' }) : tgt
  const prev = tooLong ? undefined : rec
  const ageS = t.age_s ?? undefined, fresh = t.fresh, evidenced = t.evidenced, scopeOn = t.scopeOn, ids = t.ids
  const on = tooLong ? undefined : await downvoteEnabled($, s)
  // 8.4.3 unresolved (server capability feedback_unresolved, read only when 8.4.2 would stop at prev_stale / empty_ids): the vote is
  // still detected and goes out without ids, aimed at the record's retrieval_id when it is a UUID (also a stale record's), else no target.
  // too_long and switch_off stay off. Capability off: the 8.4.2 gate order exactly (golden test).
  const unresolved = t.kind === 'unresolved', target = t.target
  const gate = tooLong ? 'too_long' : !fresh && !unresolved ? 'prev_stale' : !ids.length && !unresolved ? 'empty_ids' : !on ? 'switch_off' : null
  const upOn = gate === null || gate === 'switch_off' ? await upvoteEnabled($, s) : false
  const upGate = tooLong ? 'too_long' : !fresh && !unresolved ? 'prev_stale' : !ids.length && !unresolved ? 'empty_ids' : !upOn ? 'switch_off' : matched ? 'reject_phrase' : up.bareAck ? 'bare_ack' : null
  const upPhrase = upGate === null && up.matched !== null
  const modelOk = async () => String(text ?? '').trim() !== '' && L?.interactive !== false && (await $.env.get('ACE_REJECTION_MODEL')) !== '0'
    && !(await $.env.get('ACE_TRACE_SINK'))?.trim()  // 8.4.5: a sink session sends nothing learn-related: the phrase path judges locally
  // S4: headless (-p / SDK, interactive === false) skips the model like the self-eval does; the phrase path is unchanged. Empty text: nothing to classify.
  // 8.4.3 (save Haiku): with the capability the model runs only on a record with a valid retrieval_id (so a model vote always
  // has a target); no record / a record without one: the phrase path only (its unresolved vote then has no target)
  const noTarget = unresolved && !target
  // 8.4.3 (prod finding: an untargeted vote books nothing): unresolved rows say whether the vote carries a target and why not. The target
  // is fixed here (castReaction queues it as it is). 'other' is not reachable from here.
  const targetLog: Record<string, unknown> = !unresolved ? {} : target ? { target: true } : { target: false, no_target_reason: prev === undefined ? 'no_prev_record' : 'no_prev_retrieval' }
  // 8.4.23: a record kept past a task-less answer (kept_past_taskless) is judged by PHRASE only: no model call, no model downvote / upvote
  const kept = t.kept  // the record's kept_past_taskless flag (a deferred / aborted record never gets it: its model judge keeps running)
  // stretch: the record is a stretch's (its launching task's shown ids, scope shown): without vote_scope announced it has no target (vote_scope false in the row)
  const seenTags = { reaction_id: reactionId, target_kind: tgt.kind, target_state: tgt.state, ...(tgt.stretch ? { stretch: true } : {}) }
  const modelOpen = gate === null && !matched && !upPhrase && await modelOk()
  const keptSkip = modelOpen && kept
  const modelWanted = modelOpen && !kept
  // the judges (down and up) read at most REJECTION_PROMPT_MAX code points of the head: a longer first line would be judged as if the cut were the whole message, so it is not judged
  const headTooLong = cps(messageHead(text)).length > REJECTION_PROMPT_MAX
  const modelCandidate = modelWanted && !headTooLong
  const useModel = modelCandidate && !noTarget
  const row = (failed: string | null, extra: Record<string, unknown>, nowIsoStr: string) => ({ timestamp: nowIsoStr, event: 'rejection_check', matched, blocked,
    chars: [...String(text ?? '')].length, failed, prev_age_s: ageS === undefined ? null : Math.round(ageS), prev_ids: ids.length, session_id: s.sessionId, shown_count: t.shownCount, evidenced_count: evidenced.length, vote_scope: scopeOn,
    detect_source: matched ? 'phrase' : useModel ? 'model' : null, model_reject: null, model_conf: null, model_ms: null, model_label: null, ...(unresolved ? { unresolved: true, ...targetLog } : {}), ...seenTags, interactive: L?.interactive ?? null, ...extra, source: 'mod' })
  const upRow = async (failed: string | null, extra: Record<string, unknown> = {}) => relLog($, s, { timestamp: await nowIso($), event: 'upvote_check',
    matched: up.matched, blocked: up.blocked, chars: [...String(text ?? '')].length, failed, prev_age_s: ageS === undefined ? null : Math.round(ageS),
    prev_ids: ids.length, session_id: s.sessionId, kept_past_taskless: kept, detect_source: upPhrase ? 'phrase' : null, ...(unresolved ? { unresolved: true, ...targetLog } : {}), ...seenTags, interactive: L?.interactive ?? null, ...extra, source: 'mod' })
  // the shared steps (session dir, no target, claim, gates, the queue): io/reaction.ts castReaction. The true outcome, in the words of the
  // rejection_check / upvote_check rows: null = queued; vote_dropped = dropped by a gate or a failure (its own vote_dropped row says why);
  // vote_pending = a phrase hand-over still running past its bound (its vote_queued or vote_dropped row comes when it ends); else why it was refused.
  // only: the weak rejection's own ids (scope shown, never unresolved)
  const write = async (kind: 'downvote' | 'upvote', path: 'phrase' | 'model' | 'model_weak', model_conf?: number, only?: number[]): Promise<'session_gone' | 'task_downvoted' | 'task_voted' | 'no_target' | 'claim_error' | 'vote_dropped' | 'vote_pending' | null> => {
    const r = await castReaction($, { kind, path, reactionId, model_conf, only }, { s, t, L })
    return r === 'ok' ? null : r === 'pending' ? 'vote_pending' : r.startsWith('dropped:') ? 'vote_dropped'
      : r === 'session_gone' || r === 'no_target' || r === 'claim_error' ? r : kind === 'downvote' ? 'task_downvoted' : 'task_voted'
  }
  // a sign (a phrase hit, a model reject / approve) refused by a gate before castReaction: exactly one vote_refused, with the gate's reason
  const refuse = (kind: 'downvote' | 'upvote', path: 'phrase' | 'model', reason: Refusal) => refuseReaction($, s, { kind, path, reactionId }, t, reason)
  const gateReason = (g: string): Refusal | null => g === 'too_long' || g === 'switch_off' ? g : g === 'prev_stale' || g === 'empty_ids' ? t.why ?? null : null
  if (!useModel) {
    const failed = gate ?? (matched ? null : upPhrase ? 'upvote_phrase' : keptSkip ? 'kept_phrase_only' : noTarget && modelCandidate ? (prev === undefined ? 'no_prev_record' : 'no_target_record') : modelWanted && headTooLong ? 'too_long_for_judge' : 'no_phrase')  // only when the model would have run
    const skipped = failed === null ? await write('downvote', 'phrase') : failed
    if (matched && gate && gateReason(gate)) await refuse('downvote', 'phrase', gateReason(gate)!)
    await relLog($, s, row(skipped, {}, await nowIso($)))
    if (matched) await relLog($, s, { timestamp: await nowIso($), event: 'rejection_detected', matched, downvote_sent: skipped === null,
      prev_task: String(prev?.task_session_id ?? '').slice(0, 8) || null, session_id: s.sessionId, ...targetLog, source: 'mod' })
  }
  if (upPhrase) await upRow(await write('upvote', 'phrase'))
  else if (up.matched || up.blocked) {
    await upRow(upGate ?? 'no_phrase')
    if (up.matched && upGate && gateReason(upGate)) await refuse('upvote', 'phrase', gateReason(upGate)!)  // reject_phrase / bare_ack: no upvote sign (the message is a rejection / an acknowledgement)
  }
  if (!useModel) return
  // $.clock.after: the native way to run work after the hook returned (the call is no part of this dispatch, so an
  // abandoned dispatch cannot abort it); bounded by REJECTION_MODEL_MS, fails safe. Its vote is sent at once, like every vote (io/reaction.ts castReaction).
  const work = async () => {
    const key = rejectionCacheKey(s.sessionId, prev?.task_session_id, text)
    const t0 = await $.clock.now()
    const hit = classified.get(key)
    const minConf = rejectionMinConf(await $.env.get('ACE_REJECTION_MIN_CONF'))
    const v: ModelVerdict = hit ? { failed: hit.reject && hit.confidence >= minConf ? null : 'model_no', reject: hit.reject, conf: hit.confidence, label: hit.label }
      : await classifyRejection($, text, String(prev?.answer_tail ?? ''), minConf)
    if (!hit && v.reject !== null && v.conf !== null) { classified.set(key, { reject: v.reject, confidence: v.conf, label: v.label ?? null }); if (classified.size > 50) classified.delete(classified.keys().next().value!) }
    const ms = hit ? 0 : Math.round(await $.clock.now() - t0)
    let failed: string | null = v.failed
    if (failed === null) failed = await write('downvote', 'model', Math.round(v.conf! * 100) / 100)
    // weak rejection: a reject verdict with 0.5 <= conf < the strong gate downvotes only the lessons the previous answer DECLARED (the record's local
    // declared_ids), and only while the server announces "weak_rejection". Nothing else changes: the row keeps failed 'model_no'.
    let weak: string | undefined
    if (v.reject === true && v.conf !== null && v.conf >= WEAK_REJECTION_MIN_CONF && v.conf < minConf && v.failed === 'model_no') {
      if (!(await weakRejectionAnnounced($, s))) weak = 'off'
      else {
        const dIds = Array.isArray(prev?.declared_ids) ? prev.declared_ids : [], declared = evidenced.filter(i => dIds.includes(i))
        if (!declared.length) weak = 'no_declared'
        else {
          const w = await write('downvote', 'model_weak', Math.min(Math.floor(v.conf * 100 + 1e-9) / 100, Math.round((Math.round(minConf * 100) / 100 - 0.01) * 100) / 100), declared)  // floored and kept at least 0.01 under the gate: never the strong gate's own value
          weak = w === null ? 'sent' : w === 'vote_dropped' ? 'dropped' : w === 'task_downvoted' || w === 'task_voted' ? 'voted' : w
        }
      }
    }
    // 8.4.5 model upvote: only after a NEUTRAL verdict, on open upvote gates (switch, fresh task with ids, no reject phrase, not a bare acknowledgement). A separate
    // call that sees the user's message HEAD alone (never the answer tail or tool output: lib/rejection.ts APPROVAL_SYSTEM) and needs conf >= threshold + margin.
    // One text-free upvote_check row when the judge gave a parsed verdict (a vote or model_no).
    let approval: Awaited<ReturnType<typeof classifyApproval>> | null = null, approvalMs = 0
    if (v.label === 'neutral' && upGate === null && origin !== undefined && voterOrigin(origin)) {  // the voter rule (composer, bridge); an origin-less prompt keeps 8.4.5's rule: no model upvote
      const t1 = await $.clock.now()
      approval = approved.get(key) ?? await classifyApproval($, messageHead(text), minConf)
      if (approval.approve !== null) { approved.set(key, approval); if (approved.size > 50) approved.delete(approved.keys().next().value!) }
      approvalMs = Math.round(await $.clock.now() - t1)
    }
    await relLog($, s, row(failed, { model_reject: v.reject, model_conf: v.conf, model_ms: ms, model_label: v.label ?? null, ...(weak ? { weak } : {}) }, await nowIso($)))
    if (v.reject === true && v.conf !== null && v.conf >= minConf)
      await relLog($, s, { timestamp: await nowIso($), event: 'rejection_detected', matched: null, downvote_sent: failed === null, detect_source: 'model',
        prev_task: String(prev?.task_session_id ?? '').slice(0, 8) || null, session_id: s.sessionId, ...targetLog, source: 'mod' })
    // a reject verdict under the floor that cast nothing (no weak vote; a weak attempt refused by castReaction wrote its own row)
    if (v.reject === true && v.failed === 'model_no' && !['sent', 'dropped', 'voted', 'session_gone', 'no_target', 'claim_error'].includes(weak ?? '')) await refuse('downvote', 'model', 'below_floor')
    if (approval && approval.approve !== null) {  // a parsed verdict (model_error / timeout leave no row)
      const upFailed = approval.failed === null ? await write('upvote', 'model', Math.round(approval.conf! * 100) / 100) : approval.failed
      await upRow(upFailed, { detect_source: 'model', model_conf: approval.conf, model_ms: approvalMs, model_label: approval.approve ? 'approve' : 'not_approval' })
      if (approval.approve === true && approval.failed === 'model_no') await refuse('upvote', 'model', 'below_floor')
    }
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
export const FOLLOWUP_LINE_LIVE = 'ACE: Follow-up-Text (geschwärzt, rund 600 Zeichen) geht zur Bewertung an den Server; aus mit ACE_REJECTION_MODEL=0.'
export const FOLLOWUP_LINE_SINK = 'ACE: Follow-up-Text bleibt in der lokalen Senke (ACE_TRACE_SINK); es geht nichts an den ACE-Server.'
export const FOLLOWUP_LINE_SHADOW = 'ACE: Follow-up-Text (geschwärzt, rund 600 Zeichen) geht zur Bewertung an den Server (Vergleichsphase, eigene Bewertung läuft weiter); aus mit ACE_REJECTION_MODEL=0.'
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
  const nothing = (rendered: string, renderedShown: number[] = [], renderedScores: ShownScore[] = [], renderedCredit: Record<string, number> = {}, renderedContents: Record<string, string> = {}) => ({ cohort, renderedScores, renderedCredit, renderedContents, controlPct, context: null as string | null, gate: { ratio: null, admitted: 0, fallback: false, missing: 0, mode: null } as NoGate, arm: armName, ids: [] as string[], rlog: {} as Record<string, number>, patterns: [] as any[], rendered, renderedShown, profile: undefined as Profile | undefined, shownScores: undefined as Record<string, [number | null, number | null]> | undefined })  // a control / empty render logs no profile
  if (!injects(a)) return nothing('')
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
  resp = withoutIds(resp, seen ?? new Set())  // the deduped response shares the pool's one sort (lib/render.ts sortedRows)
  const renderedCredit: Record<string, number> = {}
  if (rendered && copy) for (const x of copy.ids as string[]) if (x in copy.rlog) renderedCredit[x] = copy.rlog[x]!  // the replay's own ids + log ids (applied credit once it is shown again)
  const renderedContents = rendered && copy ? injectedContents(copy.patterns, copy.ids) : {}
  const renderedScores = copy ? shownScoresOf(copy) : []  // the replayed rows (a re-inject after a compaction) keep their score entry too
  if (!rowCount(resp)) return nothing(rendered, renderedShown, renderedScores, renderedCredit, renderedContents)
  // 8.4.12: the same relevance gate for the first block and a later block of a compaction segment, judged over the pool before dedupe
  // (the seen ids only leave the list of rows to show), no SEGMENT_BUDGET.
  const r = budgetRender(resp)
  return { cohort, controlPct, arm: armName, context: textOf(r), gate: r.gate, ids: r.ids, rlog: r.rlog, patterns: r.patterns, rendered, renderedShown, renderedScores, renderedCredit, renderedContents, profile: r.profile, shownScores: r.shownScores }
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
export const AUTH_HELD_PREFIX = 'ACE: nicht angemeldet, Traces werden NICHT gesendet'
export const AUTH_HELD_MARKER_LINE = `${AUTH_HELD_PREFIX}. Bitte \`ace-cli login\` ausführen.`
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
export const SINK_LINE = "ACE: Traces gehen in die lokale Senke (ACE_TRACE_SINK), es wird NICHTS gesendet."
export async function sinkNotice($: any, s: Sess): Promise<string | null> {
  try {
    if (!(await $.env.get('ACE_TRACE_SINK'))?.trim()) return null
    const marker = `${s.sdir}/sink_notified`
    if (await $.fs.exists(marker)) return null
    await writePrivate($, marker, '1')
    return SINK_LINE
  } catch { return null }
}
export async function onPrompt($: any, L: Load, e: any): Promise<any> {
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
  // a relay message (a declared opener, lib/text.ts isDeclaredRelay): automation typed it into a prompt the host treats as typed (isMeta false: injected keystrokes; an isMeta
  // prompt keeps its earlier handling whatever it starts with). At turn start it is a learned
  // machine task of kind 'relay' (the peer path); its remaining skip rules (too short, a built-in machine prefix, an ace command) read the text with the
  // opener in place but without the declared list (its own opener must not skip it). Mid-turn it stays a machine text (io/usermsg.ts), never judged.
  // only a prompt the host treats as typed (no origin, composer, bridge: lib/text.ts relayEligible); every other origin keeps its own handling
  const relay = !e.command && e.isMeta !== true && relayEligible(e.origin) && isDeclaredRelay(text, s.extraPrefixes)
  if (!midTurn) L.declaredMachine = relay  // every turn start, a command too (relay false): no stale flag from a relay turn whose end never ran
  const machineKind: string | undefined = midTurn || e.command ? undefined : relay ? 'relay'
    : e.origin && LEARNED_MACHINE_ORIGINS.has(e.origin.kind) && !(e.isMeta === true && wrapperOf(text) === 'agent_message') ? e.origin.kind : undefined
  const body = machineKind ? stripMachineWrapper(text) : text
  const reason0 = machineKind ? (skipReason(body, s.minChars, relay ? [] : s.extraPrefixes) ? 'machine_prompt' : null)
    : e.origin && MACHINE_ORIGINS.has(e.origin.kind) ? 'machine_prompt'
    : e.isMeta ? 'machine_prompt' : e.command && isNoTaskCommand(e.command.name) ? (/^ace([:-]|$)/i.test(e.command.name) ? 'ace_command' : 'no_task_command')
    : relay ? 'machine_prompt'  // a real relay message that is no machine task (reached only mid-turn): skipped as before
    : skipReason(text, s.minChars, relayEligible(e.origin) && !e.command ? [] : s.extraPrefixes)  // eligible: the declared openers are decided by relay above (word boundary); a near miss ("relayout") is typed
  // the skip rules read the raw text; a text that redacts to markers only is not searched (it would send only markers)
  const reason1 = reason0 ?? (redactedEmpty(body, redact(body)) ? 'redacted_empty' : null)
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
  const person = !midTurn && !e.command && e.isMeta !== true && !relay && voterOrigin(e.origin)
  // a command gets its opener only once it opens a task (below): a command that starts no turn (a vote command) leaves none behind for a later turn
  if (!midTurn) L.turnOpener = e.command ? undefined : person ? 'person' : machineKind ?? originKindWord(e.origin)
  const answers = person ? await readAnswers($, s).catch(() => undefined) : undefined
  if (person) { await resetAnswers($, L, s); L.waitingTyped = [] }
  // the person's text typed while a turn runs: its text-free head (a hash, as the waiting task file keeps it), so a turn the host later runs with exactly
  // this text is known as the person's own (handlers/turn.ts turnStart). In memory, the last 20.
  if (midTurn && !e.command && e.isMeta !== true && !relay && voterOrigin(e.origin)) { const h = pendingHead(text, ''); (L.waitingTyped ??= []).push({ head: h.head, n: h.n }); if (L.waitingTyped.length > 20) L.waitingTyped.shift() }
  if (!midTurn && !e.command && !machineKind && (reason === null || reason === 'prompt_too_short' || reason === 'redacted_empty') && !(await disabled($, s)))
    // only the person's own words are read as a reaction (lib/text.ts voterOrigin); any other origin: one reaction_skipped row, no check, no judge, no vote
    try { if (voterOrigin(e.origin)) await onRejection($, s, text, L, e.origin, answers); else await noteReactionSkipped($, s, 'typed', e.origin, L.interactive) } catch { /* never break the prompt */ }
  // 8.4.21 C515: every text typed or delivered into a RUNNING turn is counted here, BEFORE any skip (a short correction is below the 12-character minimum);
  // only a composer text with proof of delivery ever reaches the trace (io/usermsg.ts)
  if (midTurn) try { await noteUserMessage($, L, s, e) } catch { /* never break the prompt */ }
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
        stretch = handback ? await startStretch($, L, s, 'peer', reportText(text, from && (L.agentTypes.get(from) ?? from)), { agentId: from })
          : await startStretch($, L, s, 'task-notification', jobText(text), notificationIds(text))
        anchor = stretch.tsid
      }
      L.pendingMain = anchor
      L.pendingWhy = anchor ? undefined : 'not_a_wake'  // a turn bound to nothing, for its turn_end row
    }
    // 8.4.21: a short typed decision ('nicht Opus') makes no task: it travels with the next learned trace
    if (reason === 'prompt_too_short' && !midTurn && !e.command && !e.isMeta && e.origin?.kind === 'composer') await queueOwnText($, L, s, text, null).catch(() => {})
    // R1: what kind of prompt this skip was, text-free (booleans and closed words): body_reason = the skip rule on the stripped body
    await skipLog($, s, L.interactive, 'UserPromptSubmit', reason, { origin: e.origin?.kind ?? null, mid_turn: midTurn, is_meta: !!e.isMeta, has_command: !!e.command,
      machine_kind: machineKind ?? null, body_reason: skipReason(stripMachineWrapper(text), s.minChars, s.extraPrefixes), wrapper: wrapperOf(text), ...(relay ? { declared_machine: true } : {}),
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
      await replaced('human_prompt', old)  // 8.4.18: written only once the state is really replaced (an error before it leaves the old task, whose end is its own)
      endPending($, L)  // a trigger-at-action answer still pending for the old task: one task_ended row when its search ends, never shown
      return
    }
    // round 6: a prefix hash, not the prompt (turn.start only compares); ponytail: one slot, of two queued prompts the first is not learned
    const prev = await readJson($, pendingFile(s))
    if (prev) await replaced('pending_slot', slotId(prev), true)
    return writePrivate($, pendingFile(s), JSON.stringify(pendingHead(text, pyDumps(mergeState(undefined, u)))))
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
    L.pendingMain = tsid
    L.pendingWhy = undefined
    L.mainSeen = 0
    // a command the PERSON typed that opens a real task (it got this far: not skipped, a task state follows) is the person's prompt: the count starts
    // again and its answer counts as the person's. Decided by the origin and the task, never by command names (a vote / no-task command never gets here).
    if (e.command && !midTurn && e.isMeta !== true && voterOrigin(e.origin)) { L.turnOpener = 'person'; await resetAnswers($, L, s); L.waitingTyped = [] }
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
  const query = expandAbbreviations(redact(body))  // a secret or a personal datum in the prompt never leaves in the search query
  const head = headSha($, s.cwd).catch(() => null)  // 8.4.6: HEAD at task start, read while the search runs ('' = none)
  const sr = await search($, s, query, tsid, SEARCH_MS, tsid, await searchOrigin($, L, s), L)  // notePrompt ran first: the count includes this prompt
  if (!sr.resp) {
    await save({ tsid, userPrompt: utext, hook: 'UserPromptSubmit', startHead: (await head) ?? '', promptId, taskOrigin: machineKind, nonVoter: nonVoter || undefined, taskAnswerEnd: answerEnd, rendered: '' })  // nothing rendered: no label (§31 omit); '' = no re-inject copy
    await relLog($, s, { timestamp: await nowIso($), event: 'error', hook: 'UserPromptSubmit', location: 'mod.search', budget_ms: SEARCH_MS, size_class: sizeClass(L), error: sr.error ?? null, stderr_sample: sr.stderr, pin_failed: sr.pinFailed || undefined, pin_ms: sr.pinMs, session_id: s.sessionId, project_id: s.project, hook_ms: await $.clock.now() - t0, source: 'mod' })
    $.ui.log(searchErrorLine(sr.error, sr.stderr))
    return withEval([])
  }
  await contextDropReset($, L, s)  // 8.4.5: a context drop (a compaction session.compact did not report) starts a new segment
  const r = await renderArm($, L, sr.resp, 'ace-patterns', 'agent-type="main"', s, await visibleIds($, s, 'main'))
  await noteVisible($, L, s, 'main', r.ids)
  await save({ ids: r.ids, retrievalId: sr.resp.retrieval_id || null, rlog: r.rlog, shown: shownUpdate(sr.resp.retrieval_id, r, sr.engine === 'cache'), scores: [...shownScoresOf(r), ...(r.renderedScores ?? [])], renderedShown: r.renderedShown, renderedCredit: r.renderedCredit, renderedContents: r.renderedContents, renderedCached: sr.engine === 'cache', tsid, userPrompt: utext, rendered: r.rendered, hook: 'UserPromptSubmit', startHead: (await head) ?? '', promptId, taskOrigin: machineKind, nonVoter: nonVoter || undefined, taskAnswerEnd: answerEnd,
    ...armState(r), contents: injectedContents(r.patterns, r.ids), evalStats: evalStats(r.patterns, sr.resp.similar_patterns || []) })
  await noteReceipt($, L, s, { rid: sr.resp.retrieval_id, origin: 'prompt', ids: (r as any).ids ?? [], rlog: (r as any).rlog ?? {}, tsid })
  const ds = domainsSummary(sr.resp)
  if (Object.keys(ds).length) {
    L.domains = domainNames(ds)
    await $.fs.write(`${s.pdir}/domains.json`, pyDumps(ds))
  }
  const returned = sr.resp.similar_patterns || []
  await relLog($, s, searchRow({ hook: 'UserPromptSubmit', sessionId: s.sessionId, userPrompt: utext, query, returned, injected: r.patterns,
    projectId: s.project, orgId: s.org, agentType: 'main', cohort: cohortLabel(r), hookMs: await $.clock.now() - t0, nowIso: await nowIso($),
    extra: { search_ms: sr.ms, pin_ms: sr.pinMs, pin_failed: sr.pinFailed || undefined, pin_skipped: sr.pinSkipped,
      searched_origin: relay && machineKind ? 'relay' : e.origin?.kind ?? 'composer', origin: e.origin?.kind ?? null, ...(relay ? { declared_machine: true } : {}), context_chars: r.context?.length ?? 0, ...renderStats(r.context, r.gate, r.patterns.length, r.profile), ...(r.arm ? { arm: r.arm } : {}), ...serverFields(sr.resp), task_session_id: tsid, mid_turn: defer || undefined, engine: sr.engine, engine_reason: sr.engineWhy, source: 'mod' } }))
  const processed = summaryRows(sr.resp)  // what the summary and the title read of every row; no strip, no second sort
  $.ui.log(statusLine({ injected: r.patterns.length, returned: returned.length, cohort: r.cohort, domains: topDomains(r.patterns) }))
  $.ui.log(searchSummary(processed), { to: 'debug' })
  L.pendingTitle = sessionTitle(processed, await readJson($, `${s.logs}/ace-review-result.json`))
  return withEval(r.context ? [r.context] : [])
}

export async function promptSubmit($: HookArgs<'prompt.submit'>[0], L: Load, e: HookArgs<'prompt.submit'>[1], next: HookArgs<'prompt.submit'>[2]) {
  // 8.2.2 trace origin fields: every prompt counts (machine ones too), before any skip or error
  const s0 = await ensure($, L).catch(() => null)
  if (s0) await notePrompt($, s0, e.origin?.kind, !e.command && e.isMeta !== true && relayEligible(e.origin) && isDeclaredRelay(e.text, s0.extraPrefixes))
  if (L.compacted) L.compacted = false
  L.learnedTurns.clear()  // a new prompt begins a new turn: its turn.complete learns once (handlers/turn.ts)
  let out: any = e
  try { out = await onPrompt($, L, e) } catch (err) {
    if (L.sess) await relLog($, L.sess, { timestamp: await nowIso($), event: 'error', hook: 'UserPromptSubmit', location: 'mod.prompt.submit', error: String(err).slice(0, 300), source: 'mod' })
  }
  return next(out)
}
