// The helper itself (tests/timing.ts): it must still catch growth, also on a loaded host.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { expectLinear, prefix } from './timing.ts'

const quad = (s: string) => { let x = 0; for (let i = 0; i < s.length; i++) for (let j = 0; j < s.length; j++) x ^= s.charCodeAt(i) + j; return x }
const lin = (s: string) => { let x = 0; for (let i = 0; i < s.length; i++) x ^= s.charCodeAt(i) * 31; return x }
const slow = (s: string) => { let x = 0; for (let i = 0; i < s.length; i++) if (s[i] === 'Z') for (let j = 0; j < 20_000; j++) x ^= j; return x }  // linear, only 'Z' (not in the benign text) is slow

test('expectLinear: a quadratic stub fails the helper', { timeoutMs: 300_000 }, () => {
  expect(() => expectLinear(prefix('ab '.repeat(2_000)), quad, 'quad', { floorMs: 10 })).toThrow(/not linear/)
})
test('expectLinear: a linear stub passes', { timeoutMs: 300_000 }, () => {
  expect(() => expectLinear(prefix('ab '.repeat(2_000_000)), lin, 'lin')).not.toThrow()
})
test('expectLinear: a constant-factor blow-up (linear, far above the benign cost) fails', { timeoutMs: 300_000 }, () => {
  expect(() => expectLinear(prefix('Z'.repeat(1_500)), slow, 'slow', { floorMs: 10, maxFactor: 100 })).toThrow(/benign cost/)
})
