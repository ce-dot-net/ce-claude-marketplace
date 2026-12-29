// Redaction in other scripts, step "unsafe": phone numbers after the phone key words of other languages (U7), the CJK / Thai suffix rule (a key
// word that only ENDS a longer word: a known limit, hidden as 8.4.31 hides it) and the inflected forms of the key word list (U1 / U12). Values are invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact } from '../lib/redact.ts'
import WORDS from '../lib/redact_key_words.ts'
import EMAIL_GOLDEN from './fixtures/email_ascii_golden.ts'
import ONE_KEY from './fixtures/one_key_golden.ts'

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

test('U7: the phone key words móvil, celular, cellulare, portable, мобильный, điện thoại, נייד and their variants', () => {
  const CASES: [string, string][] = [
    ['móvil', 'móvil: 612 345 678'], ['Movil', 'Movil 612345678'], ['móviles', 'móviles: 612 345 678'], ['celular', 'celular: (11) 91234-5678'],
    ['celulares', 'celulares: 11 91234 5678'], ['cellulare', 'cellulare: 333 123 4567'], ['cellulari', 'cellulari 333 123 4567'], ['portable', 'portable : 06 12 34 56 78'],
    ['Portable', 'Tél. Portable 0612345678'], ['мобильный', 'мобильный: 8 912 345-67-89'], ['мобильного', 'номер мобильного 89123456789'], ['мобильник', 'мобильник 8 912 345 67 89'],
    ['điện thoại', 'điện thoại: 0912 345 678'], ['Điện thoại', 'Điện thoại 0912345678'], ['dien thoai', 'so dien thoai 0912 345 678'], ['נייד', 'נייד: 052-123-4567'], ['בנייד', 'בנייד 0521234567'],
  ]
  const bad = CASES.filter(([kw, t]) => { const o = redact(t); return /[0-9]{3}/.test(o) || !o.includes(kw) || !o.includes('[redacted') }).map(([, t]) => `${t} -> ${redact(t)}`)
  expect(bad).toEqual([])
})
test('U7: the ordinary meanings of the new phone words stay readable (no number of 6 digits or more within the gap)', () => {
  for (const t of ['a portable build for Windows 11', 'portable version 2.4.1', 'the portable edition ships 3 tools', 'portable/1.2.3.4 runtime', 'a membrana celular tem 3 camadas',
    'respiração celular: 2 fases', 'cellulare nuovo, 2 anni', 'мобильный интернет 4G', 'điện thoại mới 2 sim', 'מחשב נייד 15 אינץ', 'móvil de 5 pulgadas'])
    expect(redact(t)).toBe(t)
})

// The CJK / Thai suffix rule: a listed word at the end of a longer word counts and its value is hidden as after a whole key word (the line rest and
// the block below, as 8.4.31). Every bound on that span tried in this step opened a bypass (reviews: quotes of other scripts, escaped quotes, a value
// after a closer, long values, unknown openers), so the over-redaction of running text stays; the test below pins it.
test('KNOWN LIMIT suffix rule: a key word that only ends a longer word hides the rest of the line and the block below (as 8.4.31)', () => {
  expect(redact('我们讨论了如何重置用户密码：首先打开设置页面然后点击按钮\n第二行说明文字\n第三行说明文字\n\n下一段')).toBe('我们讨论了如何重置用户密码：[redacted]\n\n下一段')
  expect(redact('新しいパスワード：' + V + '\n次の行\n\n後')).toBe('新しいパスワード：[redacted]\n\n後')
  expect(redact('ฉันลืมรหัสผ่าน: ' + V + ' แล้วโทรหาแอดมิน\nบรรทัดสอง\n\nต่อ')).toBe('ฉันลืมรหัสผ่าน: [redacted]\n\nต่อ')
  expect(redact('管理员令牌: ' + V + ' 以后再说\n下一行')).toBe('管理员令牌: [redacted]\n下一行')  // key class: the line rest, as after '.key'
})
test('suffix rule: a key word that is the whole key has the same treatment as "password" (line rest and the block below)', () => {
  expect(redact('密码：' + V + ' 然后\n下一行\n\n后')).toBe(redact('password：' + V + ' 然后\n下一行\n\n后').replace('password', '密码'))
  expect(redact('密码：' + V + ' 然后\n下一行\n\n后').includes('下一行')).toBe(false)
})
// regressions: the bypass shapes of the two reviews of a bounded span; every one is hidden whole
test('suffix rule: quoted, escaped, bracketed, long and multi-word values after a suffix match are hidden whole', () => {
  const S = 'Zq9x K7wP', long = 'Ab1'.repeat(150), words = 'Ab1x '.repeat(150), bad: string[] = []
  for (const t of [`用户密码：「${S}」以后`, `用户密码：『${S}』`, `用户密码：《${S}》`, `用户密码：“${S}” 以后`, `用户密码：„${S}“ x`, `用户密码：「${S}`,
    `用户密码："${S}" 以后`, `用户密码："${S}" 管理员令牌: x`, `用户密码：'${S}' 以后`, `用户密码：(${S}) 以后`, `用户密码：(a(${S})b) 以后`,
    `{\\"用户密码\\": \\"${S}\\", \\"x\\": 1}`, `{\\"用户密码\\": \\"Zq9x \\\\\\"K7wP\\\\\\" x\\"}`, `{"用户密码": "Zq9x \\"K7wP\\" x"}`,
    `用户密码：(Zq9x)K7wP!x`, `用户密码：「Zq9x」K7wP`, `用户密码：${S} 以后`, `用户密码：${S}`, `用户密码：⟨${S}⟩`, `用户密码：‹${S}›`, `用户密码：**${S}**`,
    `用户密码：_${S}_`, `管理员令牌: "${S}" 以后`, `ฉันลืมรหัสผ่าน: "${S}" แล้ว`, `ฉันลืมรหัสผ่าน: ${S} แล้ว`,
    `x密码：${long} 以后`, `x密码：${long}`, `用户密码："${words}" 以后`, `用户密码："${words}`, `管理员令牌: ${long} x`]) {
    const o = redact(t)
    if (o.includes('Zq9x') || o.includes('K7wP') || o.includes('Ab1')) bad.push(`${t.slice(0, 40)} -> ${o.slice(0, 60)}`)
  }
  expect(bad).toEqual([])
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
// U12, one rule for all plurals: the plain plural of every secret word of the list is a key word too (written here as people write it: accents,
// capitals, '-' between the words); a plural that is an ordinary other word stays out (parole: Italian 'words'), as do a definite form and a case form
test('U12: the plain plurals of the secret words are key words', () => {
  const PLURALS = ['senhas', 'Senhas', 'segredos', 'palavras-passe', 'chaves secretas', 'chaves de api', 'secretos', 'claves secretas', 'contrasenyes', 'contrasinais',
    'pasahitzak', 'phrases de passe', 'clés secrètes', 'clés api', 'segreti', 'chiavi segrete', 'wachtwoordzinnen', 'geheime sleutels', 'wagwoorde', 'adgangskoder',
    'hemmeligheder', 'pinkoder', 'hemmeligheter', 'lösenfraser', 'hemligheter', 'salasanat', 'salaisuudet', 'tunnuslauseet', 'tunnusluvut', 'pinkoodit', 'salalauseet',
    'paroolid', 'salasõnad', 'saladused', 'pinkoodid', 'pinkodi', 'noslēpumi', 'slaptažodžiai', 'hesla', 'heslá', 'gesla', 'lozinke', 'titkok', 'titkos kulcsok',
    'chei secrete', 'fjalëkalime', 'cyfrineiriau', 'cyfrinachau', 'pasfhocail', 'gizli anahtarlar', 'api anahtarlari', 'parollar', 'amaphasiwedi', 'izimfihlo',
    'құпия сөздер', 'პაროლები', 'գաղտնաբառեր', 'секреты', 'секретные ключи', 'пин коды', 'паролі', 'секретні ключі', 'лозинке', 'κωδικοί πρόσβασης',
    'συνθηματικά', 'μυστικά', 'μυστικά κλειδιά', 'كلمات المرور', 'كلمات السر', 'الأرقام السرية', 'رمزهای عبور', 'گذرواژه‌ها', 'کلمات عبور', 'סיסמאות',
    'הסיסמאות', 'סודות', 'Geheimnisse', 'Passwoerter', 'Kennwoerter']
  const bad: string[] = []
  for (const w of PLURALS) for (const t of [`${w}: ${V}`, `{"${w}": "${V}"}`, `app_${w.split(/[ -]/).join('_')}=${V}`]) if (redact(t).includes(V)) bad.push(t)
  expect(bad).toEqual([])
  for (const t of ['parole: ' + V, 'leyndarmálin: ' + V, 'sekretit: ' + V]) expect(redact(t)).toBe(t)
})

// three more secret words (ko, zh, ru genitive); 暗号 (ja: encryption), parola (it: word) and mdp (fr 'mot de passe', but in code the usual name of a
// Markov decision process) are not key words
test('more secret words: 암호, 密匙, пароля; 暗号, parola and mdp stay ordinary', () => {
  const bad: string[] = []
  for (const w of ['암호', '密匙', 'пароля', 'Пароля'])
    for (const t of [`${w}: ${V}`, `{"${w}": "${V}"}`, `--${w}=${V}`, `${w}：${V}`]) if (redact(t).includes(V)) bad.push(t)
  for (const t of ['새 암호: ' + V, '我的密匙：' + V, 'Сброс пароля: ' + V]) if (redact(t).includes(V)) bad.push(t)
  expect(bad).toEqual([])
  for (const t of ['暗号: ' + V, '暗号化：AES', 'parola: ' + V, 'mdp = GridWorld()', 'mdp: S, A, P, R', 'mdp: ' + V]) expect(redact(t)).toBe(t)
})
// Turkish dotless ı and dotted İ inside a listed phrase: the plain-form check of a phrase takes exactly these two letters as i and I (the reading
// maps them so); an escape, an invisible character or a full-width letter inside a phrase still keeps it from counting. şifreleri: the possessive plural
test('Turkish ı and İ inside a listed phrase; şifreleri', () => {
  const bad: string[] = []
  for (const t of ['API anahtarları: ' + V, 'API anahtarı: ' + V, 'GİZLİ ANAHTARLAR: ' + V, 'şifreleri: ' + V, 'ŞİFRELERİ: ' + V, '{"API anahtarı": "' + V + '"}'])
    if (redact(t).includes(V)) bad.push(t)
  expect(bad).toEqual([])
  for (const t of ['gizli an\u200bahtar: ' + V, 'gizli ａnahtar: ' + V, 'gizli \\u0061nahtar: ' + V, 'mot de pa\u200bsse: ' + V]) expect(redact(t)).toBe(t)
})

// U8: an e-mail address with letters outside ASCII (local part, domain or both) is hidden whole, like an ASCII address
test('U8: an e-mail address with letters outside ASCII is hidden whole', () => {
  const CASES: [string, string[]][] = [
    ['contacto: josé.garcía@correo-ficticio.es', ['josé', 'garcía', 'correo-ficticio']], ['Kontakt: müller@firma-ficta.de', ['müller', 'firma-ficta']],
    ['почта: ivan@почта-вымысел.рф', ['ivan', 'почта-вымысел']], ['адрес: иван.петров@пример-вымысел.рф', ['иван', 'петров', 'пример-вымысел']],
    ['連絡先：taro@例示会社.jp', ['taro', '例示会社']], ['e-posta: ayşe.yılmaz@şirket-kurgu.com.tr', ['ayşe', 'yılmaz', 'şirket-kurgu']],
    ['邮箱：张伟@虚构公司.中国', ['张伟', '虚构公司']], ['επικοινωνία: γιώργος@παράδειγμα-ψευδές.ελ', ['γιώργος', 'παράδειγμα-ψευδές']],
    ['mail an info@bücher-ficta.de bitte', ['info', 'bücher-ficta']], ['write to zoë+test@ficta-mail.com.', ['zoë', 'ficta-mail']],
  ]
  const bad = CASES.filter(([t, parts]) => { const o = redact(t); return parts.some(p => o.includes(p)) || !o.includes('[redacted') }).map(([t]) => `${t} -> ${redact(t)}`)
  expect(bad).toEqual([])
  expect(redact('mail an info@bücher-ficta.de bitte')).toBe('mail an [redacted] bitte')
})
// U8, review: no address escapes in text written without blanks: the TLD of ASCII letters ends at the first other character, a TLD of other letters
// is read to its bound (hidden with the address), a punycode TLD counts, a letter run longer than a local part before the '@' gives up its last 64
test('U8: an address glued to prose without blanks, a punycode TLD and an overlong run before the "@" are hidden', () => {
  const H = '谢'.repeat(30), A = 'あ'.repeat(70)
  const CASES: [string, string[], string[]][] = [
    [`联系张伟@ficta-mail.com${H}`, ["张伟", "ficta-mail"], [H]], [`联系张伟@例示会社.jp${H}`, ['张伟', '例示会社'], [H]],
    ['ติดต่อสมชาย@ตัวอย่าง.co.thครับผม', ['สมชาย', 'ตัวอย่าง'], ['ครับผม']], ['josé@ficta.xn--p1ai', ['josé', 'ficta'], []],
    ['иван@пример.xn--p1ai', ['иван', 'пример'], []], ['write to user@ficta-mail.xn--p1ai today', ['user', 'ficta-mail'], ['write to', 'today']],
    [`${A}@例示会社.jp`, ['例示会社', 'あ'.repeat(10) + '@'], []], [`${A}taro@例示会社.jp`, ['taro', '例示会社'], []],
  ]
  const bad = CASES.filter(([t, gone, kept]) => { const o = redact(t); return gone.some(p => o.includes(p)) || kept.some(k => !o.includes(k)) }).map(([t]) => `${t.slice(0, 50)} -> ${redact(t).slice(0, 80)}`)
  expect(bad).toEqual([])
  expect(redact('mail an info@example.com bitte')).toBe('mail an info@example.com bitte')  // an example domain stays, as in the ASCII row
})
// U8, review: the rule only ADDS hidden text, so an exemption (example domain, file-like TLD, scale, method call, the SCP form) skips an address only
// when every reading is exempt: the greedy domain and the shortest one (ending at an ASCII TLD before a letter of another script); the method call
// only after a TLD of plain ASCII letters. The local part is read by code point (a letter outside the BMP before the '@' or at its start).
test('U8: astral letters, exemptions on an over-read domain, a bracket after a non-ASCII or punycode TLD, the SCP form', () => {
  const CASES: [string, string[]][] = [
    ['写信给𠀋@ficta-mail.com', ['𠀋', 'ficta-mail', '\ud840', '\udc0b']], ['写信给𠀋张伟@ficta-mail.com', ['𠀋', '张伟', 'ficta-mail']], ['𝒥osé@ficta-mail.com', ['𝒥', 'osé', 'ficta']],
    ['张伟@ficta-mail.com查看app.js', ['张伟', 'ficta-mail']], ['张伟@ficta-mail.com参考example.com', ['张伟', 'ficta-mail']], ['张伟@ficta-mail.com的logo@2x.png', ['张伟', 'ficta-mail']],
    ['张伟@虚构公司.中国(总部)', ['张伟', '虚构公司']], ['张伟@虚构公司.中国[1]', ['张伟', '虚构公司']], ['josé@ficta.xn--p1ai(x)', ['josé', 'ficta']], ['josé@ficta.xn--p1ai[0]', ['josé', 'ficta']],
    ['git clone josé@ficta-host.de:org/repo.git', ['josé', 'ficta-host']],
  ]
  const lone = (o: string) => /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(o)
  const bad = CASES.filter(([t, gone]) => { const o = redact(t); return gone.some(p => o.includes(p)) || lone(o) }).map(([t]) => `${t} -> ${redact(t)}`)
  expect(bad).toEqual([])
  for (const t of ['josé@example.com', 'logo-ü@2x.png', 'x-ü@ficta.png', 'größe@ficta.transpose(a)'])  // every reading exempt: readable, as in the ASCII row
    expect(redact(t)).toBe(t)
})
test('U8: the output of every ASCII input with an "@" is byte-identical to the redaction before U8 (captured golden)', () => {
  expect(EMAIL_GOLDEN.length).toBeGreaterThan(80)
  expect(EMAIL_GOLDEN.filter(([t, o]) => redact(t) !== o).map(([t]) => t)).toEqual([])
})
test('U8: an "@" that is no address stays readable (a handle, a lone local part, no dot in the domain)', () => {
  for (const t of ['gracias @josé por la revisión', 'escríbele a josé@ mañana', 'el equipo @müller-team', 'josé @ casa', 'precio: 5€@unidad', 'josé@localhost', 'café@'])
    expect(redact(t)).toBe(t)
})

// The block window of a key word (the rest of the line and the lines below, up to a blank line, at most 500 code points): a key word that matches
// EARLIER (a word added to the list) must never shorten the stretch a later key word hides on its own. Every character a later word hides in
// "x: a\n<word>: b\n<tail>" stays hidden when another key word stands on the first line (the property for every pair of a sample).
const LBL = /\[redacted(?::[A-Za-z0-9_.:-]*)?\]| \[redacted\] \|/g
function hiddenMask(t: string, o: string): Uint8Array {
  const m = new Uint8Array(t.length).fill(1)
  if (o === t) return m.fill(0)
  let last = 0, op = 0
  const ps: string[] = []
  LBL.lastIndex = 0
  for (let x; (x = LBL.exec(o)); ) { ps.push(o.slice(last, x.index)); last = x.index + x[0].length }
  ps.push(o.slice(last))
  for (const p of ps) { if (!p) continue; const k = t.indexOf(p, op); if (k < 0) throw new Error('unplaced'); m.fill(0, k, k + p.length); op = k + p.length }
  return m
}
// form: how the earlier word stands before the later one (its own line; the same line in the word form, the flag form, a JSON key)
const FIRST: ((w: string) => string)[] = [w => `${w}: a\n`, w => `${w}: a `, w => `--${w.split(' ').join('-')} a `, w => `{"${w}": "a"} `]
// a tail of 600 characters without a repeated stretch (the output is placed back on the text by its pieces)
const TAIL = Array.from({ length: 200 }, (_, i) => 'q' + i.toString(36)).join(' ').slice(0, 600)
// the characters of the later word's own window (its value to 500 code points on, the tail has no blank line) that stay readable when the earlier
// word stands before it: 0 when the earlier word never shortens it
const shortened = (first: string, later: string, form = FIRST[0]!): number => {
  const t = form(first) + `${later}: b\n` + TAIL, v = t.indexOf(`${later}: b`) + later.length + 2, m = hiddenMask(t, redact(t))
  let n = 0
  for (let i = v; i < v + 500; i++) if (!m[i]) n++
  return n
}
test('block window: a key word on an earlier line never shortens what a later key word hides (the reported inputs)', () => {
  const bad: string[] = []
  for (const [a, b] of [['senhas', 'senha'], ['암호', 'senha'], ['senhas', 'contraseña'], ['пароля', 'пароль'], ['API anahtarı', 'senha'], ['secretos', 'senha'], ['senha', 'senhas']])
    for (const [k, form] of FIRST.entries()) if (shortened(a, b, form)) bad.push(`form ${k}: ${a} / ${b}: ${shortened(a, b, form)}`)
  expect(bad).toEqual([])
})
test('block window, the general property: adding an earlier unrelated key word never shortens the hidden stretch (a sample of all words)', () => {
  const all = WORDS.secret.filter((_, i) => i % 7 === 0), later = [...WORDS.secret.filter((_, i) => i % 11 === 3), 'password', 'Passwort', 'token', 'secret']
  const bad: string[] = []
  for (const [k, form] of FIRST.entries()) for (const a of all) for (const b of later) if (shortened(a, b, form)) bad.push(`form ${k}: ${a} / ${b}`)
  expect(bad).toEqual([])
  expect(all.length * later.length).toBeGreaterThan(300)
})

// U2: a value told in a sentence without a separator, one rule for every language (English and German too): after a secret key word, in the same
// sentence and at most 40 characters on, an unbroken ASCII run that has the secret shape (8 or more characters, a digit, a letter and both cases or a
// symbol), as it is or without the wrapping at its ends: the WHOLE run goes, its wrapping included (accepted over-redaction)
test('U2: a value told in a sentence without a separator is hidden, the whole run', () => {
  const R = '[redacted]'
  for (const [t, o] of [['mi contraseña es ' + V, 'mi contraseña es ' + R], ['minha senha é ' + V, 'minha senha é ' + R], ['мой пароль ' + V, 'мой пароль ' + R],
    ['パスワードは ' + V + ' です', 'パスワードは ' + R + ' です'], ['my password is ' + V, 'my password is ' + R], ['das Passwort lautet ' + V, 'das Passwort lautet ' + R],
    ['the new password is "' + V + '", keep it', 'the new password is ' + R + ' keep it'], ['密码是' + V + '。', '密码是' + R + '。'], ['비밀번호는 ' + V + '입니다', '비밀번호는 ' + R + '입니다'],
    ['my password is now ' + V + '.', 'my password is now ' + R], ['her passphrase was zq9-xk7w-pq', 'her passphrase was ' + R], ['la contraseña nueva será fake!pass42', 'la contraseña nueva será ' + R],
    ['my password is not what you think it is, honestly ' + V, 'my password is not what you think it is, honestly ' + R], ['password for admin: ' + V, 'password for admin: ' + R],
    ['my password is Zq9/xK7/wP2', 'my password is ' + R], ['my password is /etc/app/Conf9/x', 'my password is ' + R], ['the password file /etc/Zq9xK7wPa/x', 'the password file ' + R],
    ['senha do admin = ' + V + ' ok', 'senha do admin = ' + R + ' ok'],
    ['la contraseña nueva será cafe2024!', 'la contraseña nueva será ' + R], ['my password is Winter2!', 'my password is ' + R], ['das Passwort ist Sommer2026!', 'das Passwort ist ' + R],
    ['(the password is the token abc12345).', '(the password is the token ' + R]] as [string, string][])
    expect([t, redact(t)]).toEqual([t, o])
  // a symbol at either end that qualifies the value, or wrapping around a value that qualifies anyway: the whole run goes
  for (const v of ['fakepass42', V]) for (const w of ['*', '_', '(', ')', ';', '`', '\\', '!']) for (const x of [w + v, v + w])
    expect([x, redact('my password is ' + x + ' then')]).toEqual([x, 'my password is ' + R + ' then'])
  const q = redact('https://h.example.test/x?пароль=Zq9x!K7wP&page=2')  // the separator attached to the key word: the key rules' span, the rest stays
  expect([q.includes('Zq9x'), q.includes('&page=2')]).toEqual([false, true])
})
test('U2: ordinary text after a secret word stays readable (no secret shape, another sentence, too far, a version, a path, a URL, a hash)', () => {
  for (const t of ['das Passwort ist falsch', 'password is required', 'o token expirou', 'password policy v2.10.3-rc1', 'password policy v2.10.3-rc1.', 'the password file /etc/app/Conf9/x',
    'see the password docs at ../docs/v2/setup.md', 'reset the password at https://h.ficta.test/a?b=C1d', 'password fix in 1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b',
    'password fix in 1a2b3c4', 'password fix in 1a2b3c4.', 'the secret digest ' + 'ab12'.repeat(16) + ',', 'Reset the password. ' + V, 'password\n' + V,
    'my password is not what you think it is, really, honestly ' + V, 'the token is ' + V, 'the password expires in 12:30:00', 'senha expirada em 2026-12-29',
    'password_hash column', 'my password is correcthorsebattery'])
    expect(redact(t)).toBe(t)
})
// pin, pincode and pwd are no U2 words (the count on ordinary text: versions, files, $PWD after them); as keys before a separator they stay hidden
test('U2: pin, pincode and pwd are no prose key words; their separator forms stay hidden', () => {
  for (const t of ['pin lodash@4.17.21', 'pin actions/checkout@v4', 'echo $PWD > out_v2.txt', 'pin the file ab12_report.py', 'pwd shows dir_v2x9'])
    expect(redact(t)).toBe(t)
  // 'pin: X' by the separator rule; 'my pin is X' by the older prose rule of 8.4.21 ('pin' / 'PIN-Code' + is / ist / lautet), not by U2
  for (const t of ['pin: ' + V, 'pincode=' + V, 'pwd: ' + V, 'my pin is ' + V, 'the pincode is ' + V]) expect([t, redact(t).includes(V)]).toEqual([t, false])
  // the PHP define() form is layer 8's: exactly the value goes, the quotes and the call stay
  expect(redact("define('DB_PASSWORD', '01ehptlfp4ah');")).toBe("define('DB_PASSWORD', '[redacted:php-define]');")
})

// U2, review of 8f15f7b1: the define() form is skipped only where layer 8's own span covers the value; pin, pincode and pwd count as U2 words only with
// a copula of the older prose rule (is / ist / lautet) between the word and the value
test('U2: define() only where layer 8 hides the value; pin / pincode / pwd with a copula', () => {
  for (const t of ["define('DB_CREDENTIAL', 'Zq9xK7wP');", "define('DB_SENHA', 'Zq9xK7wP');", "define('DB_PASSWORD', trim('Zq9xK7wP'));",
    "define('APP_NAME', 'demo'); my password is Zq9xK7wP", "define('DB_PASSWORD', 'x1'); my password is Zq9xK7wP", 'my pwd is ' + V, 'das pwd lautet ' + V, 'the pincode is ' + V])
    expect([t, redact(t).includes(V)]).toEqual([t, false])
  expect(redact("define('DB_PASSWORD', '01ehptlfp4ah');")).toBe("define('DB_PASSWORD', '[redacted:php-define]');")
  for (const t of ['pin lodash@4.17.21', 'echo $PWD > out_v2.txt', 'pin the file ab12_report.py', 'pwd && ls build_v2x/']) expect(redact(t)).toBe(t)
})

// block window, long lines: a later key on a long line whose own window reaches past the earlier window's end (the key and separator length counted)
// is still read; and the property for later keys in other forms (flag, JSON key, CRLF, after a blank line, far into a long line): every character a
// later key hides on its own stays hidden when an earlier key word stands before it
test('block window: long lines, the key length counted, later keys in other forms', () => {
  const fill = (n: number) => Array.from({ length: n }, (_, i) => 'f' + i.toString(36)).join(' ').slice(0, n)
  const a = 'senha: ' + fill(188), lineA = a + 'contraseña: ' + fill(700 - a.length - 12), tA = lineA + '\nS3CRETNEXTLINE'
  expect([lineA.indexOf('contraseña'), lineA.length, redact(tA).includes('S3CRET'), redact('x' + tA.slice(1)).includes('S3CRET')]).toEqual([195, 700, false, false])
  const b = 'senha: ' + fill(93) + 'secreto: ' + fill(399), lineB = b + 'contraseña: ' + fill(1010 - b.length - 12), tB = lineB + '\nNEXTLINEABCDEFGHIJ'
  expect([lineB.indexOf('contraseña'), lineB.length, redact(tB).includes('NEXTLINE')]).toEqual([508, 1010, false])
  // the later key's own span: its value 'b' to 500 characters on (a block form, the tail has no blank line) or to its line end (flag, JSON key)
  const LATER: [(w: string) => string, boolean][] = [[w => `${w}: b\n`, true], [w => `--${w.split(' ').join('-')} b\n`, false], [w => `{"${w}": "b"}\n`, false],
    [w => `${w}: b\r\n`, true], [w => fill(600) + ` ${w}: b\n`, true]]
  const lines = Array.from({ length: 12 }, (_, i) => fill(60).replace(/f/g, 'g' + i.toString(36))).join('\n')
  const bad: string[] = []
  for (const first of ['senhas', '암호', 'пароля', 'secretos']) for (const later of ['senha', 'contraseña', 'password']) for (const [k, [lf, blk]] of LATER.entries()) for (const gap of ['', '\n\n']) {
    const t = `${first}: a\n` + gap + lf(later) + lines, at = t.indexOf(later, t.indexOf('\n')), v = t.indexOf('b', at + later.length)
    const e = blk ? v + 500 : t.indexOf('\n', v) - (t[t.indexOf('\n', v) - 1] === '\r' ? 1 : 0), m = hiddenMask(t, redact(t))
    let n = 0
    for (let i = v; i < e; i++) if (!m[i]) n++
    if (n) bad.push(`${first} / ${later} / form ${k} / gap ${JSON.stringify(gap)}: ${n}`)
  }
  expect(bad).toEqual([])
})

// U2, the reader's list: a lone UUID stays readable like a digest; a version may end a sentence; a version prefix exempts nothing (a short suffix
// only, none of the secret shape); a copula is a condition, not part of the key (a separator after it is no separator form); a define() value that
// layer 8 leaves (empty, already '[redacted') is the prose rule's
test('U2: UUID, version with a full stop or a secret suffix, separator after a copula, a define() value layer 8 leaves', () => {
  for (const t of ['password reset for user 123e4567-e89b-12d3-a456-426614174000', 'the secret id is 123E4567-E89B-12D3-A456-426614174000.', 'secret rotated in v2.10.3.',
    'secret rotated in v2.10.3,', 'the password policy 1.4.0-beta.2', 'password schema 3.1.0+build.5?'])
    expect(redact(t)).toBe(t)
  for (const t of ['the password became 9.9.9-Zq9xK7wPAb', 'the secret became v1.2-Zq9x!K7wP', 'my pwd is: ' + V, 'pwd is = ' + V, 'the password / pwd is: ' + V])
    expect([t, redact(t).includes('Zq9x')]).toEqual([t, false])
  // changed with the label repair of the sentence rule (redact_sentence_rule.test.ts): a key word whose value is already a label does not reach on
  // (counted across the label, a second redaction would hide more than the first); before, this token was hidden
  expect(redact("define('DB_PASSWORD', '[redacted] Zq9xK7wP');")).toBe("define('DB_PASSWORD', '[redacted] Zq9xK7wP');")
})

// U2: a lone UUID is exempt only like a path: not right after the key word or a copula (a client secret is often a UUID)
test('U2: a UUID right after a secret word or a copula is hidden, elsewhere it stays', () => {
  const U = '123e4567-e89b-12d3-a456-426614174000'
  for (const t of ['the secret is ' + U, 'mi contraseña es ' + U, 'das Passwort lautet ' + U.toUpperCase(), 'password ' + U, 'мой пароль ' + U])
    expect([t, redact(t).includes('426614174000')]).toEqual([t, false])
  for (const t of ['password reset for user ' + U, 'the secret id of user ' + U + '.']) expect(redact(t)).toBe(t)
})
// U2: a version suffix exempts only when it reads as one: lower-case letters, digits and dots, at most four short parts
test('U2: a version suffix with a capital or another symbol is no version', () => {
  for (const t of ['my password is 1.2.3-Zq9xK7w', 'the secret became 9.9.9-Ab1.Cd2', 'password 2.0.1+Ab_9x'])
    expect([t, redact(t)]).toEqual([t, t.replace(/\S+$/, '[redacted]')])
  for (const t of ['the password policy 1.4.0-beta.2', 'password schema 3.1.0+build.5?', 'secret rotated in 2.0.0-alpha.12.', 'password policy v2.10.3-rc1'])
    expect(redact(t)).toBe(t)
})
// U2: a version is exempt like a UUID or a path, only where it does not follow the key word or a copula (a plain version without a letter never has
// the secret shape; 'v' plus 8 or more characters has it and counts the same)
test('U2: a version right after a secret word or a copula is hidden, elsewhere it stays', () => {
  for (const t of ['my password is 2.0.1-beta.2', 'contraseña: none; la contraseña es 1.4.0-rc1', 'la contraseña es 1.4.0-rc1', 'the secret is v10.20.30'])
    expect([t, redact(t).includes(t.split(' ').pop()!)]).toEqual([t, false])
  for (const t of ['secret rotated in v2.10.3-rc1', 'password policy v2.10.3-rc1', 'la contraseña es v2.10.3', 'the password is 1.4.0', 'secret rotated in v10.20.30.'])
    expect(redact(t)).toBe(t)
})

// the block-window repair only makes a stretch longer when a real later key word lies in the window: a text with exactly ONE key word is redacted
// byte for byte as before the repair (captured at de62f2f8), once and twice (the mod redacts a stored task again when it builds the trace)
const briefLine = (i: number) => 'Step ' + i + ': read src/parser/module_' + i + '.ts, check the tokenizer branch for item ' + i + ', and note what breaks.'
function oneKeyTexts(): string[] {
  const out: string[] = []
  for (const kw of ['password', 'senha', 'contraseña', 'Passwort', 'token', 'パスワード']) for (const n of [12, 30]) for (const at of [0, 0.6]) for (const nl of ['\n', '\r\n']) {
    const lines = Array.from({ length: n }, (_, i) => briefLine(i + 1))
    lines.splice(Math.floor(at * n), 0, kw + ': Zq9Xk7WpBriefSec1')
    out.push(lines.join(nl))
  }
  return out
}
test('block window: a text with one key word is redacted as before the repair, once and twice', () => {
  const texts = oneKeyTexts()
  expect([texts.length, ONE_KEY.length]).toEqual([48, 48])
  const bad = texts.filter((t, i) => redact(t) !== ONE_KEY[i]![0] || redact(ONE_KEY[i]![0]) !== ONE_KEY[i]![1]).map(t => JSON.stringify(t.slice(0, 40)) + ' ' + t.length)
  expect(bad).toEqual([])
})
