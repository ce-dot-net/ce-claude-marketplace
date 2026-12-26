// The pending vote's ONE way out: the feedback-only trace through the trace queue, sent at once by io/reaction.ts castReaction (every producer)
// right after it wrote the vote; the session.end flush (with the orphan sweep and the restore of parked votes) is the safety net. No learn trace
// carries a vote. Text-free: ids, a task id and a time.
import { num, pyDumps } from '../lib/pyjson'
import { REJECTION_PREV_MAX_AGE_S } from '../lib/evidence'
import { buildTrace } from '../lib/trace'
import { healthMeta } from './health'
import { nowIso, relLog } from './log'
import { readJson, readText, rm, run, writePrivate } from './fs'
import { interpreter } from './python'
import { type VoteKind, claimDir, voteLock, weakKey } from './reaction'
import { type Load, type Sess, readOrigin, pendingVoteFile, takeVote, uuid, voteScopeEnabled, voteTags } from './state'

// A pending vote becomes a QUEUED feedback trace through the trace queue the learn already uses (the park path: ace_trace_queue.py --enqueue,
// replayed at once by the detached replay a good hand-over starts, else by the next good learn or session start): no new channel. The trace is the feedback only: no tools, no answer, no prompt. takeVote keeps
// every rule (6 h, ids, weak_rejection) and CLAIMS the file by an atomic rename, so two flushes never both deliver it.
// when 'cast' (castReaction, kind = the vote just cast): that kind only, no sweep, no restore. 'session_end': the sweep, the restore of parked votes,
// one feedback per trace (a downvote wins and a waiting upvote of the same task is dropped).
// The claimed file is the durable artifact: it is deleted only after the queue entry is seen to exist (the script exits 0 also when it only
// logged learn_lost, e.g. ACE_TRACE_QUEUE=0). On any failure it is moved to the project dir (outlives the session dir) and the next flush
// retries it while it is still < 6 h; the log row names the failure class only. ACE_TRACE_SINK set or headless: nothing is sent, the vote ends with vote_dropped sink | headless.
// ONE hand-over to the trace queue for every producer (the learn's park and launcher-reclaim paths, the session.end flush): run `--enqueue` and VERIFY that
// the entry file exists. The script exits 0 also when it queued nothing (queue off, invalid meta, maybe_sent); it can time out after the entry was written
// (then the entry counts: no double send). exit0 = the script's own verdict (callers keep their learn_lost rows on it), entry = what counts as sent.
// dueNow (a vote's hand-over: nothing was tried): `--due-now`, the entry is due at once (no backoff) for the replay started right after it.
// The queue dir comes from the job's own root; CLAUDE_PLUGIN_DATA = the mod's root anyway (as io/python.ts refreshInterpreter), so no Python side resolves another.
export async function enqueueVerified($: any, s: Sess, python: string, utils: string, file: string, queue: string, qid: string, dueNow = false): Promise<{ exit0: boolean; entry: boolean }> {
  if (!python.trim()) return { exit0: false, entry: false }  // no Python >= 3.10: nothing can be queued (the caller logs learn_lost)
  const q = await run($, [python.trim(), '-I', `${utils}/ace_trace_queue.py`, '--enqueue', ...(dueNow ? ['--due-now'] : []), file, queue], { timeoutMs: 5000, env: { CLAUDE_PLUGIN_DATA: s.root } })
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
      await relLog($, s, { timestamp: await nowIso($), event: 'vote_reclaimed', kind: m[1], session_id: s.sessionId, source: 'mod' }).catch(() => {})
    }
}
export async function flushVote($: any, L: Load, s: Sess, o: { when: 'cast' | 'session_end'; kind?: VoteKind } = { when: 'session_end' }): Promise<boolean> {
  // headless and sink sessions send nothing (a vote from there cannot be booked): each pending vote ends here, at cast or at the session end (also one an
  // older version left), with ONE row that says why, so it never reads as a lost vote. takeVote's own drops (expired, weak_rejection_off...) keep their
  // row instead. The task's lock stays (it counts as voted); parked votes of other sessions are left for an interactive one.
  const gate = L.interactive === false ? 'headless' : (await $.env.get('ACE_TRACE_SINK'))?.trim() ? 'sink' : null
  if (gate) {
    for (const k of ['downvote', 'upvote'] as const) if (!o.kind || o.kind === k) {
      const d = await takeVote($, s, k)
      if (d) { await rm($, d.claimed); await relLog($, s, { timestamp: await nowIso($), event: 'vote_dropped', kind: k, reason: gate, ...d.tags, session_id: s.sessionId, source: 'mod' }).catch(() => {}) }
    }
    return false
  }
  const restored = new Set<VoteKind>()
  if (o.when === 'session_end') await sweepClaims($, s)
  const parked: any[] = o.when === 'session_end' ? await $.fs.list(s.pdir).catch(() => []) : []
  for (const k of ['downvote', 'upvote'] as const)  // a vote an earlier session could not queue: back into this session's pending slot (one per flush; the rest wait for the next)
    if (parked.length && !(await $.fs.exists(pendingVoteFile(s, k)).catch(() => false))) {
      const f = parked.map(e => e.name as string).filter(n => n === `unsent-vote-${k}.json` || (n.startsWith(`unsent-vote-${k}-`) && n.endsWith('.json'))).sort()[0]
      if (!f) continue
      // `mv -n` exits 0 also when a fresh vote took the slot meanwhile: then the parked vote stays where it is (the next flush), and the
      // restore writes nothing: the slot holds a vote it does not own
      await run($, ['mv', '-n', `${s.pdir}/${f}`, pendingVoteFile(s, k)])
      if (!(await $.fs.exists(`${s.pdir}/${f}`).catch(() => true))) restored.add(k)  // moved (not a fresh vote that took the slot meanwhile): its row says 'restore'
    }
  const dv = o.kind === 'upvote' ? undefined : await takeVote($, s, 'downvote')
  const uv = dv || o.kind === 'downvote' ? undefined : await takeVote($, s, 'upvote')
  // one feedback per TASK: a downvote beats a waiting upvote of the same task. An upvote of ANOTHER task (a restored older downvote) is not its to delete: it is parked for the next flush.
  // Not at cast: there castReaction already dropped the same task's opposite vote, and the other slot is not this send's.
  if (o.when === 'session_end' && dv && await $.fs.exists(pendingVoteFile(s, 'upvote')).catch(() => false)) {
    const w = await readJson($, pendingVoteFile(s, 'upvote'))
    const same = (typeof w?.task_session_id === 'string' && w.task_session_id ? w.task_session_id : undefined) === dv.task_session_id
    if (same) { await rm($, pendingVoteFile(s, 'upvote')); await relLog($, s, { timestamp: await nowIso($), event: 'vote_dropped', kind: 'upvote', reason: 'superseded_by_downvote', ...voteTags(w), session_id: s.sessionId, source: 'mod' }) }
    else await run($, ['mv', '-n', pendingVoteFile(s, 'upvote'), `${s.pdir}/unsent-vote-upvote-${uuid()}.json`])
  }
  const v = dv ?? uv
  if (!v) return false
  const kind: VoteKind = dv ? 'downvote' : 'upvote'
  const claimed = v.claimed
  const fail = async (failure: string, qid?: string): Promise<false> => {
    // durable: the next session-end flush retries (a taken slot never loses the vote: own slot name). The vote is alive: a NON-terminal vote_parked row
    // (never vote_dropped); its one terminal row comes later (vote_flushed, or vote_dropped when it is really gone). where: parked (the project dir),
    // slot (the session's own pending slot, the last resort), claim (even that failed: the claimed file stays for the orphan sweep)
    let where = 'claim'
    try {
      const slot = await $.fs.exists(unsentVote(s, kind)).catch(() => false) ? `${s.pdir}/unsent-vote-${kind}-${uuid()}.json` : unsentVote(s, kind)
      const mv = await run($, ['mv', '-n', claimed, slot])
      if (!!mv && mv.exitCode === 0 && !(await $.fs.exists(claimed).catch(() => false))) where = 'parked'
      else {
        await run($, ['mv', '-n', claimed, pendingVoteFile(s, kind)])
        if (!(await $.fs.exists(claimed).catch(() => true))) where = 'slot'
      }
    } catch { /* logged below */ }
    await relLog($, s, { timestamp: await nowIso($), event: 'vote_parked', kind, why: 'flush_failed', where, failure, trace_id: qid ?? null, ...v.tags, session_id: s.sessionId, source: 'mod' }).catch(() => {})
    return false
  }
  try {
  // server ruling: a feedback-only trace must not link to the voted task's search or trace (its search would be booked COLD, the task's
  // WARM credit lost): no top-level retrieval_id / session_id / task_session_id / conversation_id / agent ids / render_* here. No retrieval id
  // in the feedback either: the named ids are the vote (a retrieval id would win over them and book the whole search); an unresolved vote names
  // its search as feedback.target_retrieval_id (lib/trace.ts). Envelope that remains: task, trajectory [], result, playbook_used [], applied_log_ids [],
  // agent_type, chain, evidence_source, effort_*, metadata.mod_health (counts), feedback.
  const { trace } = buildTrace({ userPrompt: '', tools: [], answer: '', playbookUsed: [], agentType: 'main', appliedLogIds: [],
    ...(dv ? { downvote: dv.ids, downvoteDetect: dv } : { upvote: uv!.ids, upvoteDetect: uv }), voteScopeOn: await voteScopeEnabled($, s),
    // the server's headless gate runs on the feedback-only path too: the session's real flag and human prompt count, as buildTrace gets them in handlers/turn.ts
    interactive: L.interactive, ...await readOrigin($, s).catch(() => ({})), effort: await $.env.get('CLAUDE_EFFORT') || 'normal',
    pluginVersion: s.clientId.slice(s.clientId.lastIndexOf('/') + 1), modHealth: healthMeta(L), evidenceSource: 'none' })
  const qid = uuid(), traceFile = `${s.root}/tmp/ace-trace-${qid}.json`
  try { await writePrivate($, traceFile, pyDumps(trace)) } catch { return fail('trace_write', qid) }
  const python = (await interpreter($, s.root)) ?? ''
  const utils = `${$.plugin.root}/shared-hooks/utils`
  const queue = pyDumps({ id: qid, root: s.root, utils, log: `${s.logs}/ace-relevance.jsonl`, cwd: s.logRoot, on: (await $.env.get('ACE_TRACE_QUEUE')) !== '0',
    meta: { org: s.org ?? null, project: s.project, retrieval_id: null,  // the replay passes meta.retrieval_id as a flag: never set
      applied_log_ids: [], hook: o.when === 'cast' ? 'VoteCast' : 'SessionEnd', agent_type: 'main', session_id: s.sessionId } })  // the queue's rows only (ace_trace_queue.py _row)
  if (!python.trim()) { await rm($, traceFile); return fail('no_python', qid) }  // no interpreter: nothing can be queued; the vote stays parked by `fail`
  const q = await enqueueVerified($, s, python, utils, traceFile, queue, qid, true)
  await rm($, traceFile)
  if (!q.entry) return fail(q.exit0 ? 'no_queue_entry' : 'enqueue_failed', qid)  // exit 0 without an entry (queue off, rejected meta) is no delivery
  await rm($, claimed)
  // the vote is sent now, not at the next good learn: the entry is due at once (--due-now) and this starts the same detached replay the learn child
  // starts after a good send (ace_trace_queue.spawn_replay, through its --session-start entry without --sweep: it returns at once; a held login, the
  // queue switched off or a sink sends nothing), on the mod's own queue root
  await run($, [python.trim(), '-I', `${utils}/ace_trace_queue.py`, '--session-start', '--cwd', s.logRoot], { timeoutMs: 5000, env: { CLAUDE_PLUGIN_DATA: s.root } }).catch(() => null)
  await relLog($, s, { timestamp: await nowIso($), event: 'vote_flushed', kind, ids: v.ids.length, detect_source: trace.feedback?.detect_source ?? null,
    queued: true, when: restored.has(kind) ? 'restore' : o.when, trace_id: qid, ...v.tags, session_id: s.sessionId, source: 'mod' })
  return true
  } catch { return fail('exception') }
}

// A pending vote never ends without a row. expireVotes (every main turn end): a vote 6 h old or more (one whose send at cast could not be handed over
// and that no session-end flush took) is removed with vote_dropped reason expired. Never throws.
// round 11: it CLAIMS first (`mv -n` to a claim name, as takeVote): the claimed content decides; a younger one (a fresh cast slipped in) goes back, no row;
// a failed claim (another consumer took it) writes no row. One expired row per vote really dropped. A younger one that cannot go back (a second cast took
// the slot meanwhile) is dropped as displaced: one row, and its task's vote lock and claim are released, so that task can vote again.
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
          const tsid = typeof d?.task_session_id === 'string' && d.task_session_id ? d.task_session_id : undefined, weak = d?.detect_source === 'model_weak'
          if (tsid && (await readText($, voteLock(s)))?.trim() === (weak ? weakKey(tsid) : tsid)) await rm($, voteLock(s))
          if (tsid) await rm($, claimDir(s, tsid, weak))
          await relLog($, s, { timestamp: await nowIso($), event: 'vote_dropped', kind, reason: 'displaced', ...voteTags(d), session_id: s.sessionId, source: 'mod' }).catch(() => {})
        }
        continue
      }
      await rm($, claimed)
      await relLog($, s, { timestamp: await nowIso($), event: 'vote_dropped', kind, reason: 'expired', ...voteTags(d), session_id: s.sessionId, source: 'mod' }).catch(() => {})
    } catch { /* never breaks a turn end */ }
  }
}
// session end, a folder that goes: the FIRST vote step (plain moves, before anything slow). Every vote file of this session still in the folder, a
// pending one or the claim of a send in flight, is parked in the project dir (the existing names; a flush restores and sends it): one non-terminal
// vote_parked {why: session_end, where: parked}; a move that fails leaves it in the folder, whose removal (rm exit 0) ends it with its one vote_dropped
// folder_removed (votesInFolder reads claim files too). Headless and sink sessions: none (their
// flush ends each vote with its own row, without a queue call).
// ponytail: a send in flight that then succeeds was parked too: that vote can go twice (fresh key), as in the orphan sweep's case.
export async function parkAtEnd($: any, L: Load, s: Sess): Promise<void> {
  if (L.interactive === false || (await $.env.get('ACE_TRACE_SINK'))?.trim()) return
  for (const e of await $.fs.list(s.sdir).catch(() => []) as any[]) {
    const m = /^pending-(downvote|upvote)\.json(?:\.claim-.*)?$/.exec(String(e.name))
    if (!m) continue
    try {
      const src = `${s.sdir}/${e.name}`, d = await readJson($, src), mv = await run($, ['mv', '-n', src, `${s.pdir}/unsent-vote-${m[1]}-${uuid()}.json`])
      if (mv?.exitCode === 0 && !(await $.fs.exists(src).catch(() => true)))
        await relLog($, s, { timestamp: await nowIso($), event: 'vote_parked', kind: m[1], why: 'session_end', where: 'parked', ...voteTags(d), session_id: s.sessionId, source: 'mod' }).catch(() => {})
    } catch { /* the end goes on */ }
  }
}
// a session folder about to be removed (session end: folder_removed; the start-up sweep of old folders: orphaned): one vote_dropped row per pending
// vote file still in it. votesInFolder reads them (before the rm: they go with the folder), noteVotes writes the rows (session end: only once the rm
// exited 0). Never throws.
export async function votesInFolder($: any, dir: string): Promise<{ kind: VoteKind; d: any }[]> {
  const out: { kind: VoteKind; d: any }[] = []
  for (const kind of ['downvote', 'upvote'] as const) { const d = await readJson($, `${dir}/pending-${kind}.json`).catch(() => undefined); if (d !== undefined) out.push({ kind, d }) }
  for (const e of await $.fs.list(dir).catch(() => []) as any[]) {  // a claim of a send that never finished: a vote too
    const m = /^pending-(downvote|upvote)\.json\.claim-/.exec(String(e.name))
    if (m) out.push({ kind: m[1] as VoteKind, d: await readJson($, `${dir}/${e.name}`).catch(() => undefined) })
  }
  return out
}
export async function noteVotes($: any, s: Sess, votes: { kind: VoteKind; d: any }[], reason: 'folder_removed' | 'orphaned'): Promise<void> {
  for (const { kind, d } of votes)
    try { await relLog($, s, { timestamp: await nowIso($), event: 'vote_dropped', kind, reason, ...voteTags(d), session_id: s.sessionId, source: 'mod' }).catch(() => {}) } catch { /* the removal goes on */ }
}
export async function noteVotesInFolder($: any, s: Sess, dir: string, reason: 'folder_removed' | 'orphaned'): Promise<void> {
  await noteVotes($, s, await votesInFolder($, dir).catch(() => []), reason)
}
