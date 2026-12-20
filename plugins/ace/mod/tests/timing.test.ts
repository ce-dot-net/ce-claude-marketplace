// The helper itself (tests/timing.ts): it must still catch growth, also on a loaded host.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { blowup, expectGrowth, expectLinear, prefix } from './timing.ts'
import { redact } from '../lib/redact.ts'

const quad = (s: string) => { let x = 0; for (let i = 0; i < s.length; i++) for (let j = 0; j < s.length; j++) x ^= s.charCodeAt(i) + j; return x }
const lin = (s: string) => { let x = 0; for (let i = 0; i < s.length; i++) x ^= s.charCodeAt(i) * 31; return x }

test('expectLinear: a linear stub passes', { timeoutMs: 300_000 }, () => {
  expect(() => expectLinear(prefix('ab '.repeat(150_000)), lin, 'lin')).not.toThrow()
})
test('blowup: far above the benign cost is flagged, a benign run below the jitter is not a baseline', () => {
  expect(blowup(300, 0.5, 0.01)).toBeGreaterThan(100)
  expect(blowup(300, 0.5, 40)).toBeLessThan(10)
})

// Teeth of the growth check used by redact_timing_1m / redact_starts (load-proof: the sandbox has no CPU clock, so both the pass and the failure rest on
// per-size MINIMA, which a loaded host can only raise, never lower; a quadratic stub reads ~16 for 4x the size, far above the limit 6, at any load).
test('expectGrowth: the real redact on the same run of "-" passes', { timeoutMs: 300_000 }, () => {
  expect(() => expectGrowth(f => '-'.repeat(Math.round(1_000_000 * f)), redact, 'redact')).not.toThrow()
})
test('expectGrowth: a linear stub passes (real clock)', { timeoutMs: 300_000 }, () => {
  expect(() => expectGrowth(prefix('ab '.repeat(150_000)), lin, 'lin')).not.toThrow()
})

// TEETH on a FAKE clock: no machine dependence. The input is just its size n; run(n) advances a virtual clock by model(n) ms (+ deterministic
// pseudo-noise that only ever ADDS time, like a loaded host), now() reads it. The helpers must throw for the quadratic model and pass for the linear one.
function fake(model: (n: number) => number, { noise = 0, spike = 0 } = {}) {
  let t = 0, seed = 12345
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32
  const run = (n: number) => { t += model(n) + noise * rnd() + (spike && rnd() < 0.005 ? spike : 0) }
  return { now: () => t, run }
}
const mk = (N: number) => (f: number) => Math.max(1, Math.round(N * f))
const SIZES = [4_000, 60_000, 1_000_000]
const KS = [1e-9, 1e-8, 1e-7]  // ms per unit: fast .. slow machine
const noises: Array<[string, { noise?: number, spike?: number }]> = [['clean', {}], ['noisy', { noise: 0.001, spike: 3 }]]

for (const [nl, nz] of noises) for (const N of SIZES) for (const k of KS) {
  const quadMs = (N * N * k) // full-size cost in ms
  if (quadMs < 10) continue  // too cheap to be a complexity problem for expectLinear (floorMs 1 below): see the separate tests
  test(`teeth ${nl} N=${N} k=${k}: quadratic model fails expectGrowth and expectLinear, linear model passes both`, () => {
    for (const helper of [expectGrowth, expectLinear] as const) {
      const q = fake(n => n * n * k, nz), l = fake(n => n * N * k, nz)  // linear with the same full-size cost as the quadratic one
      expect(() => helper(mk(N), q.run, 'quad', { now: q.now, budgetMs: 0, ...(helper === expectLinear ? { floorMs: 1 } : {}) })).toThrow(/not linear/)
      expect(() => helper(mk(N), l.run, 'lin', { now: l.now })).not.toThrow()
    }
  })
}
test('teeth: a constant-cost model passes expectGrowth (ratio ~1)', () => {
  const c = fake(() => 2)
  expect(() => expectGrowth(mk(100_000), c.run, 'const', { now: c.now })).not.toThrow()
})
test('expectGrowth: a too-fast machine (all runs below the floor) is NOT silently passed: it scales up, and fails loudly when it cannot judge', () => {
  // quadratic, 0.05 ms at full size: below the 0.3 ms floor everywhere -> loud "not measurable", never a silent pass
  const q = fake(n => n * n * 5e-14)
  expect(() => expectGrowth(mk(1_000_000), q.run, 'fast quad', { now: q.now, budgetMs: 0 })).toThrow(/not measurable/)
  // quadratic, 1/16 of full is below the floor but full is above: the helper scales the size up and then rejects it
  const q2 = fake(n => n * n * 4e-12)
  expect(() => expectGrowth(mk(1_000_000), q2.run, 'scaled quad', { now: q2.now, budgetMs: 0 })).toThrow(/not linear/)
  // linear, same story: scaled up, then passes
  const l2 = fake(n => n * 4e-7)
  expect(() => expectGrowth(mk(1_000_000), l2.run, 'scaled lin', { now: l2.now })).not.toThrow()
})
test('expectLinear: a run too cheap to be a complexity problem (< floorMs / 4) still returns (documented: a regression costs seconds)', () => {
  const q = fake(n => n * n * 1e-12)  // 1 ms at N = 1e6
  expect(() => expectLinear(mk(1_000_000), q.run, 'cheap', { now: q.now })).not.toThrow()
})
