// tool.call: tool records for the learn, the late subagent inject at a run's first tool call, the domain shift.
import { logSubagentError, subagentRender } from './agent'
import { armState } from './prompt'
import { reinjectIds } from './compose'
import { readJson, readText, writePrivate } from '../io/fs'
import { nowIso, relLog } from '../io/log'
import { DOMAIN_MS, hitResult, reuseGet, reuseStore, search } from '../io/spawn'
import { type Arm, type Load, type Sess, cohortEnv, conversationArm, declaredOn, enqueue, injects, momentOn, noteVisible, visibleIds, disabled, ensure, readState, searchOrigin, updateState, uuid, type HookArgs, recordTool, refreshMarker } from '../io/state'
import { DECLARED_LINE, injectedContents } from '../lib/evidence'
import { MOMENT_CAP, MOMENT_HEAD, MOMENT_TOP, layoutAMember, layoutValue } from '../lib/cohort'
import { DOMAIN_CAP, rankSort, renderDomainShift, renderLayoutDomainShift } from '../lib/render'
import { redact } from '../lib/redact'
import { safeComponent as safe } from '../lib/state'
import { basenameQuery, cpSlice, domainNames, matchDomainToPath, normWs } from '../lib/text'
import { fullStepsOn, toolRec } from '../lib/trace'

// The subagent report tool. CC 2.1.316's typed tool table (claude-code-tools) has no entry for it (only the Agent
// result's internal `handback` fields mention it), but it exists at runtime as `SubagentHandback({ message })`
// for subagents: matched by name, the input read untyped.
export const HANDBACK_TOOL = 'SubagentHandback'
export async function lateInject($: any, L: Load, s: Sess, key: string): Promise<string | null> {
  const query = L.late.get(key)
  if (query === undefined) return null
  L.late.delete(key)
  const st = await readState($, s, key)
  if (!st || await disabled($, s)) return null
  const t0 = await $.clock.now()
  const tsid: string = st.task_session_id
  const sr = await search($, s, query, tsid, undefined, DOMAIN_MS, tsid, await searchOrigin($, L, s), L)
  if (!sr.resp) { await logSubagentError($, s, sr); return null }
  const r = await subagentRender($, L, s, sr, query, st.agent_type ?? 'unknown', tsid, t0, st.parent_task_id, { late: true })
  await updateState($, L, s, key, { ids: r.ids, retrievalId: sr.resp.retrieval_id || null, rlog: r.rlog, rendered: r.rendered, ...armState(r), renderLayout: r.layout,
    contents: injectedContents(r.patterns, r.ids) })
  return r.context
}
// ace_domain_shift.main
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
    const query = basenameQuery(file)
    if (!query) return null
    const t1 = await $.clock.now()
    const state = await readState($, s, key)
    const tsid: string = state?.task_session_id ?? uuid()
    const cached = await reuseGet($, L, s, 'domain', query, key)
    const sr: any = cached ? hitResult(cached) : await search($, s, query, undefined, 8, DOMAIN_MS, tsid, await searchOrigin($, L, s), L)  // §16 P8: no pin; tsid for the state merge and --session-id
    if (!cached) await reuseStore($, L, s, 'domain', query, key, sr.resp)
    // A failed search stays retryable. Parallel domains: the newest claim writes, so the finishing order cannot flip it.
    if (sr.resp && L.lastClaim.get(key) === matched) await $.fs.write(lastFile, matched)
    const arm = await conversationArm($, L, s)
    const pats: any[] = sr.resp?.similar_patterns || []
    const { rd, fresh } = await surface($, L, s, key, sr, state, tsid, arm, matched)
    await relLog($, s, { timestamp: await nowIso($), event: 'domain_shift', hook: 'PostToolUse', session_id: s.sessionId, project_id: s.project,
      from_domain: last, to_domain: matched, file_path: file.slice(0, 200), patterns_found: rd?.shown ?? 0, search_succeeded: !!sr.resp,
      patterns_injected: rd?.ids.length ?? 0, render_cohort: arm?.arm ?? 'unset', patterns_deduped: pats.length - fresh.length,
      hook_ms: await $.clock.now() - t1, agent_id: e.agentId ?? null, cache_hit: !!cached, search_ms: sr.ms, pin_failed: sr.pinFailed || undefined, pin_skipped: sr.pinSkipped, source: 'mod' })
    return rd?.shown ? rd.context : null
  } finally { L.claims.delete(claim) }
}

// stage c: the conversation's arm gates a domain-shift style injection (control or an unreadable flag: the search ran, nothing is
// injected); ids still visible in THIS context (main: since the last compaction; a subagent: its own run) are skipped, the rest of the
// server's answer fill in (no extra search: the server decides how many). P3: `reason` (no domain) and `top` (the first fresh rows
// in bandit_rank order) for the moment-of-need re-surface; with declared use on, its factual id line follows that block.
async function surface($: any, L: Load, s: Sess, key: string, sr: any, state: any, tsid: string, arm: Arm | null, domain: string, reason?: string, top?: number) {
  const env = await cohortEnv($, s)  // layout (a): the conversation's layout cohort (own salt), arms budget/full only
  const la = injects(arm) && (arm.arm === 'budget' || arm.arm === 'full') && layoutAMember(s.sessionId, env)
  const line = reason && injects(arm) && await declaredOn($, s) ? '\n' + DECLARED_LINE : ''
  // select + render + record in ONE critical section per context: parallel shifts (other domains) never pick the same id
  const pats: any[] = sr.resp?.similar_patterns || []
  return enqueue(L, `visible:${s.sdir}:${key}`, async () => {
    const seen = !injects(arm) ? new Set<string>() : new Set([...await visibleIds($, s, key), ...(key === 'main' ? await reinjectIds($, L, s) : [])])
    let fresh = pats.filter(p => !seen.has(p?.id))
    if (top !== undefined) fresh = rankSort(fresh).slice(0, top)
    const resp = fresh.length === pats.length ? sr.resp : { ...sr.resp, similar_patterns: fresh }
    const cap = DOMAIN_CAP - line.length  // the 10K hook cap holds with the line
    const rd = injects(arm) && fresh.length
      ? la ? renderLayoutDomainShift(resp, domain, env.ACE_RENDER_LAYOUT_A_HINT === '1', reason, cap) : renderDomainShift(resp, domain, reason, cap) : null
    if (rd?.shown) {
      await noteVisible($, L, s, key, rd.ids)
      // F-080: merge the injected ids + log ids; keep the task's FIRST retrieval_id.
      await updateState($, L, s, key, { ids: rd.ids, rlog: rd.rlog, tsid, retrievalId: state?.retrieval_id ? undefined : sr.resp.retrieval_id || undefined,
        contents: injectedContents(rd.patterns, rd.ids), renderLayout: la ? layoutValue(env) : undefined })  // undefined keeps what the main render set
    }
    return { rd: rd?.shown ? { ...rd, context: rd.context + line } : rd, fresh }
  })
}

// P3 moment of need (this conversation's switch on): the first successful edit of a file and the first failed tool call of a task
// re-surface the top MOMENT_TOP fresh rows of a search for that file / that failure, as context on the tool's result. At most
// MOMENT_CAP per task (main: the prompt's task; a subagent: its run, by agentId). Claimed before the search (parallel calls of a
// batch); a claim is kept when the search fails (no retry loop). One text-free `moment_of_need` row per search.
export const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
export const momentClaimFile = (s: Sess, key: string) => `${s.sdir}/moment-${safe(key)}.json`
// (c) the query: the failing command and the error head, redacted BEFORE it is cut and leaves the machine
export function failureQuery(e: any, r: any): string {
  const err = typeof r?.text === 'string' ? r.text : typeof r?.result === 'string' ? r.result : ''
  const raw = [typeof e?.command === 'string' ? e.command : '', err].filter(Boolean).join('\n').slice(0, 4000)
  return cpSlice(normWs(redact(raw)), MOMENT_HEAD)
}
export async function momentOfNeed($: any, L: Load, e: any, r: any, key: string): Promise<string | null> {
  const reason = r.isError ? 'first_failure' : EDIT_TOOLS.has(e.tool) ? 'first_edit' : null
  if (!reason) return null
  const s = await ensure($, L)
  if (!s || await disabled($, s) || !(await momentOn($, s))) return null
  const file: unknown = reason === 'first_edit' ? e.file_path ?? e.notebook_path : undefined
  if (reason === 'first_edit' && (typeof file !== 'string' || !file)) return null
  const query = reason === 'first_edit' ? basenameQuery(file as string) : failureQuery(e, r)
  if (!query) return null
  const state = await readState($, s, key)
  const tsid = state?.task_session_id
  if (typeof tsid !== 'string' || !tsid) return null  // no task to credit into
  const f = momentClaimFile(s, key)
  const claimed = await enqueue(L, f, async () => {
    const d = await readJson($, f)
    const cur = d?.tsid === tsid && Array.isArray(d.files) && Number.isInteger(d.n) ? d : { tsid, files: [] as unknown[], failure: false, n: 0 }
    if (cur.n >= MOMENT_CAP) return false
    if (reason === 'first_edit') { if (cur.files.includes(file)) return false; cur.files.push(file) }
    else { if (cur.failure === true) return false; cur.failure = true }
    cur.n++
    await writePrivate($, f, JSON.stringify(cur))
    return true
  })
  if (!claimed) return null
  const t1 = await $.clock.now()
  const cached = reason === 'first_edit' ? await reuseGet($, L, s, 'domain', query, key) : null
  const sr: any = cached ? hitResult(cached) : await search($, s, query, undefined, 8, DOMAIN_MS, tsid, await searchOrigin($, L, s), L)
  if (!cached && reason === 'first_edit') await reuseStore($, L, s, 'domain', query, key, sr.resp)
  const arm = await conversationArm($, L, s)
  const pats: any[] = sr.resp?.similar_patterns || []
  const { rd } = await surface($, L, s, key, sr, state, tsid, arm, '', reason, MOMENT_TOP)
  await relLog($, s, { timestamp: await nowIso($), event: 'moment_of_need', hook: 'PostToolUse', reason, session_id: s.sessionId, project_id: s.project,
    returned: pats.length, injected: rd?.shown ?? 0, ids: rd?.ids.length ?? 0, search_succeeded: !!sr.resp,
    render_cohort: arm?.arm ?? 'unset', search_ms: sr.ms, hook_ms: await $.clock.now() - t1, agent_id: e.agentId ?? null, cache_hit: !!cached, source: 'mod' })
  return rd?.shown ? rd.context : null
}

// P1: applied_patterns, served here (ahead of the permission check: it only notes ids, so no prompt). The ids injected into THIS
// context's task (main, or the subagent's own state by agentId) count; the rest is ignored. Off for this conversation: noted nowhere.
// Not a trajectory step (no tool record): the declaration is evidence, not work.
export async function declareUse($: any, L: Load, e: any): Promise<{ result: string }> {
  try {
    const s = await ensure($, L)
    if (!s || !(await declaredOn($, s))) return { result: 'ok' }
    const key: string = e.agentId ?? 'main'
    const asked: unknown[] = Array.isArray(e.ids) ? e.ids : []
    const known = new Set<string>((await readState($, s, key))?.pattern_ids ?? [])
    const ids = [...new Set(asked.filter((x): x is string => typeof x === 'string' && known.has(x)))]
    if (ids.length) await updateState($, L, s, key, { declared: ids })
    await relLog($, s, { timestamp: await nowIso($), event: 'declared_use', via: 'tool', declared: ids.length, ignored: asked.length - ids.length,
      session_id: s.sessionId, agent_id: e.agentId ?? null, source: 'mod' })
  } catch { /* a declaration never fails the call */ }
  return { result: 'ok' }
}

// P1: the tool is registered per process (session.start) but OFFERED per conversation: every loop (main and each subagent, asked
// before its first request and again at each call) is offered it only while THIS conversation's declared use is on and its arm
// injects; control and off conversations and their subagents are not shown it, and a call there is refused. A fresh conversation
// draws its arm here if no prompt drew it yet; anything unreadable or a throw: not offered (fail closed).
export async function toolOffer($: HookArgs<'tool.offer'>[0], L: Load, e: HookArgs<'tool.offer'>[1], next: HookArgs<'tool.offer'>[2]) {
  if (!L.declaredTool || e.tool !== L.declaredTool) return next(e)
  try {
    const s = await ensure($, L)
    if (s && injects(await conversationArm($, L, s)) && await declaredOn($, s)) return next(e)
  } catch { /* not offered */ }
  return { isOffered: false }
}

export async function toolCall($: HookArgs<'tool.call'>[0], L: Load, e: HookArgs<'tool.call'>[1], next: HookArgs<'tool.call'>[2]) {
  if (L.declaredTool && (e.tool as string) === L.declaredTool) return declareUse($, L, e) as any
  await refreshMarker($, L, true)  // handoff to the Python hook of this event
  const t0 = Date.now()
  const r: any = await next(e)
  await refreshMarker($, L)  // the call itself can outlast the marker
  const key = (e as any).agentId ?? 'main'
  if (key === 'main') L.mainSeen++
  let s: Sess | null = null
  try {
    s = await ensure($, L)
    if (s) {
      // opt-out: nothing full built or kept on disk either; round 8 I4: the env is read once per load
      if (L.fullStepsEnv === undefined) L.fullStepsEnv = fullStepsOn(await $.env.get('ACE_TRACE_FULL_STEPS'))
      const rec = toolRec(e.tool, e, r.result, !!r.isError, r.deny, t0, Date.now(), typeof r.text === 'string' ? r.text : undefined, L.fullStepsEnv)
      await recordTool($, L, s, key, rec)
    }
    if ((e.tool as string) === HANDBACK_TOOL && key !== 'main' && typeof (e as any).message === 'string') L.handback.set(key, (e as any).message)
  } catch { /* accumulation never breaks a tool call */ }
  const contexts: string[] = []
  try {
    const late = s && !r.deny ? await lateInject($, L, s, key) : null
    if (late) contexts.push(late)
    if (!r.deny && !r.isError && ['Read', 'Glob', 'Grep'].includes(e.tool)) {
      const shift = await domainShift($, L, e, key)
      if (shift) contexts.push(shift)
    }
    if (!r.deny) {
      const mon = await momentOfNeed($, L, e, r, key)
      if (mon) contexts.push(mon)
    }
  } catch { /* injection never breaks a tool call */ }
  return contexts.length ? { ...r, context: [...(r.context ?? []), ...contexts] } : r
}
