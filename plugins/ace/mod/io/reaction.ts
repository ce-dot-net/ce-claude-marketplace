// The ONE intake of a person's reaction to the previous main task, and the ONE writer / reader of its target record.
// Five paths: a band key (ui/band.ts), /ace-up /ace-down (commands/vote.ts), a phrase, the model and the weak model verdict (handlers/prompt.ts:
// detection stays there). castReaction runs the shared steps of all five: session dir, no-target drop, lock, atomic claim, a strong vote replacing a
// pending weak one, the opposite vote of the same task dropped, the pending vote file, the lock, one log row. takeVote (io/state.ts) hands the file
// to the next main trace: no new channel. Text-free: ids, a task id, a time; the log rows carry counts, booleans, ids and fixed words only.
import { REJECTION_PREV_MAX_AGE_S } from '../lib/evidence'
import { num, pyDumps } from '../lib/pyjson'
import { isUuid } from '../lib/trace'
import { UPDATE_LOCK_SH } from '../lib/sh'
import { safeComponent } from '../lib/state'
import { nowIso, relLog } from './log'
import { readJson, readText, rm, run, writePrivate } from './fs'
import { type Load, type Sess, ensure, pendingVoteFile, readArm, uuid, voteScopeEnabled } from './state'

const VOTE_STATE = { plugin: 'ace', key: 'vote' } as const  // the loader wants the state ref literal in the file that uses it (also ui/band.ts, handlers/turn.ts)
export type VoteKind = 'upvote' | 'downvote'
export type Path = 'key' | 'command' | 'phrase' | 'model' | 'model_weak'
export type Refusal = 'voted' | 'stale' | 'none' | 'control' | 'session_gone' | 'no_target' | 'claim_failed'
export const voteLock = (s: Sess) => `${s.sdir}/last-downvoted-task`  // name kept (8.3.0): it locks up- and downvote alike

// ---------- the target: last-main-applied.json, the previous main task a reaction answers ----------
const targetFile = (s: { sdir: string }) => `${s.sdir}/last-main-applied.json`
export function readTarget($: any, s: { sdir: string }): Promise<any> { return readJson($, targetFile(s)) }
export type Target = { task_session_id: unknown; applied_log_ids: number[]; shown_ids?: number[]; applied_evidence?: Record<string, unknown>; answer_tail: string; retrieval_id: unknown }
// { taskless: <answer tail> } (8.4.23): a task-less answer keeps a FRESH real task's record (only answer_tail follows, marked kept_past_taskless) or
// replaces it with an empty one. The kept record goes through pyDumps: a fractional `at` reads back as a PyFloat (JSON.stringify would write {"v":..}).
export async function noteTarget($: any, s: Sess, t: Target | { taskless: string }): Promise<void> {
  const at = await $.clock.now() / 1000
  if ('taskless' in t) {
    const keep = await readTarget($, s), keepAt = num(keep?.at)
    const keepIt = typeof keep?.task_session_id === 'string' && keep.task_session_id !== '' && keepAt !== undefined && at - keepAt < REJECTION_PREV_MAX_AGE_S
    await writePrivate($, targetFile(s), keepIt ? pyDumps({ ...keep, answer_tail: t.taskless, kept_past_taskless: true })
      : JSON.stringify({ task_session_id: null, applied_log_ids: [], at, answer_tail: t.taskless, retrieval_id: null })).catch(() => {})
    return
  }
  const { task_session_id, applied_log_ids, shown_ids, applied_evidence, answer_tail, retrieval_id } = t
  await writePrivate($, targetFile(s), JSON.stringify({ task_session_id, applied_log_ids, ...(shown_ids ? { shown_ids } : {}), ...(applied_evidence ? { applied_evidence } : {}), at, answer_tail, retrieval_id })).catch(() => {})
}

// What a key / command can vote on: the previous main task, younger than 6 h, with a task id, not in the control arm, and ids: the EVIDENCED ones
// (applied_log_ids, primary), else (8.4.5, only while the server advertises vote_scope (io/state.ts voteScopeEnabled: today's server books every id in
// feedback.applied_log_ids as applied) the INJECTED set (shown_ids). A task with nothing injected is never voted on. 'voted' = the task already has its one feedback; null = nothing to vote on.
export type Ballot = { s: Sess; ids: number[]; scope: 'evidenced' | 'shown'; tsid: string; tail: string; rid?: string }
export async function ballot($: any, L: Load): Promise<Ballot | 'voted' | 'control' | null> {
  const s = await ensure($, L).catch(() => null)
  if (!s) return null
  if ((await readArm($, s))?.arm === 'control') return 'control'  // 8.4.5: nothing was injected in this conversation: the commands say so, the band shows no row
  const rec = await readTarget($, s)
  const at = num(rec?.at), tsid = rec?.task_session_id
  if (at === undefined || await $.clock.now() / 1000 - at >= REJECTION_PREV_MAX_AGE_S) return null
  const ints = (v: unknown): number[] => Array.isArray(v) ? v.filter((x: unknown) => Number.isInteger(x)) : []
  const evidenced = ints(rec.applied_log_ids), ids = evidenced.length ? evidenced : await voteScopeEnabled($, s) ? ints(rec.shown_ids) : []
  if (!ids.length || typeof tsid !== 'string' || !tsid) return null
  if ((await readText($, voteLock(s)))?.trim() === tsid && !(await weakPending($, s, tsid))) return 'voted'  // a still-pending weak vote does not count: a strong signal replaces it
  return { s, ids, scope: evidenced.length ? 'evidenced' : 'shown', tsid, tail: typeof rec.answer_tail === 'string' ? rec.answer_tail : '', ...(isUuid(rec.retrieval_id) ? { rid: rec.retrieval_id } : {}) }
}

// ---------- the intake ----------
// What a detector found (handlers/prompt.ts): the ids, the judged task, its lock key ('none:<at>' for an unresolved vote without a task id), the judged
// record's retrieval id (a UUID), the model's confidence; unresolved: the vote goes out without ids, aimed at target (null = no target: refused).
export type Found = { s: Sess; ids: number[]; scope: 'evidenced' | 'shown'; tsid: string | null; lockKey: string | null; rid?: string; model_conf?: number; unresolved?: { target: string | null }; kept?: boolean }
// key / command: { L, expectTsid? } (the target is read here; expectTsid = the task the band row was drawn for, a record that moved on since is 'stale').
// One feedback per task across every producer: the atomic claim (mkdir) is taken BEFORE the pending file is written; it fails closed, never twice.
export async function castReaction($: any, kind: VoteKind, path: Path, from: { L: Load; expectTsid?: string } | Found): Promise<'ok' | Refusal> {
  const ui = 'L' in from
  let f: Found
  if (ui) {
    const s0 = await ensure($, from.L).catch(() => null)
    if (!s0) return 'none'  // no session: nothing to vote on, and nowhere to log
    const b = await ballot($, from.L)
    const why: Refusal | null = b === 'control' || b === 'voted' ? b : !b ? 'none' : from.expectTsid !== undefined && b.tsid !== from.expectTsid ? 'stale' : null
    if (why || !b || typeof b === 'string') return refuse($, s0, kind, path, why ?? 'none')
    f = { s: b.s, ids: b.ids, scope: b.scope, tsid: b.tsid, lockKey: b.tsid, rid: b.rid }
  } else f = from
  const s = f.s
  if (!(await $.fs.exists(s.sdir))) return refuse($, s, kind, path, 'session_gone')  // session.end removed it while the model answered (the log is in the project's logs dir)
  if (f.unresolved && !f.unresolved.target) return refuse($, s, kind, path, 'no_target')  // 8.4.5: an unresolved vote without a UUID target books nothing on the server
  if (path !== 'model_weak') await supersedeWeak($, s, f.tsid)  // a strong vote replaces a still-pending weak one of the same task
  if (f.lockKey && (await readText($, voteLock(s)))?.trim() === f.lockKey) return refuse($, s, kind, path, 'voted')
  if (f.lockKey && !(await claimVote($, s, f.lockKey))) return refuse($, s, kind, path, 'claim_failed')
  await dropOpposite($, s, kind, f.tsid)
  const at = await $.clock.now() / 1000, shown = f.scope === 'shown' ? { vote_scope: 'shown' } : {}, rid = f.rid ? { retrieval_id: f.rid } : {}
  // the key order of each path as before this module (golden: tests/reaction.test.ts)
  await writePrivate($, pendingVoteFile(s, kind), JSON.stringify(ui ? { applied_log_ids: f.ids, at, task_session_id: f.tsid, ...rid, ...shown, detect_source: 'ui' }
    : { applied_log_ids: f.ids, ...shown, at, task_session_id: f.tsid, ...rid, detect_source: path, ...(f.model_conf !== undefined ? { model_conf: f.model_conf } : {}),
      ...(f.unresolved ? { unresolved: true, target_retrieval_id: f.unresolved.target } : {}) }))
  if (f.lockKey) await writePrivate($, voteLock(s), f.lockKey)  // not swallowed: every producer reads this file
  await relLog($, s, { timestamp: await nowIso($), event: 'vote_cast', kind, path, detect_source: ui ? 'ui' : path, ...(ui ? {} : { kept_past_taskless: !!f.kept }),
    scope: f.scope, ids: f.ids.length, ...(f.unresolved ? { unresolved: true } : {}), session_id: s.sessionId, source: 'mod' }).catch(() => {})
  if (ui) await $.state.set(VOTE_STATE, `voted:${f.tsid}`).catch(() => {})  // the row draws again and finds its lock
  return 'ok'
}
async function refuse($: any, s: Sess, kind: VoteKind, path: Path, reason: Refusal): Promise<Refusal> {
  await relLog($, s, { timestamp: await nowIso($), event: 'vote_refused', kind, path, reason, session_id: s.sessionId, source: 'mod' }).catch(() => {})
  return reason
}
// The words for a refusal, shared by the band toast and the commands.
export const refusalText = (r: Refusal): string => r === 'control' ? 'ACE: no vote in this session (control group)'
  : r === 'voted' || r === 'claim_failed' ? 'ACE: Already voted on this task.'
  : r === 'stale' ? 'ACE: This answer is no longer the latest; nothing was voted.'
  : 'ACE: Nothing to vote on (no recent answer with patterns).'

// An atomic exclusive claim (mkdir, the repo's UPDATE_LOCK_SH). Exit 0 = this producer holds the task; anything else (held by another, or the spawn failed) = no vote.
async function claimVote($: any, s: Sess, key: string): Promise<boolean> {
  const r = await run($, ['/bin/sh', '-c', UPDATE_LOCK_SH, 'sh', `${s.sdir}/vote-claim-${safeComponent(key)}`])
  return !!r && r.exitCode === 0
}
// A STILL-PENDING weak-rejection vote (file not yet taken) of this task: the only vote a strong signal may replace.
async function weakPending($: any, s: Sess, tsid: string): Promise<boolean> {
  const d = await readJson($, pendingVoteFile(s, 'downvote'))
  return d?.detect_source === 'model_weak' && d.task_session_id === tsid
}
// Replaces it: the file is claimed by an atomic rename (a learn that takes it meanwhile wins, then the task counts as voted), removed with its lock and claim dir.
async function supersedeWeak($: any, s: Sess, tsid: string | null | undefined): Promise<boolean> {
  if (!tsid || !(await weakPending($, s, tsid))) return false
  // the name is one the claim sweep knows (io/vote.ts sweepClaims): a leftover of a crash is removed there once stale
  const f = pendingVoteFile(s, 'downvote'), t = `${f}.superseded-${Math.floor(await $.clock.now())}-${uuid()}`
  const mv = await run($, ['mv', '-n', f, t])
  if (!mv || mv.exitCode !== 0 || await $.fs.exists(f).catch(() => true)) return false
  const d = await readJson($, t)
  if (d?.detect_source !== 'model_weak' || d.task_session_id !== tsid) { await run($, ['mv', '-n', t, f]); return false }  // not what the check saw (another writer's strong vote): put back untouched
  // lock and claim first: a crash after this leaves a vote-less task that can vote again, never a locked one
  if ((await readText($, voteLock(s)))?.trim() === tsid) await rm($, voteLock(s))
  await rm($, `${s.sdir}/vote-claim-${safeComponent(tsid)}`)
  await rm($, t)
  await relLog($, s, { timestamp: await nowIso($), event: 'vote_dropped', kind: 'downvote', reason: 'superseded_by_strong', detect_source: 'model_weak', session_id: s.sessionId, source: 'mod' }).catch(() => {})
  return true
}
// A new vote of one kind replaces a pending vote of the OTHER kind for the same task (one feedback per task: a vote put back by a failed send released its lock).
async function dropOpposite($: any, s: Sess, kind: VoteKind, tsid: string | null | undefined): Promise<void> {
  const f = pendingVoteFile(s, kind === 'upvote' ? 'downvote' : 'upvote')
  if (tsid && (await readJson($, f))?.task_session_id === tsid) await rm($, f)
}
