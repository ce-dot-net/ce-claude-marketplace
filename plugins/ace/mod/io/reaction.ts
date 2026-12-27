// The ONE intake of a person's reaction to the previous main task, the ONE place that says what its target is, and the ONE writer / reader of the
// target record (last-main-applied.json). Five paths: a band key (ui/band.ts), /ace-up /ace-down (commands/vote.ts), a phrase, the model and the weak
// model verdict (handlers/prompt.ts: detection and the per-path gates stay there). resolveTarget turns the record into a target; castReaction runs the
// shared steps of all five: session dir, no-target refusal, the per-task claim, the gates, and the vote STRAIGHT into the trace queue
// (io/vote.ts queueVote: its own feedback-only trace; no learn trace carries a vote). The claim dir is the only vote file the mod writes.
// followup-target.json (io/state.ts followupTargetFile) is a SECOND, separate target file with its own life (the final record only, removed at every
// human turn end): it is deliberately not merged here.
// Text-free: ids, task ids, times; the log rows carry counts, booleans, ids and fixed words only. reaction_id is a LOCAL join key (log rows only):
// the trace's feedback is built from named fields only (lib/trace.ts idsFeedback / feedbackDetect), so it never leaves the machine.
import { REJECTION_PREV_MAX_AGE_S } from '../lib/evidence'
import { num, pyDumps, pyLoads } from '../lib/pyjson'
import { isUuid } from '../lib/trace'
import { PROMPT_ORIGIN_KINDS, originKindWord } from '../lib/text'
import { UPDATE_LOCK_SH } from '../lib/sh'
import { safeComponent } from '../lib/state'
import { nowIso, relLog } from './log'
import { readJson, rm, run, writePrivate } from './fs'
import { type Vote, type VoteKind, dropVote, queueVote } from './vote'
import { type Load, type Sess, enqueue, ensure, followupMode, readArm, unresolvedEnabled, uuid, voteScopeEnabled, weakRejectionAnnounced } from './state'

const VOTE_STATE = { plugin: 'ace', key: 'vote' } as const  // the loader wants the state ref literal in the file that uses it (also ui/band.ts)
export type { VoteKind }
export type Path = 'key' | 'command' | 'phrase' | 'model' | 'model_weak'
export type Refusal = 'too_long' | 'switch_off' | 'control' | 'no_record' | 'stale_record' | 'no_ids' | 'no_task_id' | 'no_target' | 'voted' | 'claim_failed'
  | 'stale_row' | 'session_gone' | 'below_floor' | 'claim_error'
// ONE feedback per task: the per-task claim dir (an atomic mkdir) is the only vote file the mod writes; it says the task is voted (ballot, castReaction).
// A weak vote (model_weak, machine-judged) has a claim dir of its own, so the person's own (strong) vote of that task is still taken; a second weak
// vote, or a weak vote after a strong one, is refused 'voted'. (The older single lock file last-downvoted-task is never read: a leftover ages out.)
export const claimDir = (s: { sdir: string }, key: string, weak: boolean) => `${s.sdir}/vote-claim-${weak ? 'weak-' : ''}${safeComponent(key)}`
// The phrase path waits for its hand-over inside prompt.submit, bounded (a person's prompt never hangs on the queue): past the bound it goes on
// alone to its normal end, with its own rows. Nothing is scheduled, so the session end has nothing to wait for.
export const PHRASE_WAIT_MS = 1000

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
export type Target = { task_session_id: unknown; applied_log_ids: number[]; shown_ids?: number[]; declared_ids?: number[]; answer_tail: string; retrieval_id: unknown; state: RecordState
  task_origin?: string; stretch?: true; at?: number }  // at: a time other than now (a stretch's snapshot record keeps its launcher's answer time); task_origin: a machine turn's own record; stretch: a stretch's record of its launching task (its shown ids, the stretch's tail)
// { taskless: tail } (8.4.23): a task-less answer keeps a FRESH real task's record (only answer_tail follows, kept_past_taskless + state kept) or replaces
// it with an empty one. { tail }: a re-deferral of the same task, only answer_tail follows. A rewritten record goes through pyDumps (a fractional `at`
// reads back as a PyFloat: JSON.stringify would write {"v":..}). Every write redraws the band's vote row (VOTE_STATE).
// Never throws (a failure is a missing target, never a skipped turn end).
// { final: task id }: the end of that task's learn (handlers/turn.ts, one step for every path): a record that still names it as provisional becomes final
// (state only), so a task whose learn skipped, parked or failed its final write is not left without a band row.
// { tail, stretch }: a notification / hand-back stretch of the record's own task: only answer_tail follows (everything else stays), plus the stretch mark
export async function noteTarget($: any, s: Sess, t: Target | { taskless: string } | { tail: string; stretch?: true } | { final: string | null }): Promise<void> {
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
      r = 'tail' in t ? { ...keep, answer_tail: tail, ...(t.stretch ? { stretch: true } : {}) } : held ? { ...keep, answer_tail: tail } : keepIt ? { ...keep, answer_tail: tail, kept_past_taskless: true, state: 'kept' }
        : { task_session_id: null, applied_log_ids: [], at, answer_tail: tail, retrieval_id: null, state: 'final' }
      body = keepIt ? pyDumps(r) : JSON.stringify(r)
    } else {
      const { task_session_id, applied_log_ids, shown_ids, declared_ids, answer_tail, retrieval_id, state, task_origin, stretch } = t
      r = { task_session_id, applied_log_ids, ...(shown_ids ? { shown_ids } : {}), ...(declared_ids ? { declared_ids } : {}), at: num(t.at) ?? at, answer_tail, retrieval_id, state,
        ...(task_origin ? { task_origin } : {}), ...(stretch ? { stretch } : {}) }  // declared_ids: local only (weak rejection); a person's record is byte-identical to before
      body = JSON.stringify(r)
    }
    await writePrivate($, targetFile(s), body).catch(() => {})
    const tsid = typeof r.task_session_id === 'string' ? r.task_session_id : '', votable = Array.isArray(r.applied_log_ids) && r.applied_log_ids.length || Array.isArray(r.shown_ids) && r.shown_ids.length
    await $.state.set(VOTE_STATE, tsid && votable ? `rec:${tsid}:${r.state ?? 'final'}` : '').catch(() => {})
  } catch { /* no target written */ }
}

// ---------- the answer count: what words may vote on ----------
// The MAIN answers that ended since the person's last typed prompt (handlers/prompt.ts resets it: origin composer / bridge / none, not mid-turn, not a
// command, not isMeta, not a declared relay opener). Kept in the session folder, one entry per answer: by = a closed word for what opened its turn
// ('person' for the person's own turn, else the task_origin / origin kind word), task = its task id (null: a turn bound to no task), lessons = its turn had
// a search or shown lessons, rec = it writes its own record (a machine turn with lessons), shown = its shown log ids (the snapshot a stretch of it votes on).
// Not counted: a sub-agent's answer; the person's own turn when it was aborted or made no task (count 0 = exactly as before: aborted / kept record); a
// second answer of a task already counted (its deferred notification turn, a re-deferral); a notification / hand-back STRETCH of a counted task (below).
// No file (no person prompt in this session yet): as before, no count rule. A file that exists but cannot be read, parsed or has the wrong shape is
// 'unreadable' = count unknown: words vote on nothing (count_unreadable); a turn end writes its answer after a marker entry (opener 'unknown'), so the
// count stays at two or more until the next person prompt rewrites the file. The count never fails towards more votes.
// at: when the answer ended (seconds; a stretch's snapshot record keeps it). aliases: stretch task id -> the counted task it continues (a stretch of that
// stretch resolves through it: a chain of stretches of one counted task is one answer).
export type Answer = { by: string; task: string | null; lessons: boolean; rec: boolean; shown?: number[]; at?: number }
export type Count = { answers: Answer[]; aliases: Record<string, string> }
const answersFile = (s: { sdir: string }) => `${s.sdir}/answers-since-prompt.json`
export const ANSWERS_MAX = 50  // ponytail: a bound for the file; past it the oldest go (any count >= 2 already votes nothing)
export async function readCount($: any, s: { sdir: string }): Promise<Count | undefined | 'unreadable'> {
  const f = answersFile(s)
  let exists: boolean
  try { exists = !!(await $.fs.exists(f)) } catch { return 'unreadable' }  // a failing check is no proof the file is missing
  if (!exists) return undefined
  let r: any
  try { r = pyLoads(String(await $.fs.read(f))) } catch { return 'unreadable' }
  if (!r || typeof r !== 'object' || Array.isArray(r) || !Array.isArray(r.answers)) return 'unreadable'
  const al = r.aliases && typeof r.aliases === 'object' && !Array.isArray(r.aliases) ? Object.fromEntries(Object.entries(r.aliases).filter(([, v]) => typeof v === 'string')) as Record<string, string> : {}
  return { answers: r.answers.filter((a: any) => a && typeof a.by === 'string').map(atNumber), aliases: al }
}
// an entry's `at` as a plain number: readJson reads a fractional number as a PyFloat (num); an entry an older build wrote as {"v": ..} is repaired
function atNumber(a: any): Answer {
  const { at: raw, ...rest } = a
  const at = num(raw) ?? (raw && typeof raw === 'object' && typeof raw.v === 'number' ? raw.v : undefined)
  return at !== undefined && Number.isFinite(at) ? { ...rest, at } : rest
}
export async function readAnswers($: any, s: { sdir: string }): Promise<Answer[] | undefined | 'unreadable'> { const c = await readCount($, s); return c === 'unreadable' ? c : c?.answers }
const UNKNOWN: Answer = { by: 'unknown', task: null, lessons: false, rec: false }  // the marker of an unreadable count: it keeps the count at two or more
async function writeCount($: any, s: Sess, c: Count): Promise<void> {  // a declaration: the loader follows $ only into function declarations
  await writePrivate($, answersFile(s), pyDumps({ answers: c.answers.slice(-ANSWERS_MAX), ...(Object.keys(c.aliases).length ? { aliases: c.aliases } : {}) }))  // pyDumps: a fractional `at` stays a number
}
// the count starts again, empty. No write when the file already holds no answers and no aliases (no spawn on every person prompt).
export async function resetAnswers($: any, L: Load, s: Sess): Promise<void> {
  await enqueue(L, answersFile(s), async () => {
    const c = await readCount($, s)
    if (c && c !== 'unreadable' && !c.answers.length && !Object.keys(c.aliases).length) return
    await writeCount($, s, { answers: [], aliases: {} })  // an unreadable file is rewritten too
  }).catch(() => {})
}
// one ended answer: appended, unless its task is already counted. Never throws.
export async function countAnswer($: any, L: Load, s: Sess, a: Answer): Promise<void> {
  await enqueue(L, answersFile(s), async () => {
    const c = await readCount($, s), cur = c === 'unreadable' ? { answers: [UNKNOWN], aliases: {} } : c ?? { answers: [], aliases: {} }  // unreadable: never as if empty
    if (a.task && cur.answers.some(x => x.task === a.task)) return
    await writeCount($, s, { answers: [...cur.answers, a], aliases: cur.aliases })
  }).catch(() => {})
}
// a stretch that continues a counted task: remembered, so a stretch it launches continues the same task. Never throws.
export async function countAlias($: any, L: Load, s: Sess, stretch: string, task: string): Promise<void> {
  await enqueue(L, answersFile(s), async () => {
    const c = await readCount($, s)
    if (c === 'unreadable') return  // nothing to add to: the next person prompt rewrites the file
    const cur = c ?? { answers: [], aliases: {} }
    if (cur.aliases[stretch] === task) return
    await writeCount($, s, { answers: cur.answers, aliases: { ...cur.aliases, [stretch]: task } })
  }).catch(() => {})
}
// an opener word for a row: the closed origin set, 'person', 'relay', else 'other' (never free text)
const openerWord = (w: string) => w === 'person' || w === 'relay' || w === 'unknown' || PROMPT_ORIGIN_KINDS.has(w) ? w : 'other'
// Pure. Why words may NOT vote now (null = they may, on the record as before): several_answers (two or more answers since the person's last prompt: which
// one the words mean cannot be told); one answer that is not the person's: no_lessons (its turn had no search and no lessons: no target, the older record
// is no substitute), no_record (it has lessons but no record of its own: a prompt that may not vote, or a record that names another task now);
// count_unreadable (the count file exists but cannot be read: count unknown).
export type GateReason = 'several_answers' | 'no_lessons' | 'no_record' | 'count_unreadable'
export function answerGate(answers: Answer[] | undefined | 'unreadable', rec: any): { reason: GateReason; count: number | null; openers: string[] } | null {
  if (answers === 'unreadable') return { reason: 'count_unreadable', count: null, openers: [] }
  if (!answers || !answers.length) return null
  const g = (reason: GateReason) => ({ reason, count: answers.length, openers: answers.map(a => openerWord(a.by)) })
  if (answers.length > 1) return g('several_answers')
  const a = answers[0]!
  if (a.by === 'person') return null
  if (!a.lessons) return g('no_lessons')
  return a.rec && a.task && rec?.task_session_id === a.task ? null : g('no_record')
}
// the row of a refused word reaction (text-free: the reason, the count, the opener words)
export async function noteAnswerGate($: any, s: Sess, gate: NonNullable<ReturnType<typeof answerGate>>, interactive: boolean | undefined, reactionId: string): Promise<void> {
  await relLog($, s, { timestamp: await nowIso($), event: 'reaction_skipped', reason: gate.reason, count: gate.count, openers: gate.openers, path: 'typed', reaction_id: reactionId,
    interactive: interactive ?? null, session_id: s.sessionId, source: 'mod' }).catch(() => {})
}

// ---------- the ONE target resolver ----------
// What a reaction can vote on: the record's task, younger than 6 h; the EVIDENCED ids (applied_log_ids, primary), else (8.4.5, only while the server
// advertises vote_scope: today's server books every id in feedback.applied_log_ids as applied) the INJECTED set (shown_ids, consulted lazily: scopeOn null =
// not consulted), else (8.4.3, opts.unresolved and the server capability feedback_unresolved) an unresolved vote without ids, aimed at the record's
// retrieval id (`target`: a UUID of a FRESH record; a record older than six hours takes no vote by words; null = no target). The two callers keep their own rules, by option:
//   key / command (ballot): unresolved false, taskId 'required' (a vote needs a task id; no unresolved path)
//   typed (onRejection):    unresolved = the message is not too long, taskId 'optional' (an unresolved vote without a task id locks 'none:<at>')
export type TargetKind = 'evidenced' | 'shown' | 'unresolved' | 'none'
export type Resolved = { kind: TargetKind; ids: number[]; tsid: string | null; rid?: string; lockKey: string | null; age_s: number | null; state: TargetState
  why?: 'no_record' | 'stale_record' | 'no_ids' | 'no_task_id'; target: string | null; at?: number; fresh: boolean; evidenced: number[]; shownCount: number; scopeOn: boolean | null; tail: string
  kept: boolean; stretch?: boolean }  // kept: the record's kept_past_taskless flag (8.4.23: then a typed reaction is judged by phrase only); stretch: a stretch's record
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
  // a record older than six hours takes no vote by words, retrieval id or not (prev_stale); with no record at all the unresolved vote has no target anyway
  const unresolved = o.unresolved && (fresh ? !ids.length : rec === undefined) && await unresolvedEnabled($, s)
  let kind: TargetKind = ids.length ? (scopeOn === true ? 'shown' : 'evidenced') : unresolved ? 'unresolved' : 'none'
  const why = kind !== 'none' && (o.taskId === 'optional' || tsid) ? undefined : at === undefined ? 'no_record' : !fresh ? 'stale_record' : !ids.length ? 'no_ids' : 'no_task_id'
  if (why) kind = 'none'
  return { kind, ids, tsid, ...(tsid && isUuid(rec?.retrieval_id) ? { rid: rec.retrieval_id } : {}), lockKey: tsid ?? (unresolved ? `none:${at ?? 'none'}` : null),
    age_s: age ?? null, state: stateOf(rec), kept: rec?.kept_past_taskless === true, stretch: rec?.stretch === true,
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
  const voted = !control && t.kind !== 'none' && !!t.tsid && await $.fs.exists(claimDir(s, t.tsid, false)).catch(() => false)  // a weak claim does not count: the person's vote is taken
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
// a prompt / command whose origin is not the person's (lib/text.ts voterOrigin): one row instead of the reaction check, written only where a check
// would otherwise have run (never for the machine kinds skipped before it). Text-free: the origin kind is a closed word or 'other'.
export async function noteReactionSkipped($: any, s: Sess, path: 'typed' | 'command', origin: unknown, interactive: boolean | undefined): Promise<void> {
  await relLog($, s, { timestamp: await nowIso($), event: 'reaction_skipped', reason: 'origin', origin_kind: originKindWord(origin), path,
    interactive: interactive ?? null, session_id: s.sessionId, source: 'mod' }).catch(() => {})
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
  : r === 'claim_error' ? 'ACE: The vote could not be saved (the lock could not be taken); nothing was voted.'
  : 'ACE: Nothing to vote on (no recent answer with patterns).'

// ---------- the intake ----------
// key / command: { L, expectTsid? } (the target is resolved here; expectTsid = the task the band row was drawn for, a record that moved on since is
// 'stale_row'). typed: { s, t, L } = resolveTarget's result for the judged record. One feedback per task across every producer: the claim (mkdir)
// fails closed, never twice. Order: the refusals (vote_refused), the gates (vote_dropped, nothing written; headless and sink keep the claim: the task
// counts as voted, as before), the claim, then the vote STRAIGHT into the queue (io/vote.ts queueVote). A failure after the claim releases it with one
// vote_dropped row (the person can vote again). Key, command and the model paths wait for the queue (the model paths run detached already); the
// phrase path waits at most PHRASE_WAIT_MS. Returns 'ok' (queued), 'pending' (a phrase hand-over past the bound, still running), a Refusal, or
// `dropped:<reason>`. Every row after the hand-over is guarded: nothing keeps the outcome from the caller (the person's answer).
export type Cast = 'ok' | 'pending' | Refusal | `dropped:${string}`
export async function castReaction($: any, d: Detected, from: { L: Load; expectTsid?: string } | { s: Sess; t: Resolved; L?: Load }): Promise<Cast> {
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
  const L = from.L
  const unresolved = t.kind === 'unresolved' && !d.only
  if (!(await $.fs.exists(s.sdir))) return refuseReaction($, s, dd, t, 'session_gone')  // session.end removed it while the model answered (the log is in the project's logs dir)
  if (unresolved && !t.target) return refuseReaction($, s, dd, t, 'no_target')  // 8.4.5: an unresolved vote without a UUID target books nothing on the server
  const weak = d.path === 'model_weak', key = t.lockKey
  const has = (w: boolean) => key ? $.fs.exists(claimDir(s, key, w)).catch(() => false) : Promise.resolve(false)
  if (await has(false) || weak && await has(true)) return refuseReaction($, s, dd, t, 'voted')
  const ids = d.only ?? t.ids, scope = d.only || t.kind === 'shown' ? 'shown' as const : 'evidenced' as const
  const v: Vote = { kind: d.kind, ids, scope, detect_source: ui ? 'ui' : d.path, ...(d.model_conf !== undefined ? { model_conf: d.model_conf } : {}), unresolved, target: t.target,
    tags: { reaction_id: dd.reactionId, path: d.path, task_session_id: t.tsid, ...(t.tsid === null && key ? { lock_key: key } : {}) } }
  // the gates, before anything is written (the same reason words as before)
  const at = t.at, now = await $.clock.now() / 1000
  const gate = L?.interactive === false ? 'headless' : (await $.env.get('ACE_TRACE_SINK'))?.trim() ? 'sink' : (await $.env.get('ACE_TRACE_QUEUE')) === '0' ? 'queue_off'
    : weak && !(await weakRejectionAnnounced($, s)) ? 'weak_rejection_off'
    : !unresolved && !ids.length ? 'no_ids' : !unresolved && !(at !== undefined && now - at < REJECTION_PREV_MAX_AGE_S) ? 'expired'
    : unresolved && !(await unresolvedEnabled($, s)) ? 'unresolved_off' : null
  if (gate && gate !== 'headless' && gate !== 'sink') { await dropVote($, s, v, gate); return `dropped:${gate}` }
  const claim = key ? await claimVote($, claimDir(s, key, weak)) : 'ok'
  if (claim !== 'ok') return refuseReaction($, s, dd, t, claim === 'held' ? 'claim_failed' : 'claim_error')
  if (gate) {  // headless / sink: a vote from there cannot be booked; the claim stays (the task counts as voted)
    await dropVote($, s, v, gate)
    if (!weak) await $.state.set(VOTE_STATE, `voted:${t.tsid}`).catch(() => {})
    return `dropped:${gate}`
  }
  const go = async (): Promise<Cast> => {
    const q = await queueVote($, L, s, v)
    if ('failed' in q) {  // nothing was queued: the claim goes, so the task can be voted on again
      if (key) await rm($, claimDir(s, key, weak))
      await dropVote($, s, v, q.failed, q.qid)
      return `dropped:${q.failed}`
    }
    // the vote is in the queue: no row write below may keep 'ok' from the caller (an awaited clock or log call that rejects)
    try {
      // vote_cast: the person's reaction became a vote, written once its entry exists; vote_queued: the step that joins it to the sender's rows (trace_id)
      await relLog($, s, { timestamp: await nowIso($), event: 'vote_cast', kind: d.kind, path: d.path, detect_source: v.detect_source, ...(ui ? {} : { kept_past_taskless: t.kept }),
        scope, ids: ids.length, ...(unresolved ? { unresolved: true } : {}), reaction_id: dd.reactionId, ...tgtFields(t), ...(d.model_conf !== undefined ? { model_conf: d.model_conf } : {}),
        session_id: s.sessionId, source: 'mod' })
    } catch { /* the row only */ }
    try {
      await relLog($, s, { timestamp: await nowIso($), event: 'vote_queued', when: 'cast', trace_id: q.qid, kind: d.kind, ids: ids.length, scope, detect_source: v.detect_source,
        ...v.tags, session_id: s.sessionId, source: 'mod' })
    } catch { /* the row only */ }
    // every queued STRONG vote (key, command, phrase, model) redraws the band row, which then finds the claim; a weak one leaves it (the person may still vote)
    if (!weak) try { await $.state.set(VOTE_STATE, `voted:${t.tsid}`) } catch { /* the redraw only */ }
    return 'ok'
  }
  if (d.path !== 'phrase') return go()
  return boundedWait($, go(), PHRASE_WAIT_MS)
}
// work, or 'pending' once ms passed on $.clock; the work then goes on alone to its normal end. Never fails open: the bound is $.clock.sleep (a promise:
// a refusing hook rejects it, where a refused $.clock.after only never fires), and a wait that cannot be set (the call throws, answers no promise, or
// rejects) means no wait at all ('pending' at once). Never an unhandled rejection.
export async function boundedWait<T>($: any, work: Promise<T>, ms: number): Promise<T | 'pending'> {
  work.catch(() => {})
  let bound: Promise<'pending'>
  try {
    const p: any = $.clock.sleep(ms)
    bound = p && typeof p.then === 'function' ? Promise.resolve(p).then(() => 'pending' as const, () => 'pending' as const) : Promise.resolve('pending' as const)
  } catch { bound = Promise.resolve('pending' as const) }
  return Promise.race([work, bound])
}

// An atomic exclusive claim (mkdir, the repo's UPDATE_LOCK_SH). ok = this producer holds the task; held = another holds it; error = the spawn failed (no vote, not "already voted").
async function claimVote($: any, dir: string): Promise<'ok' | 'held' | 'error'> {
  const r = await run($, ['/bin/sh', '-c', UPDATE_LOCK_SH, 'sh', dir])
  return !r ? 'error' : r.exitCode === 0 ? 'ok' : 'held'
}
