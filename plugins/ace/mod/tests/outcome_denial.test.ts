// 8.4.5 end-outcome-2: a permission denial is not a failure. A decisive step that was only DENIED (blockReadsOutsideWorkingDirectories, ask/deny
// rules, a sandbox refusal: the tool.call `deny`) no longer makes the task failed; a real tool error still does. The 8.1.3 rule stays available
// as end-outcome-1 for the backfill (a finished transcript shows no denials); the shared fixture pins end-outcome-2 for both chains.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { OUTCOME_RULE, OUTCOME_RULES, buildTrace, taskOutcome, toolRec } from '../lib/trace.ts'

const denied = (tool: string, input: any, i = 0) => toolRec(tool, input, undefined, false, `Permission to use ${tool} has been denied.`, i, i + 1)
const bashErr = (command: string, i = 0) => toolRec('Bash', { command }, { stdout: '', stderr: 'boom', interrupted: false }, true, undefined, i, i + 1, 'Exit code 2\nboom')
const bashOk = (command: string, i = 0) => toolRec('Bash', { command }, { stdout: 'ok', stderr: '', interrupted: false, exitCode: 0 }, false, undefined, i, i + 1)
const editErr = (i = 0) => toolRec('Edit', { file_path: '/a.ts' }, 'failed', true, undefined, i, i + 1)
const intr = (i = 0) => toolRec('Bash', { command: 'sleep 9' }, { stdout: '', stderr: '', interrupted: true }, false, undefined, i, i + 1)

test('the rule name: end-outcome-2 is the current one, listed once', () => {
  expect(OUTCOME_RULE).toBe('end-outcome-2')
  expect([...OUTCOME_RULES]).toEqual(['end-outcome-1', 'end-outcome-2', 'permission-gate-1'])
})
test('a denied decisive Bash and nothing else failed -> success true; a pure denial is not a failed step', () => {
  const o = taskOutcome([denied('Bash', { command: 'rm -rf build' })])
  expect([o.success, o.failed_steps, o.aborted]).toEqual([true, 0, false])
})
test('a denied Edit (decisive file tool) alone -> success true', () => {
  expect(taskOutcome([denied('Edit', { file_path: '/etc/x' })]).success).toBe(true)
})
test('a denied Bash followed by a failing Edit -> false (the Edit is a real failure); failed_steps counts only it', () => {
  const o = taskOutcome([denied('Bash', { command: 'rm -rf build' }, 0), editErr(1)])
  expect([o.success, o.failed_steps]).toEqual([false, 1])
})
test('a real Bash error (exit 2) still fails the task, also after a denial', () => {
  expect(taskOutcome([bashErr('make')]).success).toBe(false)
  expect(taskOutcome([denied('Bash', { command: 'x' }, 0), bashErr('make', 1)]).success).toBe(false)
})
test('a denied step then an ok step -> success true', () => {
  expect(taskOutcome([denied('Bash', { command: 'a' }, 0), bashOk('b', 1)]).success).toBe(true)
})
test('aborted (the last step interrupted) is still false, with or without a denial', () => {
  expect(taskOutcome([intr()]).success).toBe(false)
  expect(taskOutcome([denied('Bash', { command: 'a' }, 0), intr(1)])).toEqual({ success: false, failed_steps: 1, denied_steps: 1, aborted: true })
})
test('end-outcome-1 (the 8.1.3 rule, the backfill) still lets an unrecovered denied decisive step fail the task', () => {
  const o = taskOutcome([denied('Bash', { command: 'rm -rf build' })], 'end-outcome-1')
  expect([o.success, o.failed_steps, o.denied_steps]).toEqual([false, 0, 1])  // 8.4.6: success as before, the denial counted apart
})
test('buildTrace: result.outcome_rule end-outcome-2, success true for a denied-only task', () => {
  const { trace, success, failed_steps } = buildTrace({ userPrompt: 'p', tools: [denied('Bash', { command: 'rm -rf build' })], answer: 'a', playbookUsed: [], agentType: 'main', appliedLogIds: [], nowIso: 'x', effort: 'normal' })
  expect([success, failed_steps, trace.result.success, trace.result.failed_steps, trace.result.outcome_rule]).toEqual([true, 0, true, 0, 'end-outcome-2'])
  expect(trace.trajectory[0]).toEqual(expect.objectContaining({ action: 'Denied Bash', result: 'Error: denied' }))  // the step itself stays visible as a denial
})

// 8.4.6 denied_steps: a permission denial travels as its own count and is never a failed step (also the step record: failed false)
test('denied_steps: a denied step is counted on its own, never in failed_steps, under both rules; success unaffected', () => {
  const steps = [denied('Bash', { command: 'rm -rf build' }, 0), denied('Edit', { file_path: '/etc/x' }, 1), editErr(2)]
  expect(taskOutcome(steps)).toEqual({ success: false, failed_steps: 1, denied_steps: 2, aborted: false })
  expect(taskOutcome([denied('Write', { file_path: '/p/b.py' })], 'end-outcome-1')).toEqual({ success: false, failed_steps: 0, denied_steps: 1, aborted: false })
  expect(denied('Bash', { command: 'x' }).failed).toBe(false)
})
test('buildTrace: result.denied_steps travels next to failed_steps (only when > 0: a trace without a denial keeps its 8.4.5 shape)', () => {
  const t = (tools: any[]) => buildTrace({ userPrompt: 'p', tools, answer: 'a', playbookUsed: [], agentType: 'main', appliedLogIds: [], nowIso: 'x', effort: 'normal' }).trace.result
  expect([t([denied('Bash', { command: 'a' }, 0), bashOk('b', 1)]).denied_steps, t([denied('Bash', { command: 'a' }, 0), bashOk('b', 1)]).failed_steps]).toEqual([1, 0])
  expect('denied_steps' in t([bashOk('b')])).toBe(false)
})
