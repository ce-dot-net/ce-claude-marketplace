// ACE mod suite, 8.4.17: every main task ends in exactly one terminal row in the relevance log; every skip / lost row carries the task id.
// Rows only (no text field, no behaviour change). Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { HUMAN, SDIR, done, host, mainTask, settle, submit, until } from './helpers.ts'

const STATE = `${SDIR}/patterns-used-main.json`
const rowsOf = (h: any, ...ev: string[]) => h.rows().filter((l: any) => ev.includes(l.event))
const terminal = (h: any, tsid: string) => rowsOf(h, 'task_replaced', 'session_end_pending', 'turn_dropped', 'learn_skipped', 'learn_dispatched').filter((l: any) => l.task_session_id === tsid)
const mk = () => (on: any) => host(on, { search: () => ({ stdout: S8 }) })

test('(i) a new human prompt replaces a running task -> one task_replaced by:human_prompt with the old id', async ($, on) => {
  const h = mk()(on)
  await mainTask($, h)
  const old = h.state()!.task_session_id
  await submit($, HUMAN + ' once more, now for the second hook')
  const rows = terminal(h, old)
  expect(rows.map((l: any) => [l.event, l.by])).toEqual([['task_replaced', 'human_prompt']])
  expect(rows[0].source).toBe('mod'); expect(rows[0].session_id).toBeTruthy(); expect(rows[0].timestamp).toBeTruthy()
  expect(JSON.stringify(rows[0])).not.toContain('domain shift')
  expect(h.state()!.task_session_id).not.toBe(old)
})

test('(i) no previous state -> no task_replaced', async ($, on) => {
  const h = mk()(on)
  await submit($)
  expect(rowsOf(h, 'task_replaced').length).toBe(0)
})

test('(ii) a machine turn with a main state present -> one turn_dropped anchor_mismatch with that id; no state -> nothing', async ($, on) => {
  const h = mk()(on)
  await mainTask($, h)
  const tsid = h.state()!.task_session_id
  await submit($, '<task-notification>x</task-notification>', 'task-notification')
  await $.turn.start({ text: '<task-notification>x</task-notification>', turnId: 't2' } as any)
  await $.turn.complete({ answer: 'ok', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any)
  expect(terminal(h, tsid).map((l: any) => [l.event, l.why])).toEqual([['turn_dropped', 'anchor_mismatch']])
})

test('(ii) a pure machine turn with no state writes nothing', async ($, on) => {
  const h = mk()(on)
  await $.turn.start({ text: 'x', turnId: 't9' } as any)
  await $.turn.complete({ answer: 'ok', durationMs: 5, isAborted: false, turnId: 't9', reason: 'answer' } as any)
  expect(rowsOf(h, 'turn_dropped').length).toBe(0)
})

test('(iii) a second queued prompt overwrites the pending slot -> one task_replaced by:pending_slot with the first queued id', async ($, on) => {
  const h = mk()(on)
  await mainTask($, h)
  const queue = (text: string) => $.prompt.submit({ text, wait: false, origin: { kind: 'composer' }, turnId: 't1' } as any)
  await queue(HUMAN + ' queued first, about the hook')
  const first = JSON.parse(JSON.parse(h.files.get(`${SDIR}/mod-pending-main.v2.json`)!).state).task_session_id
  expect(rowsOf(h, 'task_replaced').length).toBe(0)
  await queue(HUMAN + ' queued second, about the band')
  const rows = rowsOf(h, 'task_replaced')
  expect(rows.map((l: any) => [l.by, l.task_session_id])).toEqual([['pending_slot', first]])
})

test('(iv) session end with a task state on disk -> one session_end_pending deferred:false', async ($, on) => {
  const h = mk()(on)
  await mainTask($, h)
  const tsid = h.state()!.task_session_id
  await $.session.end({ reason: 'other', sessionId: 'sess-1', resume: {} } as any)
  expect(terminal(h, tsid).map((l: any) => [l.event, l.deferred])).toEqual([['session_end_pending', false]])
})

test('(iv) session end with no state -> no row', async ($, on) => {
  const h = mk()(on)
  await $.session.end({ reason: 'other', sessionId: 'sess-1', resume: {} } as any)
  expect(rowsOf(h, 'session_end_pending').length).toBe(0)
})

test('(v) learn_deferred, the notification never comes, session end -> session_end_pending deferred:true', async ($, on) => {
  const h = mk()(on)
  await mainTask($, h)
  const tsid = h.state()!.task_session_id
  await ($ as any).classic.Stop({ session_id: 'sess-1', background_tasks: [{ type: 'subagent', status: 'running' }] })
  await done($, 'waiting')
  expect(rowsOf(h, 'learn_deferred').length).toBe(1)
  await $.session.end({ reason: 'other', sessionId: 'sess-1', resume: {} } as any)
  expect(rowsOf(h, 'session_end_pending').filter((l: any) => l.task_session_id === tsid).map((l: any) => l.deferred)).toEqual([true])
})

test('learn_skipped no_substantial_work carries state.task_session_id', async ($, on) => {
  const h = mk()(on)
  await mainTask($, h, [])
  const tsid = h.state()!.task_session_id
  await done($)
  expect(rowsOf(h, 'learn_skipped').map((l: any) => [l.reason, l.task_session_id])).toEqual([['no_substantial_work', tsid]])
})

test('learn_skipped trivial_task carries state.task_session_id', async ($, on) => {
  const h = mk()(on)
  await mainTask($, h)
  const st = JSON.parse(h.files.get(STATE)!)
  h.files.set(STATE, JSON.stringify({ ...st, user_prompt: '' }))
  await done($)
  expect(rowsOf(h, 'learn_skipped').map((l: any) => [l.reason, l.task_session_id])).toEqual([['trivial_task', st.task_session_id]])
})

test('learn_skipped no_task_state carries the turn anchor', async ($, on) => {
  const h = mk()(on)
  await mainTask($, h)
  const tsid = h.state()!.task_session_id
  h.files.delete(STATE)
  await done($)
  expect(rowsOf(h, 'learn_skipped').map((l: any) => [l.reason, l.task_session_id])).toEqual([['no_task_state', tsid]])
})

test('learn_skipped state_unreadable carries the turn anchor', async ($, on) => {
  let armed = false
  const h = host(on, { search: () => ({ stdout: S8 }), failRead: p => armed && p === STATE })
  await mainTask($, h)
  const tsid = h.state()!.task_session_id
  armed = true
  await done($)
  expect(rowsOf(h, 'learn_skipped').map((l: any) => [l.reason, l.task_session_id])).toEqual([['state_unreadable', tsid]])
})

test('abstain rows (turn_error) carry the task id', async ($, on) => {
  const h = mk()(on)
  await mainTask($, h)
  const tsid = h.state()!.task_session_id
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'error' } as any)
  expect(rowsOf(h, 'learn_skipped').map((l: any) => [l.reason, l.task_session_id])).toEqual([['turn_error', tsid]])
})

test('learn_lost no_python carries the task id', async ($, on) => {
  const h = host(on, { noPython: true, search: () => ({ stdout: S8 }) })
  await mainTask($, h)
  const tsid = h.state()!.task_session_id
  await done($)
  await until('the learn_lost row', () => rowsOf(h, 'learn_lost').length > 0)
  expect(rowsOf(h, 'learn_lost').map((l: any) => [l.reason, l.task_session_id])).toEqual([['no_python', tsid]])
})
