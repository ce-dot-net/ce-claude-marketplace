// A vote goes STRAIGHT into the trace queue: io/reaction.ts castReaction (the one intake of all five paths) calls queueVote once the gates held
// and the per-task claim is taken. The queue entry is the vote's only station on disk (the queue is durable, signed, outlives the session,
// retries and has one sender); the session end does nothing for votes. Text-free: ids, a task id, a time.
// Leftovers of older versions (a pending-<kind>.json slot, a .claim- file, a parked unsent-vote-*.json, the last-downvoted-task lock) are never
// read: they age out with their folders (the start-up sweep's 7-day rule).
// Rows, for readers of the log (join on trace_id):
//   steps:    vote_cast, vote_queued, learn_requeued, vote_held (one per replay process, so counts overlap)
//   terminal: the mod's vote_dropped, or the sender's vote_delivered / learn_replayed / learn_lost / learn_expired / the queue's weak vote_dropped
//   a learn_removed can follow a lost or expired entry days later and a revived dead entry can still be delivered: the LAST row of a trace_id decides;
//   sender rows land in the log of the project whose replay sent the entry.
import { pyDumps } from '../lib/pyjson'
import { buildTrace } from '../lib/trace'
import { healthMeta } from './health'
import { enterPart } from './parts'
import { nowIso, relLog } from './log'
import { rm, run, writePrivate } from './fs'
import { interpreter } from './python'
import { type Load, type Sess, readOrigin, uuid, voteScopeEnabled } from './state'

// ONE hand-over to the trace queue for every producer (the learn's park and launcher-reclaim paths, a vote): run `--enqueue` and VERIFY that
// the entry file exists. The script exits 0 also when it queued nothing (queue off, invalid meta, maybe_sent, queue full); it can time out after
// the entry was written (then the entry counts: no double send). exit0 = the script's own verdict (callers keep their learn_lost rows on it),
// entry = what counts as sent, reason = the queue's own learn_lost reason for this id (its rows on stdout) when it wrote none.
// dueNow (a vote's hand-over: nothing was tried): `--due-now`, the entry is due at once (no backoff) for the replay started right after it.
// The queue dir comes from the job's own root; CLAUDE_PLUGIN_DATA = the mod's root anyway (as io/python.ts refreshInterpreter), so no Python side resolves another.
// handedOver: the queue's own row for this id on stdout (learn_requeued handed_over: the proof of a vote's hand-over, also when another session's
// replay took the entry before the file check); reason: its learn_lost reason when it queued nothing.
export async function enqueueVerified($: any, s: Sess, python: string, utils: string, file: string, queue: string, qid: string, dueNow = false): Promise<{ exit0: boolean; entry: boolean; reason?: string; handedOver: boolean }> {
  if (!python.trim()) return { exit0: false, entry: false, handedOver: false }  // no Python >= 3.10: nothing can be queued (the caller logs learn_lost)
  const q = await run($, [python.trim(), '-I', `${utils}/ace_trace_queue.py`, '--enqueue', ...(dueNow ? ['--due-now'] : []), file, queue], { timeoutMs: 5000, env: { CLAUDE_PLUGIN_DATA: s.root } })
  const entry = await $.fs.exists(`${s.root}/trace-queue/${qid}.json`).catch(() => false)
  let reason: string | undefined, handedOver = false
  for (const l of String(q?.stdout ?? '').split('\n')) {
    try { const r = JSON.parse(l); if (r?.trace_id !== qid) continue
      if (r.event === 'learn_lost' && typeof r.reason === 'string') reason = r.reason
      if (r.event === 'learn_requeued' && r.reason === 'handed_over') handedOver = true } catch { /* not a row */ }
  }
  return { exit0: !!q && q.exitCode === 0, entry, ...(reason ? { reason } : {}), handedOver }
}
// the fallback proof without a readable row: the entry, or a file of it that a replay already took (inflight/<id>.<epoch>.json) or ended (dead/<id>.json)
async function queuedAnywhere($: any, s: Sess, qid: string): Promise<boolean> {
  if (await $.fs.exists(`${s.root}/trace-queue/${qid}.json`).catch(() => false)) return true
  for (const sub of ['inflight', 'dead'])
    if (((await $.fs.list(`${s.root}/trace-queue/${sub}`).catch(() => [])) as any[]).some(e => String(e.name).startsWith(`${qid}.`))) return true
  return false
}

export type VoteKind = 'upvote' | 'downvote'
// What castReaction hands over: the vote (named fields only) and its LOCAL join keys (rows only, never the trace or the queue entry).
export type Vote = { kind: VoteKind; ids: number[]; scope: 'shown' | 'evidenced'; detect_source: string; model_conf?: number; unresolved: boolean; target: string | null
  tags: { reaction_id: string; path: string; task_session_id: string | null; lock_key?: string } }
// ONE row per vote the mod could not hand over (a gate before the claim, or any failure after it); the sender's rows end a vote that was.
// trace_id: the queue id once it exists (joins the queue's printed refusal). Never throws.
export async function dropVote($: any, s: Sess, v: Vote, reason: string, traceId?: string): Promise<void> {
  try { await relLog($, s, { timestamp: await nowIso($), event: 'vote_dropped', kind: v.kind, reason, detect_source: v.detect_source, ...(traceId ? { trace_id: traceId } : {}), ...v.tags, session_id: s.sessionId, source: 'mod' }) } catch { /* the row only */ }
}
// The feedback-only trace into the queue, due at once, then the detached replay. ok, or the failure class (the caller releases the claim and
// writes the vote_dropped row). Nothing is parked, nothing is retried here: the queue retries what it holds.
export async function queueVote($: any, L: Load | undefined, s: Sess, v: Vote): Promise<{ qid: string } | { failed: string; qid?: string }> {
  let qid: string | undefined, sent = () => {}
  try {
    // server ruling: a feedback-only trace must not link to the voted task's search or trace (its search would be booked COLD, the task's
    // WARM credit lost): no top-level retrieval_id / session_id / task_session_id / conversation_id / agent ids / render_* here. No retrieval id
    // in the feedback either: the named ids are the vote (a retrieval id would win over them and book the whole search); an unresolved vote names
    // its search as feedback.target_retrieval_id (lib/trace.ts). A weak vote always carries vote_scope shown (its ids are the declared subset).
    const det = { ...(v.scope === 'shown' ? { vote_scope: 'shown' } : {}), detect_source: v.detect_source, ...(v.model_conf !== undefined ? { model_conf: v.model_conf } : {}),
      ...(v.unresolved ? { unresolved: true, target_retrieval_id: v.target } : {}) }
    const { trace } = buildTrace({ userPrompt: '', tools: [], answer: '', playbookUsed: [], agentType: 'main', appliedLogIds: [],
      ...(v.kind === 'downvote' ? { downvote: v.ids, downvoteDetect: det } : { upvote: v.ids, upvoteDetect: det }), voteScopeOn: await voteScopeEnabled($, s),
      // the server's headless gate runs on the feedback-only path too: the session's real flag and human prompt count, as buildTrace gets them in handlers/turn.ts
      interactive: L?.interactive, ...await readOrigin($, s).catch(() => ({})), effort: await $.env.get('CLAUDE_EFFORT') || 'normal',
      pluginVersion: s.clientId.slice(s.clientId.lastIndexOf('/') + 1), modHealth: L ? healthMeta(L) : undefined, evidenceSource: 'none' })
    const python = (await interpreter($, s.root)) ?? ''
    if (!python.trim()) return { failed: 'no_python' }
    qid = uuid()
    const traceFile = `${s.root}/tmp/ace-trace-${qid}.json`
    try { await writePrivate($, traceFile, pyDumps(trace)) } catch { await rm($, traceFile); return { failed: 'trace_write', qid } }
    const utils = `${$.plugin.root}/shared-hooks/utils`
    const queue = pyDumps({ id: qid, root: s.root, utils, log: `${s.logs}/ace-relevance.jsonl`, cwd: s.logRoot, on: true,
      meta: { org: s.org ?? null, project: s.project, retrieval_id: null,  // the replay passes meta.retrieval_id as a flag: never set
        applied_log_ids: [], hook: 'VoteCast', agent_type: 'main', session_id: s.sessionId } })  // the meta key set is CLOSED (older versions share the folder)
    sent = enterPart(L?.health?.parts, 'job.vote_send')  // io/parts.ts: a send really starts here (the hand-over to the queue), not at every entry
    const q = await enqueueVerified($, s, python, utils, traceFile, queue, qid, true)
    await rm($, traceFile)
    // the proof: the queue's own handed_over row; without a readable row, a file of the entry anywhere in the queue (a replay may have taken it)
    if (!q.handedOver && !(q.reason === undefined && await queuedAnywhere($, s, qid))) return { failed: q.reason ?? (q.exit0 ? 'no_queue_entry' : 'enqueue_failed'), qid }
    // sent now, not at the next good learn: the entry is due at once (--due-now) and this starts the same detached replay the learn child starts after
    // a good send (ace_trace_queue.spawn_replay, through its --session-start entry without --sweep: it returns at once; a held login or a sink sends nothing)
    await run($, [python.trim(), '-I', `${utils}/ace_trace_queue.py`, '--session-start', '--cwd', s.logRoot], { timeoutMs: 5000, env: { CLAUDE_PLUGIN_DATA: s.root } }).catch(() => null)
    return { qid }
  } catch { return { failed: 'exception', ...(qid ? { qid } : {}) } } finally { sent() }
}
// The words a person gets for a vote that was not noted (band key, /ace-up /ace-down); the reason itself is in the vote_dropped row. "try again"
// only where a repeat can help (a transient failure); every other reason names why a repeat cannot.
const DROP_WORDS: Record<string, string> = { headless: 'headless', sink: 'trace sink', queue_off: 'queue off', queue_disabled: 'queue off', no_python: 'no Python',
  queue_full: 'queue full', too_large: 'too large', expired: 'too old', no_ids: 'no lessons to vote on', unresolved_off: 'not supported', weak_rejection_off: 'not supported',
  invalid_meta: 'refused by the queue', no_key: 'refused by the queue', unsafe_dir: 'refused by the queue', bad_id: 'refused by the queue',
  trace_write: 'try again', enqueue_failed: 'try again', no_queue_entry: 'try again', exception: 'try again', write_failed: 'try again' }
export const dropText = (reason: string): string => `ACE: The vote could not be noted (${DROP_WORDS[reason] ?? 'try again'}).`
