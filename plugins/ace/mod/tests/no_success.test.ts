// 8.4.16: result.success is ABSENT (server stores "unknown") when there is no tool data (also every feedback-only vote trace); a real outcome stays a boolean.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { buildTrace, taskOutcome, toolRec } from '../lib/trace.ts'

const base: any = { userPrompt: 'x', answer: 'y', playbookUsed: [], agentType: 'main', appliedLogIds: [], effort: 'normal' }
const ok = () => toolRec('Edit', { file_path: '/p/a.py' }, { filePath: '/p/a.py' }, false, undefined, 0, 1)
const bad = () => toolRec('Edit', { file_path: '/p/a.py' }, 'failed', true, undefined, 0, 1)

test('8.4.16: a feedback-only vote trace has no success key', () => {
  const { trace } = buildTrace({ ...base, userPrompt: '', answer: '', tools: [], upvote: ['11111111-1111-4111-8111-111111111111'], upvoteDetect: { source: 'ui' } as any })
  expect(trace.feedback !== undefined).toBe(true)
  expect('success' in trace.result).toBe(false)
  expect(trace.result.failed_steps).toBe(0)
})
test('8.4.16: a trace without tool data has no success key', () => {
  const { trace, success } = buildTrace({ ...base, tools: [] })
  expect('success' in trace.result).toBe(false)
  expect(success).toBe(undefined)
  expect('success' in taskOutcome([])).toBe(false)
})
test('8.4.16: a normal trace still sends a boolean success', () => {
  expect(buildTrace({ ...base, tools: [ok()] }).trace.result.success).toBe(true)
})
test('8.4.16: an unrecovered failed decisive step still gives false', () => {
  expect(buildTrace({ ...base, tools: [bad()] }).trace.result.success).toBe(false)
})
