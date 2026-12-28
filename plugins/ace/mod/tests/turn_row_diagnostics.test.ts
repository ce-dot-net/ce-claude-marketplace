// ACE mod suite: two local log diagnostics, no behaviour change. (A) the learn_skipped row of a main Stop without a task state (no_task_state /
// state_unreadable) tells the possible paths apart: where the turn's anchor came from, whether the deferral marker named it, whether this turn
// recreated the session folder, whether this load already ended that task. (B) the main turn_end row names what opened the turn (opener).
// Closed words, booleans and small integers only. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { HUMAN, SDIR, SID, done, host, mainTask, settle, submit } from './helpers.ts'
import { PROMPT_ORIGIN_KINDS } from '../lib/text.ts'

const STATE = `${SDIR}/patterns-used-main.json`
const NOTE = '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command "npm test" completed (exit code 0)</summary>\n</task-notification>'
const PEER = '<cross-session-message from="bridge:session_x" from-name="Peer">please probe the nuc over ssh and fix the broken unit file there</cross-session-message>'
const rowsOf = (h: any, ...ev: string[]) => h.rows().filter((r: any) => ev.includes(r.event))
const skipped = (h: any) => rowsOf(h, 'learn_skipped')
const mainEnds = (h: any) => rowsOf(h, 'turn_end').filter((r: any) => r.agent_id === null)
const mk = (on: any, o: any = {}) => host(on, { search: () => ({ stdout: S8 }), ...o })
const complete = ($: any, turnId: string, o: any = {}) => $.turn.complete({ answer: 'checked', durationMs: 5, isAborted: false, turnId, reason: 'answer', ...o } as any)
const DIAG = ['anchor_from', 'anchor_deferred', 'session_dir_recreated', 'task_ended_before']
const diag = (r: any) => Object.fromEntries(DIAG.map(k => [k, r[k]]))
const SKIP_KEYS = ['timestamp', 'event', 'hook', 'session_id', 'reason', 'task_session_id', ...DIAG, 'source', 'plugin_version']
const OPENERS = new Set<string | null>(['person', ...PROMPT_ORIGIN_KINDS, 'other', null])

// ---------- A: learn_skipped no_task_state / state_unreadable ----------
test('A1 a prompt-bound turn whose state file is gone: anchor_from prompt, not deferred, folder not recreated, not ended before', async ($, on) => {
  const h = mk(on)
  await mainTask($, h)
  const tsid = h.state()!.task_session_id
  h.files.delete(STATE)
  await done($)
  const rows = skipped(h)
  expect(rows.map((r: any) => [r.reason, r.task_session_id])).toEqual([['no_task_state', tsid]])
  expect(diag(rows[0])).toEqual({ anchor_from: 'prompt', anchor_deferred: false, session_dir_recreated: false, task_ended_before: false })
  for (const k of Object.keys(rows[0])) expect(SKIP_KEYS.includes(k)).toBe(true)
  expect(JSON.stringify(rows[0])).not.toContain('domain shift')
  expect(h.learns().length).toBe(0)
})

test('A2 state_unreadable carries the same fields', async ($, on) => {
  let armed = false
  const h = mk(on, { failRead: (p: string) => armed && p === STATE })
  await mainTask($, h)
  const tsid = h.state()!.task_session_id
  armed = true
  await done($)
  const rows = skipped(h)
  expect(rows.map((r: any) => [r.reason, r.task_session_id])).toEqual([['state_unreadable', tsid]])
  expect(diag(rows[0])).toEqual({ anchor_from: 'prompt', anchor_deferred: false, session_dir_recreated: false, task_ended_before: false })
})

test('A3 the whole session folder removed during the turn: session_dir_recreated true (the turn end recreated it)', async ($, on) => {
  const h = mk(on)
  await mainTask($, h)
  const tsid = h.state()!.task_session_id
  for (const k of [...h.files.keys()]) if (k.startsWith(SDIR + '/')) h.files.delete(k)
  await done($)
  const rows = skipped(h)
  expect(rows.map((r: any) => [r.reason, r.task_session_id])).toEqual([['no_task_state', tsid]])
  expect(diag(rows[0])).toEqual({ anchor_from: 'prompt', anchor_deferred: false, session_dir_recreated: true, task_ended_before: false })
})

test('A4 a deferred task whose state is gone at the next turn end: anchor_deferred true, anchor_from state', async ($, on) => {
  const h = mk(on)
  await mainTask($, h)
  const tsid = h.state()!.task_session_id
  await ($ as any).classic.Stop({ session_id: SID, background_tasks: [{ type: 'subagent', status: 'running' }] })
  await done($, 'waiting')
  expect(rowsOf(h, 'learn_deferred').length).toBe(1)
  await $.turn.start({ text: 'x', turnId: 't2' } as any)  // no prompt bound to it: the anchor is the task on disk (the deferred one)
  h.files.delete(STATE)
  await complete($, 't2')
  const rows = skipped(h)
  expect(rows.map((r: any) => [r.reason, r.task_session_id])).toEqual([['no_task_state', tsid]])
  expect(diag(rows[0])).toEqual({ anchor_from: 'state', anchor_deferred: true, session_dir_recreated: false, task_ended_before: false })
})

test('A5 a second turn bound to a task this load already learned: task_ended_before true', async ($, on) => {
  const h = mk(on)
  await mainTask($, h)
  const tsid = h.state()!.task_session_id
  await $.turn.start({ text: 'x', turnId: 't2' } as any)  // starts while the task state is still on disk: bound to it
  await done($)                                            // t1 learns the task and reaps its state
  await settle(h)
  expect(h.learns().length).toBe(1)
  await complete($, 't2')
  const rows = skipped(h)
  expect(rows.map((r: any) => [r.reason, r.task_session_id])).toEqual([['no_task_state', tsid]])
  expect(diag(rows[0])).toMatchObject({ anchor_from: 'state', anchor_deferred: false, task_ended_before: true })
  expect(h.learns().length).toBe(1)
})

test('A6 other learn_skipped rows are unchanged: no diagnostic field on a no_substantial_work skip', async ($, on) => {
  const h = mk(on)
  await mainTask($, h, [])
  await done($)
  const rows = skipped(h)
  expect(rows.map((r: any) => r.reason)).toEqual(['no_substantial_work'])
  for (const k of DIAG) expect(k in rows[0]).toBe(false)
})

// ---------- B: turn_end opener ----------
test('B1 a typed prompt: the main turn_end says opener person', async ($, on) => {
  const h = mk(on)
  await mainTask($, h)
  await done($)
  await settle(h)
  expect(mainEnds(h).map((r: any) => [r.attached, r.opener])).toEqual([['own', 'person']])
})

test('B2 a task notification opens the turn: opener task-notification', async ($, on) => {
  const h = mk(on)
  await submit($, NOTE, 'task-notification')
  await $.turn.start({ text: NOTE, turnId: 'n0' } as any)
  await complete($, 'n0')
  expect(mainEnds(h).map((r: any) => r.opener)).toEqual(['task-notification'])
})

test('B3 a message from another session opens the turn: opener peer', async ($, on) => {
  const h = mk(on)
  await $.prompt.submit({ text: PEER, wait: false, origin: { kind: 'peer' }, isMeta: true } as any)
  await $.turn.start({ text: PEER, turnId: 'p0' } as any)
  await complete($, 'p0')
  expect(mainEnds(h).map((r: any) => r.opener)).toEqual(['peer'])
})

test('B4 a turn no prompt opened in this load: opener present and null', async ($, on) => {
  const h = mk(on)
  await $.turn.start({ text: 'x', turnId: 't9' } as any)
  await complete($, 't9')
  const te = mainEnds(h)
  expect(te.length).toBe(1)
  expect('opener' in te[0]).toBe(true)
  expect(te[0].opener).toBeNull()
})

test('B5 a sub-agent turn_end has no opener and does not take the main turn\'s word', async ($, on) => {
  const h = mk(on)
  await submit($)
  await $.turn.start({ text: 'x', turnId: 'z1', agentId: 'agent-9' } as any)
  await complete($, 'z1', { agentId: 'agent-9' })
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await $.tool.call({ tool: 'Bash', command: 'pytest -q' } as any)
  await done($)
  await settle(h)
  const sub = rowsOf(h, 'turn_end').filter((r: any) => r.agent_id === 'agent-9')
  expect(sub.length).toBe(1)
  expect('opener' in sub[0]).toBe(false)
  expect(mainEnds(h).map((r: any) => r.opener)).toEqual(['person'])
})

test('B6 a turn end that throws before its row is set still names the opener (cleared, reason error)', async ($, on) => {
  let arm = false
  const h = mk(on, { clockThrow: () => { if (!arm) return false; arm = false; return true } })
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await submit($, 'ok'); await $.turn.start({ text: 'ok', turnId: 't2' } as any)  // a turn not bound to the task on disk: its end writes turn_dropped first
  arm = true  // that row's clock call throws
  await $.turn.complete({ answer: 'a', durationMs: 5, isAborted: false, turnId: 't2', reason: 'refusal' } as any)
  expect(mainEnds(h).map((r: any) => [r.attached, r.reason, r.opener])).toEqual([['cleared', 'error', 'person']])
})

test('B7 every main turn_end opener is a word of the closed set (or null)', async ($, on) => {
  const h = mk(on)
  await mainTask($, h); await done($); await settle(h)
  await submit($, NOTE, 'task-notification'); await $.turn.start({ text: NOTE, turnId: 'n1' } as any); await complete($, 'n1')
  await $.turn.start({ text: 'x', turnId: 't8' } as any); await complete($, 't8')
  const te = mainEnds(h)
  expect(te.length).toBe(3)
  for (const r of te) { expect('opener' in r).toBe(true); expect(OPENERS.has(r.opener)).toBe(true) }
})
