// ACE mod suite, 8.4.18 item 2: the skip decision (hasSubstantialWork) reads the tool records of the WHOLE task, not only the last turn's.
// A turn that is not the task's (a short human "ok", a machine turn) between two turns of a deferred task no longer drops its records.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { HUMAN, SDIR, done, host, mainTask, settle, submit } from './helpers.ts'

const TOOLS = `${SDIR}/mod-tools-main.jsonl`
const rowsOf = (h: any, ...ev: string[]) => h.rows().filter((l: any) => ev.includes(l.event))
const mk = () => (on: any) => host(on, { search: () => ({ stdout: S8 }) })
const NOTE = '<task-notification>x</task-notification>'
const READ = { tool: 'Read', file_path: '/proj/a.py' }
// task A: tools in turn 1, Stop with delegated work running (learn_deferred); then an in-between turn that is not A's; then the notification turn
async function deferredTask($: any, h: any, tools: any[], between: any[], last: any[]) {
  await mainTask($, h, tools)
  await ($ as any).classic.Stop({ session_id: 'sess-1', background_tasks: [{ type: 'subagent', status: 'running' }] })
  await done($, 'waiting')
  expect(rowsOf(h, 'learn_deferred').length).toBe(1)
  await submit($, 'ok')  // too short: no task, pendingMain null
  await $.turn.start({ text: 'ok', turnId: 't2' } as any)
  for (const t of between) await $.tool.call(t)
  await $.turn.complete({ answer: 'ok', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any)
  await submit($, NOTE, 'task-notification')
  await $.turn.start({ text: NOTE, turnId: 't3' } as any)
  for (const t of last) await $.tool.call(t)
  await $.turn.complete({ answer: 'finished', durationMs: 5, isAborted: false, turnId: 't3', reason: 'answer' } as any)
}

test('an Edit of an earlier turn + a read-only last turn: the task is NOT skipped as no_substantial_work', async ($, on) => {
  const h = mk()(on)
  await deferredTask($, h, [{ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }], [READ], [READ])
  await settle(h)
  expect(rowsOf(h, 'learn_skipped').filter((l: any) => l.reason === 'no_substantial_work').length).toBe(0)
  expect(h.learns().length).toBe(1)
})

test('a machine / non-task turn with the task state on disk does not drop the task\'s tool records', async ($, on) => {
  const h = mk()(on)
  await mainTask($, h, [{ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }])
  await submit($, 'ok')
  await $.turn.start({ text: 'ok', turnId: 't2' } as any)
  await $.turn.complete({ answer: 'ok', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any)
  expect(h.files.get(TOOLS) ?? '').toContain('Edit')
  expect(rowsOf(h, 'turn_dropped').length).toBe(1)  // still the visible end of that turn
})

test('the skip row counts the last turn (tools) and the whole task (tools_task)', async ($, on) => {
  const h = mk()(on)
  await deferredTask($, h, [READ], [], [READ])  // 2 reads over two turns: still no substantial work
  const row = rowsOf(h, 'learn_skipped').filter((l: any) => l.reason === 'no_substantial_work')[0]
  expect(row).toBeTruthy()
  expect([row.tools, row.tools_task]).toEqual([1, 2])
})

test('a single-turn skip row: tools_task equals tools', async ($, on) => {
  const h = mk()(on)
  await mainTask($, h, [READ])
  await done($)
  const row = rowsOf(h, 'learn_skipped')[0]
  expect([row.reason, row.tools, row.tools_task]).toEqual(['no_substantial_work', 1, 1])
})

test('a new human prompt still starts the next task with an empty record', async ($, on) => {
  const h = mk()(on)
  await mainTask($, h, [{ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }])
  await mainTask($, h, [])  // a second human task over it: its record starts empty
  await done($)
  const row = rowsOf(h, 'learn_skipped')[0]
  expect([row.reason, row.tools_task]).toEqual(['no_substantial_work', 0])
})

// the open turn t1 of task A when prompt B (not queued) arrives: A's calls after that are seen but belong to no state that learns; B's own turn then finds none
test('tools_mismatch is still written when tools were seen but none recorded for the task that learns (no machine turn inside the open turn)', async ($, on) => {
  const h = mk()(on)
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await submit($, HUMAN + ' and now the second request, typed as a new prompt')
  for (const c of ['ls', 'pwd', 'id']) await $.tool.call({ tool: 'Bash', command: c } as any)
  await done($)  // t1 ends: its anchor is not the state's: dropped, the records go
  await $.turn.start({ text: HUMAN + ' and now the second request, typed as a new prompt', turnId: 't2' } as any)
  await $.turn.complete({ answer: 'ok', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any)
  const mm = rowsOf(h, 'tools_mismatch')
  expect(mm.length).toBe(1)
  expect([mm[0].recorded, mm[0].seen]).toEqual([0, 3])
  expect(rowsOf(h, 'learn_skipped').map((l: any) => [l.reason, l.tools_task])).toEqual([['no_substantial_work', 0]])
})
