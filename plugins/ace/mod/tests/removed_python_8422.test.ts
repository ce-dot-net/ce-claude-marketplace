// 8.4.22: what replaces the deleted Python paths (tests/test_replaced_paths_8422.py asserts they are gone).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { capTrace } from '../lib/trace.ts'

test('replaces trace_truncate.cap_trace: the longest payload is cut first, a marker leads, under the cap nothing changes', () => {
  const t: any = { task: 't', result: { summary: 's' }, trajectory: [{ tool_response: 'a'.repeat(100) }, { tool_response: 'b'.repeat(5000) }] }
  expect(capTrace(t, [false, false], 100_000)).toBe(undefined)
  expect(t.trajectory.length).toBe(2)
  const hit = capTrace(t, [false, false], 1000)
  expect(hit!.steps).toBe(2)
  expect(t.trajectory[0]._truncation_marker).toBe(true)
  expect(t.trajectory[2].tool_response).toBe('<truncated: 5002 bytes>')
  expect(t.metadata.trace_truncated).toBe(true)
})
