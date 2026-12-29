// The rules of the "unsafe" step (phone key words of other languages) and the suffix-rule forms of the key words (quotes, brackets, backslash runs,
// long values): 1 MB of hostile input grows linearly (fitted exponent and per-char cost against benign text: timing.ts; relative, never an absolute bound).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact } from '../lib/redact.ts'
import { expectGrowth } from './timing.ts'

const fill = (unit: string, n: number) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n)
const UNITS = ['телефон ', 'телефон: 1 2 3 ', 'тел ', '電話', '電話：', 'telefone a ', 'هاتف ', 'โทรศัพท์', 'x密码：', 'x密码：a', '用户密码：aaaa',
  '用户令牌: a b ', 'ฉันลืมรหัสผ่าน: ', 'x密码："a ', 'x密码：「a」', 'x密码：「a ', 'x密码：((((', 'x密码：(a) ', 'x密码：\\\\\\', 'x密码：\\"a\\" ',
  'x密码：' + 'a'.repeat(5000) + ' ', '用户令牌: “a” b ',
  'ああああ@', 'й@й.', 'a@例.', 'josé@a.xn--', '张伟@example.com谢', '@',
  'móvil ', 'portable: 1 2 3 ', 'điện thoại ', 'נייד ', 'мобильный 1 ',
  'senhas: a\nsenha: b\n', 'senha: 😀', 'senha:senha=', 'https://h.x/?senha=a&senhas=b',
  'password a1-B2c3d4 ', 'a1-B2c3d4 ', 'senha Zq9xK7wP ', 'パスワードは Zq9xK7wP ', 'x9!' + 'a'.repeat(300) + ' ', 'password. a1-B2c3d4 ', 'senha senha senha a1!b ', 'aB3dE6gHあ', 'パスワードaB3dE6gH', 'senha aB3/dE6/gH ']
for (const unit of UNITS)
  test(`unsafe step: 1 MB of ${JSON.stringify(unit)} grows linearly`, { timeoutMs: 600_000 }, () => { expectGrowth(f => fill(unit, 1_000_000 * f), redact, unit) })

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
