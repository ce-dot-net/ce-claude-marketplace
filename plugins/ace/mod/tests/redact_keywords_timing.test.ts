// Key words of other languages and the match reading (lib/redact_words.ts): 1 MB of hostile input grows linearly (judged by timing.ts).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact } from '../lib/redact.ts'
import { expectGrowth } from './timing.ts'
import { redact as released } from './redact_8430/redact.ts'

const fill = (unit: string, n: number) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n)
const UNITS = ['senha: a ', 'senha:', 'x_senha_', 'senha', 'senha=\n', 'mot de passe de ', 'mot ', 'mot_de_', '密码', '密码：', 'x密码', '--senha ', '--senha-',
  'ｓｅｎｈａ：', 'ｐａｓｓｗｏｒｄ：a ', '​', 'a​:', ' ', 'a\\u00e9', '\\u5bc6\\u7801: ', 'ſ', 'ı:', 'токен = (', 'токен: (', 'токен=', 'токен: a b ',
  'كلمة ', 'كلمة المرور:\n\n', 'aB', 'a1', 'contraseña', 'senha:\n\n\n', 'x.токен = {', 'senha\\": \\"', '- name: senha\n  value: ',
  '--a=1,--b=2,', '--senha=1,--x=2,', 'кот пёс: ', 'кот пёс ', 'кот пёс:\n', '密码 密码：', 'mot de passe de passe ']
for (const unit of UNITS)
  test(`key words: 1 MB of ${JSON.stringify(unit)} grows linearly`, { timeoutMs: 600_000 }, () => { expectGrowth(f => fill(unit, 1_000_000 * f), redact, unit) })

// a long run of repeated released key words before a separator, also ending in a letter the released name run does not take (the released-word
// check reads the run once)
const RUN_BOUND: Record<string, number> = { 'token: x': 52, 'tokené: x': 36, 'passwortж: x': 16, 'x-keyé: x': 40, 'pin_é: x': 28, 'senhatokené: x': 38 }
const RUNS: [string, string][] = [['token', ': x'], ['token', 'é: x'], ['passwort', 'ж: x'], ['x-key', 'é: x'], ['pin_', 'é: x'], ['senhatoken', 'é: x']]
for (const [unit, end] of RUNS)
  test(`key words: 1 MB run of ${JSON.stringify(unit + end)} before a separator grows linearly`, { timeoutMs: 600_000 }, () => {
    expectGrowth(f => fill(unit, 1_000_000 * f) + end, redact, unit + ' run')
  })

// The bar for the dense forms, load-proof: (a) RATIO to the released engine (frozen copy redact_8430/) on the same text in the same process, the
// runs interleaved, best of 3 each, the released time floored at 5 ms; the bound per class is about twice the ratio measured on this class, at
// most 60; (b) GROWTH 1 MB -> 4 MB at most 8 (linear: about 4, quadratic: 16), best of 3 each (the sizes are large on purpose: a 250 KB run takes about 20 ms and its timing is noise on a shared runner); (c) ABSOLUTE: printed, asserted only against
// a wide ceiling of 5 s per MB. A busy host stretches both engines and both sizes alike.
// bounds: about twice the larger of the ratios measured (test runner at load ~8, and standalone): --a=1 7.4 / 4.3, кот пёс 15.5 / 6.7, 密码 15.7 / 7.2,
// senha 2.7 / 1.3, ｓｅｎｈａ 13.1 / 2.5, two marks 24.2 / 6.4, mark + salt 1.7 / 2.7, token run 25.5 / 3.7, token run é 17.8 / 2.0, passwort run 7.9 / 2.4,
// x-key run 19.9 / 5.0, pin_ run 13.9 / 3.4, senhatoken run 19.1 / 2.7
const BARS: [string, (n: number) => string, number][] = [
  ['--a=1,--b=2,', n => fill('--a=1,--b=2,', n), 15], ['кот пёс: ', n => fill('кот пёс: ', n), 32], ['密码 密码：', n => fill('密码 密码：', n), 32],
  ['senha: a ', n => fill('senha: a ', n), 6], ['ｓｅｎｈａ：', n => fill('ｓｅｎｈａ：', n), 26], ['a + two marks: ', n => fill('a\u0301\u0308: ', n), 48],
  ['mark + salt, later line', n => fill('\u0301salt:\n\n', n), 6],
  ...RUNS.map(([unit, end]): [string, (n: number) => string, number] => [`${unit} run${end}`, n => fill(unit, n) + end, RUN_BOUND[unit + end]!]),
]
const best3 = (runs: (() => number)[]): number[] => {
  const b = runs.map(() => Infinity)
  for (let i = 0; i < 3; i++) runs.forEach((r, k) => { b[k] = Math.min(b[k]!, r()) })  // interleaved: each round runs every measurement once
  return b
}
const timed = (f: () => unknown) => () => { const t0 = performance.now(); f(); return performance.now() - t0 }
for (const [name, make, ratioMax] of BARS)
  test(`key words: 1 MB of ${JSON.stringify(name)}: at most ${ratioMax} x the released engine, 1 MB -> 4 MB at most 8 x, under 5 s`, { timeoutMs: 600_000 }, () => {
    const big = make(1_000_000), huge = make(4_000_000)
    redact(make(10_000)); released(make(10_000))  // warm-up
    const [now1, rel1, now4] = best3([timed(() => redact(big)), timed(() => released(big)), timed(() => redact(huge))])
    const ratio = now1! / Math.max(rel1!, 5), growth = now4! / Math.max(now1!, 1)
    console.log(`timing ${JSON.stringify(name)}: ${now1!.toFixed(0)} ms per MB, released ${rel1!.toFixed(0)} ms, ratio ${ratio.toFixed(1)} (bound ${ratioMax}), growth ${growth.toFixed(2)}`)
    expect([name, ratio <= ratioMax, growth <= 8, now1! < 5000]).toEqual([name, true, true, true])
  })
