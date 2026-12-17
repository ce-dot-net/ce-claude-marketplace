// 8.4.12 (3b-1): the Python PostToolUseFailure rows (ace_tool_accumulator --failure: success False = failed, success None = interrupted) and the
// mod's tool.call path give the same step status for the same failed call. Failure shapes from tests/test_posttoolusefailure.py (invented).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { done, host, settle, submit } from './helpers.ts'
import { HUMAN } from './helpers.ts'

const FAILED_BASH = { result: { stdout: '', stderr: "Error: Cannot find module 'express'", interrupted: false }, isError: true, text: "Exit code 1\nError: Cannot find module 'express'" }
const CASES: [string, any, any, string][] = [  // name, call, core answer, the status the Python failure row gets
  ['Bash exit 1 (npm test): failure row, success False', { tool: 'Bash', command: 'npm test' }, FAILED_BASH, 'failed'],
  ['Bash exit 2: failed', { tool: 'Bash', command: 'make' }, { ...FAILED_BASH, text: 'Exit code 2\nboom' }, 'failed'],
  ['Bash interrupted (is_interrupt): success None', { tool: 'Bash', command: 'sleep 99' }, { result: { stdout: '', stderr: '', interrupted: true }, isError: true, text: '[Request interrupted by user for tool use]' }, 'interrupted'],
  ['Edit tool error: failed', { tool: 'Edit', file_path: '/proj/x.py', old_string: 'zz', new_string: 'b' }, { result: { error: 'String to replace not found' }, isError: true, text: '<tool_use_error>String to replace not found in file.</tool_use_error>' }, 'failed'],
  ['MCP tool error: failed', { tool: 'mcp__demo__ping' }, { result: { error: 'boom' }, isError: true, text: 'boom' }, 'failed'],
  ['permission denial (the batch row of the Python chain): denied', { tool: 'Bash', command: 'rm -rf build' }, { deny: 'Permission to use Bash has been denied.' }, 'denied'],
]
for (const [name, call, answer, want] of CASES) test(`PostToolUseFailure parity: ${name}`, async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), toolResult: (e: any) => e.tool === call.tool && e.command === call.command && e.file_path === call.file_path && e.file_path !== '/proj/ok.py' ? answer : undefined })
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/ok.py', old_string: 'a', new_string: 'b' } as any)  // a state-changing step so the task learns
  await $.tool.call(call as any)
  await done($, 'finished')
  await settle(h)
  const t = h.trace(h.learns()[0]!)
  const step = t.trajectory.find((s: any) => s.tool === call.tool && s.step > 1) ?? t.trajectory.find((s: any) => s.tool === call.tool)
  expect(step.status).toBe(want)
  // the mod's Bash interrupt reads result.interrupted (no is_interrupt flag in tool.call); a turn abort sends no trace by design (turn.ts abstain)
  if (want === 'failed') expect(t.result.failed_steps).toBe(1)
  if (want === 'denied') expect([t.result.failed_steps, t.result.denied_steps]).toEqual([0, 1])
})
