// The pending vote's way out: the session.end flush, the orphan sweep and the settle after a learn's send. The vote is written by io/reaction.ts
// castReaction (every producer), its target record read through io/reaction.ts readTarget. Text-free: ids, a task id and a time.
import { num, pyDumps } from '../lib/pyjson'
import { REJECTION_PREV_MAX_AGE_S } from '../lib/evidence'
import { buildTrace, isUuid } from '../lib/trace'
import { healthMeta } from './health'
import { nowIso, relLog } from './log'
import { safeComponent } from '../lib/state'
import { readJson, readText, rm, run, writePrivate } from './fs'
import { interpreter } from './python'
import { type VoteKind, readTarget, voteLock } from './reaction'
import { type Load, type Sess, readOrigin, pendingVoteFile, takeDownvote, takeUpvote, uuid, voteScopeEnabled, voteTags } from './state'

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
        const v = await readJson($, dst), rec = await readTarget($, { sdir: `${root}/${d.name}` })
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
    if (same) { await rm($, pendingVoteFile(s, 'upvote')); await relLog($, s, { timestamp: await nowIso($), event: 'vote_dropped', kind: 'upvote', reason: 'superseded_by_downvote', ...voteTags(w), session_id: s.sessionId, source: 'mod' }) }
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
    await relLog($, s, { timestamp: await nowIso($), event: 'vote_dropped', kind, reason: 'flush_failed', parked: moved, why, trace_id: qid ?? null, ...v.tags, session_id: s.sessionId, source: 'mod' }).catch(() => {})
    return false
  }
  try {
  const rec = await readTarget($, s)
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
    pluginVersion: s.clientId.slice(s.clientId.lastIndexOf('/') + 1), modHealth: healthMeta(L), evidenceSource: 'none' })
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
    queued: true, trace_id: qid, ...v.tags, session_id: s.sessionId, source: 'mod' })
  return true
  } catch { return fail('exception') }
}

// A pending vote taken by a learn (keep = true: its claimed file stays) is settled after the send. ok (the trace was written, launched or is in
// the queue): the file goes and vote_consumed is logged. Not ok: it goes back to the pending slot (the next send carries it) and the claim lock of
// its task is released, so a re-vote on that task is possible. A newer pending vote that took the slot meanwhile keeps it, and this one is
// parked in the project dir under its own name (the session.end flush restores it); it is never deleted (a failed park leaves the claim for the sweep).
// carrierTsid: the task of the trace that carried it (carried_by_own_task: the voted task's own trace, e.g. its deferred learn)
export async function settleVote($: any, s: Sess, kind: VoteKind, v: { claimed?: string; ids: number[]; task_session_id?: string; detect_source?: unknown; tags?: Record<string, unknown> }, ok: boolean, carrierTsid?: string): Promise<void> {
  const row = async (event: string, x: Record<string, unknown>) => { await relLog($, s, { timestamp: await nowIso($), event, kind, ...x, ...(v.tags ?? {}), session_id: s.sessionId, source: 'mod' }).catch(() => {}) }
  if (!v.claimed) return
  if (ok) { await rm($, v.claimed); await row('vote_consumed', { ids: v.ids.length, detect_source: v.detect_source ?? null, carried_by_own_task: !!carrierTsid && v.task_session_id === carrierTsid }); return }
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

// A pending vote never ends without a row. expireVotes (every main turn end): a vote 6 h old or more is removed with vote_dropped reason expired (takeVote
// would drop it at the next learn, but a session whose turns are deferred or skipped may never learn). Never throws.
// round 11: it CLAIMS first (`mv -n` to a claim name, as takeVote): the claimed content decides; a younger one (a fresh cast slipped in) goes back, no row;
// a failed claim (another consumer took it) writes no row. One expired row per vote really dropped. A younger one that cannot go back (a second cast took
// the slot meanwhile) is dropped as displaced: one row, and its task's vote lock and claim are released (as settleVote does), so that task can vote again.
async function isOld($: any, d: any): Promise<boolean> { const at = num(d?.at); return d !== undefined && at !== undefined && await $.clock.now() / 1000 - at >= REJECTION_PREV_MAX_AGE_S }
export async function expireVotes($: any, s: Sess): Promise<void> {
  for (const kind of ['downvote', 'upvote'] as const) {
    try {
      const f = pendingVoteFile(s, kind)
      if (!await isOld($, await readJson($, f))) continue
      const claimed = `${f}.claim-${Math.floor(await $.clock.now())}-${uuid()}`
      const mv = await run($, ['mv', '-n', f, claimed])
      if (!mv || mv.exitCode !== 0 || !await $.fs.exists(claimed).catch(() => false)) continue
      const d = await readJson($, claimed)
      if (!await isOld($, d)) {
        await run($, ['mv', '-n', claimed, f])
        if (await $.fs.exists(claimed).catch(() => false)) {  // the slot took a newer cast meanwhile: the newest vote wins, this one is dropped with its row
          await rm($, claimed)
          const tsid = typeof d?.task_session_id === 'string' && d.task_session_id ? d.task_session_id : undefined
          if (tsid && (await readText($, voteLock(s)))?.trim() === tsid) await rm($, voteLock(s))
          if (tsid) await rm($, `${s.sdir}/vote-claim-${safeComponent(tsid)}`)
          await relLog($, s, { timestamp: await nowIso($), event: 'vote_dropped', kind, reason: 'displaced', ...voteTags(d), session_id: s.sessionId, source: 'mod' }).catch(() => {})
        }
        continue
      }
      await rm($, claimed)
      await relLog($, s, { timestamp: await nowIso($), event: 'vote_dropped', kind, reason: 'expired', ...voteTags(d), session_id: s.sessionId, source: 'mod' }).catch(() => {})
    } catch { /* never breaks a turn end */ }
  }
}
// a session folder about to be removed (session end: folder_removed; the start-up sweep of old folders: orphaned): one vote_dropped row per pending
// vote file still in it. votesInFolder reads them (before the rm: they go with the folder), noteVotes writes the rows (session end: only once the rm
// exited 0). Never throws.
export async function votesInFolder($: any, dir: string): Promise<{ kind: VoteKind; d: any }[]> {
  const out: { kind: VoteKind; d: any }[] = []
  for (const kind of ['downvote', 'upvote'] as const) { const d = await readJson($, `${dir}/pending-${kind}.json`).catch(() => undefined); if (d !== undefined) out.push({ kind, d }) }
  return out
}
export async function noteVotes($: any, s: Sess, votes: { kind: VoteKind; d: any }[], reason: 'folder_removed' | 'orphaned'): Promise<void> {
  for (const { kind, d } of votes)
    try { await relLog($, s, { timestamp: await nowIso($), event: 'vote_dropped', kind, reason, ...voteTags(d), session_id: s.sessionId, source: 'mod' }).catch(() => {}) } catch { /* the removal goes on */ }
}
export async function noteVotesInFolder($: any, s: Sess, dir: string, reason: 'folder_removed' | 'orphaned'): Promise<void> {
  await noteVotes($, s, await votesInFolder($, dir).catch(() => []), reason)
}
