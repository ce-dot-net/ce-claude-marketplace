// tool.judge: the mod twin of the Python PermissionDenied hook. A deny the classifier made (no plugin wrote it) ends in one permission_gate trace
// (lib/permission.ts), at most one per tool per 60 s, never for an infrastructure abort. The verdict itself passes through untouched; the send
// runs on its own, after the hook returned. tool.judge is not a classic event: it also reaches guarded seats.
import { rm, run, writePrivate, readJson } from '../io/fs'
import { interpreter } from '../io/python'
import { CLAIM_SH, SINK_WRITE_SH } from '../lib/sh'
import { nowIso, relLog } from '../io/log'
import { LAUNCHER_MS, aceEnv, cliHead, engineScript, ids } from '../io/spawn'
import { authHeld } from '../io/auth'
import { enqueueVerified } from '../io/vote'
import { type HookArgs, type Load, type Sess, conversationArm, disabled, ensure, fullStepsEnabled, stateFile, uuid } from '../io/state'
import { appliedControlPct, normalizeVariant } from '../lib/cohort'
import { cohortEnv } from '../io/state'
import { pyDumps } from '../lib/pyjson'
import { safeComponent as safe } from '../lib/state'
import { dropTrailingSlashes } from '../lib/text'
import { FALLBACK_ON_3, detachedLearnArgv, learnArgv, reclaimTrace } from '../lib/trace'
import { DEBOUNCE_S, isInfraReason, permissionTrace } from '../lib/permission'
import { noteJudge } from '../lib/refused'

export async function toolJudge($: HookArgs<'tool.judge'>[0], L: Load, e: HookArgs<'tool.judge'>[1], next: HookArgs<'tool.judge'>[2]) {
  const r: any = await next(e)
  try { noteJudge(L, (e as any).tool_use_id, r) } catch { /* the verdict passes untouched */ }
  if (r?.decision === 'deny' && !r.plugin && !isInfraReason(r.reason)) void gate($, L, e as any).catch(() => undefined)
  return r
}

async function label($: any, L: Load, s: Sess): Promise<{ variant?: string; controlPct: number }> {
  const state = await readJson($, stateFile(s, 'main'))
  const stored = normalizeVariant(state?.render_variant)
  const arm = stored ? null : await conversationArm($, L, s)
  const legacy = typeof state?.render_variant === 'string' ? state.render_variant.trim().toLowerCase() : ''
  const variant = legacy === 'full' ? 'full' : legacy === 'compact' ? undefined : stored ?? normalizeVariant(arm?.arm)
  const controlPct = typeof state?.render_control_pct === 'number' ? state.render_control_pct : arm ? arm.controlPct : appliedControlPct(await cohortEnv($, s))
  return { variant, controlPct }
}

// the stamp's stat: null only when the stamp does not exist ($.fs.exists answers false); a failing exists or stat is 'err' (never read as an absent stamp)
async function statStamp($: any, path: string): Promise<any> {
  try { return (await $.fs.exists(path)) ? await $.fs.stat(path) : null } catch { return 'err' }
}

async function gate($: any, L: Load, e: { tool: string; input: unknown }) {
  const s = await ensure($, L)
  if (!s || !e.tool || await disabled($, s)) return
  const stamp = `${s.sdir}/permission-denied/${safe(e.tool)}.ts`, now = await $.clock.now()
  const st = await statStamp($, stamp)
  if (st === 'err') return  // not a plain not-found: the debounce state is unknown, the safe side is no send
  if (st && now - st.mtimeMs < DEBOUNCE_S * 1000) return
  // the debounce is recorded before the send, as the denial is a boundary signal not a retry target. Parallel denied calls race on it: each makes the claim
  // dir named after the stamp state it saw and the current 60 s bucket, an exclusive mkdir, so exactly one wins and sends. A crash leftover of an older
  // bucket has another name and never blocks; one of this bucket blocks until the bucket ends. No shell result: skip (never a duplicate burst).
  // ponytail: two racers straddling a bucket boundary inside the ms between a winner's mkdir and its stamp write may both send; a lock token would close it
  const seen = st ? Math.trunc(st.mtimeMs) : 0, bucket = Math.floor(now / (DEBOUNCE_S * 1000))
  const dir = stamp.slice(0, stamp.lastIndexOf('/')), tag = stamp.slice(stamp.lastIndexOf('/') + 1)
  if ((await run($, ['/bin/sh', '-c', CLAIM_SH, 'sh', `${stamp}.c${seen}.${bucket}`]))?.exitCode !== 0) return
  const again = await statStamp($, stamp)
  if (again === 'err') return  // someone already wrote the stamp (a racer across a bucket boundary): this window is taken
  if ((again ? Math.trunc(again.mtimeMs) : 0) !== seen) return
  await $.fs.write(stamp, String(now))
  const own = new RegExp(`^${tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.c(\\d+)\\.(\\d+)$`)  // exactly this tool's claims: safe() keeps dots, a prefix match would reach another tool
  for (const f of (await $.fs.list(dir).catch(() => [])) as any[]) {
    const m = own.exec(f.name)
    if (m && (Number(m[1]) < seen || (Number(m[1]) === seen && Number(m[2]) < bucket))) await rm($, `${dir}/${f.name}`)  // only strictly older ones: a newer window's claim stays
  }
  const { variant, controlPct } = await label($, L, s)
  const trace = { ...permissionTrace({ tool: e.tool, input: e.input, sessionId: s.sessionId, pluginVersion: s.clientId.slice(s.clientId.lastIndexOf('/') + 1), variant, controlPct, fullSteps: await fullStepsEnabled($, s) }) }  // off (either switch): the off form's closed word
  const qid = uuid(), body = pyDumps(trace)
  const sinkEnv = (await $.env.get('ACE_TRACE_SINK'))?.trim()
  if (sinkEnv) {  // nothing is sent (as the learn path)
    const sinkPath = /^file:(\/.+)$/.exec(sinkEnv)?.[1], dir = sinkPath === undefined ? undefined : dropTrailingSlashes(sinkPath)
    const sunk = dir ? await run($, ['/bin/sh', '-c', SINK_WRITE_SH, 'sh', `${dir}/ace-trace-${qid}.json`], { stdin: body }) : null
    await relLog($, s, { timestamp: await nowIso($), event: 'trace_sinked', hook: 'PermissionDenied', session_id: s.sessionId, trace_id: qid, path: dir ? `${dir}/ace-trace-${qid}.json` : null,
      bytes: body.length, error: !!dir && sunk?.exitCode === 0 ? null : 'sink_write_failed', source: 'mod' })
    return
  }
  const traceFile = `${s.root}/tmp/ace-trace-${qid}.json`
  const lock = `${s.sdir}/learn-inflight-permission-${safe(e.tool)}.lock`
  await writePrivate($, traceFile, body)
  await $.fs.write(lock, '')  // session.end keeps the dir while the detached child runs
  const log = `${s.logs}/ace-relevance.jsonl`
  const python = (await interpreter($, s.root)) ?? ''
  const utils = `${$.plugin.root}/shared-hooks/utils`
  const cliLearn = [...learnArgv(traceFile, undefined, [], 'detailed', [...await cliHead($), 'learn']), ...ids(s)]
  const eng = await engineScript($, 'learn.js')
  const learnCmd = eng ? [...learnArgv(traceFile, undefined, [], 'detailed', ['node', eng]), '--idempotency-key', qid, ...ids(s), FALLBACK_ON_3, ...cliLearn] : cliLearn
  const queue = pyDumps({ id: qid, root: s.root, utils, log, cwd: s.logRoot, on: (await $.env.get('ACE_TRACE_QUEUE')) !== '0',
    meta: { org: s.org ?? null, project: s.project, retrieval_id: null, applied_log_ids: [], hook: 'PermissionDenied', agent_type: 'permission_gate', session_id: s.sessionId } })
  const row = async (ok: boolean) => pyDumps({ timestamp: await nowIso($), event: 'permission_gate', hook: 'PermissionDenied', session_id: s.sessionId, project_id: s.project, tool: e.tool, learning_sent: ok, source: 'mod' })
  if (!python.trim()) {  // no Python >= 3.10: no launcher, no queue: nothing spawned, the trace file and the lock go, one learn_lost row
    await rm($, lock, traceFile)
    await relLog($, s, { timestamp: await nowIso($), event: 'learn_lost', reason: 'no_python', error_class: 'not_sent', attempts: 0, trace_id: qid,
      agent_type: 'permission_gate', hook: 'PermissionDenied', project_id: s.project, session_id: s.sessionId, source: 'mod' }).catch(() => undefined)
    return
  }
  if (await authHeld($, s)) {  // no token: the queue holds it, as a parked learn
    await enqueueVerified($, s, python, utils, traceFile, queue, qid)
    await rm($, lock, traceFile)
    return
  }
  const argv = detachedLearnArgv({ learnArgv: learnCmd, trace: traceFile, lock, log, rowOk: await row(true), rowFail: await row(false), errLog: `${s.root}/logs/ace-hook-errors.log`, python, cwd: s.logRoot, queue })
  const spawned = await run($, argv!, { env: aceEnv(s), timeoutMs: LAUNCHER_MS })
  if (!spawned || spawned.exitCode !== 0) {
    const parked = await reclaimTrace((a: string[]) => run($, a), traceFile)
    if (parked) { await enqueueVerified($, s, python, utils, parked, queue, qid); await rm($, lock, parked) }
  }
}
