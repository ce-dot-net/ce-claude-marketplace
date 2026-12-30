// The rules of the "unsafe" step (phone key words of other languages) and the suffix-rule forms of the key words (quotes, brackets, backslash runs,
// long values): 1 MB of hostile input grows linearly (fitted exponent and per-char cost against benign text: the growth fits in mod/tests-bun/growth.bun.ts; relative, never an absolute bound).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact } from '../lib/redact.ts'

const fill = (unit: string, n: number) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n)

// U2: text without blanks around the tokens (each key-word search once read far past its token): growth 125 KB -> 500 KB at most 8 (linear about 4,
// quadratic 16), best of 3, relative only; the sizes are small because the quadratic form takes seconds at 500 KB
for (const unit of ['aB3dE6gHあ', 'パスワードaB3dE6gH'])
  test(`U2: ${JSON.stringify(unit)} without blanks: 125 KB -> 500 KB at most 8 x`, { timeoutMs: 600_000 }, () => {
    const small = fill(unit, 125_000), big = fill(unit, 500_000)
    redact(fill(unit, 10_000))
    let a = Infinity, b = Infinity
    for (let i = 0; i < 3; i++) { let t0 = performance.now(); redact(small); a = Math.min(a, performance.now() - t0); t0 = performance.now(); redact(big); b = Math.min(b, performance.now() - t0) }
    console.log(`timing U2 ${JSON.stringify(unit)}: ${a.toFixed(0)} ms -> ${b.toFixed(0)} ms, growth ${(b / Math.max(a, 1)).toFixed(2)}`)
    expect([unit, b / Math.max(a, 1) <= 8]).toEqual([unit, true])
  })
