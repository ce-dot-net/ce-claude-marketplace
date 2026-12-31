// A prompt typed WHILE a turn runs is searched under a new task id kept in the pending slot. Claude Code often hands it INTO the running turn (probe
// 2026-12-31, research PROBE_absorbed_prompt_20261231.md: `prompt.attachment` type `queued_command`, origin engine, right after the running tool call ends;
// no turn.start follows). Then the pending id is ABSORBED: one end row task_absorbed {task_session_id: the pending id, into: the running task}, its shown
// lessons join the running task's state (their own retrieval id in shown_searches -> trace shown_by_retrieval; delivered_after = the steps done at the
// delivery, so only LATER steps credit them). A slot still waiting at session end ends as session_end_pending unless its attachment was seen; one overwritten by a later mid-turn prompt keeps
// task_replaced pending_slot and names `into`. A promoted slot (a turn starts with its text) is unchanged. Ids only, no text, no consent gate.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import S100 from './fixtures/search_100.ts'
import { HUMAN, SDIR, done, host, mainTask, settle } from './helpers.ts'

const PEND = `${SDIR}/mod-pending-main.v2.json`
const HOST_RID = 'bc01bfce-6a27-40df-8bf8-754472154e76'  // S8: the running task's own search
const ABS_RID = '239dc599-f98d-4c84-b59d-c887156eab79'   // S100: the search of the prompt typed into the running turn
const ABS = '83acfb7e-b596-41d2-9b5c-56d34e3d4d0f'       // a lesson only S100 shows (log id 1073)
const rowsOf = (h: any, ...ev: string[]) => h.rows().filter((l: any) => ev.includes(l.event))
const ends = (h: any, tsid: string) => rowsOf(h, 'task_absorbed', 'task_replaced', 'session_end_pending', 'turn_dropped', 'learn_skipped', 'learn_dispatched').filter((l: any) => l.task_session_id === tsid)
// the running task's search answers S8, the search of a text typed into it (its query says "typed") S100
const mk = (on: any) => host(on, { search: (argv: string[], stdin?: string) => ({ stdout: `${argv.join(' ')} ${stdin ?? ''}`.includes('typed') ? S100 : S8 }) })
const typed = ($: any, text: string) => $.prompt.submit({ text, wait: false, origin: { kind: 'composer' }, turnId: 't1' } as any)
const wrap = (t: string) => `The user sent the following message:\n${t}\n\nPlease address this message and continue with your tasks.`
const delivered = ($: any, t: string) => $.prompt.attachment({ type: 'queued_command', text: wrap(t), origin: { kind: 'engine' } } as any)
const pendId = (h: any) => JSON.parse(JSON.parse(h.files.get(PEND)!).state).task_session_id
const QB = HUMAN + ' and also cover the band, typed while it ran'
const QC = HUMAN + ' and the trace queue too, typed second'
const bash = (id: string) => ({ tool: 'Bash', command: `echo ${id}` })

test('delivered into the running turn: one task_absorbed row with into, written once; the slot is gone', async ($, on) => {
  const h = mk(on)
  await mainTask($, h)
  const a = h.state()!.task_session_id
  await typed($, QB)
  const b = pendId(h)
  await delivered($, QB)
  await delivered($, QB)  // a re-ask (resume): no second row
  expect(ends(h, b).map((l: any) => [l.event, l.into])).toEqual([['task_absorbed', a]])
  expect(h.files.has(PEND)).toBe(false)
  expect(h.state()!.task_session_id).toBe(a)
  const r = ends(h, b)[0]
  expect([r.retrieval_id, r.after_step, r.source]).toEqual([ABS_RID, 2, 'mod'])
  expect(JSON.stringify(r)).not.toContain('band')
})

test('the host task\'s trace carries the absorbed search among its searches; its lessons are judged by the steps AFTER the message arrived', async ($, on) => {
  const h = mk(on)
  await mainTask($, h, [bash(ABS)])  // names the lesson BEFORE it was shown: no credit
  await typed($, QB)
  await delivered($, QB)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($); await settle(h)
  const t = h.trace(h.learns()[0]!)
  expect(t.retrieval_id).toBe(HOST_RID)
  expect(t.shown_by_retrieval.map((x: any) => x.retrieval_id)).toEqual([HOST_RID, ABS_RID])
  expect(t.shown_by_retrieval[1].shown_log_ids).toContain(1073)
  expect(t.applied_log_ids).not.toContain(1073)
})

test('a step after the delivery that names an absorbed lesson credits it', async ($, on) => {
  const h = mk(on)
  await mainTask($, h)
  await typed($, QB)
  await delivered($, QB)
  await $.tool.call(bash(ABS) as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($); await settle(h)
  const t = h.trace(h.learns()[0]!)
  expect(t.applied_log_ids).toContain(1073)
  expect(t.shown_by_retrieval.map((x: any) => x.retrieval_id)).toEqual([HOST_RID, ABS_RID])
})

test('promoted (a turn starts with the typed text): unchanged, no task_absorbed', async ($, on) => {
  const h = mk(on)
  await mainTask($, h)
  await typed($, QB)
  const b = pendId(h)
  await done($)
  await $.turn.start({ text: QB, turnId: 't2' } as any)
  expect(h.state()!.task_session_id).toBe(b)
  expect(rowsOf(h, 'task_absorbed').length).toBe(0)
})

// C744 (reading of 47e4ff04): only a prompt whose queued_command attachment was seen counts as absorbed; a slot that never reached the task
// (taken back, turn aborted) ends at session end as session_end_pending, as before
test('session end with the slot still waiting and no attachment seen: session_end_pending (queued), not task_absorbed', async ($, on) => {
  const h = mk(on)
  await mainTask($, h)
  await typed($, QB)
  const b = pendId(h)
  await $.session.end({ reason: 'other', sessionId: 'sess-1', resume: {} } as any)
  expect(ends(h, b).map((l: any) => [l.event, l.queued])).toEqual([['session_end_pending', true]])
})
test('an attachment that came before the slot was written (its search still ran): absorbed when the slot is written, its lessons kept', async ($, on) => {
  const h = mk(on)
  await mainTask($, h)
  const a = h.state()!.task_session_id
  await delivered($, QB)  // the host took the text in before its search answered
  await typed($, QB)
  const tsids = h.rows().filter((l: any) => l.event === 'task_absorbed').map((l: any) => [l.into, l.retrieval_id])
  expect(tsids).toEqual([[a, ABS_RID]])
  expect(h.files.has(PEND)).toBe(false)
  await $.tool.call(bash(ABS) as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($); await settle(h)
  const t = h.trace(h.learns()[0]!)
  expect(t.shown_by_retrieval.map((x: any) => x.retrieval_id)).toEqual([HOST_RID, ABS_RID])
})

test('two mid-turn prompts: the overwritten one keeps task_replaced pending_slot with into, the delivered one is task_absorbed', async ($, on) => {
  const h = mk(on)
  await mainTask($, h)
  const a = h.state()!.task_session_id
  await typed($, QB)
  const b = pendId(h)
  await typed($, QC)
  const c = pendId(h)
  await $.prompt.attachment({ type: 'queued_command', text: `The user sent the following messages:\n${QB}\n${QC}\n\nPlease address these messages.`, origin: { kind: 'engine' } } as any)
  expect(ends(h, b).map((l: any) => [l.event, l.by, l.into])).toEqual([['task_replaced', 'pending_slot', a]])
  expect(ends(h, c).map((l: any) => [l.event, l.into])).toEqual([['task_absorbed', a]])
})

test('an attachment that is not the waiting text, or not the engine\'s, absorbs nothing', async ($, on) => {
  const h = mk(on)
  await mainTask($, h)
  await typed($, QB)
  await delivered($, 'a different text entirely, about the docs folder')
  await $.prompt.attachment({ type: 'queued_command', text: wrap(QB), origin: { kind: 'plugin', event: 'prompt.submit' } } as any)
  expect(rowsOf(h, 'task_absorbed').length).toBe(0)
  expect(h.files.has(PEND)).toBe(true)
})

// C744: the texts the host took in are remembered for the running task only: a text taken into an older task absorbs nothing when the same text
// is typed again into a later task (it waits in the slot as its own prompt)
test('a text taken into an older task absorbs nothing in a later task (remembered per task, cleared when a new task starts)', async ($, on) => {
  const h = mk(on)
  await mainTask($, h)
  await delivered($, QB)  // taken into task A before any slot: remembered for A
  await done($); await settle(h)
  const B = HUMAN + ' then a second task'
  await $.prompt.submit({ text: B, wait: false, origin: { kind: 'composer' }, turnId: 't2' } as any)
  await $.turn.start({ text: B, turnId: 't2' } as any)
  await $.tool.call(bash('x') as any)
  await $.prompt.submit({ text: QB, wait: false, origin: { kind: 'composer' }, turnId: 't2' } as any)
  expect(rowsOf(h, 'task_absorbed')).toEqual([])
  expect(h.files.has(PEND)).toBe(true)
})
