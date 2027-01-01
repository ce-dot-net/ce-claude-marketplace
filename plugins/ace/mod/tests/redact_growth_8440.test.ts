// 8.4.40: the subscript and PowerShell rules on one long line grow linearly (each assignment once searched the line end to the end of the text:
// quadratic). Growth 250 KB -> 1 MB at most 6 (linear about 4, quadratic 16; the other rules' linear cost damps what is measured), best of 3, relative only, as redact_lang_unsafe_timing.test.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redactSafe } from '../lib/redact.ts'
import { bashStep } from '../lib/trace.ts'

const fill = (unit: string, n: number) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n)
for (const unit of ['h["token"] = ', 'Set-Item Env:API_KEY x ', '[Environment]::SetEnvironmentVariable("API_KEY", x) ', 'h["token"]=a;b=c.map(function(d){return d+1});', 'h["password"] = 5 # ', 'h["password"] = "a" # '])
  test(`${JSON.stringify(unit)} on one line: 250 KB -> 1 MB at most 6 x`, { timeoutMs: 600_000 }, () => {
    const small = fill(unit, 250_000), big = fill(unit, 1_000_000)
    redactSafe(fill(unit, 10_000))
    let a = Infinity, b = Infinity
    for (let i = 0; i < 3; i++) { let t0 = performance.now(); redactSafe(small); a = Math.min(a, performance.now() - t0); t0 = performance.now(); redactSafe(big); b = Math.min(b, performance.now() - t0) }
    console.log(`timing ${JSON.stringify(unit)}: ${a.toFixed(0)} ms -> ${b.toFixed(0)} ms, growth ${(b / Math.max(a, 1)).toFixed(2)}`)
    expect([unit, b / Math.max(a, 1) <= 6]).toEqual([unit, true])
  })

// one line of repeated 'password: ' before a long line (quadratic on the 8.4.40 window branch: the openers test sliced the whole line per key);
// a guard here: same bound
test('one line of repeated "password: " before a long line: 250 KB -> 1 MB at most 6 x', { timeoutMs: 600_000 }, () => {
  const mk = (n: number) => fill('password: ', n / 2) + '\n' + 'x'.repeat(n / 2)
  redactSafe(mk(10_000))
  let a = Infinity, b = Infinity
  for (let i = 0; i < 3; i++) { let t0 = performance.now(); redactSafe(mk(250_000)); a = Math.min(a, performance.now() - t0); t0 = performance.now(); redactSafe(mk(1_000_000)); b = Math.min(b, performance.now() - t0) }
  console.log(`timing password line + long line: ${a.toFixed(0)} ms -> ${b.toFixed(0)} ms, growth ${(b / Math.max(a, 1)).toFixed(2)}`)
  expect(b / Math.max(a, 1) <= 6).toBe(true)
})

// the worst input of each literal test (a long run of every character two neighbouring parts share, then one character that fits neither): the bare
// token and its trailing ';' ',' ')' once overlapped (40k ')' took 13.5 s). 5 KB -> 20 KB at most 8 x (linear about 4, quadratic 16), best of 3.
const WORST: [string, (n: number) => string][] = [
  ['bare token + ")"', n => 'cfg["password"] = ' + ')'.repeat(n) + ' x'], ['bare token + ";"', n => 'cfg["password"] = ' + ';'.repeat(n) + ' x'],
  ['bare token + ","', n => 'cfg["password"] = ' + ','.repeat(n) + ' x'], ['count + ")"', n => 'counts["tokens"] = 5' + ')'.repeat(n) + 'x'],
  ['count + blanks', n => 'counts["tokens"] = 5' + ' '.repeat(n) + 'x'], ['quoted + ")"', n => 'cfg["password"] = "a"' + ')'.repeat(n) + 'x'],
  ['reference + ")"', n => 'cfg["password"] = "${a}"' + ')'.repeat(n) + 'x'], ['PowerShell count + ")"', n => 'Set-Item Env:API_TOKENS 5' + ')'.repeat(n) + 'x'],
  ['nested calls', n => 'cfg["token"] = ' + 'f('.repeat(n) + 'x' + ')'.repeat(n) + ' + y'], ['glued comment', n => 'cfg["password"] = ' + ')'.repeat(n) + '#' + ')'.repeat(n) + ' x'],
]
for (const [name, mk] of WORST)
  test(`worst input, ${name}: 5 KB -> 20 KB at most 8 x`, { timeoutMs: 600_000 }, () => {
    redactSafe(mk(1000))
    let a = Infinity, b = Infinity
    for (let i = 0; i < 3; i++) { let t0 = performance.now(); redactSafe(mk(5_000)); a = Math.min(a, performance.now() - t0); t0 = performance.now(); redactSafe(mk(20_000)); b = Math.min(b, performance.now() - t0) }
    console.log(`timing worst ${name}: ${a.toFixed(1)} ms -> ${b.toFixed(1)} ms, growth ${(b / Math.max(a, 1)).toFixed(2)}`)
    expect([name, b / Math.max(a, 1) <= 8]).toEqual([name, true])
  })

// time grows with the text (8.4.41): five more forms, by growth (5 KB -> 20 KB at most 8 x, best of 3) or as a ratio to a control of the same size
const growth = (run: (n: number) => unknown) => {
  run(1000)
  let a = Infinity, b = Infinity
  for (let i = 0; i < 3; i++) { let t0 = performance.now(); run(5_000); a = Math.min(a, performance.now() - t0); t0 = performance.now(); run(20_000); b = Math.min(b, performance.now() - t0) }
  return [a, b, b / Math.max(a, 1)] as const
}
const LINEAR: [string, (n: number) => unknown][] = [
  ['1', n => bashStep('('.repeat(n) + 'ls')], ['2', n => redactSafe('name: a\n' + ' '.repeat(n) + 'b')], ['3', n => redactSafe('-' + ' '.repeat(n) + '!')],
  ['4', n => redactSafe("define('" + 'KEY'.repeat(Math.ceil(n / 3)))],
]
for (const [name, run] of LINEAR)
  test(`time grows with the text: form ${name}`, { timeoutMs: 600_000 }, () => {
    const [a, b, r] = growth(run)
    console.log(`timing form ${name}: ${a.toFixed(1)} ms -> ${b.toFixed(1)} ms, growth ${r.toFixed(2)}`)
    expect([name, r <= 8]).toEqual([name, true])
  })
test('time grows with the text: form 5, against a control of the same size', { timeoutMs: 600_000 }, () => {
  const mk = (line: string) => line.repeat(Math.ceil(40_000 / line.length)).slice(0, 40_000)
  const form = mk('auth: a()' + ' '.repeat(185) + 'x\n'), control = mk('auth: a' + ' '.repeat(185) + 'x\n')
  for (let i = 0; i < 3; i++) { redactSafe(form); redactSafe(control) }  // warm both before measuring
  let f = Infinity, c = Infinity
  for (let i = 0; i < 3; i++) { let t0 = performance.now(); redactSafe(form); f = Math.min(f, performance.now() - t0); t0 = performance.now(); redactSafe(control); c = Math.min(c, performance.now() - t0) }
  console.log(`timing form 5: ${f.toFixed(1)} ms, control ${c.toFixed(1)} ms, ratio ${(f / Math.max(c, 1)).toFixed(2)}`)
  expect(f / Math.max(c, 1) <= 5).toBe(true)
})
// the released answers stay (recorded from the 8.4.39 function)
test('time grows with the text: the released answers stay', () => {
  const WANT: [string, [string, boolean, string]][] = [['git push', ['git push', true, 'git push']], ['ls -la', ['ls', false, 'ls']], ['rm -rf x && cat y', ['rm', true, 'rm']],
    ['echo hi > f.txt', ['echo', true, 'echo']], ['cd a; npm test | tee log', ['tee', true, 'tee']], ['( ls ) && git commit -m x', ['git commit', true, 'git commit']]]
  const bad: string[] = []
  // up to the released limit in all
  for (const [c, want] of WANT) for (let d = 0; d + (c.includes('(') ? 1 : 0) <= 20; d++) { const t = '('.repeat(d) + c + ')'.repeat(d), got = bashStep(t); if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`${JSON.stringify(t)} => ${JSON.stringify(got)}`) }
  expect(bad).toEqual([])
})
