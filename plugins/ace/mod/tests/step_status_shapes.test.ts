// Status shapes: 1,392 probe shapes of tool calls (tests-fixtures/step-status/shapes.json, wrapper ./fixtures/status_shapes.ts). The mod's
// step status equals `want` (the 8.4.8 flag class of the frozen toolRec) on every shape, never unknown. Mirror: tests/test_step_status_shapes.py
// (the Python chain gives the same status except the listed limits).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { SHAPES } from './fixtures/status_shapes.ts'
import { buildTrace, toolRec } from '../lib/trace.ts'

const U = '__undef__'
const rec = (s: any) => {
  const res = s.res === U ? undefined : s.res, text = s.text === U ? undefined : s.text
  return s.kind === 'deny' ? toolRec(s.tool, s.input, undefined, false, `Permission to use ${s.tool} has been denied.`, 0, 1, text)
    : s.kind === 'interrupt' ? toolRec(s.tool, s.input, { stdout: '', stderr: '', interrupted: true }, true, undefined, 0, 1)
    : toolRec(s.tool, s.input, res, s.kind === 'error', undefined, 0, 1, text)
}

test('1,392 shapes: the trajectory step status equals the 8.4.8 flag class on every shape', () => {
  expect(SHAPES.length).toBe(1392)
  const tr = buildTrace({ userPrompt: 'x', answer: 'y', playbookUsed: [], agentType: 'main', appliedLogIds: [], effort: 'normal', tools: SHAPES.map(rec) } as any).trace
  const bad = SHAPES.map((s: any, i: number) => [i, tr.trajectory[i].status, s.want]).filter(([, a, b]: any) => a !== b)
  expect(bad.slice(0, 3)).toEqual([])
})
