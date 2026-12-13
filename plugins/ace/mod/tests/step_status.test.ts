// Every trajectory step carries a status: ok | failed | denied | interrupted, or unknown when no result was seen for that call; a missing
// status key means the trace was written by an older plugin. Taken ONLY from the flags 8.4.8 already computes (failed,
// intr, denied from the hook's deny); no text rule. unknown = no result was seen (the backfill's open call, the git backfill's synthetic
// Edit steps incl. revert / merge); toolRec runs only after a result event, so an empty result is ok. Denied before interrupted (Python parity).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { buildTrace, recStatus, taskOutcome, toolRec } from '../lib/trace.ts'
import { toItem } from '../lib/backfill_send.ts'
import { readSession } from '../lib/backfill.ts'

const T = (tools: any[], extra: any = {}) => buildTrace({ userPrompt: 'fix it', answer: 'a', playbookUsed: [], agentType: 'main', appliedLogIds: [], effort: 'normal', tools, ...extra } as any).trace
const steps = (t: any) => t.trajectory.filter((s: any) => !s._truncation_marker)
const VALUES = ['ok', 'failed', 'interrupted', 'denied', 'unknown']

const editOk = (i = 0) => toolRec('Edit', { file_path: '/p/x.ts', old_string: 'a', new_string: 'b' }, 'The file /p/x.ts has been updated successfully.', false, undefined, i, i + 1)
const editFail = (i = 0) => toolRec('Edit', { file_path: '/p/x.ts', old_string: 'zz', new_string: 'b' }, '<tool_use_error>String to replace not found in file.</tool_use_error>', true, undefined, i, i + 1,
  '<tool_use_error>String to replace not found in file.</tool_use_error>')
const bash = (command: string, code: number, i = 0) => code === 0
  ? toolRec('Bash', { command }, { stdout: 'ok', stderr: '', interrupted: false }, false, undefined, i, i + 1)
  : toolRec('Bash', { command }, { stdout: '', stderr: 'x', interrupted: false }, true, undefined, i, i + 1, `Exit code ${code}\nx`)
const intr = (i = 0) => toolRec('Bash', { command: 'sleep 9' }, { stdout: '', stderr: '', interrupted: true }, false, undefined, i, i + 1)
const denied = (i = 0) => toolRec('Bash', { command: 'rm -rf build' }, undefined, false, 'Permission to use Bash has been denied.', i, i + 1)

const mix = () => [editOk(0), editFail(1), bash('make', 2, 2), bash('grep -rn foo .', 1, 3), bash('ls nope', 1, 4), bash('echo hi', 0, 5), intr(6), denied(7)]
const WANT = ['ok', 'failed', 'failed', 'ok', 'failed', 'ok', 'interrupted', 'denied']

test('every observed step carries its status from the 8.4.8 flags (full steps, legacy path, after the hard cap)', () => {
  expect(steps(T(mix())).map((s: any) => s.status)).toEqual(WANT)
  expect(steps(T(mix(), { fullSteps: false })).map((s: any) => s.status)).toEqual(WANT)
  const big = 'y'.repeat(40_000)
  const tools = [editFail(0), ...Array.from({ length: 30 }, (_, k) => toolRec('Bash', { command: 'cat f' + k }, { stdout: big, stderr: '', interrupted: false }, false, undefined, k + 1, k + 2)), intr(31)]
  const kept = steps(T(tools, { hardCap: 5_000 }))
  expect([kept[0].status, kept[kept.length - 1].status, kept.every((s: any) => VALUES.includes(s.status))]).toEqual(['failed', 'interrupted', true])
})

test('no result seen = unknown: a hand-built record without the seen mark, whatever its flags', () => {
  const rec: any = { tool: 'Edit', action: 'edit a', result: 'ok', failed: false, start_ms: 1, end_ms: 1 }
  expect([rec, { ...rec, failed: true }, { ...rec, intr: true }, { ...rec, denied: true }].map(r => recStatus(r))).toEqual(['unknown', 'unknown', 'unknown', 'unknown'])
  expect(steps(T([rec])).map((s: any) => s.status)).toEqual(['unknown'])
})

test('an empty but seen result (undefined / null / "" / {} / []) is ok: toolRec only runs after a result event', () => {
  for (const res of [undefined, null, '', {}, []]) expect([res, recStatus(toolRec('Read', { file_path: '/p/a.ts' }, res, false, undefined, 0, 1))]).toEqual([res, 'ok'])
})

test('NO step is ever without a status: live mix, synthetic, git commit / revert / merge (the open call: next test)', () => {
  const K = (n: number) => 'bootstrap:' + n.toString(16).padStart(32, '0')
  const g = (n: number, over: any = {}) => ({ key: K(n), sha: 'a'.repeat(40), task: 'Fix crash', steps: ['src/p.ts'], success: true, endMs: Date.parse('2026-10-01T12:00:00Z'), ...over })
  const all = [T([...mix(), { tool: 'Edit', action: 'edit a', result: 'ok', failed: false, start_ms: 1, end_ms: 1 }]), T(mix(), { fullSteps: false }), T(mix(), { hardCap: 3_000 }),
    ...[g(1), g(2, { task: 'Revert "Fix crash"', success: false }), g(3, { _merge: true })].map(t => toItem(t, 'git')!.trace)]
  for (const t of all) for (const s of steps(t)) expect([s.step, VALUES.includes(s.status)]).toEqual([s.step, true])
})

test('git backfill: the synthetic Edit steps (failed:false, no result) are unknown, also for a revert / merge', () => {
  const K = (n: number) => 'bootstrap:' + n.toString(16).padStart(32, '0')
  const g = (n: number, over: any = {}) => ({ key: K(n), sha: 'a'.repeat(40), task: 'Fix crash', steps: ['src/p.ts', 'tests/p.test.ts'], success: true, endMs: Date.parse('2026-10-01T12:00:00Z'), ...over })
  for (const t of [g(1), g(2, { task: 'Revert "Fix crash"', success: false }), g(3, { _merge: true })]) {
    const tr = toItem(t, 'git')!.trace
    expect(tr.trajectory.length).toBe(2)
    expect(tr.trajectory.map((s: any) => s.status)).toEqual(['unknown', 'unknown'])
  }
})

test('session backfill: a call whose result never came is unknown (its outcome stays interrupted); observed steps have their status', () => {
  let n = 0
  const ts = () => new Date(Date.UTC(2026, 0, 1) + (n += 1000)).toISOString()
  const J = (o: any) => JSON.stringify({ sessionId: 's', timestamp: ts(), isSidechain: false, ...o })
  const asst = (...b: any[]) => J({ type: 'assistant', message: { role: 'assistant', content: b } })
  const res = (id: string, content: string, tur: any) => J({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] }, toolUseResult: tur })
  const doc = [J({ type: 'user', message: { role: 'user', content: 'please fix the failing parser in src/a.ts so the tests pass again' } }),
    asst({ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: '/r/a.ts', old_string: 'a', new_string: 'b' } }), res('t1', 'The file has been updated', { filePath: '/r/a.ts' }),
    asst({ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'pytest -q' } }), res('t2', 'ok', { stdout: 'ok', stderr: '', interrupted: false }),
    asst({ type: 'tool_use', id: 't3', name: 'Bash', input: { command: 'make deploy' } })].join('\n') + '\n'
  const t = readSession(doc).tasks[0]!.trace
  expect(t.trajectory.map((s: any) => s.status ?? null)).toEqual(['ok', 'ok', 'unknown'])
  expect(t.result.success).toBe(false)  // 8.4.8: the open last call is an abort
})

test('denied before interrupted when both flags are set (Python parity); the 8.4.8 outcome is untouched', () => {
  const r = toolRec('Bash', { command: 'rm -rf build' }, { stdout: '', stderr: '', interrupted: true }, true, 'Permission to use Bash has been denied.', 0, 1)
  expect([recStatus(r), steps(T([r]))[0].status]).toEqual(['denied', 'denied'])
  const both: any = { ...intr(0), denied: true }
  expect(recStatus(both)).toBe('denied')
  const o = taskOutcome([both])
  expect([o.success, o.failed_steps, o.denied_steps, o.aborted]).toEqual([false, 1, 0, true])  // 8.4.8 taskOutcome checks intr first
})

test('an is_error result that merely starts with a denial / interrupt phrase is failed (no text rule) and keeps its content', () => {
  for (const msg of ["The user doesn't want to proceed with this tool use. The tool use was rejected.", '[Request interrupted by user for tool use]']) {
    const r = toolRec('Bash', { command: 'make deploy' }, msg, true, undefined, 0, 1, msg)
    const t = T([r])
    expect([recStatus(r), t.trajectory[0].status, t.trajectory[0].tool_response, t.trajectory[0].tool_input, t.result.success, t.result.failed_steps, 'denied_steps' in t.result])
      .toEqual(['failed', 'failed', msg, { command: 'make deploy' }, false, 1, false])
  }
})
