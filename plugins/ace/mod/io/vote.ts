// 8.4.5 vote surface: the ONE castVote of the band row ([1] helpful / [2] not helpful) and /ace-up /ace-down. It writes the pending vote
// file exactly as the phrase path does (handlers/prompt.ts write: applied_log_ids, at, task_session_id, the judged retrieval_id when a UUID, detect_source), with detect_source
// 'ui', and locks the task (last-downvoted-task: one feedback per task, up or down). No new channel: takeVote hands it to the next main
// trace. Text-free by construction: ids, a task id and a time, never the answer or the prompt.
import { REJECTION_PREV_MAX_AGE_S } from '../lib/evidence'
import { num, pyDumps } from '../lib/pyjson'
import { buildTrace, isUuid } from '../lib/trace'
import { healthMeta } from './health'
import { nowIso, relLog } from './log'
import { UPDATE_LOCK_SH } from '../lib/sh'
import { safeComponent } from '../lib/state'
import { readJson, readText, rm, run, writePrivate } from './fs'
import { interpreter } from './python'
import { type Load, type Sess, ensure, readOrigin, pendingVoteFile, readArm, takeDownvote, takeUpvote, uuid, voteScopeEnabled } from './state'

const VOTE_STATE = { plugin: 'ace', key: 'vote' } as const  // the loader wants the state ref literal in the file that uses it (also ui/band.ts, handlers/turn.ts)
export const lastRecord = (s: Sess) => `${s.sdir}/last-main-applied.json`
export const voteLock = (s: Sess) => `${s.sdir}/last-downvoted-task`
export type Ballot = { s: Sess; ids: number[]; scope: 'evidenced' | 'shown'; tsid: string; tail: string; rid?: string }
export type VoteKind = 'upvote' | 'downvote'

// What can be voted on: the previous main task, younger than 6 h, with a task id, not in the control arm, and ids: the EVIDENCED ones
// (applied_log_ids, primary), else (8.4.5, only while the server advertises vote_scope (io/state.ts voteScopeEnabled: today's server books every id in
// feedback.applied_log_ids as applied) the INJECTED set (shown_ids). A task with nothing injected is never voted on. 'voted' = the task already has its one feedback; null = nothing to vote on.
export async function ballot($: any, L: Load): Promise<Ballot | 'voted' | 'control' | null> {
  const s = await ensure($, L).catch(() => null)
  if (!s) return null
  if ((await readArm($, s))?.arm === 'control') return 'control'  // 8.4.5: nothing was injected in this conversation: the commands say so, the band shows no row
  const rec = await readJson($, lastRecord(s))
  const at = num(rec?.at), tsid = rec?.task_session_id
  if (at === undefined || await $.clock.now() / 1000 - at >= REJECTION_PREV_MAX_AGE_S) return null
  const ints = (v: unknown): number[] => Array.isArray(v) ? v.filter((x: unknown) => Number.isInteger(x)) : []
  const evidenced = ints(rec.applied_log_ids), ids = evidenced.length ? evidenced : await voteScopeEnabled($, s) ? ints(rec.shown_ids) : []
  if (!ids.length || typeof tsid !== 'string' || !tsid) return null
  if ((await readText($, voteLock(s)))?.trim() === tsid && !(await weakPending($, s, tsid))) return 'voted'  // a still-pending weak vote does not count: a strong signal replaces it
  return { s, ids, scope: evidenced.length ? 'evidenced' : 'shown', tsid, tail: typeof rec.answer_tail === 'string' ? rec.answer_tail : '', ...(isUuid(rec.retrieval_id) ? { rid: rec.retrieval_id } : {}) }
}
// ONE feedback per task across EVERY producer (this, and the phrase writers of handlers/prompt.ts): an atomic exclusive claim (mkdir, the
// repo's UPDATE_LOCK_SH) taken BEFORE the pending file is written. Exit 0 = this producer holds the task; anything else (held by another,
// or the spawn failed) = no vote: it fails closed, never twice.
export async function claimVote($: any, s: Sess, key: string): Promise<boolean> {
  const r = await run($, ['/bin/sh', '-c', UPDATE_LOCK_SH, 'sh', `${s.sdir}/vote-claim-${safeComponent(key)}`])
  return !!r && r.exitCode === 0
}
// A STILL-PENDING weak-rejection vote (file not yet taken) of this task: the only vote a strong signal may replace.
async function weakPending($: any, s: Sess, tsid: string): Promise<boolean> {
  const d = await readJson($, pendingVoteFile(s, 'downvote'))
  return d?.detect_source === 'model_weak' && d.task_session_id === tsid
}
// Replaces it: the file is claimed by an atomic rename (a learn that takes it meanwhile wins, then the task counts as voted), removed with its lock and claim dir.
export async function supersedeWeak($: any, s: Sess, tsid: string | null | undefined): Promise<boolean> {
  if (!tsid || !(await weakPending($, s, tsid))) return false
  // the name is one the claim sweep knows (sweepClaims): a leftover of a crash is removed there once stale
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
export async function dropOpposite($: any, s: Sess, kind: VoteKind, tsid: string | null | undefined): Promise<void> {
  const f = pendingVoteFile(s, kind === 'upvote' ? 'downvote' : 'upvote')
  if (tsid && (await readJson($, f))?.task_session_id === tsid) await rm($, f)
}
// expectTsid: the task the caller RENDERED (the band row); a record that moved on since (the next task's Stop) is 'stale', never voted on.
export async function castVote($: any, L: Load, kind: VoteKind, expectTsid?: string): Promise<'ok' | 'voted' | 'none' | 'stale' | 'control'> {
  const b = await ballot($, L)
  if (b === 'control') return 'control'
  if (b === 'voted') return 'voted'
  if (!b) return 'none'
  if (expectTsid !== undefined && b.tsid !== expectTsid) return 'stale'
  await supersedeWeak($, b.s, b.tsid)
  if (!(await claimVote($, b.s, b.tsid))) return 'voted'
  await dropOpposite($, b.s, kind, b.tsid)
  await writePrivate($, pendingVoteFile(b.s, kind), JSON.stringify({ applied_log_ids: b.ids, at: await $.clock.now() / 1000, task_session_id: b.tsid, ...(b.rid ? { retrieval_id: b.rid } : {}), ...(b.scope === 'shown' ? { vote_scope: 'shown' } : {}), detect_source: 'ui' }))
  await writePrivate($, voteLock(b.s), b.tsid)  // not swallowed: the phrase path reads this file
  await relLog($, b.s, { timestamp: await nowIso($), event: 'vote_cast', kind, detect_source: 'ui', scope: b.scope, ids: b.ids.length, session_id: b.s.sessionId, source: 'mod' }).catch(() => {})
  await $.state.set(VOTE_STATE, `voted:${b.tsid}`).catch(() => {})  // the row draws again and finds its lock
  return 'ok'
}

// session.end: a pending vote must not die with the session dir. It becomes a QUEUED feedback trace through the trace queue the learn
// already uses (the park path: ace_trace_queue.py --enqueue, replayed by the next good learn of any session): no new channel. The trace
// is the feedback only: no tools, no answer, no prompt. takeVote keeps every rule (6 h, ids) and CLAIMS the file by an atomic rename, so a
// learn in flight and this flush never both deliver it; one feedback per trace: a downvote wins and a waiting upvote is dropped.
// The claimed file is the durable artifact: it is deleted only after the queue entry is seen to exist (the script exits 0 also when it only
// logged learn_lost, e.g. ACE_TRACE_QUEUE=0). On any failure it is moved to the project dir (outlives the session dir) and the next flush
// retries it while it is still < 6 h; the log row names the failure class only. ACE_TRACE_SINK set: nothing is sent anywhere, no flush.
// ONE hand-over to the trace queue for every producer (the learn's park and launcher-reclaim paths, the session.end flush): run `--enqueue` and VERIFY that
// the entry file exists. The script exits 0 also when it queued nothing (queue off, invalid meta, maybe_sent); it can time out after the entry was written
// (then the entry counts: no double send). exit0 = the script's own verdict (callers keep their learn_lost rows on it), entry = what counts as sent.
export async function enqueueVerified($: any, s: Sess, python: string, utils: string, file: string, queue: string, qid: string): Promise<{ exit0: boolean; entry: boolean }> {
  if (!python.trim()) return { exit0: false, entry: false }  // no Python >= 3.10: nothing can be queued (the caller logs learn_lost)
  const q = await run($, [python.trim(), '-I', `${utils}/ace_trace_queue.py`, '--enqueue', file, queue], { timeoutMs: 5000 })
  const entry = await $.fs.exists(`${s.root}/trace-queue/${qid}.json`).catch(() => false)
  return { exit0: !!q && q.exitCode === 0, entry }
}
export const unsentVote = (s: Sess, kind: VoteKind) => `${s.pdir}/unsent-vote-${kind}.json`
// 8.4.6 orphan sweep (also the S3 stop claims, below): a claimed vote (takeVote keep: pending-<kind>.json.claim-<ms>-<uuid>) whose holder died before settling it (crash,
// kill, reload mid-learn) would sit in its session dir forever. Older than the learn lock (handlers/session.ts LEARN_LOCK_MS: a live learn
// has settled by then) it is parked in the project dir like a failed flush, and the restore below re-sends it. The atomic `mv -n` to an own
// slot name is the claim: a second sweeper (or a second flush) finds nothing. A pre-8.4.6 claim name has no time: its mtime decides.
// A holder that sent the trace but died before settle: the re-send is a new trace under a fresh key, so that vote can be booked twice (CHANGELOG 8.4.6 Known limits).
const CLAIM_STALE_MS = 600_000
async function sweepClaims($: any, s: Sess): Promise<void> {
  const now = await $.clock.now(), root = `${s.pdir}/sessions`
  for (const d of await $.fs.list(root).catch(() => []) as any[])
    for (const e of await $.fs.list(`${root}/${d.name}`).catch(() => []) as any[]) {
      const sup = /^pending-(?:downvote|upvote)\.json\.superseded-(\d+)-/.exec(e.name)  // a replaced weak vote whose remover died: gone once stale, never sent
      if (sup && now - Number(sup[1]) >= CLAIM_STALE_MS) { await rm($, `${root}/${d.name}/${e.name}`); continue }
      const m = /^pending-(downvote|upvote)\.json\.claim-(?:(\d+)-)?(.*)$/.exec(e.name)
      if (!m || !(now - (m[2] ? Number(m[2]) : e.mtimeMs ?? now) >= CLAIM_STALE_MS)) continue
      const src = `${root}/${d.name}/${e.name}`, dst = `${s.pdir}/unsent-vote-${m[1]}-${uuid()}.json`
      const mv = await run($, ['mv', '-n', src, dst])
      if (mv?.exitCode !== 0 || await $.fs.exists(src).catch(() => true)) continue
      // 8.4.6: the producers store the judged task's retrieval id in the vote; a vote without one (written before 8.4.6) takes it from the
      // ORIGINATING session's record of THAT task (the restoring session's own record is another task). Written after the move: only the claim owner writes.
      try {
        const v = await readJson($, dst), rec = await readJson($, `${root}/${d.name}/last-main-applied.json`)
        const rid = v && !isUuid(v.retrieval_id) && typeof v.task_session_id === 'string' && v.task_session_id && rec?.task_session_id === v.task_session_id
          && typeof rec.retrieval_id === 'string' && rec.retrieval_id ? rec.retrieval_id : undefined
        if (rid) await writePrivate($, dst, pyDumps({ ...v, retrieval_id: rid }))
      } catch { /* the vote still goes, without the link */ }
      await relLog($, s, { timestamp: await nowIso($), event: 'vote_reclaimed', kind: m[1], session_id: s.sessionId, source: 'mod' }).catch(() => {})
    }
}
export async function flushVote($: any, L: Load, s: Sess): Promise<boolean> {
  if ((await $.env.get('ACE_TRACE_SINK'))?.trim()) return false
  await sweepClaims($, s)
  const parked: any[] = await $.fs.list(s.pdir).catch(() => [])
  for (const k of ['downvote', 'upvote'] as const)  // a vote an earlier session could not queue: back into this session's pending slot (one per flush; the rest wait for the next)
    if (!(await $.fs.exists(pendingVoteFile(s, k)).catch(() => false))) {
      const f = parked.map(e => e.name as string).filter(n => n === `unsent-vote-${k}.json` || (n.startsWith(`unsent-vote-${k}-`) && n.endsWith('.json'))).sort()[0]
      if (!f) continue
      // `mv -n` exits 0 also when a fresh vote took the slot meanwhile: then the parked vote stays where it is (the next flush), and the
      // restore writes nothing: the slot holds a vote it does not own
      await run($, ['mv', '-n', `${s.pdir}/${f}`, pendingVoteFile(s, k)])
    }
  const dv = await takeDownvote($, s, undefined, true)
  const uv = dv ? undefined : await takeUpvote($, s, undefined, true)
  // one feedback per TASK: a downvote beats a waiting upvote of the same task. An upvote of ANOTHER task (a restored older downvote) is not its to delete: it is parked for the next flush.
  if (dv && await $.fs.exists(pendingVoteFile(s, 'upvote')).catch(() => false)) {
    const w = await readJson($, pendingVoteFile(s, 'upvote'))
    const same = (typeof w?.task_session_id === 'string' && w.task_session_id ? w.task_session_id : undefined) === dv.task_session_id
    if (same) { await rm($, pendingVoteFile(s, 'upvote')); await relLog($, s, { timestamp: await nowIso($), event: 'vote_dropped', kind: 'upvote', reason: 'superseded_by_downvote', session_id: s.sessionId, source: 'mod' }) }
    else await run($, ['mv', '-n', pendingVoteFile(s, 'upvote'), `${s.pdir}/unsent-vote-upvote-${uuid()}.json`])
  }
  const v = dv ?? uv
  if (!v) return false
  const kind: VoteKind = dv ? 'downvote' : 'upvote'
  const claimed = v.claimed!
  let rid: string | undefined, kept: any
  const fail = async (why: string, qid?: string): Promise<false> => {
    // durable: the next flush retries. The retrieval id travels inside the file; a taken slot never loses the vote (own slot name)
    let moved = false
    try {
      if (rid && kept && !kept.retrieval_id) await writePrivate($, claimed, pyDumps({ ...kept, retrieval_id: rid })).catch(() => {})
      const slot = await $.fs.exists(unsentVote(s, kind)).catch(() => false) ? `${s.pdir}/unsent-vote-${kind}-${uuid()}.json` : unsentVote(s, kind)
      const mv = await run($, ['mv', '-n', claimed, slot])
      moved = !!mv && mv.exitCode === 0 && !(await $.fs.exists(claimed).catch(() => false))
      // last resort when the project dir refused it: the session's own pending slot (the claimed file stays if even that fails)
      if (!moved) await run($, ['mv', '-n', claimed, pendingVoteFile(s, kind)])
    } catch { /* logged below */ }
    await relLog($, s, { timestamp: await nowIso($), event: 'vote_dropped', kind, reason: 'flush_failed', parked: moved, why, trace_id: qid ?? null, session_id: s.sessionId, source: 'mod' }).catch(() => {})
    return false
  }
  try {
  const rec = await readJson($, lastRecord(s))
  kept = await readJson($, claimed)
  const tsid = v.task_session_id ?? (typeof rec?.task_session_id === 'string' && rec.task_session_id ? rec.task_session_id : undefined)
  // 8.4.6: the retrieval id stored in the vote (by its producer, from the judged record) wins; else the record of THAT task only
  rid = isUuid(kept?.retrieval_id) ? kept.retrieval_id
    : rec?.task_session_id === tsid && typeof rec?.retrieval_id === 'string' && rec.retrieval_id ? rec.retrieval_id : undefined
  if (!(v.ids.length || v.unresolved)) { await rm($, claimed); return false }
  // server ruling: a feedback-only trace must not link to the voted task's search or trace (its search would be booked COLD, the task's
  // WARM credit lost): no top-level retrieval_id / session_id / task_session_id / conversation_id / agent ids / render_* here, the retrieval id
  // only inside feedback (HOT booking). Envelope that remains: task, trajectory [], result, playbook_used [], applied_log_ids [],
  // agent_type, chain, evidence_source, effort_*, metadata.mod_health (counts), feedback.
  const { trace } = buildTrace({ userPrompt: '', tools: [], answer: '', playbookUsed: [], agentType: 'main', appliedLogIds: [],
    ...(dv ? { downvote: dv.ids, downvoteDetect: dv } : { upvote: uv!.ids, upvoteDetect: uv }), voteScopeOn: await voteScopeEnabled($, s),
    // the server's headless gate runs on the feedback-only path too: the session's real flag and human prompt count, as buildTrace gets them in handlers/turn.ts
    interactive: L.interactive, ...await readOrigin($, s).catch(() => ({})), effort: await $.env.get('CLAUDE_EFFORT') || 'normal',
    pluginVersion: s.clientId.slice(s.clientId.lastIndexOf('/') + 1), modHealth: healthMeta(L), evidenceSource: 'none',
    promptAt: Number(num(kept?.at)) > 0 ? new Date(Number(num(kept.at)) * 1000).toISOString() : undefined })  // 8.4.22: when the person voted
  if (rid && trace.feedback && !trace.feedback.unresolved) trace.feedback.retrieval_id = rid
  const qid = uuid(), traceFile = `${s.root}/tmp/ace-trace-${qid}.json`
  try { await writePrivate($, traceFile, pyDumps(trace)) } catch { return fail('trace_write', qid) }
  const python = (await interpreter($, s.root)) ?? ''
  const utils = `${$.plugin.root}/shared-hooks/utils`
  const queue = pyDumps({ id: qid, root: s.root, utils, log: `${s.logs}/ace-relevance.jsonl`, cwd: s.logRoot, on: (await $.env.get('ACE_TRACE_QUEUE')) !== '0',
    meta: { org: s.org ?? null, project: s.project, retrieval_id: null,  // the replay passes meta.retrieval_id as a flag: never set
      applied_log_ids: [], hook: 'SessionEnd', agent_type: 'main', session_id: s.sessionId } })
  if (!python.trim()) { await rm($, traceFile); return fail('no_python', qid) }  // no interpreter: nothing can be queued; the vote stays parked by `fail`
  const q = await enqueueVerified($, s, python, utils, traceFile, queue, qid)
  await rm($, traceFile)
  if (!q.entry) return fail(q.exit0 ? 'no_queue_entry' : 'enqueue_failed', qid)  // exit 0 without an entry (queue off, rejected meta) is no delivery
  await rm($, claimed)
  await relLog($, s, { timestamp: await nowIso($), event: 'vote_flushed', kind, ids: v.ids.length, detect_source: trace.feedback?.detect_source ?? null,
    queued: true, trace_id: qid, session_id: s.sessionId, source: 'mod' })
  return true
  } catch { return fail('exception') }
}

// A pending vote taken by a learn (keep = true: its claimed file stays) is settled after the send. ok (the trace was written, launched or is in
// the queue): the file goes and vote_consumed is logged. Not ok: it goes back to the pending slot (the next send carries it) and the claim lock of
// its task is released, so a re-vote on that task is possible. A newer pending vote that took the slot meanwhile keeps it, and this one is
// parked in the project dir under its own name (the session.end flush restores it); it is never deleted (a failed park leaves the claim for the sweep).
export async function settleVote($: any, s: Sess, kind: VoteKind, v: { claimed?: string; ids: number[]; task_session_id?: string; detect_source?: unknown }, ok: boolean): Promise<void> {
  const row = async (event: string, x: Record<string, unknown>) => { await relLog($, s, { timestamp: await nowIso($), event, kind, ...x, session_id: s.sessionId, source: 'mod' }).catch(() => {}) }
  if (!v.claimed) return
  if (ok) { await rm($, v.claimed); await row('vote_consumed', { ids: v.ids.length, detect_source: v.detect_source ?? null }); return }
  const slot = pendingVoteFile(s, kind)
  let parked = false
  if (await $.fs.exists(slot).catch(() => false)) {
    const mv = await run($, ['mv', '-n', v.claimed, `${s.pdir}/unsent-vote-${kind}-${uuid()}.json`])
    parked = !!mv && mv.exitCode === 0 && !(await $.fs.exists(v.claimed).catch(() => true))
  } else await run($, ['mv', '-n', v.claimed, slot])
  if (v.task_session_id && (await readText($, voteLock(s)))?.trim() === v.task_session_id) await rm($, voteLock(s))
  if (v.task_session_id) await rm($, `${s.sdir}/vote-claim-${safeComponent(v.task_session_id)}`)
  await row('vote_kept', { reason: 'send_failed', parked })
}
