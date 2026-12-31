// 8.4.3: the vote scenarios of the golden test (vote_golden.test.ts), shared with followup.test.ts (the shadow mode keeps every one of them). Not a *.test.ts file.
import S8 from './fixtures/search_8.ts'
import { HOME, PROOT, ROOT, SDIR, SID, done, host, mainTask, st8a, submit } from './helpers.ts'
import { FOLLOWUP_FILE as FJ, UNRESOLVED_FILE as UJ, sha256Hex, switchFileFor } from '../lib/cohort.ts'
import { flushRejections } from '../handlers/prompt.ts'
import { REJECTION_SYSTEM } from '../lib/rejection.ts'
import GOLDEN_842 from './fixtures/vote_golden_842.ts'

export const ans = (label: string, confidence: number) => () => ({ isAnswered: true, text: JSON.stringify({ label, confidence }) })
export const NEUTRAL = 'could you look at the second file again please'
const CFG = `${HOME}/.config/ace/config.json`
export const T0S = 1_800_000_000
// the stored follow-up switch (followup-judging.json) in states that must all be OFF: byte-identical to 8.4.2
// the stored switch of THIS session's org/project (review 2: one file per org/project; the legacy global file is ignored)
export const FOLLOWUP_FILE = `${ROOT}/${switchFileFor(FJ, 'org_t', 'prj_t')}`
export const LEGACY_FOLLOWUP_FILE = `${ROOT}/followup-judging.json`
const fj = (o: any) => ({ [FOLLOWUP_FILE]: typeof o === 'string' ? o : JSON.stringify(o) })
export const UNRESOLVED_FILE = `${ROOT}/${switchFileFor(UJ, 'org_t', 'prj_t')}`
const fu = (o: any) => ({ [UNRESOLVED_FILE]: typeof o === 'string' ? o : JSON.stringify(o) })
export const SWITCHES: Record<string, Record<string, string>> = {
  none: {},
  off: fj({ mode: 'off', at: T0S }),
  stale: fj({ mode: 'live', at: T0S - 8 * 86400 }),
  wrong: fj({ mode: 'LIVE', at: T0S }),
  bool: fj({ mode: true, at: T0S }),
  junk: fj('not json'),
  legacy_live: { [LEGACY_FOLLOWUP_FILE]: JSON.stringify({ mode: 'live', at: T0S, org: 'org_t', project: 'prj_t' }) },   // pre-hash name: ignored
  // the feedback-unresolved file in states that must all be OFF (symmetric to the follow-up file)
  unres_off: fu({ on: false, at: T0S, org: 'org_t', project: 'prj_t' }),
  unres_stale: fu({ on: true, at: T0S - 8 * 86400, org: 'org_t', project: 'prj_t' }),
  unres_string: fu({ on: 'true', at: T0S, org: 'org_t', project: 'prj_t' }),
  unres_one: fu({ on: 1, at: T0S, org: 'org_t', project: 'prj_t' }),
  unres_other_project: fu({ on: true, at: T0S, org: 'org_t', project: 'prj_other' }),
  unres_other_org: fu({ on: true, at: T0S, org: 'org_other', project: 'prj_t' }),
  unres_future: fu({ on: true, at: T0S + 3600, org: 'org_t', project: 'prj_t' }),
  unres_junk: fu('not json'),
  unres_legacy: { [`${ROOT}/feedback-unresolved.json`]: JSON.stringify({ on: true, at: T0S, org: 'org_t', project: 'prj_t' }) },   // pre-hash name: ignored
}
export type Ctx = { $: any; h: any; settle: () => Promise<void>; release: () => void }
// reply2: a second reply after the first; script: replaces the default sequence (prev task, reply, next task); selfEval: the Haiku
// self-eval is on and answers only after ctx.release() (the self-eval window)
export type Sc = { prev?: string; reply?: string; reply2?: string; model?: (req: any) => any; env?: Record<string, string>; files?: Record<string, string>; noPrev?: boolean
  script?: (c: Ctx) => Promise<void>; selfEval?: boolean }
const applied = () => 'applied ' + st8a().a
export const SCENARIOS: Record<string, Sc> = {
  model_down: { reply: NEUTRAL, model: ans('reject', 0.93) },
  model_no: { reply: NEUTRAL, model: ans('neutral', 0.9) },
  model_low: { reply: NEUTRAL, model: ans('reject', 0.79) },
  model_err: { reply: NEUTRAL },
  empty_ids_model: { prev: 'done', reply: NEUTRAL, model: ans('reject', 1) },
  model_off: { reply: NEUTRAL, model: ans('reject', 1), env: { ACE_REJECTION_MODEL: '0' } },
  both_pending: { reply: NEUTRAL, files: { [`${SDIR}/pending-downvote.json`]: '{"applied_log_ids": [7], "at": 1800000000}', [`${SDIR}/pending-upvote.json`]: '{"applied_log_ids": [8], "at": 1800000000}' } },
  // review S3 (8.4.3): more live paths
  // session.end while the model answers (the harness keeps the dir: the vote is still written)
  session_end_inflight: { model: ans('reject', 0.93), script: async ({ $, h, settle }) => {
    await mainTask($, h); await done($, applied()); await submit($, NEUTRAL)
    await $.session.end({ sessionId: SID, reason: 'clear' } as any); await settle()
    await mainTask($, h); await done($, 'did something else'); await settle()
  } },
  cache_hit: { reply: NEUTRAL, reply2: NEUTRAL, model: ans('neutral', 0.9) },
  late_verdict: { model: ans('reject', 0.93), script: async ({ $, h, settle }) => {
    await mainTask($, h); await done($, applied()); await submit($, NEUTRAL)
    await mainTask($, h); await done($, 'did something else'); await settle()   // the verdict lands after this Stop
    await mainTask($, h); await done($, 'a third thing'); await settle()
  } },
  mid_turn: { script: async ({ $, h, settle }) => {
    await mainTask($, h)
    await $.prompt.submit({ text: 'das ist falsch', wait: false, origin: { kind: 'composer' }, turnId: 't1' } as any); await settle()
    await done($, applied()); await mainTask($, h); await done($, 'did something else'); await settle()
  } },
  // legacy-file tolerance: a pending vote file in the shape an unreleased 8.4.3 draft wrote ([] ids + unresolved) is dropped, as by 8.4.2
  stale_unresolved_pending: { reply: NEUTRAL, files: { [`${SDIR}/pending-downvote.json`]: JSON.stringify({ applied_log_ids: [], at: T0S, task_session_id: null, detect_source: 'phrase', unresolved: true, target_retrieval_id: '00000000-0000-4000-8000-000000000001' }) } },
}
// Four gates of the removed phrase scenarios (switch_off, prev_stale, held, sink_phrase_down), driven by the JUDGE now: the same reply as model_down
// (judged reject at 0.93, which votes when no gate stops it), each under the full switch matrix of vote_golden.test.ts. Their expected values are a
// NEW capture of the current code (fixtures/vote_golden_judge_gates.ts, written by fixtures/vote_golden_judge_gates_capture.mjs), not the 8.4.2 fixture.
const REJECT_093 = ans('reject', 0.93), GLORB = 'glorb the frandle back please'  // a made-up reply
export const JUDGED_GATES: Record<string, Sc> = {
  judge_switch_off: { reply: GLORB, model: REJECT_093, env: { ACE_FEEDBACK_DOWNVOTE: '0' } },
  judge_prev_stale: { reply: GLORB, model: REJECT_093, noPrev: true },
  judge_held: { reply: GLORB, model: REJECT_093, files: { [CFG]: '{}', [`${ROOT}/auth-rejected`]: sha256Hex('{}') } },
  judge_sink: { reply: GLORB, model: REJECT_093, env: { ACE_TRACE_SINK: 'file:/home/u/sink' } },
  // the control: the same reply and verdict with no gate in the way (a fresh record with lesson ids, downvote on, not held, no sink): it is judged and
  // votes once. A switch state may itself change that, so it is captured PER STATE (key judge_control/<state>).
  judge_control: { reply: GLORB, model: REJECT_093 },
}
const VOTE_FILES = ['pending-downvote.json', 'pending-upvote.json', 'last-downvoted-task']
// 8.4.23: shown_count, evidenced_count, vote_scope (rejection_check), kept_past_taskless (upvote_check) postdate the frozen 8.4.2 rows;
// reaction_id, target_kind, target_state (io/reaction.ts counters, pinned in reaction.test.ts) too
// interactive (rejection_check / upvote_check, pinned in vote_direct.test.ts) too
const norm = (r: any) => { const { timestamp, model_ms, shown_count, evidenced_count, vote_scope, kept_past_taskless, reaction_id, target_kind, target_state, interactive, ...x } = r; return { ...x, model_ms: model_ms === undefined ? undefined : typeof model_ms } }
export const lma = (h: any) => { const t = h.files.get(`${SDIR}/last-main-applied.json`); if (t === undefined) return null; const { retrieval_id, shown_ids, state, ...x } = JSON.parse(t); return x }  // state: the record state (io/reaction.ts), pinned in reaction.test.ts
// task ids are random: each distinct uuid becomes U<n> in order of first appearance (its 8-char prefix U<n>.8)
const canon = (o: any) => {
  // tool step times are wall-clock (not the mock clock): their numbers are masked, also inside JSON strings in argv
  let t = JSON.stringify(o, (k, v) => /^(start|end|duration)_ms$/.test(k) && typeof v === 'number' ? 'ms' : v).split(PROOT).join('<PROOT>')
    .replace(/(\\?"(?:start|end|duration)_ms\\?": ?)\d+/g, (_m: string, a: string) => a + '0')
  const m = new Map<string, string>()
  for (const u of t.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? []) if (!m.has(u)) m.set(u, `U${m.size}`)
  for (const [u, k] of m) t = t.split(u).join(k).split(`"${u.slice(0, 8)}"`).join(`"${k}.8"`)
  return maskChild(JSON.parse(t))
}
// 8.4.6 (F-P2): a pending vote also stores the judged task's retrieval_id (a UUID, right after task_session_id); the 8.4.2 capture has no such
// key, so it is cut out textually (every other byte is still compared). Only the feedback-only flush reads it (vote_flush.test.ts pins it).
// The local join keys reaction_id and path (io/reaction.ts, at the end of the file; never sent) are cut the same way.
const noRid = (t: string | undefined) => t?.replace(/,"retrieval_id":"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"/, '')
  .replace(/,"reaction_id":"[0-9a-f-]{36}","path":"[a-z_]+"(,"lock_key":"[^"]*")?/, '')
// The lock file is gone (a vote goes straight into the queue; the per-task claim dir says the task is voted): the 8.4.2 lock value is compared with
// the NEWEST claim dir's task ('weak:<task>' for a weak one), the value that lock would have held.
const claimLock = (h: any): string | null => {
  const c = [...h.files.keys()].filter((k: string) => k.startsWith(`${SDIR}/vote-claim-`)).pop()
  if (!c) return null
  const n = c.slice(`${SDIR}/vote-claim-`.length)
  return n.startsWith('weak-') ? `weak:${n.slice(5)}` : n
}
const voteFiles = (h: any) => Object.fromEntries(VOTE_FILES.map(f => [f, f === 'last-downvoted-task' ? claimLock(h) : noRid(h.files.get(`${SDIR}/${f}`)) ?? null]))

// respExtra: changes every search answer (e.g. adds followup_judging); none = the plain fixture, as captured on 8.4.2
export async function snapshot($: any, on: any, sc: Sc, extraFiles: Record<string, string> = {}, extraEnv: Record<string, string> = {}, respExtra?: (o: any) => void) {
  let release = () => {}
  const gate = new Promise<void>(r => { release = r })
  const live = (req: any) => sc.model ? sc.model(req) : { isAnswered: false, reason: 'api-error', status: 500, error: 'x' }
  const model = sc.selfEval ? (req: any) => req.system ? live(req) : gate.then(() => ({ isAnswered: true, text: '{"used": []}' })) : sc.model
  const h = host(on, { python: 'python3', defaultArm: true, noDedupe: true, mockClock: true,  // stage c: votes, not dedupe: each task injects its 8 as on 8.4.2
    search: () => { if (!respExtra) return { stdout: S8 }; const o = JSON.parse(S8); respExtra(o); return { stdout: JSON.stringify(o) } }, env: { ACE_FEEDBACK_DOWNVOTE: '1', ...(sc.env ?? {}), ...extraEnv },
    files: { ...(sc.files ?? {}), ...extraFiles }, ...(model ? { model } : {}), ...(sc.selfEval ? { selfEval: true } : {}) })
  const settle = async () => { await h.clock.advance(1); await flushRejections(); for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 1)) }
  let afterReply: any = null
  if (sc.script) await sc.script({ $, h, settle, release })
  else {
    if (!sc.noPrev) { await mainTask($, h); await done($, sc.prev ?? applied()) }
    await submit($, sc.reply!)
    await settle()
    if (sc.reply2 !== undefined) { await submit($, sc.reply2); await settle() }
    afterReply = { files: voteFiles(h), lma: lma(h) }
    await mainTask($, h)
    await done($, 'did something else')
    await settle()
  }
  // a sink session sends no vote: 8.4.2 wrote failed null / downvote_sent true and sent nothing; the vote now ends vote_dropped sink AT CAST and the
  // judge rows say so (failed vote_dropped, downvote_sent false: pinned in vote_direct.test.ts). Only for a vote dropped as sink, compared as captured.
  const sunk = h.rows().some((x: any) => x.event === 'vote_dropped' && x.reason === 'sink')
  const sink842 = (r: any) => !sunk ? r : r.failed === 'vote_dropped' ? { ...r, failed: null } : r.event === 'rejection_detected' && r.downvote_sent === false ? { ...r, downvote_sent: true } : r
  const rows = h.rows().filter((x: any) => ['rejection_check', 'rejection_detected', 'upvote_check'].includes(x.event)).map(norm).map(sink842)
  return { h, snap: canon(dropStale(dropStatus(noVote({ afterReply, rows, end: { files: voteFiles(h), lma: lma(h) },
    feedback: h.learns().map((r: any) => h.trace(r).feedback ?? null), enqueued: h.enqueued.map((q: any) => JSON.parse(q.body ?? '{}').feedback ?? null),
    model: h.modelCalls.map((c: any) => c.system === REJECTION_SYSTEM ? 'rejection' : 'other'),
    // review S3: the whole sent traces, the learn argv (incl. the launcher meta) and the sink files
    full: { traces: h.learns().map((r: any) => h.trace(r)), argv: h.learns().map((r: any) => r.argv), parked: h.enqueued.map((q: any) => ({ argv: q.argv, body: JSON.parse(q.body ?? 'null') })),
      sink: [...h.files.keys()].filter((k: string) => k.startsWith('/home/u/sink/')).map((k: string) => JSON.parse(h.files.get(k)!))
        .sort((a: any, b: any) => String(a.result?.summary).localeCompare(String(b.result?.summary))) } })))) }
}
// Every vote goes straight into the queue on its own feedback-only trace now (io/vote.ts queueVote; pinned in vote_direct.test.ts): the 8.4.2 capture
// carried it in the next learn trace. Both sides are compared WITHOUT the vote's way out: the learn traces' feedback (the actual one has none), the
// pending vote files, and the queued feedback-only traces. Every other byte (rows, the lock = the claim, the record, the traces, argv, model calls) is still compared.
const isVoteOnly = (b: any) => !!b && b.feedback !== undefined && Array.isArray(b.trajectory) && !b.trajectory.length
const noFb = (t: any) => { if (!t || typeof t !== 'object') return t; const { feedback, ...x } = t; return x }
const noVoteFiles = (f: any) => f && { ...f, 'pending-downvote.json': null, 'pending-upvote.json': null }
export const noVote = (v: any): any => ({ ...v,
  ...(v.afterReply ? { afterReply: { ...v.afterReply, files: noVoteFiles(v.afterReply.files) } } : {}), end: { ...v.end, files: noVoteFiles(v.end.files) },
  feedback: v.feedback.map(() => null), enqueued: v.enqueued.filter((f: any) => f === null),
  full: { ...v.full, traces: v.full.traces.map(noFb), parked: v.full.parked.filter((q: any) => !isVoteOnly(q.body)), sink: v.full.sink.map(noFb) } })

// every trajectory step of a sent trace now carries `status` (ok | failed | denied | interrupted | unknown); the 8.4.2 golden has none, so the
// ACTUAL snapshot is compared without that key on trajectory steps (an object with both `step` and `tool`); everything else stays byte-identical.
const dropStatus = (v: any): any => Array.isArray(v) ? v.map(dropStatus) : v && typeof v === 'object'
  ? Object.fromEntries(Object.entries(v).filter(([k]) => !(k === 'status' && 'step' in v && 'tool' in v)).map(([k, x]) => [k, dropStatus(x)])) : v
// stale_check (log only): a trace of a task with injected lessons gains metadata.stale_check, which the 8.4.2 golden cannot have. Exactly that
// key is cut from the ACTUAL snapshot (and `metadata` only when nothing else is in it); its content is pinned in stale_check.test.ts.
const dropStale = (v: any): any => {
  // 8.4.20: the execution row gains used_ids (ids only; pinned in turn.test.ts); the 8.4.2 golden has none, so it is cut from the ACTUAL row text
  // (plain JSON or escaped inside the launcher script), everything else stays byte-identical
  if (typeof v === 'string') return v.replace(/(?<="used_ids_count\\?": \d+), \\?"used_ids\\?": \[[^\]]*\]/g, '')  // only right after used_ids_count (the row position): a used_ids in the queue meta or the trace still fails the golden
    .replace(/, \\?"used_kinds\\?": \{[^}]*\}/g, '').replace(/, \\?"self_eval_used_ids\\?": \[[^\]]*\]/g, '')  // the execution row gains used_kinds and self_eval_used_ids (local; pinned in applied_evidence.test.ts)
    .replace(/(?<="used_source\\?": \\?"[a-z]+\\?"), \\?"used_evidence\\?": \{[^}]*\}/g, '')  // applied_evidence: the execution row gains used_evidence (counts only; pinned in applied_evidence.test.ts), right after used_source
    .replace(/, \\?"self_eval(?:_ms|_ids)?\\?": (?:\\?"[a-z_]+\\?"|\d+)/g, '').replace(/, \\?"self_eval_model\\?": \\?"[^"\\]*\\?"/g, '')  // the execution row gains the self-eval outcome (fixed words and numbers; pinned in self_eval_row.test.ts)
  if (Array.isArray(v)) return v.map(dropStale)
  if (!v || typeof v !== 'object') return v
  const o: any = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, dropStale(x)]))
  if (o.event === 'execution') { delete o.used_evidence; for (const k of ['self_eval', 'self_eval_ms', 'self_eval_ids', 'self_eval_model', 'used_kinds', 'self_eval_used_ids']) delete o[k] }
  if (o.event === 'rejection_check') delete o.weak  // weak rejection: a reject verdict in [0.5, 0.8) says weak 'off' while the capabilities are off (pinned in weak_rejection.test.ts)
  if ('answer_tail' in o && 'applied_log_ids' in o) delete o.declared_ids  // the vote record gains the declared ids (weak rejection, local; pinned in weak_rejection.test.ts)
  if (typeof o.event === 'string') delete o.plugin_version  // 8.4.24: every relevance row carries it; pinned in plugin_version_row.test.ts
  if (o.trajectory) delete o.shown_by_retrieval  // 8.4.12: a new top-level trace field the 8.4.2 golden cannot have; pinned in shown_by_retrieval.test.ts
  if (o.trajectory && o.metadata?.stale_check) { delete o.metadata.stale_check; if (!Object.keys(o.metadata).length) delete o.metadata }
  return o
}
// 8.4.5: the trace no longer carries the four used_ids_* fields and the execution / learn_dispatched rows no longer the two
// per-source counts; the captured golden is compared without exactly those (everything else stays byte-identical).
const GONE = ['used_ids_model', 'used_ids_tokens', 'used_ids_model_list', 'used_ids_tokens_list']
const drop845 = (v: any): any => typeof v === 'string' ? v.replace(/, "used_ids_model": \d+, "used_ids_tokens": \d+/g, '')
  : Array.isArray(v) ? v.map(drop845) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !GONE.includes(k)).map(([k, x]) => [k, drop845(x)])) : v
// 8.4.6: the trace carries no client-set timestamp (the server stamps the receive time): dropped from every captured trace (an object
// with a trajectory); git.timestamp and the log rows are untouched.
const drop846 = (v: any): any => Array.isArray(v) ? v.map(drop846) : v && typeof v === 'object'
  ? Object.fromEntries(Object.entries(v).filter(([k]) => !(k === 'timestamp' && 'trajectory' in v)).map(([k, x]) => [k, drop846(x)])) : v
// the trace no longer carries effort_level, effort_weight and render_path (the server reads none of them): dropped from every captured trace (an object with a
// trajectory) of the 8.4.2 golden and of the judge-gates capture; everything else stays byte-identical.
const NO_FIELDS = ['effort_level', 'effort_weight', 'render_path']
export const dropTraceFields = (v: any): any => Array.isArray(v) ? v.map(dropTraceFields) : v && typeof v === 'object'
  ? Object.fromEntries(Object.entries(v).filter(([k]) => !(NO_FIELDS.includes(k) && 'trajectory' in v)).map(([k, x]) => [k, dropTraceFields(x)])) : v
const G845: any = dropTraceFields(drop846(drop845(GOLDEN_842)))
// 8.4.10 (queue fix): the Python learn child (lib/trace.ts LEARN_CHILD) holds an engine send in the queue first. Its source travels in
// the learn argv, plain or as a literal inside the launcher script: masked on both sides (the queue tests cover the child); every other
// argument is still compared byte for byte.
const CHILD_HEAD = 'import json,os,re,subprocess,sys,time\n'
const maskChild = (v: any): any => typeof v === 'string'
  ? (v.startsWith(CHILD_HEAD) ? '<LEARN_CHILD>' : v.replace(/"import json,os,re,subprocess,sys,time\\n(?:[^"\\]|\\.)*"/g, '"<LEARN_CHILD>"'))
  : Array.isArray(v) ? v.map(maskChild) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskChild(x)])) : v
const G846: any = maskChild(G845)
// no phrase list and no praise by words: the scenarios whose reply was decided by a phrase are gone (their 8.4.2 capture judged no text). The 8.4.2 rows of
// the rest (and ONLY those: the captures of SCENARIOS, all taken under the old words) are compared with exactly two changes to a rejection_check /
// rejection_detected row: the phrase fields matched / blocked are cut, and only when they are null or absent (a row that a phrase decided, or a
// detect_source 'phrase', throws: it cannot be hidden); and a rejection_check failed 'no_phrase' (no judge ran) reads 'judge_off'. Every other field
// and every other row is compared as captured.
const dropPhrase = (v: any): any => Array.isArray(v) ? v.map(dropPhrase) : v && typeof v === 'object'
  ? (['rejection_check', 'rejection_detected'].includes(v.event) ? (({ matched, blocked, ...x }) => {
      if ((matched ?? null) !== null || (blocked ?? null) !== null || x.detect_source === 'phrase') throw new Error('an 8.4.2 row decided by a phrase: ' + JSON.stringify(v))
      return x.event === 'rejection_check' && x.failed === 'no_phrase' ? { ...x, failed: 'judge_off' } : x
    })(v)
    : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, dropPhrase(x)]))) : v
export const GOLDEN: any = Object.fromEntries(Object.entries(G846).filter(([k]) => k in SCENARIOS).map(([k, v]) => [k, noVote(dropPhrase(v))]))
