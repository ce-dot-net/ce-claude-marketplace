// Two places where a deferred main task (marker learn-deferred: its learn waits for background work) was lost without any learn.
// A: a prompt promoted from the pending slot overwrites the main state: a deferred task there goes through the partial path first (person: partialDeferred,
//    machine: closeMachineTask), gated like the typed-prompt path; gate closed or no deferral = today's task_replaced by promoted_pending.
// B: the deferred task's own later turn ends aborted: the deferral and the state stay (one turn_end, attached deferred, reason aborted); a later
//    notification turn learns the task once. An aborted turn without a deferral is unchanged (learn_skipped turn_<reason>).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { HUMAN, PRJ, ROOT, SDIR, SID, done, host, mainTask, settle, submit } from './helpers.ts'
import { PARTIAL_TRACES_FILE, USER_MESSAGES_FILE, switchFileFor } from '../lib/cohort.ts'

const sw = (f: string) => `${ROOT}/${switchFileFor(f, 'org_t', PRJ)}`
const ANN = (f: string) => ({ [sw(f)]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }) })
const GC = '/home/u/.config/ace/config.json'
const mk = (on: any, partial = true) => host(on, { search: () => ({ stdout: S8 }),
  files: { ...(partial ? ANN(PARTIAL_TRACES_FILE) : {}), ...ANN(USER_MESSAGES_FILE), [GC]: JSON.stringify({ userMessages: true, partialTraces: true }) } })
const DEFER = `${SDIR}/learn-deferred`
const PEND = `${SDIR}/mod-pending-main.v2.json`
const QB = HUMAN + ' queued prompt B, about the band'
const PEER = '<cross-session-message from="bridge:session_x" from-name="Peer">please probe the nuc over ssh and fix the broken unit file there</cross-session-message>'
const NOTE = '<task-notification>agent finished</task-notification>'
const rowsOf = (h: any, ...ev: string[]) => h.rows().filter((r: any) => ev.includes(r.event))
const traces = (h: any) => h.learns().map((l: any) => h.trace(l))
const pendId = (h: any) => JSON.parse(JSON.parse(h.files.get(PEND)!).state).task_session_id
const queue = ($: any, turnId: string) => $.prompt.submit({ text: QB, wait: false, origin: { kind: 'composer' }, turnId } as any)
const bg = ($: any, running = true) => $.classic.Stop({ session_id: SID, background_tasks: running ? [{ type: 'subagent', status: 'running' }] : [] })
const mainTurnEnds = (h: any, turnFrom: number) => rowsOf(h, 'turn_end').slice(turnFrom).filter((r: any) => r.agent_id === null)

// ---------- A: the promoted prompt ----------
test('A person: a promoted prompt over a deferred task takes its partial trace first, then overwrites; no task_replaced', async ($, on) => {
  const h = mk(on)
  await mainTask($, h)
  const a = h.state()!.task_session_id
  await queue($, 't1')
  await bg($); await done($, 'waiting for the agent')
  const b = pendId(h)
  expect([rowsOf(h, 'learn_deferred').length, h.learns().length, h.files.has(DEFER)]).toEqual([1, 0, true])
  await $.turn.start({ text: QB, turnId: 't2' } as any); await settle(h)
  expect(h.learns().length).toBe(1)
  const t = traces(h)[0]
  expect([t.session_id, t.partial_deferred, 'success' in t.result]).toEqual([a, true, false])
  // the promoted text is never sent as the old task's follow-up: at turn start nothing says a person typed it (no origin), it stays the new task's text
  expect((t.user_messages ?? []).some((m: any) => m.source === 'follow_up_that_dropped_the_deferral' || m.text === QB)).toBe(false)
  expect(h.files.has('double-booked.json') || [...h.files.keys()].some((k: string) => k.endsWith('double-booked.json'))).toBe(false)
  expect([h.state()!.task_session_id, h.files.has(DEFER), h.files.has(PEND)]).toEqual([b, false, false])
  expect(rowsOf(h, 'task_replaced').length).toBe(0)
  expect(rowsOf(h, 'partial_trace_taken').map((r: any) => r.task_session_id)).toEqual([a])
})
test('A machine: a promoted prompt over a deferred machine task closes it through closeMachineTask (partial trace, its row), then overwrites', async ($, on) => {
  const h = mk(on)
  await $.prompt.submit({ text: PEER, wait: false, origin: { kind: 'peer' }, isMeta: true } as any)
  const a = h.state()!.task_session_id
  expect(h.state()!.task_origin).toBe('peer')
  await $.turn.start({ text: PEER, turnId: 't0' } as any)
  await $.tool.call({ tool: 'Bash', command: 'ssh nuc probe the unit' } as any)
  await queue($, 't0')
  const b = pendId(h)
  await bg($); await $.turn.complete({ answer: 'checked', durationMs: 5, isAborted: false, turnId: 't0', reason: 'answer' } as any)
  expect([h.files.has(DEFER), h.learns().length]).toEqual([true, 0])
  await $.turn.start({ text: QB, turnId: 't1' } as any); await settle(h)
  expect(h.learns().length).toBe(1)
  expect([traces(h)[0].session_id, traces(h)[0].partial_deferred]).toEqual([a, true])
  expect(rowsOf(h, 'machine_task_closed_by_peer').map((r: any) => [r.was, r.task_session_id, r.sent])).toEqual([['deferred', a, true]])
  expect([h.state()!.task_session_id, h.files.has(DEFER), rowsOf(h, 'task_replaced').length]).toEqual([b, false, 0])
})
test('A gate closed: today\'s behaviour (task_replaced by promoted_pending, nothing learned, no partial or machine row)', async ($, on) => {
  const h = mk(on, false)
  await mainTask($, h)
  const a = h.state()!.task_session_id
  await queue($, 't1')
  await bg($); await done($, 'waiting')
  await $.turn.start({ text: QB, turnId: 't2' } as any)
  expect(h.learns().length).toBe(0)
  expect(rowsOf(h, 'task_replaced').map((r: any) => [r.by, r.task_session_id])).toEqual([['promoted_pending', a]])
  expect(h.rows().some((r: any) => /^partial_|double_booked|machine_task_closed_by_peer/.test(r.event))).toBe(false)
})
test('A no deferral: a promoted prompt over an open (not deferred) task is unchanged (task_replaced by promoted_pending, nothing learned)', async ($, on) => {
  const h = mk(on)
  await mainTask($, h)
  const a = h.state()!.task_session_id
  await queue($, 't1')  // the turn t1 never completes: its state stays, no deferral
  await $.turn.start({ text: QB, turnId: 't2' } as any)
  expect(h.learns().length).toBe(0)
  expect(rowsOf(h, 'task_replaced').map((r: any) => [r.by, r.task_session_id])).toEqual([['promoted_pending', a]])
  expect(h.rows().some((r: any) => /^partial_|machine_task_closed_by_peer/.test(r.event))).toBe(false)
})

// ---------- B: the deferred task's own later turn ends aborted ----------
test('B an aborted notification turn of a deferred task keeps marker and state (one turn_end: deferred, aborted); a later notification learns it once', async ($, on) => {
  const h = mk(on)
  await mainTask($, h)
  const a = h.state()!.task_session_id
  await bg($); await done($, 'waiting for the agent')
  await submit($, NOTE, 'task-notification'); await $.turn.start({ text: NOTE, turnId: 'n1' } as any)
  await $.tool.call({ tool: 'Bash', command: 'git status' } as any)
  const from = rowsOf(h, 'turn_end').length
  await $.turn.complete({ answer: 'half', durationMs: 5, isAborted: true, turnId: 'n1', reason: 'aborted' } as any)
  expect(mainTurnEnds(h, from).map((r: any) => [r.task_session_id, r.attached, r.reason])).toEqual([[a, 'deferred', 'aborted']])
  expect([h.files.has(DEFER), h.state()?.task_session_id, h.learns().length]).toEqual([true, a, 0])
  expect(rowsOf(h, 'learn_skipped').filter((r: any) => r.task_session_id === a).length).toBe(0)
  await submit($, NOTE, 'task-notification'); await $.turn.start({ text: NOTE, turnId: 'n2' } as any)
  await $.tool.call({ tool: 'Bash', command: 'pytest -q' } as any); await bg($, false)
  await $.turn.complete({ answer: 'all merged', durationMs: 5, isAborted: false, turnId: 'n2', reason: 'answer' } as any); await settle(h)
  expect(traces(h).filter((t: any) => t.session_id === a).length).toBe(1)
  expect(traces(h)[0].partial_deferred).toBe(undefined)
  expect(h.files.has(DEFER)).toBe(false)
})
for (const [reason, isAborted] of [['aborted', true], ['error', false]] as [string, boolean][])
  test(`B an ${reason} turn without a deferral is unchanged (learn_skipped turn_${reason}, one turn_end cleared aborted, state gone)`, async ($, on) => {
    const h = mk(on)
    await mainTask($, h)
    const a = h.state()!.task_session_id
    const from = rowsOf(h, 'turn_end').length
    await $.turn.complete({ answer: 'half', durationMs: 5, isAborted, turnId: 't1', reason } as any)
    expect(mainTurnEnds(h, from).map((r: any) => [r.task_session_id, r.attached, r.reason])).toEqual([[a, 'cleared', 'aborted']])
    expect(rowsOf(h, 'learn_skipped').map((r: any) => [r.reason, r.task_session_id])).toEqual([[`turn_${reason}`, a]])
    expect([h.state(), h.learns().length]).toEqual([undefined, 0])
  })

// ---------- B follow-ups: a machine task, a typed prompt after the aborted turn, the gate closed ----------
const ANSWER = `${SDIR}/learn-deferred-answer.json`
const note = async ($: any, id: string) => { await submit($, NOTE, 'task-notification'); await $.turn.start({ text: NOTE, turnId: id } as any) }
const abort = ($: any, id: string) => $.turn.complete({ answer: 'half', durationMs: 5, isAborted: true, turnId: id, reason: 'aborted' } as any)
const finish = ($: any, id: string) => $.turn.complete({ answer: 'all merged', durationMs: 5, isAborted: false, turnId: id, reason: 'answer' } as any)
test('B machine: the aborted later turn of a deferred machine task keeps marker and state (one turn_end: deferred, aborted); a later notification learns it once', async ($, on) => {
  const h = mk(on)
  await $.prompt.submit({ text: PEER, wait: false, origin: { kind: 'peer' }, isMeta: true } as any)
  const a = h.state()!.task_session_id
  await $.turn.start({ text: PEER, turnId: 't0' } as any)
  await $.tool.call({ tool: 'Bash', command: 'ssh nuc probe the unit' } as any)
  await bg($); await $.turn.complete({ answer: 'checked', durationMs: 5, isAborted: false, turnId: 't0', reason: 'answer' } as any)
  expect([h.files.has(DEFER), h.state()!.task_origin]).toEqual([true, 'peer'])
  await note($, 'n1'); await $.tool.call({ tool: 'Bash', command: 'ssh nuc systemctl status x' } as any)
  const from = rowsOf(h, 'turn_end').length
  await abort($, 'n1')
  expect(mainTurnEnds(h, from).map((r: any) => [r.task_session_id, r.attached, r.reason])).toEqual([[a, 'deferred', 'aborted']])
  expect([h.files.has(DEFER), h.state()?.task_session_id, h.learns().length, rowsOf(h, 'learn_skipped').filter((r: any) => r.task_session_id === a).length]).toEqual([true, a, 0, 0])
  await note($, 'n2'); await $.tool.call({ tool: 'Bash', command: 'ssh nuc systemctl restart x' } as any); await bg($, false)
  await finish($, 'n2'); await settle(h)
  const mine = traces(h).filter((t: any) => t.session_id === a)
  expect(mine.length).toBe(1)
  expect([mine[0].task_origin, h.files.has(DEFER), h.state()]).toEqual(['peer', false, undefined])
})
test('B then a typed prompt: the aborted later turn\'s steps go with the partial trace the typed prompt takes, learned once', async ($, on) => {
  const h = mk(on)
  await mainTask($, h)
  const a = h.state()!.task_session_id
  await bg($); await done($, 'waiting for the agent')
  await note($, 'n1'); await $.tool.call({ tool: 'Bash', command: 'git status --short' } as any)
  await abort($, 'n1')
  expect([h.files.has(DEFER), h.state()?.task_session_id]).toEqual([true, a])
  await submit($, 'GitHub CI is no gate for server releases'); await settle(h)
  expect(h.learns().length).toBe(1)
  const t = traces(h)[0]
  expect([t.session_id, t.partial_deferred, t.trajectory.length]).toEqual([a, true, 3])
  expect(t.trajectory.map((s: any) => s.step)).toEqual([1, 2, 3])
  const steps = JSON.stringify(t.trajectory)
  expect([steps.includes('pytest -q'), steps.includes('git status --short')]).toEqual([true, true])
  await note($, 'n2'); await finish($, 'n2'); await settle(h)
  expect(traces(h).filter((x: any) => x.session_id === a).length).toBe(1)
})
test('B with the partial-trace gate closed: the aborted later turn keeps the deferral; the next notification learns the task whole, once, nothing left over', async ($, on) => {
  const h = mk(on, false)
  await mainTask($, h)
  const a = h.state()!.task_session_id
  await bg($); await done($, 'waiting for the agent')
  await note($, 'n1'); await $.tool.call({ tool: 'Bash', command: 'git status --short' } as any)
  await abort($, 'n1')
  expect([h.files.has(DEFER), h.files.has(ANSWER), h.state()?.task_session_id, h.learns().length]).toEqual([true, true, a, 0])
  await note($, 'n2'); await $.tool.call({ tool: 'Bash', command: 'pytest -q tests' } as any); await bg($, false)
  await finish($, 'n2'); await settle(h)
  const mine = traces(h).filter((t: any) => t.session_id === a)
  expect(mine.length).toBe(1)
  expect([mine[0].partial_deferred, 'success' in mine[0].result, mine[0].trajectory.length]).toEqual([undefined, true, 4])
  expect([h.files.has(DEFER), h.files.has(ANSWER), h.state()]).toEqual([false, false, undefined])
})
