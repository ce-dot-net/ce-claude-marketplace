// The rules of the "unsafe" step (phone key words of other languages) and the suffix-rule forms of the key words (quotes, brackets, backslash runs,
// long values): 1 MB of hostile input grows linearly (fitted exponent and per-char cost against benign text: timing.ts; relative, never an absolute bound).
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
  'password a1-B2c3d4 ', 'a1-B2c3d4 ', 'senha Zq9xK7wP ', 'パスワードは Zq9xK7wP ', 'x9!' + 'a'.repeat(300) + ' ', 'password. a1-B2c3d4 ', 'senha senha senha a1!b ']
for (const unit of UNITS)
  test(`unsafe step: 1 MB of ${JSON.stringify(unit)} grows linearly`, { timeoutMs: 600_000 }, () => { expectGrowth(f => fill(unit, 1_000_000 * f), redact, unit) })
