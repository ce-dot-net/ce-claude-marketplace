// The helper itself (tests/timing.ts): it must still catch growth, also on a loaded host.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { blowup, expectLinear, prefix } from './timing.ts'

const quad = (s: string) => { let x = 0; for (let i = 0; i < s.length; i++) for (let j = 0; j < s.length; j++) x ^= s.charCodeAt(i) + j; return x }
const lin = (s: string) => { let x = 0; for (let i = 0; i < s.length; i++) x ^= s.charCodeAt(i) * 31; return x }

test('expectLinear: a quadratic stub fails the helper', { timeoutMs: 300_000 }, () => {
  expect(() => expectLinear(prefix('ab '.repeat(2_000)), quad, 'quad', { floorMs: 1 })).toThrow(/not linear/)
})
test('expectLinear: a linear stub passes', { timeoutMs: 300_000 }, () => {
  expect(() => expectLinear(prefix('ab '.repeat(2_000_000)), lin, 'lin')).not.toThrow()
})
test('blowup: far above the benign cost is flagged, a benign run below the jitter is not a baseline', () => {
  expect(blowup(300, 0.5, 0.01)).toBeGreaterThan(100)
  expect(blowup(300, 0.5, 40)).toBeLessThan(10)
})
