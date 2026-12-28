// Key words of other languages and the match reading (lib/redact_words.ts): 1 MB of hostile input grows linearly (judged by timing.ts).
import { test } from './t.ts'
import { redact } from '../lib/redact.ts'
import { expectGrowth } from './timing.ts'

const fill = (unit: string, n: number) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n)
const UNITS = ['senha: a ', 'senha:', 'x_senha_', 'senha', 'senha=\n', 'mot de passe de ', 'mot ', 'mot_de_', '密码', '密码：', 'x密码', '--senha ', '--senha-',
  'ｓｅｎｈａ：', 'ｐａｓｓｗｏｒｄ：a ', '​', 'a​:', ' ', 'a\\u00e9', '\\u5bc6\\u7801: ', 'ſ', 'ı:', 'токен = (', 'токен: (', 'токен=', 'токен: a b ',
  'كلمة ', 'كلمة المرور:\n\n', 'aB', 'a1', 'contraseña', 'senha:\n\n\n', 'x.токен = {', 'senha\\": \\"', '- name: senha\n  value: ']
for (const unit of UNITS)
  test(`key words: 1 MB of ${JSON.stringify(unit)} grows linearly`, { timeoutMs: 600_000 }, () => { expectGrowth(f => fill(unit, 1_000_000 * f), redact, unit) })
