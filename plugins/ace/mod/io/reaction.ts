// The ONE intake of a person's reaction to the previous main task, the ONE place that says what its target is, and the ONE writer / reader of the
// target record (last-main-applied.json). Five paths: a band key (ui/band.ts), /ace-up /ace-down (commands/vote.ts), a phrase, the model and the weak
// model verdict (handlers/prompt.ts: detection and the per-path gates stay there). resolveTarget turns the record into a target; castReaction runs the
// shared steps of all five: session dir, no-target drop, lock, atomic claim, a strong vote replacing a pending weak one, the opposite vote of the same
// task dropped, the pending vote file, the lock, one log row, and the send at once: io/vote.ts flushVote queues the vote as its own feedback-only
// trace (the session-end path; no learn trace carries a vote).
// followup-target.json (io/state.ts followupTargetFile) is a SECOND, separate target file with its own life (the final record only, removed at every
// human turn end): it is deliberately not merged here.
// Text-free: ids, task ids, times; the log rows carry counts, booleans, ids and fixed words only. reaction_id is a LOCAL join key (log rows and the
// pending file): the trace's feedback is built from named fields only (lib/trace.ts idsFeedback / feedbackDetect), so it never leaves the machine.
import { REJECTION_PREV_MAX_AGE_S } from '../lib/evidence'
import { num, pyDumps } from '../lib/pyjson'
import { isUuid } from '../lib/trace'
import { UPDATE_LOCK_SH } from '../lib/sh'
import { safeComponent } from '../lib/state'
import { nowIso, relLog } from './log'
import { readJson, readText, rm, run, writePrivate } from './fs'
import { flushVote } from './vote'
import { type Load, type Sess, ensure, followupMode, pendingVoteFile, readArm, unresolvedEnabled, uuid, voteScopeEnabled, voteTags, weakRejectionAnnounced } from './state'

const VOTE_STATE = { plugin: 'ace', key: 'vote' } as const  // the loader wants the state ref literal in the file that uses it (also ui/band.ts)
export type VoteKind = 'upvote' | 'downvote'
export type Path = 'key' | 'command' | 'phrase' | 'model' | 'model_weak'
export type Refusal = 'too_long' | 'switch_off' | 'control' | 'no_record' | 'stale_record' | 'no_ids' | 'no_task_id' | 'no_target' | 'voted' | 'claim_failed'
  | 'stale_row' | 'session_gone' | 'below_floor' | 'claim_error' | 'write_failed' | 'pending_other'
export const voteLock = (s: Sess) => `${s.sdir}/last-downvoted-task`  // name kept (8.3.0): it locks up- and downvote alike
// A weak vote (model_weak, machine-judged) locks its task only weakly: the lock reads 'weak:<key>' and its claim dir is its own, so the person's own
// (strong) vote of that task is still taken; a second weak vote, or a weak vote after a strong one, is refused 'voted'.
export const weakKey = (key: string) => `weak:${key}`
export const claimDir = (s: { sdir: string }, key: string, weak: boolean) => `${s.sdir}/vote-claim-${weak ? 'weak-' : ''}${safeComponent(key)}`
// The cast-time send runs detached ($.clock.after, as the model judge): the prompt, the command answer and the key toast never wait for the queue.
// The pending file is durable: a process that dies before the send leaves it to the session-end flush and the 6 h net. A send is tracked from the
// moment it is scheduled; scheduling that throws sends in line instead.
type Send = { timer?: { cancel?: () => void }; run?: Promise<void> }
const sends = new Set<Send>()  // ponytail: module-level (a reload drops them; the file stays)
export const flushSends = () => Promise.all([...sends].map(x => x.run)).then(() => undefined)  // the started ones (the tests wait on it)
export async function later($: any, work: () => Promise<unknown>): Promise<void> {
  const x: Send = {}
  const fire = () => { if (x.run) return; x.timer = undefined; x.run = work().then(() => undefined, () => undefined).finally(() => { sends.delete(x) }) }
  sends.add(x)
  try {
    const r: any = $.clock.after(1, fire)
    x.timer = r
    if (r && typeof r.then === 'function') r.then(undefined, fire)  // a timer refused after the call: sent in line all the same
  } catch { fire(); await x.run }  // scheduling refused: sent in line
}
// session end (bounded by the host: no wait here): a send not yet started is cancelled (the session-end steps take its vote: the pending file is still
// there); one already running goes on (its claim file is parked if the folder goes). A timer that cannot be cancelled fires later and finds nothing.
export function cancelSends(): void {
  for (const x of [...sends]) if (!x.run) { try { x.timer?.cancel?.() } catch { /* fires later and finds nothing */ } sends.delete(x) }
}

// ---------- the target record ----------
// state: final (the real record after a learn), provisional (the early [] record of a learn, before the self-eval), deferred (the task's Stop was
// deferred: background work runs), aborted (the turn was interrupted / refused / failed), kept (a task-less answer kept a fresh task's record; the
// kept_past_taskless flag stays too). A record without the field (written before it existed) reads as final; an unknown value reads as 'none' (logged so,
// and the band row shows only for final / kept). A task-less answer over a deferred or aborted record moves only answer_tail: the state stays, and the
// kept_past_taskless flag (the phrase-only rule of a FINISHED task's record) is not set, so the model judge keeps running for the unfinished task.
export type RecordState = 'final' | 'provisional' | 'deferred' | 'aborted'
export type TargetState = RecordState | 'kept' | 'none'
const targetFile = (s: { sdir: string }) => `${s.sdir}/last-main-applied.json`
export function readTarget($: any, s: { sdir: string }): Promise<any> { return readJson($, targetFile(s)) }
export type Target = { task_session_id: unknown; applied_log_ids: number[]; shown_ids?: number[]; declared_ids?: number[]; answer_tail: string; retrieval_id: unknown; state: RecordState }
// { taskless: tail } (8.4.23): a task-less answer keeps a FRESH real task's record (only answer_tail follows, kept_past_taskless + state kept) or replaces
// it with an empty one. { tail }: a re-deferral of the same task, only answer_tail follows. A rewritten record goes through pyDumps (a fractional `at`
// reads back as a PyFloat: JSON.stringify would write {"v":..}). Every write redraws the band's vote row (VOTE_STATE).
// Never throws (a failure is a missing target, never a skipped turn end).
// { final: task id }: the end of that task's learn (handlers/turn.ts, one step for every path): a record that still names it as provisional becomes final
// (state only), so a task whose learn skipped, parked or failed its final write is not left without a band row.
export async function noteTarget($: any, s: Sess, t: Target | { taskless: string } | { tail: string } | { final: string | null }): Promise<void> {
  try {
    const at = await $.clock.now() / 1000
    let body: string, r: any
    if ('final' in t) {
      const cur = await readTarget($, s)
      if (!cur || typeof cur !== 'object' || cur.task_session_id !== t.final || cur.state !== 'provisional') return
      r = { ...cur, state: 'final' }
      body = pyDumps(r)
    } else if ('taskless' in t || 'tail' in t) {
      const keep = await readTarget($, s), keepAt = num(keep?.at), obj = !!keep && typeof keep === 'object' && !Array.isArray(keep)
      if ('tail' in t && !obj) return  // a re-deferral whose record is gone: nothing to move
      const fresh = obj && typeof keep.task_session_id === 'string' && keep.task_session_id !== '' && keepAt !== undefined && at - keepAt < REJECTION_PREV_MAX_AGE_S
      const held = fresh && ['deferred', 'aborted', 'provisional'].includes(keep.state)  // an unfinished task's record (a provisional one: its learn still runs); a stale one is replaced by the empty record
      const keepIt = 'tail' in t || fresh
      const tail = 'tail' in t ? t.tail : t.taskless
      r = 'tail' in t || held ? { ...keep, answer_tail: tail } : keepIt ? { ...keep, answer_tail: tail, kept_past_taskless: true, state: 'kept' }
        : { task_session_id: null, applied_log_ids: [], at, answer_tail: tail, retrieval_id: null, state: 'final' }
      body = keepIt ? pyDumps(r) : JSON.stringify(r)
    } else {
      const { task_session_id, applied_log_ids, shown_ids, declared_ids, answer_tail, retrieval_id, state } = t
      r = { task_session_id, applied_log_ids, ...(shown_ids ? { shown_ids } : {}), ...(declared_ids ? { declared_ids } : {}), at, answer_tail, retrieval_id, state }  // declared_ids: local only (weak rejection)
      body = JSON.stringify(r)
    }
    await writePrivate($, targetFile(s), body).catch(() => {})
    const tsid = typeof r.task_session_id === 'string' ? r.task_session_id : '', votable = Array.isArray(r.applied_log_ids) && r.applied_log_ids.length || Array.isArray(r.shown_ids) && r.shown_ids.length
    await $.state.set(VOTE_STATE, tsid && votable ? `rec:${tsid}:${r.state ?? 'final'}` : '').catch(() => {})
  } catch { /* no target written */ }
}

// ---------- the ONE target resolver ----------
// What a reaction can vote on: the record's task, younger than 6 h; the EVIDENCED ids (applied_log_ids, primary), else (8.4.5, only while the server
// advertises vote_scope: today's server books every id in feedback.applied_log_ids as applied) the INJECTED set (shown_ids, consulted lazily: scopeOn null =
// not consulted), else (8.4.3, opts.unresolved and the server capability feedback_unresolved) an unresolved vote without ids, aimed at the record's
// retrieval id (`target`: a UUID, also a stale record's; null = no target). The two callers keep their own rules, by option:
//   key / command (ballot): unresolved false, taskId 'required' (a vote needs a task id; no unresolved path)
//   typed (onRejection):    unresolved = the message is not too long, taskId 'optional' (an unresolved vote without a task id locks 'none:<at>')
export type TargetKind = 'evidenced' | 'shown' | 'unresolved' | 'none'
export type Resolved = { kind: TargetKind; ids: number[]; tsid: string | null; rid?: string; lockKey: string | null; age_s: number | null; state: TargetState
  why?: 'no_record' | 'stale_record' | 'no_ids' | 'no_task_id'; target: string | null; at?: number; fresh: boolean; evidenced: number[]; shownCount: number; scopeOn: boolean | null; tail: string
  kept: boolean }  // kept: the record's kept_past_taskless flag (8.4.23: then a typed reaction is judged by phrase only)
export async function resolveTarget($: any, s: Sess, raw: any, o: { unresolved: boolean; taskId: 'required' | 'optional' }): Promise<Resolved> {
  const rec = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : undefined  // a record that parses but is no object is no record
  const ints = (v: unknown): number[] => Array.isArray(v) ? v.filter((x: unknown) => Number.isInteger(x)) : []
  const at = num(rec?.at)  // a seconds float reads back as a PyFloat: compare its value
  const age = at !== undefined ? await $.clock.now() / 1000 - at : undefined
  const fresh = age !== undefined && age < REJECTION_PREV_MAX_AGE_S
  const evidenced = fresh ? ints(rec.applied_log_ids) : []
  const shown = fresh && !evidenced.length ? ints(rec.shown_ids) : []
  const scopeOn: boolean | null = shown.length > 0 ? await voteScopeEnabled($, s) : null
  const ids = scopeOn === true ? shown : evidenced
  const tsid: string | null = typeof rec?.task_session_id === 'string' && rec.task_session_id ? rec.task_session_id : null
  const unresolved = o.unresolved && (!fresh || !ids.length) && await unresolvedEnabled($, s)
  let kind: TargetKind = ids.length ? (scopeOn === true ? 'shown' : 'evidenced') : unresolved ? 'unresolved' : 'none'
  const why = kind !== 'none' && (o.taskId === 'optional' || tsid) ? undefined : at === undefined ? 'no_record' : !fresh ? 'stale_record' : !ids.length ? 'no_ids' : 'no_task_id'
  if (why) kind = 'none'
  return { kind, ids, tsid, ...(tsid && isUuid(rec?.retrieval_id) ? { rid: rec.retrieval_id } : {}), lockKey: tsid ?? (unresolved ? `none:${at ?? 'none'}` : null),
    age_s: age ?? null, state: stateOf(rec), kept: rec?.kept_past_taskless === true,
    ...(why ? { why } : {}), target: unresolved && isUuid(rec?.retrieval_id) ? rec.retrieval_id : null, ...(at !== undefined ? { at } : {}),
    fresh, evidenced, shownCount: fresh ? ints(rec.shown_ids).length : 0, scopeOn, tail: typeof rec?.answer_tail === 'string' ? rec.answer_tail : '' }
}
// an unfinished task's state (deferred, aborted) wins over the kept flag; no field = final (older records); an unknown value = none
const stateOf = (rec: any): TargetState => rec === undefined ? 'none' : rec.state === 'deferred' || rec.state === 'aborted' ? rec.state : rec.kept_past_taskless === true ? 'kept'
  : rec.state === undefined ? 'final' : ['final', 'provisional', 'kept'].includes(rec.state) ? rec.state : 'none'
// The band row is drawn only for a finished task's record: not while it is provisional (the self-eval window: no evidenced ids yet), deferred, aborted or unknown.
export const rowAllowed = (t: Resolved) => t.state === 'final' || t.state === 'kept'
// key / command: the target (resolveTarget with the ballot rule) and why it cannot be voted on (null = it can). 'voted' = the task already has its one feedback.
export async function ballot($: any, L: Load): Promise<{ s: Sess; t: Resolved; refusal: Refusal | null } | null> {
  const s = await ensure($, L).catch(() => null)
  if (!s) return null
  const t = await resolveTarget($, s, await readTarget($, s), { unresolved: false, taskId: 'required' })
  const control = (await readArm($, s))?.arm === 'control'  // 8.4.5: nothing was injected in this conversation: the commands say so, the band shows no row
  const voted = !control && t.kind !== 'none' && (await readText($, voteLock(s)))?.trim() === t.tsid  // a weak lock ('weak:<task>') does not count: the person's vote is taken
  return { s, t, refusal: control ? 'control' : t.why ?? (voted ? 'voted' : null) }
}

// ---------- the counters ----------
const tgtFields = (t: Resolved) => ({ target_kind: t.kind, target_state: t.state, task_session_id: t.tsid })
// one row per reaction chance, before any judge and before any early return
// interactive: session.start's isInteractive (null = unknown), so headless chances are counted apart
export async function noteReactionSeen($: any, s: Sess, reactionId: string, path: 'typed' | 'key' | 'command', t: Resolved, mode: string, interactive: boolean | undefined): Promise<void> {
  await relLog($, s, { timestamp: await nowIso($), event: 'reaction_seen', reaction_id: reactionId, path, target_kind: t.kind, target_state: t.state,
    target_age_s: t.age_s === null ? null : Math.round(t.age_s), task_session_id: t.tsid, followup_mode: mode, interactive: interactive ?? null, session_id: s.sessionId, source: 'mod' }).catch(() => {})
}
// The key path's denominator: one vote_row_shown per task the band row is drawn for, per load. A reload or the 500-entry reset can repeat a row:
// readers count one per task_session_id. Fire and forget (no spawn awaited inside the render); the id joins the set once the row was handed to the logger.
const rowShown = new Set<string>()
export function noteRowShown($: any, s: Sess, t: Resolved): void {
  const tsid = t.tsid
  if (!tsid || rowShown.has(tsid)) return
  if (rowShown.size > 500) rowShown.clear()
  const p = (async () => relLog($, s, { timestamp: await nowIso($), event: 'vote_row_shown', task_session_id: tsid, target_kind: t.kind, target_state: t.state, session_id: s.sessionId, source: 'mod' }))()
  rowShown.add(tsid)
  void p.catch(() => {})
}
// What a detector found: the kind of vote, its path, the reaction chance, the model's confidence; only = the weak rejection's own ids (its declared
// subset: scope shown, never unresolved).
export type Detected = { kind: VoteKind; path: Path; reactionId?: string; model_conf?: number; only?: number[] }
// exactly one vote_refused per refused signed attempt (castReaction for its own refusals; handlers/prompt.ts for the gate refusals that never reach it)
export async function refuseReaction($: any, s: Sess, d: Detected & { reactionId: string }, t: Resolved, reason: Refusal): Promise<Refusal> {
  await relLog($, s, { timestamp: await nowIso($), event: 'vote_refused', kind: d.kind, path: d.path, reason, reaction_id: d.reactionId, ...tgtFields(t), session_id: s.sessionId, source: 'mod' }).catch(() => {})
  return reason
}
// The words for a refusal, shared by the band toast and the commands.
export const refusalText = (r: Refusal): string => r === 'control' ? 'ACE: no vote in this session (control group)'
  : r === 'voted' || r === 'claim_failed' ? 'ACE: Already voted on this task.'
  : r === 'stale_row' ? 'ACE: This answer is no longer the latest; nothing was voted.'
  : r === 'write_failed' ? 'ACE: The vote could not be saved; nothing was voted.'
  : r === 'claim_error' ? 'ACE: The vote could not be saved (the lock could not be taken); nothing was voted.'
  : r === 'pending_other' ? 'ACE: A vote for the previous answer is still waiting to be sent.'
  : 'ACE: Nothing to vote on (no recent answer with patterns).'

// ---------- the intake ----------
// key / command: { L, expectTsid? } (the target is resolved here; expectTsid = the task the band row was drawn for, a record that moved on since is
// 'stale_row'). typed: { s, t, L } = resolveTarget's result for the judged record. One feedback per task across every producer: the atomic claim (mkdir)
// is taken BEFORE the pending file is written; it fails closed, never twice. Then the vote is sent at once (flushVote 'cast', detached; the model paths
// already run detached and send in line); a hand-over that fails parks it for the session-end flush (vote_parked), the lock stays: the task counts as voted.
export async function castReaction($: any, d: Detected, from: { L: Load; expectTsid?: string } | { s: Sess; t: Resolved; L?: Load }): Promise<'ok' | Refusal> {
  const ui = !('t' in from), dd = { ...d, reactionId: d.reactionId ?? uuid() }  // typed: { s, t, L? }
  let s: Sess, t: Resolved
  if (!('t' in from)) {
    const b = await ballot($, from.L)
    if (!b) return 'no_record'  // no session: nothing to vote on, and nowhere to log
    ;({ s, t } = b)
    await noteReactionSeen($, s, dd.reactionId, d.path === 'key' ? 'key' : 'command', t, await followupMode($, s), from.L.interactive)
    const why = b.refusal ?? (from.expectTsid !== undefined && t.tsid !== from.expectTsid ? 'stale_row' : null)
    if (why) return refuseReaction($, s, dd, t, why)
  } else ({ s, t } = from)
  const unresolved = t.kind === 'unresolved' && !d.only
  if (!(await $.fs.exists(s.sdir))) return refuseReaction($, s, dd, t, 'session_gone')  // session.end removed it while the model answered (the log is in the project's logs dir)
  if (unresolved && !t.target) return refuseReaction($, s, dd, t, 'no_target')  // 8.4.5: an unresolved vote without a UUID target books nothing on the server
  const weak = d.path === 'model_weak', lock = t.lockKey ? (await readText($, voteLock(s)))?.trim() : undefined
  if (t.lockKey && (lock === t.lockKey || weak && lock === weakKey(t.lockKey))) return refuseReaction($, s, dd, t, 'voted')
  // the one lock file names the LAST voted task: a weak vote also reads the task's strong claim dir (another task's vote may have overwritten the lock)
  if (t.lockKey && weak && await $.fs.exists(claimDir(s, t.lockKey, false)).catch(() => false)) return refuseReaction($, s, dd, t, 'voted')
  // a still-pending vote of the SAME kind for ANOTHER target (in the moment between its cast and its detached send, or after its hand-over failed and it
  // fell back to the slot) is never touched: this reaction is refused (no claim, no lock), the older vote goes out first, and then this task can be voted on. A target is its task id; without one, the vote's lock key ('none:<at>'): two votes
  // without a task id are the same target only with the same lock key (null never equals null).
  // A held vote takeVote would drop anyway (model_weak while weak_rejection is off; `at` 6 h old or more) does not block: it is replaced, with takeVote's row.
  const held = await readJson($, pendingVoteFile(s, d.kind))
  if (held !== undefined) { const k = targetKey(held); if (k === null || k !== t.lockKey) {
    const hAt = num(held?.at), drop = held?.detect_source === 'model_weak' && !(await weakRejectionAnnounced($, s)) ? 'weak_rejection_off'
      : hAt === undefined || await $.clock.now() / 1000 - hAt >= REJECTION_PREV_MAX_AGE_S ? 'expired' : null
    if (!drop) return refuseReaction($, s, dd, t, 'pending_other')
    await rm($, pendingVoteFile(s, d.kind))
    await relLog($, s, { timestamp: await nowIso($), event: 'vote_dropped', kind: d.kind, reason: drop, displaced_by_reaction: true, ...voteTags(held), session_id: s.sessionId, source: 'mod' }).catch(() => {})
  } }
  const claim = t.lockKey ? await claimVote($, claimDir(s, t.lockKey, weak)) : 'ok'
  if (claim !== 'ok') return refuseReaction($, s, dd, t, claim === 'held' ? 'claim_failed' : 'claim_error')
  if (!weak) await supersedeWeak($, s, t.tsid)  // only once the strong vote holds its claim: a strong vote refused above never drops the weak one
  const ids = d.only ?? t.ids, scope = d.only || t.kind === 'shown' ? 'shown' : 'evidenced'
  const at = await $.clock.now() / 1000, shown = scope === 'shown' ? { vote_scope: 'shown' } : {}, rid = t.rid ? { retrieval_id: t.rid } : {}, tags = { reaction_id: dd.reactionId, path: d.path, ...(t.tsid === null && t.lockKey ? { lock_key: t.lockKey } : {}) }
  // the key order of each path as before this module, then the local join keys (golden: tests/reaction.test.ts)
  let wrote = false
  try {
    await writePrivate($, pendingVoteFile(s, d.kind), JSON.stringify(ui ? { applied_log_ids: ids, at, task_session_id: t.tsid, ...rid, ...shown, detect_source: 'ui', ...tags }
      : { applied_log_ids: ids, ...shown, at, task_session_id: t.tsid, ...rid, detect_source: d.path, ...(d.model_conf !== undefined ? { model_conf: d.model_conf } : {}),
        ...(unresolved ? { unresolved: true, target_retrieval_id: t.target } : {}), ...tags }))
    wrote = true
    if (t.lockKey) await writePrivate($, voteLock(s), weak ? weakKey(t.lockKey) : t.lockKey)  // every producer reads this file
  } catch {
    // never a claimed task without its vote: the claim goes, and a pending file of THIS reaction (written before the lock failed) with it. A file this
    // reaction wrote that is gone was taken by a flush (takeVote is the only remover of a same-kind file of a claimed task): the vote travels, the claim stays
    const mine = (await readJson($, pendingVoteFile(s, d.kind)))?.reaction_id === dd.reactionId
    if (!(wrote && !mine)) {
      if (mine) await rm($, pendingVoteFile(s, d.kind))
      if (t.lockKey) await rm($, claimDir(s, t.lockKey, weak))
      return refuseReaction($, s, dd, t, 'write_failed')
    }
  }
  await dropOpposite($, s, d.kind, t.tsid)  // only after the vote is on disk: a failed write keeps the other kind's pending vote
  await relLog($, s, { timestamp: await nowIso($), event: 'vote_cast', kind: d.kind, path: d.path, detect_source: ui ? 'ui' : d.path, ...(ui ? {} : { kept_past_taskless: t.kept }),
    scope, ids: ids.length, ...(unresolved ? { unresolved: true } : {}), reaction_id: dd.reactionId, ...tgtFields(t), ...(d.model_conf !== undefined ? { model_conf: d.model_conf } : {}),
    session_id: s.sessionId, source: 'mod' }).catch(() => {})
  if (ui) await $.state.set(VOTE_STATE, `voted:${t.tsid}`).catch(() => {})  // the row draws again and finds its lock
  const L = from.L
  if (L) { const send = () => flushVote($, L, s, { when: 'cast', kind: d.kind }).catch(() => false)  // the send at once (gates inside: headless, sink, weak_rejection, 6 h)
    if (d.path === 'model' || weak) await send(); else await later($, send) }
  return 'ok'
}

// An atomic exclusive claim (mkdir, the repo's UPDATE_LOCK_SH). ok = this producer holds the task; held = another holds it; error = the spawn failed (no vote, not "already voted").
async function claimVote($: any, dir: string): Promise<'ok' | 'held' | 'error'> {
  const r = await run($, ['/bin/sh', '-c', UPDATE_LOCK_SH, 'sh', dir])
  return !r ? 'error' : r.exitCode === 0 ? 'ok' : 'held'
}
// the target a pending vote is for: its task id, else (no task id) its lock key 'none:<at>' (written by castReaction), else null (an older file: unknown)
const targetKey = (d: any): string | null => typeof d?.task_session_id === 'string' && d.task_session_id ? d.task_session_id : typeof d?.lock_key === 'string' && d.lock_key ? d.lock_key : null
// A STILL-PENDING weak-rejection vote (file not yet taken) of this task: the only vote a strong signal may replace.
async function weakPending($: any, s: Sess, tsid: string): Promise<boolean> {
  const d = await readJson($, pendingVoteFile(s, 'downvote'))
  return d?.detect_source === 'model_weak' && d.task_session_id === tsid
}
// Replaces it: the file is claimed by an atomic rename (a send that takes it meanwhile wins: then the weak vote has left, the strong one follows), removed
// with its lock and claim dir. A weak vote parked in the project dir after a failed hand-over is replaced the same way.
async function supersedeWeak($: any, s: Sess, tsid: string | null | undefined): Promise<boolean> {
  if (!tsid) return false
  let f = pendingVoteFile(s, 'downvote')
  if (!(await weakPending($, s, tsid))) {
    const names = ((await $.fs.list(s.pdir).catch(() => [])) as any[]).map(e => e.name as string).filter(n => n === 'unsent-vote-downvote.json' || n.startsWith('unsent-vote-downvote-') && n.endsWith('.json'))
    let hit: string | undefined
    for (const n of names) { const d = await readJson($, `${s.pdir}/${n}`); if (d?.detect_source === 'model_weak' && d.task_session_id === tsid) { hit = n; break } }
    if (!hit) return false
    f = `${s.pdir}/${hit}`
  }
  // the name is one the claim sweep knows (io/vote.ts sweepClaims): a leftover of a crash is removed there once stale
  const t = `${f}.superseded-${Math.floor(await $.clock.now())}-${uuid()}`
  const mv = await run($, ['mv', '-n', f, t])
  if (!mv || mv.exitCode !== 0 || await $.fs.exists(f).catch(() => true)) return false
  const d = await readJson($, t)
  if (d?.detect_source !== 'model_weak' || d.task_session_id !== tsid) { await run($, ['mv', '-n', t, f]); return false }  // not what the check saw (another writer's strong vote): put back untouched
  // lock and claim first: a crash after this leaves a vote-less task that can vote again, never a locked one
  if ((await readText($, voteLock(s)))?.trim() === weakKey(tsid)) await rm($, voteLock(s))
  await rm($, claimDir(s, tsid, true))
  await rm($, t)
  await relLog($, s, { timestamp: await nowIso($), event: 'vote_dropped', kind: 'downvote', reason: 'superseded_by_strong', detect_source: 'model_weak', ...voteTags(d), session_id: s.sessionId, source: 'mod' }).catch(() => {})
  return true
}
// A new vote of one kind replaces a pending vote of the OTHER kind for the same task (one feedback per task: a vote put back by a failed send released its lock).
async function dropOpposite($: any, s: Sess, kind: VoteKind, tsid: string | null | undefined): Promise<void> {
  const f = pendingVoteFile(s, kind === 'upvote' ? 'downvote' : 'upvote')
  if (tsid && (await readJson($, f))?.task_session_id === tsid) await rm($, f)
}
