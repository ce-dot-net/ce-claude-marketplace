// tool.judge: the mod twin of the Python PermissionDenied hook. A deny the classifier made (no plugin wrote it) ends in one permission_gate trace
// (lib/permission.ts), at most one per tool per 60 s, never for an infrastructure abort. The verdict itself passes through untouched; the send
// runs on its own, after the hook returned. tool.judge is not a classic event: it also reaches guarded seats.
import { rm, run, writePrivate, readJson } from '../io/fs'
import { interpreter } from '../io/python'
import { SINK_WRITE_SH } from '../lib/sh'
import { nowIso, relLog } from '../io/log'
import { LAUNCHER_MS, aceEnv, cliHead, engineScript, ids } from '../io/spawn'
import { authHeld } from '../io/auth'
import { enqueueVerified } from '../io/vote'
import { type HookArgs, type Load, type Sess, conversationArm, disabled, ensure, stateFile, uuid } from '../io/state'
import { appliedControlPct, normalizeVariant } from '../lib/cohort'
import { cohortEnv } from '../io/state'
import { pyDumps } from '../lib/pyjson'
import { safeComponent as safe } from '../lib/state'
import { FALLBACK_ON_3, detachedLearnArgv, learnArgv, reclaimTrace } from '../lib/trace'
import { DEBOUNCE_S, isInfraReason, permissionTrace } from '../lib/permission'

export async function toolJudge($: HookArgs<'tool.judge'>[0], L: Load, e: HookArgs<'tool.judge'>[1], next: HookArgs<'tool.judge'>[2]) {
  const r: any = await next(e)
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

async function gate($: any, L: Load, e: { tool: string; input: unknown }) {
  const s = await ensure($, L)
  if (!s || !e.tool || await disabled($, s)) return
  const stamp = `${s.sdir}/permission-denied/${safe(e.tool)}.ts`, now = await $.clock.now()
  const st = await $.fs.stat(stamp).catch(() => null)
  if (st && now - st.mtimeMs < DEBOUNCE_S * 1000) return
  // the debounce is recorded before the send, as the denial is a boundary signal not a retry target. Parallel denied calls race on it: the write lands only
  // while the stamp still stands at the version just seen (0: absent), so one of them sends. A build without ifVersion writes plain (answers nothing).
  const ifVersion = st ? st.version : 0
  const claim: any = ifVersion === undefined ? await $.fs.write(stamp, String(now)) : await $.fs.write(stamp, String(now), { ifVersion } as any)
  if (claim && claim.isSet === false) return
  const { variant, controlPct } = await label($, L, s)
  const trace = permissionTrace({ tool: e.tool, input: e.input, sessionId: s.sessionId, pluginVersion: s.clientId.slice(s.clientId.lastIndexOf('/') + 1), variant, controlPct })
  const qid = uuid(), body = pyDumps(trace)
  const sinkEnv = (await $.env.get('ACE_TRACE_SINK'))?.trim()
  if (sinkEnv) {  // nothing is sent (as the learn path)
    const dir = /^file:(\/.+)$/.exec(sinkEnv)?.[1]?.replace(/\/+$/, '')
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
