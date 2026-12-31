// The search while an action runs, for the next steps: ONE extra search at the first relevant Read / Edit / Write / Bash of a task (interactive MAIN
// agent only), started when the tool is called (handlers/tool.ts); the model reads its answer only with a tool result. The tool result never waits for it: settled when that tool ends, it is delivered with it (delivered_step 0); still running,
// it stays pending on the load (one at most) and comes with the first later MAIN tool end that finds it settled (delivered_step = main tool ends since).
// A pending answer whose task ended (new task start, new claim, or the state moved on) is shown nowhere: one row task_ended + an empty receipt.
// Engine only, own 6000 ms budget (a slower answer is dropped), no retry, no ace-cli fallback, fail-open.
// Session end can take up to about 8 s in the worst case: up to 4 s waiting for a running action search plus the separate 4 s receipt drain.
// Gate: the server's `supports` "action_trigger_async" (io/state.ts actionTriggerAnnounced; the old word action_trigger is ignored); without it nothing happens.
import { engineScript, engineSearch } from '../io/spawn'
import { authHeld } from '../io/auth'
import { nowIso, relLog, renderStats, serverFields } from '../io/log'
import { type Load, type Sess, conversationArm, enqueue, injects, noteVisible, visibleIds, disabled, ensure, readState, searchOrigin, updateState, actionTriggerAnnounced, fullStepsEnabled } from '../io/state'
import { reinjectIds } from './compose'
import { noteReceipt } from './show_receipt'
import { FRAMING_LINE, injectedContents } from '../lib/evidence'
import { isValidPatternId, fateOf, renderAction, rowCount, withoutIds } from '../lib/render'
import { shownScoresOf, shownUpdate } from '../lib/state'
import { sanitizeResp, pyLoads } from '../lib/pyjson'
import { CONTROL_MARK, redactSafe } from '../lib/redact'
import { accountHome } from '../io/usermsg'
import { cpSlice, dropTrailingSlashes } from '../lib/text'
import { OFF_PROGRAMS } from '../lib/trace'

export const ACTION_MS = 6000, QUERY_MAX = 400
const FRAMED = '\n' + FRAMING_LINE
const done = new WeakMap<Load, string>()  // the claim: the task session id last claimed (main only, tasks are sequential), so it never grows
const waiting = new WeakMap<Load, Pending>()  // the one action whose answer was not there when its tool ended (main only)
const homeAsked = new WeakSet<Load>()  // the account-home lookup started (once per load, whatever its outcome)
// the passwd account home for the home rule: started once per load for a bound project whose server announced the action search, never awaited here
// the homes of the path rule: none until the account home is known (lookup failed or still running: no path, fail closed)
export const queryHomes = (env: string | undefined, acct: string | undefined) => acct ? [env, acct] : []
export function lookupHome($: any, L: Load): void { if (homeAsked.has(L)) return; homeAsked.add(L); void accountHome($, L).catch(() => undefined) }
const LISTING = /^\s*(ls|ll|la|tree|pwd)(\s|$)/
const FILE_TOOLS = ['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit']
// a mark not on a letter, digit or such mark; or any default-ignorable code point anywhere (variation selectors, the grapheme joiner, Mongolian free
// variation selectors, Khmer inherent vowels, Hangul fillers, soft hyphen, zero-width characters): hiding characters are never sent in a path, so the
// Hangul fillers, which passed before as letters, now withhold it too (on purpose)
const STRAY_MARK = /(?:^|[^\p{L}\p{N}\p{M}])\p{M}|\p{Default_Ignorable_Code_Point}/u

// the query of a file tool: operation, project-relative path (a path outside the project is left out), task excerpt; redacted, <= 400 chars.
// a Bash step: full steps on (`full`) = the whole command, redacted before the 400 code-point cut, whitespace kept, no task text;
// off = today's text: `run <first word>` + the redacted task (whitespace collapsed), cut at 400; nothing of the command after its first word
// home rule: a working folder equal to home or above it is no project root (no path at all), and a path with a dot segment (.ssh, .github, .env) is never sent
// home: the env HOME and the passwd account home (either may be missing); compared without letter case, both in NFC; none known = no path (fail closed)
export function actionQuery(e: any, cwd: string, task: string, home?: string | (string | undefined)[], full = false): string | null {
  const tool = String(e.tool)
  let op: string, rel = ''
  if (FILE_TOOLS.includes(tool)) {
    const f = e.file_path ?? e.notebook_path
    if (typeof f !== 'string' || !f) return null
    op = tool === 'Read' ? 'read' : tool === 'Write' ? 'write' : 'edit'
    // compared in one Unicode form (NFC): a home written decomposed (NFD, as macOS file names often are) is still home
    const root = dropTrailingSlashes(cwd), lr = root.toLowerCase().normalize('NFC')
    const homes = [home ?? []].flat().map(h => dropTrailingSlashes(h ?? '').toLowerCase().normalize('NFC')).filter(Boolean)
    rel = (root && f.startsWith(root + '/') ? f.slice(root.length + 1) : f.startsWith('/') || f.startsWith('~') ? '' : f).normalize('NFC')  // checked and sent in NFC
    // never send: a path that climbs out (../), a Windows drive or UNC path, a backslash path; an empty cwd or '/' cannot tell project from outside
    // fail closed: only plain path characters (letters, digits, _ @ . + - space, /, and a combining mark directly after a letter, a digit or such a mark, as
    // in Hindi and Thai names; never a default-ignorable code point) and no segment that begins with a dot (`..`, `.ssh`, `.github`); URLs,
    // drives, UNC, %-escapes, backslashes all fail. A decomposed Latin name (NFD, as macOS writes é) was withheld before and is now sent composed (NFC).
    if (!root || !/^[\p{L}\p{M}\p{N}_@.+ \/-]+$/u.test(rel) || STRAY_MARK.test(rel) || /(^|\/)\./.test(rel) || !homes.length || homes.some(h => h === lr || h.startsWith(lr + '/'))) rel = ''
  } else if (tool === 'Bash') {
    const c = typeof e.command === 'string' ? e.command : ''
    if (!c.trim() || LISTING.test(c)) return null
    if (full) { const r = redactSafe(c); return r.includes(CONTROL_MARK) ? null : cpSlice(r, QUERY_MAX) }
    const w = /^\s*([a-z][\w.-]*)/.exec(c)?.[1]
    op = w ? 'run ' + w : 'run'
  } else return null
  const head = redactSafe([op, rel].filter(Boolean).join(' '))
  const q = `${head} ${redactSafe(String(task ?? '')).replace(/\s+/g, ' ').trim()}`.trim()
  return q.includes(CONTROL_MARK) ? null : cpSlice(q.slice(0, 2 * QUERY_MAX), QUERY_MAX)  // control-hidden text: no search with it; 400 code points (never a lone surrogate)
}

const capId = (x: unknown): string | undefined => typeof x === 'string' && x.length <= 64 ? x : undefined
export const actionOp = (tool: string) => tool === 'Read' ? 'read' : tool === 'Bash' ? 'run' : 'edit'
// the row's subject, CLOSED: subject_tool = the tool name (a file tool or Bash: actionQuery searches for nothing else); subject = 'file' for a file tool
// (nothing of the path), for Bash the program word when it is on the fixed program list (lib/trace.ts OFF_PROGRAMS), else 'other'
export function actionSubject(e: any): { subject_tool: string; subject: string } {
  const tool = String(e?.tool)
  if (tool !== 'Bash') return { subject_tool: FILE_TOOLS.includes(tool) ? tool : 'other', subject: FILE_TOOLS.includes(tool) ? 'file' : 'other' }
  const prog = (String(e?.command ?? '').trim().split(/\s+/)[0] ?? '').split('/').pop() ?? ''
  return { subject_tool: 'Bash', subject: OFF_PROGRAMS.includes(prog) ? prog : 'other' }
}
export type Pending = { tsid: string; query: string; op: string; run: Promise<{ resp: any | null; ms: number; timedOut: boolean; rid?: string; arrivedMs?: number }>; settled?: boolean; step: number; startMs?: number; subject?: { subject_tool: string; subject: string } }
// before next(e): claim and start. Never throws.
export async function startAction($: any, L: Load, e: any): Promise<Pending | null> {
  try {
    if ((e as any).agentId || L.interactive === false) return null
    const s = await ensure($, L)
    if (!s || await disabled($, s) || !await actionTriggerAnnounced($, s)) return null
    lookupHome($, L)
    const st = await readState($, s, 'main')
    const tsid: string | undefined = st?.task_session_id
    if (!tsid || st.task_origin) return null  // no task yet, or a machine task
    if (done.get(L) === tsid) return null  // claimed already: the later steps of the task read no switch
    const full = e.tool === 'Bash' && await fullStepsEnabled($, s).catch(() => false)  // the learn trace's reading (env + stored server word); a failed read = off
    const query = actionQuery(e, s.cwd, st.user_prompt ?? '', queryHomes(await $.env.get('HOME'), L.acctHome), full)  // no path until the account home lookup succeeded (failed or still running: fail closed)
    if (!query) return null
    if (await authHeld($, s)) return null  // before the claim: a session that cannot search does not spend it (the control arm searches too: counterfactual)
    const script = await engineScript($, 'search.js')
    if (!script) return null
    if (done.get(L) === tsid) return null  // check and set with no await between: parallel first tools claim once
    done.set(L, tsid)
    const arm0 = await conversationArm($, L, s)  // 8.4.24: the server wants the arm as its own field; unreadable -> omitted
    const origin = { ...await searchOrigin($, L, s), origin: 'action', ...(arm0 ? { arm: arm0.arm === 'control' ? 'control' : 'treatment' } : {}) } as any
    const t0 = await $.clock.now()
    const run = engineSearch($, s, script, query, tsid, ACTION_MS, origin).then(async (r: any) => {
      const arrivedMs = await $.clock.now(), ms = arrivedMs - t0
      const rid = typeof r?.resp?.retrieval_id === 'string' ? r.resp.retrieval_id : undefined
      const slow = ms > ACTION_MS
      return { resp: 'resp' in r && !slow ? r.resp : null, ms, timedOut: slow || 'timeout' in r, rid, arrivedMs }
    }).catch(async () => { const arrivedMs = await $.clock.now(); return { resp: null, ms: arrivedMs - t0, timedOut: false, arrivedMs } })
    const p: Pending = { tsid, query, op: actionOp(String(e.tool)), run, step: 0, startMs: t0, subject: actionSubject(e) }
    run.finally(() => { p.settled = true }).catch(() => undefined)  // read at tool ends without awaiting the search; set on either path, never an unhandled rejection
    return p
  } catch { return null }
}

// at a tool end: deliver the action this tool started, or the pending one (main tool ends only) once settled; never awaits a running search.
// get, count, check and clear with no await between: parallel tool ends deliver once. Never throws.
export async function actionAtEnd($: any, L: Load, e: any, key: string, act: Pending | null, after: number, failed?: { denied: boolean }): Promise<string | null> {
  let p = act
  if (p && !failed && !p.settled) { endPending($, L); waiting.set(L, p); return null }  // a new claim ends an older pending one (another task)
  if (!p) {
    const w = key === 'main' ? waiting.get(L) : undefined
    if (!w) return null
    w.step++  // delivered_step counts every main tool end since the start, a skipped denied / failed one too
    if (!w.settled || failed) return null  // a denied / failed tool never carries it: still pending for the next main tool that succeeded
    waiting.delete(L); p = w
  }
  return deliverAction($, L, e, p, after, failed)
}
// a new task starts (handlers/prompt.ts): the pending action of the old one is finished (task_ended row) when its search ends, not waited for here
export function endPending($: any, L: Load): void {
  const w = waiting.get(L)
  if (w) { waiting.delete(L); void deliverAction($, L, {}, w, 0) }
}
// session end (handlers/session.ts): the pending action ends with the session (task_ended row + empty receipt). A running search is waited for at most
// `ms` (the handler's 4 s bound); still running then: the row without retrieval id (timed_out), no receipt.
export async function endPendingAtExit($: any, L: Load, ms: number): Promise<void> {
  const w = waiting.get(L)
  if (!w) return
  waiting.delete(L)
  if (!w.settled) await Promise.race([w.run, new Promise<void>(r => { $.clock.after(ms, () => r()) })])
  await deliverAction($, L, {}, w.settled ? w : { ...w, run: Promise.resolve({ resp: null, ms: undefined as any, timedOut: true }) }, 0, undefined, true)
}

// after next(e): the context to add (or null). `after` = tool steps done incl. the carrying step. Never throws.
export async function deliverAction($: any, L: Load, e: any, p: Pending, after: number, failed?: { denied: boolean }, ended?: boolean): Promise<string | null> {
  let s: Sess | null = null, label = 'unset'
  // times (epoch ms, numbers only) and the closed subject on every row: start_ms the search's start, arrived_ms its answer (absent: not awaited, or the
  // session ended first), delivered_ms the tool end that took the answer (absent when it was taken by no tool end: task or session ended, tool failed)
  const times = (r?: { arrivedMs?: number }, delivered?: number) => ({ ...(typeof p.startMs === 'number' ? { start_ms: p.startMs } : {}), ...(typeof r?.arrivedMs === 'number' ? { arrived_ms: r.arrivedMs } : {}),
    ...(typeof delivered === 'number' ? { delivered_ms: delivered } : {}), ...(p.subject ?? {}) })
  const base = async (more: object) => relLog($, s!, { timestamp: await nowIso($), event: 'action_trigger', hook: 'PostToolUse', session_id: s!.sessionId, project_id: s!.project, arm: label, shown: false, patterns_injected: 0, query_len: p.query.length, ...times(), source: 'mod', ...more }).catch(() => undefined)
  try {
    s = await ensure($, L)
    if (!s || await disabled($, s)) return null
    const S: Sess = s  // narrowed copy: `s` is also read by the catch-path closure, so TS widens it again after awaits
    const arm = await conversationArm($, L, S)
    const cohort: string = arm?.arm ?? 'unset'  // read before injects() narrows arm to never in the control branch
    label = !arm ? 'unset' : arm.arm === 'control' ? 'control' : 'treatment'
    if (failed) { await base({ ok: false, timed_out: false, tool_failed: true, denied: failed.denied }); return null }  // the tool failed or was denied: nothing is waited for or shown, still one row
    const r = await p.run
    if (ended || (await readState($, S, 'main'))?.task_session_id !== p.tsid) {  // the task (or the session) ended before the answer was delivered: shown nowhere, either arm
      await relLog($, S, { timestamp: await nowIso($), event: 'action_trigger', hook: 'PostToolUse', session_id: S.sessionId, project_id: S.project, ok: false, task_ended: true, timed_out: r.timedOut, patterns_injected: 0,
        retrieval_id: capId(r.rid), query_len: p.query.length, render_cohort: cohort, arm: label, shown: false, delivered_step: p.step, search_ms: r.ms, ...times(r), ...(r.resp ? fateOf(r.resp, { all: 'held_task_ended' }) : {}), source: 'mod' }).catch(() => undefined)
      await noteReceipt($, L, S, { rid: r.rid, origin: 'action', tsid: p.tsid })  // nothing shown
      return null
    }
    if (!r.resp) {  // timeout / crash / too slow / rejected: still one row (counts, booleans, ids only)
      await relLog($, S, { timestamp: await nowIso($), event: 'action_trigger', hook: 'PostToolUse', session_id: S.sessionId, project_id: S.project, ok: false, timed_out: r.timedOut, patterns_injected: 0,
        retrieval_id: capId(r.rid), query_len: p.query.length, render_cohort: cohort, arm: label, shown: false, delivered_step: p.step, search_ms: r.ms, ...times(r), source: 'mod' }).catch(() => undefined)
      return null
    }
    if (!injects(arm)) {  // control (or an unreadable arm): the search ran, nothing is shown, no state is touched; ids only in the row
      await relLog($, S, { timestamp: await nowIso($), event: 'action_trigger', hook: 'PostToolUse', session_id: S.sessionId, project_id: S.project, ok: true, arm: label, shown: false, retrieval_id: capId(r.resp.retrieval_id),
        lesson_ids: (r.resp.similar_patterns ?? []).map((x: any) => x?.id).filter((x: unknown) => isValidPatternId(x) && capId(x)).slice(0, 50), query_len: p.query.length, patterns_injected: 0, render_cohort: cohort, ...serverFields(r.resp), ...fateOf(r.resp, { all: arm ? 'held_control_arm' : 'held_arm_unset' }), delivered_step: p.step, search_ms: r.ms, ...times(r, await $.clock.now()), source: 'mod' }).catch(() => undefined)
      await noteReceipt($, L, S, { rid: r.resp.retrieval_id, origin: 'action', tsid: p.tsid })  // nothing shown
      return null
    }
    let fate: ReturnType<typeof fateOf> = fateOf(r.resp, { all: 'held_task_ended' })  // the relevance row's fate of every returned lesson (log only)
    const out = await enqueue(L, `visible:${S.sdir}:main`, async () => {
      const cur = await readState($, S, 'main')
      if (cur?.task_session_id !== p.tsid) return null  // the task moved on while the search ran
      const seen = new Set([...await visibleIds($, S, 'main'), ...await reinjectIds($, L, S)])
      const resp = withoutIds(r.resp, seen)
      fate = fateOf(r.resp, { seen })
      if (!rowCount(resp)) return null
      const rd = renderAction(resp, p.op, FRAMED, undefined, r.resp)
      fate = fateOf(r.resp, { shown: rd?.shown ? rd.ids : [], seen })
      if (!rd?.shown) return null
      await noteVisible($, L, S, 'main', rd.ids)
      await updateState($, L, S, 'main', { after, ids: rd.ids, rlog: rd.rlog, shown: shownUpdate(r.resp.retrieval_id, rd, false), scores: shownScoresOf(rd), tsid: p.tsid, expectTask: p.tsid,
        retrievalId: cur?.retrieval_id ? undefined : r.resp.retrieval_id || undefined, contents: injectedContents(rd.patterns, rd.ids) })
      return rd
    })
    // from here the rendered context is returned whatever happens: shown without a receipt or row is the harmless direction, a receipt with ids for text never returned is not
    try { await noteReceipt($, L, S, { rid: r.resp.retrieval_id, origin: 'action', ids: out?.shown ? out.ids : [], rlog: out?.shown ? out.rlog : {}, tsid: p.tsid }) } catch { /* shown, no receipt */ }
    const shownIds = out?.shown ? out.ids.filter(isValidPatternId) : []  // as the prompt search row's shown_ids: valid ids, shown order, absent when none
    try {
      await relLog($, S, { timestamp: await nowIso($), event: 'action_trigger', hook: 'PostToolUse', session_id: S.sessionId, project_id: S.project, ok: true, arm: label, shown: !!out, retrieval_id: capId(r.resp.retrieval_id), query_len: p.query.length, patterns_injected: out?.ids.length ?? 0,
        ...renderStats(out?.context, out?.gate, out?.shown, out?.profile), render_cohort: cohort, ...serverFields(r.resp), ...fate, delivered_step: p.step, search_ms: r.ms, ...times(r, await $.clock.now()),
        ...(shownIds.length ? { shown_ids: shownIds } : {}), source: 'mod' })
    } catch { /* the row (or its arguments) failed: the context still goes out */ }
    return out?.context ?? null
  } catch { if (s) await base({ ok: false, timed_out: false }); return null }  // a throw while delivering: one row, the tool result stays as it was
}
