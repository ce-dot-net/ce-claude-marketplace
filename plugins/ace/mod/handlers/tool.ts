// tool.call: tool records for the learn, the late subagent inject at a run's first tool call, the action search.
// (The file-name search on a domain change is removed in 8.4.30.)
import { noteSwallowed } from '../io/health'
import { logSubagentError, subagentRender, textFields } from './agent'
import { armState } from './prompt'
import { LATE_MS, search } from '../io/spawn'
import { LAUNCHING_TOOLS, noteLaunch } from '../io/continuation'
import { type Load, type Sess, disabled, ensure, hiddenFailureAnnounced, readState, refusedByAnnounced, searchOrigin, updateState, type HookArgs, recordTool } from '../io/state'
import { injectedContents } from '../lib/evidence'
import { shownScoresOf, shownUpdate } from '../lib/state'
import { fullStepsOn, hiddenFailure, toolRec } from '../lib/trace'
import { startAction, actionAtEnd } from './action_trigger'
import { type ReceiptCall, NO_ANSWER, newReceiptCall, settleCall } from './show_receipt'
import { markDelivered } from '../io/usermsg'
import { noteCheck, refusedBy, takeCall } from '../lib/refused'

// The subagent report tool. CC 2.1.316's typed tool table (claude-code-tools) has no entry for it (only the Agent
// result's internal `handback` fields mention it), but it exists at runtime as `SubagentHandback({ message })`
// for subagents: matched by name, the input read untyped.
export const HANDBACK_TOOL = 'SubagentHandback'
export async function lateInject($: any, L: Load, s: Sess, key: string, call?: ReceiptCall): Promise<string | null> {
  const q = L.late.get(key)
  if (q === undefined) return null
  const query = q.text
  L.late.delete(key)
  const st = await readState($, s, key)
  if (!st || await disabled($, s)) return null
  const t0 = await $.clock.now()
  const after = (L.tools.get(key) ?? []).length  // the carrying step is recorded; taken before the search, a parallel tool finishing meanwhile is a LATER step
  const tsid: string = st.task_session_id
  const sr = await search($, s, query, tsid, LATE_MS, tsid, await searchOrigin($, L, s), L)
  const times = { start_ms: t0, arrived_ms: await $.clock.now() }  // epoch ms: the late search's start and its answer (or failure)
  if (!sr.resp) { await logSubagentError($, s, sr, { late: true, agent_id: key, ...times }); return null }
  const r = await subagentRender($, L, s, sr, query, st.agent_type ?? 'unknown', tsid, t0, st.parent_task_id, { late: true, agent_id: key, ...textFields(q as any), ...times }, call)
  await updateState($, L, s, key, { after, ids: r.ids, retrievalId: sr.resp.retrieval_id || null, rlog: r.rlog, shown: shownUpdate(sr.resp.retrieval_id, r, sr.engine === 'cache'), scores: shownScoresOf(r), renderedShown: r.renderedShown, renderedCredit: r.renderedCredit, renderedContents: r.renderedContents, renderedCached: sr.engine === 'cache', rendered: r.rendered, ...armState(r),
    contents: injectedContents(r.patterns, r.ids) })
  if (call) call.ctx = r.context ?? ''  // the last step: toolCall returns it
  return r.context
}
// tool.check: the verdict is noted (flags only) and passed on unchanged; noting never breaks the check
export async function toolCheck(L: Load, e: any, next: (e: any) => Promise<any>) {
  const r = await next(e)
  try { noteCheck(L, e?.tool_use_id, r) } catch { /* the verdict passes untouched */ }
  return r
}
export async function toolCall($: HookArgs<'tool.call'>[0], L: Load, e: HookArgs<'tool.call'>[1], next: HookArgs<'tool.call'>[2]) {
  const t0 = Date.now()
  const act = await startAction($, L, e)  // BEFORE the tool runs: the search runs beside it
  const r: any = await next(e)
  // who refused it (lib/refused.ts): taken here whatever happens below, so the memory ends with the call
  const seen = takeCall(L, (e as any).tool_use_id)
  const by = r.deny ? 'hook' : refusedBy(seen, !!r.isError, r.result, !!L.postSeen, r.text)
  // privacy, every server: another plugin's refusal (its tool.call deny, its tool.check verdict), a call a person declined (Claude Code's own fixed
  // sentences, lib/refused.ts personDeclined) and a check deny naming nobody = the denied form: no input, output or reason. An ask nobody approved
  // otherwise (ask_unapproved) keeps the released failed step (and, with the word, the rule / hook / auto treatment)
  const quiet = !!r.deny || by === 'ask_declined' || by === 'unknown' || (by === 'hook' && !!seen?.plugin)  // another plugin's function hook at tool.check too
  const key = (e as any).agentId ?? 'main'
  if (key === 'main') { L.mainSeen++; if (L.turnSeen !== undefined) L.turnSeen++ }
  else { const m = L.agentTurnSeen ??= new Map(); m.set(key, (m.get(key) ?? 0) + 1) }
  let s: Sess | null = null, word = false
  try {
    s = await ensure($, L)
    if (s) {
      // opt-out: nothing full built or kept on disk either; round 8 I4: the env is read once per load
      if (L.fullStepsEnv === undefined) L.fullStepsEnv = fullStepsOn(await $.env.get('ACE_TRACE_FULL_STEPS'))
      // contract, only while the server announces refused_by (read for refused calls only): the step carries refused_by and is denied; a rule /
      // hook / auto refusal keeps the command and the machine's text through the usual redaction; the denied form stays the denied form
      word = !!by && await refusedByAnnounced($, s).catch(() => false)  // an unreadable word is not announced: the step is still recorded
      const text = typeof r.text === 'string' ? r.text : undefined
      const rec = word && !quiet ? toolRec(e.tool, e, r.result, true, undefined, t0, Date.now(), text, L.fullStepsEnv, by)
        : toolRec(e.tool, e, r.result, !!r.isError, r.deny ?? (quiet ? 'refused' : undefined), t0, Date.now(), text, L.fullStepsEnv, word ? by : undefined)
      if (by) rec.rcls = by  // local only (the relevance log's per-task counts), never sent
      // the host's own mark on an ok Bash step (lib/trace.ts hiddenFailure: its reading of printed text, test runs / builds / type checks / linters only,
      // internal to the host, absent on older hosts); counted locally always, sent only while the server announces hidden_failure; never a status change
      const hf = hiddenFailure(e.tool as string, rec, r.result)
      if (hf) { rec.hf = hf; if (await hiddenFailureAnnounced($, s).catch(() => false)) rec.hidden_failure = hf }
      await recordTool($, L, s, key, rec)
      // 8.4.21 proof of delivery: this main step ended after a typed text of the SAME turn, so that text was delivered with its result (io/usermsg.ts)
      if (key === 'main' && L.umWait && L.mainTurn !== undefined) await markDelivered($, L, s, await $.clock.now(), (L.tools.get('main') ?? []).length)
    }
    // the launch record (io/continuation.ts): a call that can start background work names its task, so the job's notification can find it
    const tu = (e as any).tool_use_id
    // a Bash only when it runs in the background (a foreground shell starts no job and would grow the record with every call)
    if (s && typeof tu === 'string' && tu && LAUNCHING_TOOLS.has(e.tool as string) && (e.tool !== 'Bash' || (e as any).run_in_background === true)) { const tsid = (await readState($, s, key))?.task_session_id; if (typeof tsid === 'string' && tsid) await noteLaunch($, L, s, 'tools', tu, { task_session_id: tsid, key, tool: e.tool as string }) }
    if ((e.tool as string) === HANDBACK_TOOL && key !== 'main' && typeof (e as any).message === 'string') L.handback.set(key, (e as any).message)
  } catch { /* accumulation never breaks a tool call */ void noteSwallowed($, L, 'tool.accumulate') }
  const contexts: string[] = [], lc: ReceiptCall = newReceiptCall('late')
  try {
    const late = s && !r.deny ? await lateInject($, L, s, key, lc) : null
    if (late) contexts.push(late)
    const a = await actionAtEnd($, L, e, key, act, (L.tools.get(key) ?? []).length, r.deny || r.isError ? { denied: !!r.deny || quiet || word } : undefined)  // never waits for the search
    if (a) contexts.push(a)
  } catch { /* injection never breaks a tool call */ void noteSwallowed($, L, 'tool.inject') }
  const ret = contexts.length ? { ...r, context: [...(r.context ?? []), ...contexts] } : r
  // the late search's receipt: only for a context this return carries. The host answers nothing about a tool result's context (no later answer to
  // inspect): this return is the furthest point the plugin can see (NO_ANSWER)
  if (lc.ctx !== undefined && lc.ctx !== '' && !contexts.includes(lc.ctx)) lc.ctx = undefined
  void settleCall($, L, lc, NO_ANSWER)
  return ret
}
