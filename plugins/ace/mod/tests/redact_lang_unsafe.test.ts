// Redaction in other scripts, step "unsafe": phone numbers after the phone key words of other languages (U7), the CJK / Thai suffix rule bounded to
// one token (a key word that only ENDS a longer word in running text), and the inflected forms of the key word list (U1 / U12). Values are invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact } from '../lib/redact.ts'

const V = 'Zq9xK7wP'

// U7: the number goes, the key word stays (as after 'phone' / 'Telefon')
test('U7: a phone number after a phone key word of another language is hidden', () => {
  const CASES: [string, string][] = [
    ['Telefone', 'Telefone: (11) 91234-5678'], ['telefone', 'meu telefone é 0912 345 678'], ['teléfono', 'teléfono: 612 345 678'],
    ['téléphone', 'téléphone : 06 12 34 56 78'], ['telefono', 'telefono: 333 123 4567'], ['telefoon', 'telefoon: 06 12345678'],
    ['telepon', 'nomor telepon: 0812 3456 7890'], ['τηλέφωνο', 'τηλέφωνο: 210 123 4567'], ['телефон', 'телефон: 8 912 345-67-89'],
    ['телефону', 'звоните по телефону 8 912 345 67 89'], ['тел', 'тел.: 8 912 345 67 89'], ['電話', '電話：03-1234-5678'],
    ['電話番号', '電話番号: 090-1234-5678'], ['电话', '电话：138 0013 8000'], ['手机', '手机号：13800138000'], ['전화번호', '전화번호: 010-1234-5678'],
    ['هاتف', 'هاتف: 0501234567'], ['الهاتف', 'رقم الهاتف: 0501234567'], ['טלפון', 'טלפון: 052-123-4567'], ['फ़ोन', 'फ़ोन: 98765 43210'],
    ['फोन', 'फोन नंबर: 9876543210'], ['โทรศัพท์', 'โทรศัพท์: 081 234 5678'], ['เบอร์โทร', 'เบอร์โทร 0812345678'],
  ]
  const bad = CASES.filter(([kw, t]) => { const o = redact(t); return /[0-9]{3}/.test(o) || !o.includes(kw) || !o.includes('[redacted') }).map(([, t]) => `${t} -> ${redact(t)}`)
  expect(bad).toEqual([])
})
test('U7: short numbers and words that only begin like a phone word stay readable', () => {
  for (const t of ['o telefone tocou 3 vezes', '電話会議は10時から', 'телевизор модель 1234567', 'телеграм канал 1234567', 'reunião às 14h, sala 12'])
    expect(redact(t)).toBe(t)
})

// the CJK / Thai suffix rule: a listed word at the end of a longer word counts, but then only one token is hidden (no line rest, no block below)
test('suffix rule: a key word that ends a longer word hides one token, not the rest of the paragraph', () => {
  const cases: [string, string[]][] = [
    ['我们讨论了如何重置用户密码：首先打开设置页面然后点击按钮\n第二行说明文字\n第三行说明文字\n\n下一段', ['第二行说明文字', '第三行说明文字', '下一段']],
    ['用户密码：' + V + ' 然后点击按钮\n第二行', ['然后点击按钮', '第二行']],
    ['用户密码：' + V + '。下一句话很长', ['下一句话很长']],
    ['新しいパスワード：' + V + '\n次の行\n\n後', ['次の行', '後']],
    ['ฉันลืมรหัสผ่าน: ' + V + ' แล้วโทรหาแอดมิน\nบรรทัดสอง\n\nต่อ', ['แล้วโทรหาแอดมิน', 'บรรทัดสอง']],
    ['管理员令牌: ' + V + ' 以后再说\n下一行', ['以后再说', '下一行']],
  ]
  const bad: string[] = []
  for (const [t, keep] of cases) { const o = redact(t); if (o.includes(V) || keep.some(k => !o.includes(k))) bad.push(`${JSON.stringify(t)} -> ${JSON.stringify(o)}`) }
  expect(bad).toEqual([])
})
test('suffix rule: a key word that is the whole key keeps the treatment of "password" (line rest and the block below)', () => {
  expect(redact('密码：' + V + ' 然后\n下一行\n\n后')).toBe(redact('password：' + V + ' 然后\n下一行\n\n后').replace('password', '密码'))
  expect(redact('密码：' + V + ' 然后\n下一行\n\n后').includes('下一行')).toBe(false)
})
// review of the bound: it never hides less than a clearly delimited value; no cap cuts a long value (fail closed to the next blank or the line end)
test('suffix rule: a quoted or bracketed value (any script) is hidden whole, to its closer or the line end', () => {
  const S = 'Zq9x K7wP', bad: string[] = []
  for (const t of [`用户密码：「${S}」以后`, `用户密码：『${S}』`, `用户密码：《${S}》`, `用户密码：“${S}” 以后`, `用户密码：„${S}“ x`, `用户密码：「${S}`,
    `用户密码："${S}" 以后`, `用户密码："${S}" 管理员令牌: x`, `用户密码：'${S}' 以后`, `用户密码：(${S}) 以后`, `用户密码：(a(${S})b) 以后`,
    `{\\"用户密码\\": \\"${S}\\", \\"x\\": 1}`, `管理员令牌: "${S}" 以后`, `ฉันลืมรหัสผ่าน: "${S}" แล้ว`]) {
    const o = redact(t)
    if (o.includes('Zq9x') || o.includes('K7wP')) bad.push(`${t} -> ${o}`)
  }
  expect(bad).toEqual([])
  expect(redact(`用户密码：「${S}」以后\n下一行`).includes('下一行')).toBe(true)  // still bounded: nothing below the line
})
test('suffix rule: a long value is hidden to its end, not cut at a cap', () => {
  const long = 'Ab1'.repeat(150), words = 'Ab1x '.repeat(150)
  for (const t of [`x密码：${long} 以后`, `x密码：${long}`, `用户密码："${words}" 以后`, `用户密码："${words}`, `管理员令牌: ${long} x`])
    expect([t.slice(0, 12), redact(t).includes('Ab1')]).toEqual([t.slice(0, 12), false])
  expect(redact(`x密码：${long} 以后`).includes('以后')).toBe(true)
})

// U1 / U12: the plural (English 'passwords:' is hidden) and the possessive label forms of the main secret words
test('U12: plural and possessive label forms of the secret words are key words', () => {
  const bad: string[] = []
  for (const w of ['Contraseñas', 'mots de passe', 'пароли', 'hasła', 'wachtwoorden', 'şifreler', 'jelszavak', 'şifresi', 'ŞİFRENİZ', 'jelszava'])
    for (const t of [`${w}: ${V}`, `{"${w}": "${V}"}`, `app_${w.split(' ').join('_')}=${V}`]) if (redact(t).includes(V)) bad.push(t)
  for (const t of [`Wi-Fi şifresi: ${V}`, `a fiók jelszava: ${V}`]) if (redact(t).includes(V)) bad.push(t)
  expect(bad).toEqual([])
  expect(redact('passwords: ' + V).includes(V)).toBe(false)  // the English reference
})
