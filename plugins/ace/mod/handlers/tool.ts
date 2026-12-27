// tool.call: tool records for the learn, the late subagent inject at a run's first tool call, the domain shift.
import { noteSwallowed } from '../io/health'
import { logSubagentError, subagentRender, textFields } from './agent'
import { armState } from './prompt'
import { reinjectIds } from './compose'
import { readJson, readText } from '../io/fs'
import { nowIso, relLog, renderStats, serverFields } from '../io/log'
import { DOMAIN_MS, hitResult, reuseGet, reuseStore, search } from '../io/spawn'
import { LAUNCHING_TOOLS, noteLaunch } from '../io/continuation'
import { type Load, type Sess, cohortEnv, conversationArm, enqueue, injects, noteVisible, visibleIds, disabled, ensure, readState, searchOrigin, updateState, uuid, type HookArgs, recordTool } from '../io/state'
import { FRAMING_LINE, injectedContents } from '../lib/evidence'
import { renderDomainShift, rowCount, withoutIds } from '../lib/render'
import { safeComponent as safe, shownScoresOf, shownUpdate } from '../lib/state'
import { basenameQuery, domainNames, matchDomainToPath } from '../lib/text'
import { redact, redactedEmpty } from '../lib/redact'
import { fullStepsOn, toolRec } from '../lib/trace'
import { noteReceipt } from './show_receipt'
import { startAction, actionAtEnd } from './action_trigger'
import { markDelivered } from '../io/usermsg'
const FRAMED = '\n' + FRAMING_LINE  // 8.4.5: the framing line after every domain shift block, counted inside the 95,000-char ceiling

// The subagent report tool. CC 2.1.316's typed tool table (claude-code-tools) has no entry for it (only the Agent
// result's internal `handback` fields mention it), but it exists at runtime as `SubagentHandback({ message })`
// for subagents: matched by name, the input read untyped.
export const HANDBACK_TOOL = 'SubagentHandback'
export async function lateInject($: any, L: Load, s: Sess, key: string): Promise<string | null> {
  const q = L.late.get(key)
  if (q === undefined) return null
  const query = q.text
  L.late.delete(key)
  const st = await readState($, s, key)
  if (!st || await disabled($, s)) return null
  const t0 = await $.clock.now()
  const after = (L.tools.get(key) ?? []).length  // the carrying step is recorded; taken before the search, a parallel tool finishing meanwhile is a LATER step
  const tsid: string = st.task_session_id
  const sr = await search($, s, query, tsid, DOMAIN_MS, tsid, await searchOrigin($, L, s), L)
  if (!sr.resp) { await logSubagentError($, s, sr); return null }
  const r = await subagentRender($, L, s, sr, query, st.agent_type ?? 'unknown', tsid, t0, st.parent_task_id, { late: true, ...textFields(q as any) })
  await updateState($, L, s, key, { after, ids: r.ids, retrievalId: sr.resp.retrieval_id || null, rlog: r.rlog, shown: shownUpdate(sr.resp.retrieval_id, r, sr.engine === 'cache'), scores: shownScoresOf(r), renderedShown: r.renderedShown, renderedCredit: r.renderedCredit, renderedContents: r.renderedContents, renderedCached: sr.engine === 'cache', rendered: r.rendered, ...armState(r),
    contents: injectedContents(r.patterns, r.ids) })
  return r.context
}
// the domain shift (S0: the Python PostToolUse hook is gone; this is the only path)
export async function domainShift($: any, L: Load, e: any, key: string): Promise<string | null> {
  const s = await ensure($, L)
  if (!s || await disabled($, s)) return null
  let file: any = e.file_path || e.path
  if (!file && e.tool === 'Glob') { const g = e.pattern; file = typeof g === 'string' && g.includes('/') && !g.split('/').pop()!.includes('*') ? g : null }
  if (!file || typeof file !== 'string') return null
  if (!L.domains) { const d = await readJson($, `${s.pdir}/domains.json`); if (d && typeof d === 'object') L.domains = domainNames(d) }
  if (!L.domains) return null
  const matched = L.domains.find(d => matchDomainToPath(d, file.toLowerCase()))
  if (!matched) return null
  const lastFile = `${s.sdir}/domain-last-${safe(key)}.txt`
  const readLast = async () => ((await readText($, lastFile)) ?? '').trim().toLowerCase()
  if (await readLast() === matched) return null
  // Claim BEFORE searching: parallel Reads of a batch would all see the old domain.
  const claim = `${key}\0${matched}`
  if (L.claims.has(claim)) return null
  L.claims.add(claim)
  L.lastClaim.set(key, matched)
  try {
    const last = await readLast()
    if (last === matched) return null
    const query = redact(basenameQuery(file))  // a secret-looking token in a file name never leaves in the query
    if (!query || redactedEmpty(basenameQuery(file), query)) return null  // a hashed / secret-only file name: nothing to search for
    const t1 = await $.clock.now()
    const after = (L.tools.get(key) ?? []).length  // as in lateInject: the steps done now, before the search
    const state = await readState($, s, key)
    const tsid: string = state?.task_session_id ?? uuid()
    let cached = await reuseGet($, L, s, 'domain', query, key)
    const fresh$ = async () => search($, s, query, undefined, DOMAIN_MS, tsid, await searchOrigin($, L, s), L)  // §16 P8: no pin; tsid for the state merge and --session-id
    let sr: any = cached ? hitResult(cached) : await fresh$()
    if (!cached) await reuseStore($, L, s, 'domain', query, key, sr.resp)
    // A failed search stays retryable. Parallel domains: the newest claim writes, so the finishing order cannot flip it.
    const markLast = async () => { if (sr.resp && L.lastClaim.get(key) === matched) await $.fs.write(lastFile, matched) }
    // the marker is written only when the render is FINAL (below): a cached prefix that comes out `short` must still be able to search afresh, and if that search
    // fails the marker stays unwritten, so a later attempt for this domain still runs
    // stage c: the conversation's arm gates this path too (control or an unreadable flag: the search ran, nothing is injected);
    // ids still visible in THIS context (main: since the last compaction; a subagent: its own run) are skipped, the rest of the
    // server's top-8 fill in (no extra search: the server decides how many)
    const arm = await conversationArm($, L, s)
    // select + render + record in ONE critical section per context: parallel shifts (other domains) never pick the same id
    const section = (sr: any) => enqueue(L, `visible:${s.sdir}:${key}`, async () => {
      const seen = !injects(arm) ? new Set<string>() : new Set([...await visibleIds($, s, key), ...(key === 'main' ? await reinjectIds($, L, s) : [])])
      const resp = sr.resp ? withoutIds(sr.resp, seen) : sr.resp
      const fresh = resp ? rowCount(resp) : 0
      const total = sr.resp ? rowCount(sr.resp) : 0
      const rd = injects(arm) && fresh
        ? renderDomainShift(resp, matched, FRAMED, undefined, sr.resp) : null
      if (!(cached && rd?.short)) await noteReceipt($, L, s, { rid: sr.resp?.retrieval_id, origin: 'domain', ids: rd?.shown ? rd.ids : [], rlog: rd?.shown ? rd.rlog : {}, tsid })  // control / fully filtered = nothing shown
      // a cached PREFIX that dedupe walked past: nothing was recorded yet, the caller searches afresh (the same result as no cache)
      if (cached && rd?.short) return { rd, fresh, total, short: true }
      if (rd?.shown) {
        await noteVisible($, L, s, key, rd.ids)
        // a late shift of task N must not write into task N+1 (the state moved on while the search ran)
        const cur = await readState($, s, key)
        if (state?.task_session_id && cur?.task_session_id && cur.task_session_id !== tsid) return { rd, fresh, total, short: false }
        // F-080: merge the injected ids + log ids; keep the task's FIRST retrieval_id.
        await updateState($, L, s, key, { after, ids: rd.ids, rlog: rd.rlog, shown: shownUpdate(sr.resp.retrieval_id, rd, sr.engine === 'cache'), scores: shownScoresOf(rd), tsid, retrievalId: state?.retrieval_id ? undefined : sr.resp.retrieval_id || undefined,
          contents: injectedContents(rd.patterns, rd.ids) })
      }
      return { rd, fresh, total, short: false }
    })
    let out = await section(sr)
    if (out.short) { cached = null; sr = await fresh$(); await reuseStore($, L, s, 'domain', query, key, sr.resp); out = await section(sr) }
    await markLast()
    const { rd, fresh, total } = out
    await relLog($, s, { timestamp: await nowIso($), event: 'domain_shift', hook: 'PostToolUse', session_id: s.sessionId, project_id: s.project,
      from_domain: last, to_domain: matched, file_path: redact(file).slice(0, 200), patterns_found: rd?.shown ?? 0, search_succeeded: !!sr.resp,
      patterns_injected: rd?.ids.length ?? 0, ...renderStats(rd?.context, rd?.gate, rd?.shown, rd?.profile), render_cohort: arm?.arm ?? 'unset', patterns_deduped: total - fresh, ...serverFields(sr.resp),
      hook_ms: await $.clock.now() - t1, agent_id: e.agentId ?? null, cache_hit: !!cached, search_ms: sr.ms, pin_failed: sr.pinFailed || undefined, pin_skipped: sr.pinSkipped, source: 'mod' })
    return rd?.shown ? rd.context : null
  } finally { L.claims.delete(claim) }
}

export async function toolCall($: HookArgs<'tool.call'>[0], L: Load, e: HookArgs<'tool.call'>[1], next: HookArgs<'tool.call'>[2]) {
  const t0 = Date.now()
  const act = await startAction($, L, e)  // BEFORE the tool runs: the search runs beside it
  const r: any = await next(e)
  const key = (e as any).agentId ?? 'main'
  if (key === 'main') { L.mainSeen++; if (L.turnSeen !== undefined) L.turnSeen++ }
  else { const m = L.agentTurnSeen ??= new Map(); m.set(key, (m.get(key) ?? 0) + 1) }
  let s: Sess | null = null
  try {
    s = await ensure($, L)
    if (s) {
      // opt-out: nothing full built or kept on disk either; round 8 I4: the env is read once per load
      if (L.fullStepsEnv === undefined) L.fullStepsEnv = fullStepsOn(await $.env.get('ACE_TRACE_FULL_STEPS'))
      const rec = toolRec(e.tool, e, r.result, !!r.isError, r.deny, t0, Date.now(), typeof r.text === 'string' ? r.text : undefined, L.fullStepsEnv)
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
  const contexts: string[] = []
  try {
    const late = s && !r.deny ? await lateInject($, L, s, key) : null
    if (late) contexts.push(late)
    const a = await actionAtEnd($, L, e, key, act, (L.tools.get(key) ?? []).length, r.deny || r.isError ? { denied: !!r.deny } : undefined)  // never waits for the search
    if (a) contexts.push(a)
    if (!r.deny && !r.isError && ['Read', 'Glob', 'Grep'].includes(e.tool)) {
      const shift = await domainShift($, L, e, key)
      if (shift) contexts.push(shift)
    }
  } catch { /* injection never breaks a tool call */ void noteSwallowed($, L, 'tool.inject') }
  return contexts.length ? { ...r, context: [...(r.context ?? []), ...contexts] } : r
}
