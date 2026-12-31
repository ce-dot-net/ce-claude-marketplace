// Control characters in an ARRAY tool result and in object KEYS cannot hide a secret: array elements are redacted before they are serialised,
// and a key (and a {name, value} pair's name) is classified through the same control readings as text. Synthetic secrets only.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { deepRedact } from '../lib/redact.ts'
import { buildTrace, toolRec } from '../lib/trace.ts'
import { pyDumps } from '../lib/pyjson.ts'

const KA = 'Zq9xT4mW8pL2vK7n', KB = 'R3sB6yH1cF5jD0gA'
const SPLIT = `the key is ${KA}\x00${KB} thanks`
const halves = (s: string) => [KA, KB].filter(x => s.includes(x))

test('an array result with a control-split key: neither half in the step result or the body', () => {
  for (const fullSteps of [true, false]) {
    const r = toolRec('mcp__srv__read', { q: 'x' }, [{ type: 'text', text: SPLIT }], false, undefined, 0, 1)
    const t = buildTrace({ userPrompt: 'fix it', answer: 'a', playbookUsed: [], agentType: 'main', appliedLogIds: [], effort: 'normal', tools: [r], fullSteps } as any).trace
    expect([fullSteps, halves(r.result), halves(pyDumps(t))]).toEqual([fullSteps, [], []])
  }
})

test('deepRedact: a secret key name split by a colour sequence still drops its value', () => {
  expect(JSON.stringify(deepRedact({ 'pass\x1b[0Kword': 'VALUE_1' })).includes('VALUE_1')).toBe(false)
})
test('deepRedact: a {name, value} pair whose name is split by NUL still drops its value', () => {
  expect(JSON.stringify(deepRedact({ name: 'pass\x00word', value: 'VALUE_2' })).includes('VALUE_2')).toBe(false)
})
test('deepRedact: a harmless key with a control character keeps its value (the key itself reads with a space, like any text)', () => {
  expect(deepRedact({ 'co\x1b[0Klor': 'blue' })).toEqual({ 'co lor': 'blue' })  // was the raw key: keys are redacted like values now
})
