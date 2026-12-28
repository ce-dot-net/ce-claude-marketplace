// Key words of other languages and the match reading (lib/redact_words.ts): 1 MB of hostile input grows linearly (judged by timing.ts).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact } from '../lib/redact.ts'
import { expectGrowth } from './timing.ts'

const fill = (unit: string, n: number) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n)
const UNITS = ['senha: a ', 'senha:', 'x_senha_', 'senha', 'senha=\n', 'mot de passe de ', 'mot ', 'mot_de_', '密码', '密码：', 'x密码', '--senha ', '--senha-',
  'ｓｅｎｈａ：', 'ｐａｓｓｗｏｒｄ：a ', '​', 'a​:', ' ', 'a\\u00e9', '\\u5bc6\\u7801: ', 'ſ', 'ı:', 'токен = (', 'токен: (', 'токен=', 'токен: a b ',
  'كلمة ', 'كلمة المرور:\n\n', 'aB', 'a1', 'contraseña', 'senha:\n\n\n', 'x.токен = {', 'senha\\": \\"', '- name: senha\n  value: ',
  '--a=1,--b=2,', '--senha=1,--x=2,', 'кот пёс: ', 'кот пёс ', 'кот пёс:\n', '密码 密码：', 'mot de passe de passe ']
for (const unit of UNITS)
  test(`key words: 1 MB of ${JSON.stringify(unit)} grows linearly`, { timeoutMs: 600_000 }, () => { expectGrowth(f => fill(unit, 1_000_000 * f), redact, unit) })

// the bar: at most 2 s per MB for the dense forms (the best of three runs, so a busy host does not decide it)
for (const unit of ['--a=1,--b=2,', 'кот пёс: ', '密码 密码：', 'senha: a ', 'ｓｅｎｈａ：'])
  test(`key words: 1 MB of ${JSON.stringify(unit)} in under 2 s`, { timeoutMs: 600_000 }, () => {
    const t = fill(unit, 1_000_000)
    let best = Infinity
    for (let i = 0; i < 3; i++) { const t0 = performance.now(); redact(t); best = Math.min(best, performance.now() - t0) }
    expect([unit, best < 2000]).toEqual([unit, true])
  })

// a long run of repeated released key words before a separator, also ending in a letter the released name run does not take (the released-word
// check reads the run once)
for (const [unit, end] of [['token', ': x'], ['token', 'é: x'], ['passwort', 'ж: x'], ['x-key', 'é: x'], ['pin_', 'é: x'], ['senhatoken', 'é: x']])
  test(`key words: 1 MB run of ${JSON.stringify(unit + end)} before a separator grows linearly, under 2 s`, { timeoutMs: 600_000 }, () => {
    expectGrowth(f => fill(unit, 1_000_000 * f) + end, redact, unit + ' run')
    const t = fill(unit, 1_000_000) + end
    let best = Infinity
    for (let i = 0; i < 3; i++) { const t0 = performance.now(); redact(t); best = Math.min(best, performance.now() - t0) }
    expect([unit, best < 2000]).toEqual([unit, true])
  })
