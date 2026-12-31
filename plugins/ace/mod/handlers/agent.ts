// agent.spawn: the subagent search + inject (fork, resume and workflow-placeholder rules), and the anchors a run
// gets when no hook can rewrite its prompt.
import { returnedOf } from '../lib/render'
import { closedError, closedText } from '../lib/clean'
import { armState, cohortLabel, renderArm } from './prompt'
import { noteSwallowed } from '../io/health'
import { nowIso, relLog, renderStats, searchRow, serverFields, skipLog } from '../io/log'
import { SEARCH_MS, hitResult, reuseGet, reuseStore, search } from '../io/spawn'
import { type Load, type Sess, readState, searchOrigin, updateState, uuid, type HookArgs, disabled, ensure } from '../io/state'
import { injectedContents } from '../lib/evidence'
import { type ReceiptCall, THROW, newReceiptCall, prepareForCall, settleCall } from './show_receipt'
import { type StateUpdate, shownScoresOf, shownUpdate } from '../lib/state'
import { cpLen, skipReason, subagentBrief, subagentQuery } from '../lib/text'
import { type SentForm, subagentSearch } from '../lib/search_text'
import { redact, redactedEmpty } from '../lib/redact'
import { continueTask, noteLaunch, wakeKind } from '../io/continuation'
import { switchOn } from '../lib/switches'

// the sub-agent's ONE search text (lib/search_text.ts subagentSearch, the form SEARCH_TEXT.form; `description` = the parent's short description),
// redacted once more after it is built; every form is built from the brief redacted WHOLE before any cut; the raw 500 never leaves the machine (skip
// rules, trivial gate). form control_secret: nothing may be sent (text ''): the caller skips the search.
export const searchTextOf = (prompt: string, description: unknown): { text: string; form: SentForm } => {
  const b = subagentSearch(prompt, typeof description === 'string' ? description : undefined)
  if (b.form === 'control_secret') return b
  const t = redact(b.text)
  return t.trim() || b.form !== 'dense' ? { text: t, form: b.form } : { text: redact(subagentSearch(prompt, undefined, 'head500').text), form: 'head500_fallback' }
}
// the search row's text-free fields: the form (closed word: dense | head500 | head500_fallback | description_only) and the code points sent
export const textFields = (q: { text: string; form: SentForm }) => ({ query_form: q.form, query_len: cpLen(q.text) })
export async function logSubagentError($: any, s: Sess, sr: any, extra: Record<string, unknown> = {}) { return relLog($, s, { timestamp: await nowIso($), event: 'error', hook: 'SubagentStart', location: 'mod.search', ...closedError(sr.error), ...(sr.stderrClosed ?? closedText(sr.stderr)), pin_failed: sr.pinFailed || undefined, pin_ms: sr.pinMs, session_id: s.sessionId, ...extra, source: 'mod' }) }
// call: the hook call's own receipt object; the call settles it once its context went out (agentSpawn after next, toolCall at its return)
export async function subagentRender($: any, L: Load, s: Sess, sr: any, query: string, agentType: string, tsid: string, t0: number, parent: string | undefined, extra: any, call?: ReceiptCall) {
  const attr = `agent-type="${String(agentType).replace(/"/g, '&quot;')}"`
  // stage c: no dedupe here: a subagent starts with its own, empty context (the main conversation's injections are not in it)
  const r = await renderArm($, L, sr.resp, 'ace-patterns-subagent', attr, s)
  const receipt = await prepareForCall($, call, s, { rid: sr.resp.retrieval_id, origin: extra?.late ? 'late' : 'agent', ids: (r as any).ids ?? [], rlog: (r as any).rlog ?? {}, tsid })  // memory only
  await relLog($, s, searchRow({ hook: 'SubagentStart', sessionId: s.sessionId, userPrompt: query, query, returned: returnedOf(sr.resp), injected: r.patterns,
    projectId: s.project, orgId: s.org, agentType, cohort: cohortLabel(r), hookMs: await $.clock.now() - t0, nowIso: await nowIso($),
    extra: { search_ms: sr.ms, pin_ms: sr.pinMs, pin_failed: sr.pinFailed || undefined, pin_skipped: sr.pinSkipped, context_chars: r.context?.length ?? 0, ...renderStats(r.context, r.gate, r.patterns.length, r.profile), ...serverFields(sr.resp),
      ...((r as any).arm ? { arm: (r as any).arm } : {}), ...r.fate, task_session_id: tsid, parent_task_id: parent ?? null, engine: sr.engine, engine_reason: sr.engineWhy, source: 'mod', ...extra,
      ...(receipt ? { receipt, retrieval_id: sr.resp.retrieval_id, receipt_call: call!.id } : {}) } }))
  return r
}
// A run whose prompt no hook can rewrite (a resume, a wake, a workflow placeholder): its own task, a fresh pin (§12),
// and the search waits for its first tool call, the first place this run takes context. ace_subagent_start.py: an agent
// resumed after stopping searches afresh.
export async function anchorRun($: any, L: Load, s: Sess, key: string, text: string, fallback: string | undefined, agentType: string | undefined, parent: string | undefined) {
  const query = subagentQuery(text)
  await updateState($, L, s, key, { tsid: uuid(), userPrompt: subagentBrief(text) || fallback, hook: 'SubagentStart', parentTaskId: parent, agentType }, true)
  const skip = query ? skipReason(query, s.minChars, s.extraPrefixes) ?? (redactedEmpty(query, redact(query)) ? 'redacted_empty' : null) : null
  const q = query && !skip ? searchTextOf(text, fallback) : null  // `fallback` is the spawn's description
  if (q && q.form === 'control_secret') await skipLog($, s, L.interactive, 'SubagentStart', 'control_secret', { late: true })  // a reading of the brief hides a secret, no description to search with
  else if (q) L.late.set(key, q)  // the stored late text is the text sent: redacted (the skip check reads the raw 500)
  else if (skip) await skipLog($, s, L.interactive, 'SubagentStart', skip, { late: true })
}
// Workflow placeholder (§13.1): the prompt agent.spawn searched for is not what the agent runs, so its patterns never
// reached it: no credit, and a fresh pin so the search stays out of the learn's session. "" says nothing (docs: a run no hook sees).
export async function checkPlaceholder($: any, L: Load, s: Sess, agentId: string, prompt: string, text: string) {
  const seen = subagentQuery(prompt).slice(0, 200)
  if (!text || !seen || text.includes(seen) || wakeKind(text) === 'reminder') return  // a reminder-only line is never a task boundary
  const st = await readState($, s, agentId)
  if (!st) return
  L.placeholders.add(prompt)
  await anchorRun($, L, s, agentId, text, undefined, st.agent_type, st.parent_task_id ?? undefined)
  const tsid = (await readState($, s, agentId))?.task_session_id ?? null
  await relLog($, s, { timestamp: await nowIso($), event: 'workflow_placeholder', hook: 'SubagentStart', session_id: s.sessionId, agent_id: agentId, task_session_id: tsid, source: 'mod' })
}
export async function beforeSpawn($: any, L: Load, s: Sess, e: any, call?: ReceiptCall) {
  const t0 = await $.clock.now()
  const tsid = uuid()     // §12: every subagent is its own ACE session; the parent's id is correlation only
  const parent = await readState($, s, e.parentAgentId ?? 'main')
  const text = subagentQuery(e.prompt), query = redact(text)  // the query sent (and the reuse key) is redacted; the state redacts its own copy (the whole brief)
  const state: StateUpdate = { tsid, userPrompt: subagentBrief(e.prompt), hook: 'SubagentStart', parentTaskId: parent?.task_session_id ?? undefined, agentType: e.subagentType }
  const skip = L.placeholders.has(e.prompt) ? 'workflow_placeholder' : (skipReason(text, s.minChars, s.extraPrefixes) ?? (redactedEmpty(text, query) ? 'redacted_empty' : null))  // raw text for the rules
  if (skip) {
    await skipLog($, s, L.interactive, 'SubagentStart', skip)
    return { out: e, state }
  }
  // the text SENT (the form's, redacted); the reuse key follows it, so an answer to one text is never served for another (head500: the same key as before)
  const q = searchTextOf(e.prompt, e.description), sent = q.text
  if (q.form === 'control_secret') {  // a reading of the brief hides a secret and there is no usable description: no search, the agent starts without lessons
    await skipLog($, s, L.interactive, 'SubagentStart', 'control_secret')
    return { out: e, state }
  }
  const cached = await reuseGet($, L, s, 'subagent', sent, 'spawn:' + tsid)  // a spawn is a new agent: it has used nothing yet
  const sr: any = cached ? hitResult(cached) : await search($, s, sent, tsid, SEARCH_MS, tsid, await searchOrigin($, L, s), L)
  if (!cached) await reuseStore($, L, s, 'subagent', sent, 'spawn:' + tsid, sr.resp)
  if (!sr.resp) {
    await logSubagentError($, s, sr)
    return { out: e, state }
  }
  const r = await subagentRender($, L, s, sr, sent, e.subagentType, tsid, t0, state.parentTaskId, { workflow: e.workflow?.runId, cache_hit: !!cached, ...textFields(q) }, call)
  if (call) call.ctx = r.context ?? ''  // the last step: from here this context rides in the spawn's prompt
  return { out: r.context ? { ...e, prompt: `${e.prompt}\n\n${r.context}` } : e,
    state: { ...state, ids: r.ids, retrievalId: sr.resp.retrieval_id || null, rlog: r.rlog, shown: shownUpdate(sr.resp.retrieval_id, r, sr.engine === 'cache'), scores: shownScoresOf(r), renderedShown: r.renderedShown, renderedCredit: r.renderedCredit, renderedContents: r.renderedContents, renderedCached: sr.engine === 'cache', rendered: r.rendered, ...armState(r),
      contents: injectedContents(r.patterns, r.ids) } }
}

// a helper the main task resumes is its own: its id leaves the task's before_running (only a helper NOT in it defers the task)
async function ownResumed($: any, L: Load, s: Sess, id: string) {
  const st = await readState($, s, 'main')
  if (!Array.isArray(st?.before_running) || !st.before_running.includes(id)) return
  await updateState($, L, s, 'main', { before: st.before_running.filter((x: unknown) => x !== id), expectTask: st.task_session_id ?? null })
}
export async function agentSpawn($: HookArgs<'agent.spawn'>[0], L: Load, e: HookArgs<'agent.spawn'>[1], next: HookArgs<'agent.spawn'>[2]) {
  for (const k of L.learnedTurns) if (!k.startsWith('main:')) L.learnedTurns.delete(k)  // a (re)spawned agent runs a new turn: its turn.complete learns once
  let out: any = e, pending: any = null
  const call: ReceiptCall = newReceiptCall('agent')
  try {
    const s = await ensure($, L)
    const forkSearch = String(await $.env.get('ACE_SUBAGENT_INJECT_FORKS') ?? '') === '1'
    if (s && (!e.fork || !e.resume) && !(await disabled($, s))) {
      if (e.fork && !forkSearch) {  // §16 P7: a fork inherits the parent context incl. the injected block
        const parent = await readState($, s, e.parentAgentId ?? 'main')
        // Opt-in (ACE_FORK_RETRIEVAL_ID=1, default off: fork credit is unconfirmed server-side): its trace names the parent's retrieval
        // (correlation only, no own search). No ids: applied_log_ids and playbook_used stay [] -> nothing is credited a second time.
        const forkRid = switchOn(await $.env.get('ACE_FORK_RETRIEVAL_ID'))  // round 5 C4: 1 / true / on / yes
        pending = { out: e, state: { tsid: uuid(), userPrompt: subagentBrief(e.prompt), hook: 'SubagentStart',
          parentTaskId: parent?.task_session_id ?? undefined, agentType: e.subagentType || 'fork',
          ...(forkRid && typeof parent?.retrieval_id === 'string' && parent.retrieval_id ? { retrievalId: parent.retrieval_id, forkOf: parent.retrieval_id,
            ...(parent.search_org && parent.search_project ? { searchOrg: parent.search_org, searchProject: parent.search_project } : {}) } : {}) } }  // 8.2.6: and its binding
        await skipLog($, s, L.interactive, 'SubagentStart', 'fork_inherits_context')
      } else if (e.resume) {  // a rewrite of a resume is not applied. Same run with state: same task (§12). Reaped: a new one.
        const key = e.resume.agentId
        L.agentTypes.set(key, e.subagentType)
        const kind = wakeKind(e.prompt)  // woken by its own notification / a reminder after its task ended: that task continues (io/continuation.ts)
        // the main task resumes a helper (SendMessage): it runs again under the same id (docs, probe 2026-12-31), now as this task's own work
        if (e.parentAgentId === undefined && kind === 'none') await ownResumed($, L, s, key).catch(() => {})
        if (!(await readState($, s, key)) && !(kind !== 'none' && await continueTask($, L, s, key, e.prompt, kind))) {
          const parent = await readState($, s, e.parentAgentId ?? 'main')
          await anchorRun($, L, s, key, e.prompt, e.description, e.subagentType, parent?.task_session_id ?? undefined)
        }
      } else {
        pending = await beforeSpawn($, L, s, e, call)
        out = pending.out
      }
    }
  } catch { pending = null; out = e; call.ctx = undefined; void noteSwallowed($, L, 'agent.before') }
  // the receipt with the host's answer (handlers/show_receipt.ts shownBy): started (agentId), not denied. The answer does not echo the prompt, so beyond
  // the refusal "handed over to the host" is the furthest point visible
  let res: any = THROW
  try { res = await next(out) } finally { void settleCall($, L, call, res) }
  try {
    const s = L.sess
    if (pending && s && res.agentId && !res.deny) {
      // The docs do not order this against the agent's first events: merge, so nothing it already did is lost.
      const key = res.agentId as string
      // Persist BEFORE publishing the type: a turn.start that sees a known type but no state reads it as a woken
      // teammate and re-anchors the run (second tsid, second search). Unknown type = earlyStart, harmless.
      await updateState($, L, s, key, pending.state)
      L.agentTypes.set(key, (e as any).subagentType)
      if (pending.state?.parentTaskId) await noteLaunch($, L, s, 'agents', key, pending.state.parentTaskId)  // the launch record: this agent's launching task
      const early = L.earlyStart.get(key)
      L.earlyStart.delete(key)
      if ((e as any).workflow) {
        if (early === undefined) L.spawnPrompts.set(key, (e as any).prompt)
        else await checkPlaceholder($, L, s, key, (e as any).prompt, early)
      }
    }
  } catch { /* state failure: this subagent simply is not learned */ void noteSwallowed($, L, 'agent.state') }
  return res
}
