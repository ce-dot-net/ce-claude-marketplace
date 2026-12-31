// ACE mod suite, 8.4.18 item 1: every finished turn ends in exactly ONE terminal row per task id (ids only, no text).
// Priority when rows compete for one id (mod/io/log.ts endRow): a real learn outcome row > task_replaced / session_end_pending > turn_dropped.
// A turn_dropped is superseded by a later real end; the same or a lower row for an id that already has an end in this load is not written again.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { HUMAN, SDIR, done, host, mainTask, settle, submit } from './helpers.ts'

const STATE = `${SDIR}/patterns-used-main.json`
const PEND = `${SDIR}/mod-pending-main.v2.json`
const rowsOf = (h: any, ...ev: string[]) => h.rows().filter((l: any) => ev.includes(l.event))
const ends = (h: any, tsid: string) => rowsOf(h, 'task_absorbed', 'task_replaced', 'session_end_pending', 'turn_dropped', 'learn_skipped', 'learn_dispatched').filter((l: any) => l.task_session_id === tsid)
const mk = () => (on: any) => host(on, { search: () => ({ stdout: S8 }) })
const queue = ($: any, text: string) => $.prompt.submit({ text, wait: false, origin: { kind: 'composer' }, turnId: 't1' } as any)
const pendId = (h: any) => JSON.parse(JSON.parse(h.files.get(PEND)!).state).task_session_id
const QB = HUMAN + ' queued prompt B, about the band'

test('promotion: a pending prompt that starts its turn over a deferred task ends that task (task_replaced by promoted_pending)', async ($, on) => {
  const h = mk()(on)
  await mainTask($, h)
  const a = h.state()!.task_session_id
  await queue($, QB)
  await ($ as any).classic.Stop({ session_id: 'sess-1', background_tasks: [{ type: 'subagent', status: 'running' }] })
  await done($, 'waiting')
  expect(rowsOf(h, 'learn_deferred').length).toBe(1)
  await $.turn.start({ text: QB, turnId: 't2' } as any)
  expect(h.state()!.task_session_id).not.toBe(a)
  expect(ends(h, a).map((l: any) => [l.event, l.by])).toEqual([['task_replaced', 'promoted_pending']])
})

test('promotion over no state writes no row', async ($, on) => {
  const h = mk()(on)
  await mainTask($, h)
  await queue($, QB)
  await done($)
  await $.turn.start({ text: QB, turnId: 't2' } as any)
  expect(rowsOf(h, 'task_replaced').length).toBe(0)
})

test('a new human prompt that removes a waiting pending slot ends that queued id (task_replaced by pending_removed, queued)', async ($, on) => {
  const h = mk()(on)
  await mainTask($, h)
  await queue($, QB)
  const b = pendId(h)
  await done($)
  await submit($, HUMAN + ' a new human prompt after the queued one')
  expect(ends(h, b).map((l: any) => [l.event, l.by, l.queued])).toEqual([['task_replaced', 'pending_removed', true]])
})

test('a pending slot overwritten by the next queued prompt is marked queued', async ($, on) => {
  const h = mk()(on)
  await mainTask($, h)
  await queue($, QB)
  const b = pendId(h)
  await queue($, HUMAN + ' queued prompt C, about the trace')
  expect(ends(h, b).map((l: any) => [l.by, l.queued])).toEqual([['pending_slot', true]])
})

test('session end with a waiting pending slot ends that queued id too (C744: session_end_pending, no attachment was seen)', async ($, on) => {
  const h = mk()(on)
  await mainTask($, h)
  const a = h.state()!.task_session_id
  await queue($, QB)
  const b = pendId(h)
  await $.session.end({ reason: 'other', sessionId: 'sess-1', resume: {} } as any)
  expect(ends(h, a).map((l: any) => l.event)).toEqual(['session_end_pending'])
  expect(ends(h, b).map((l: any) => [l.event, l.queued])).toEqual([['session_end_pending', true]])
})

test('the human_prompt row is written only when the state is really replaced', async ($, on) => {
  let armed = false
  const h = host(on, { search: () => ({ stdout: S8 }), beforeWrite: async p => { if (armed && p === STATE) throw new Error('EIO') } })
  await mainTask($, h)
  const a = h.state()!.task_session_id
  armed = true
  await submit($, HUMAN + ' a second human prompt that cannot be saved')
  armed = false
  expect(h.state()!.task_session_id).toBe(a)
  expect(rowsOf(h, 'task_replaced').filter((l: any) => l.task_session_id === a).length).toBe(0)
})

test('the human_prompt row is still written when the state is replaced', async ($, on) => {
  const h = mk()(on)
  await mainTask($, h)
  const a = h.state()!.task_session_id
  await submit($, HUMAN + ' a second human prompt, saved')
  expect(ends(h, a).map((l: any) => [l.event, l.by])).toEqual([['task_replaced', 'human_prompt']])
})

test('dedupe: repeated machine turns write ONE turn_dropped per task id; a later real end supersedes it', async ($, on) => {
  const h = mk()(on)
  await mainTask($, h)
  const a = h.state()!.task_session_id
  for (const t of ['t2', 't3']) {
    await submit($, '<task-notification>x</task-notification>', 'task-notification')
    await $.turn.start({ text: '<task-notification>x</task-notification>', turnId: t } as any)
    await $.turn.complete({ answer: 'ok', durationMs: 5, isAborted: false, turnId: t, reason: 'answer' } as any)
  }
  expect(ends(h, a).map((l: any) => l.event)).toEqual(['turn_dropped'])
  await submit($, HUMAN + ' the next human prompt replaces it')
  expect(ends(h, a).map((l: any) => l.event)).toEqual(['turn_dropped', 'task_replaced'])
})

test('dedupe: a task_replaced is not followed by a turn_dropped of the same id', async ($, on) => {
  const h = mk()(on)
  await mainTask($, h)
  const a = h.state()!.task_session_id
  await submit($, HUMAN + ' the next human prompt replaces it')
  h.files.set(STATE, JSON.stringify({ ...JSON.parse(h.files.get(STATE)!), task_session_id: a }))  // the old id is back on disk (a stale write): a late mismatched Stop sees it
  await $.turn.start({ text: 'x', turnId: 't9' } as any)
  await $.turn.complete({ answer: 'ok', durationMs: 5, isAborted: false, turnId: 't9', reason: 'answer' } as any)
  expect(ends(h, a).map((l: any) => l.event)).toEqual(['task_replaced'])
})

test('session end also ends a queued prompt waiting in an 8.3.0 pending file', async ($, on) => {
  const h = mk()(on)
  await mainTask($, h)
  h.files.set(`${SDIR}/mod-pending-main.json`, JSON.stringify({ head: 'x', n: 3, state: JSON.stringify({ task_session_id: 'queued-830-id' }) }))
  await $.session.end({ reason: 'other', sessionId: 'sess-1', resume: {} } as any)
  expect(ends(h, 'queued-830-id').map((l: any) => [l.event, l.queued])).toEqual([['session_end_pending', true]])
})

// 8.4.19: A is deferred; its notification turn t3 (anchored to A) is running when the queued prompt B is promoted over A (A ended: task_replaced) and does
// its work; then t3 completes (anchor A, state B). It is not B's turn: no turn_dropped for B, B's tool records stay (A's own calls do not join them),
// A has ONE end row, and B's later learn still sees B's work.
test('an overtaken deferred task A: its notification turn leaves state B (rows and tool records) alone; A has one end row', async ($, on) => {
  const h = mk()(on)
  const TOOLS = `${SDIR}/mod-tools-main.jsonl`
  const NOTE = '<task-notification>x</task-notification>'
  await mainTask($, h)
  const a = h.state()!.task_session_id
  await ($ as any).classic.Stop({ session_id: 'sess-1', background_tasks: [{ type: 'subagent', status: 'running' }] })
  await done($, 'waiting')
  await submit($, NOTE, 'task-notification')
  await $.turn.start({ text: NOTE, turnId: 't3' } as any)  // anchored to A
  await $.tool.call({ tool: 'Read', file_path: '/proj/a-late.py' } as any)
  await $.prompt.submit({ text: QB, wait: false, origin: { kind: 'composer' }, turnId: 't3' } as any)  // queued mid-turn
  await $.turn.start({ text: QB, turnId: 't2' } as any)  // B promoted over A
  const b = h.state()!.task_session_id
  expect(b).not.toBe(a)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/b.py', old_string: 'a', new_string: 'b' } as any)
  await $.turn.complete({ answer: 'ok', durationMs: 5, isAborted: false, turnId: 't3', reason: 'answer' } as any)
  expect(rowsOf(h, 'turn_dropped').filter((l: any) => l.task_session_id === b).length).toBe(0)
  expect(h.files.get(TOOLS) ?? '').toContain('b.py')
  expect(h.files.get(TOOLS) ?? '').not.toContain('a-late.py')  // no leak of A's tools into B
  expect(ends(h, a).map((l: any) => l.event)).toEqual(['task_replaced'])
  await $.turn.complete({ answer: 'b done', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any)
  await settle(h)
  expect(rowsOf(h, 'learn_skipped').filter((l: any) => l.reason === 'no_substantial_work').length).toBe(0)
  expect(h.learns().length).toBe(1)
})
