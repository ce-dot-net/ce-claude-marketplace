// Key words of other languages (lib/redact_words.ts, list tests-fixtures/redact-keywords/key_words_v3.json): a listed word gets the treatment of the
// English word of its class in every form the English word has, and the match reading (invisible characters, full-width ASCII, Unicode spaces,
// look-alike letters, \u escapes) holds for the English words too. Values are invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { deepRedact, redact, redactSafe, secretKey } from '../lib/redact.ts'
import WORDS from '../lib/redact_key_words.ts'
import { keyClass } from '../lib/redact_words.ts'
import { redact as released } from './redact_8430/redact.ts'
import { DE } from '../lib/redact_rules.ts'
import { actionQuery } from '../handlers/action_trigger.ts'
import { toolRec } from '../lib/trace.ts'
import { CWD, HOME, HUMAN } from './helpers.ts'

const V = 'Zq9xK7wP', R = '[redacted]'
// the value of the parity forms: the '!' keeps key and value out of one high-entropy run (that layer would hide the key text too)
const VP = 'Zq9x!K7wP'
// the readable characters of an output (every label removed)
const visible = (o: string) => o.replace(/\[redacted(?::[A-Za-z0-9_.:-]*)?\]/g, '')
const join = (w: string, sep: string) => w.split(' ').join(sep)
// a word whose last character is Han, Hiragana, Katakana, Thai or Hangul: it also matches at the end of a longer segment
const OPEN_END = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Thai}\p{scx=Hangul}]$/u

// the forms of a key word: prose, JSON, header, URL query, NAME=value, export, flags, dotted key, escaped JSON, Markdown, a value on a later line
const FORMS: [string, (w: string) => string][] = [
  ['prose colon', w => `${w}: ${VP}\nnext line\n\nafter`],
  ['prose equals', w => `${w} = ${VP} tail`],
  ['json', w => `{"${w}": "${VP}", "port": 1}`],
  ['header', w => `curl -H "x-${join(w, '-')}: ${VP}" https://h.example.test`],
  ['url query', w => `https://h.example.test/x?${join(w, '-')}=${VP}&page=2`],
  ['name=value', w => `db_${join(w, '_')}=${VP}`],
  ['export', w => `export app_${join(w, '_')}="${VP}"`],
  ['flag equals', w => `./run --${join(w, '-')}=${VP} --verbose`],
  ['flag blank', w => `./run --${join(w, '-')} ${VP}`],
  ['dotted key', w => `cfg.${join(w, '_')}: ${VP}`],
  ['escaped json', w => `{\\"${w}\\": \\"${VP}\\"}`],
  ['markdown', w => `**${w}**: ${VP}`],
  ['later line', w => `${w}:\n\n${VP}`],
]

// By decision the German word for key ('schlüssel' / 'schluessel', still a secret-class word of the list) opens a VALUE, not a block (lib/redact.ts
// schlValueEnd, redact_schluessel.test.ts): in these two forms the line after the value, or the rest of the line after a closed quote, stays readable.
const SCHL_FORMS: Record<string, string> = { 'prose colon': 'password: \nnext line\n\nafter', json: '{"password": , "port": 1}' }
test('a secret-class word is treated as "password" in every form: the same characters stay readable (schlüssel: its value only)', () => {
  const bad: string[] = []
  for (const w of WORDS.secret) for (const [form, t] of FORMS) {
    const narrow = /^schl(?:ü|ue)ssel$/.test(w) ? SCHL_FORMS[form] : undefined
    const want = narrow ?? visible(redact(t('password'))), out = visible(redact(t(w)))
    // the key as this form writes it (a phrase joined by '-' or '_' in names and flags), read back as 'password'
    const r = [join(w, '-'), join(w, '_'), w].find(x => out.includes(x)) ?? w
    if (out.split(r).join('password') !== want || out.includes(VP)) bad.push(`${w} / ${form}`)
  }
  expect(bad).toEqual([])
})

test('a secret-class word as a structured key, a name / value pair and a YAML name / value pair: the value goes', () => {
  const bad: string[] = []
  for (const w of WORDS.secret) {
    if (!secretKey(w) || deepRedact({ [w]: V })[w] !== R || deepRedact({ name: w, value: V }).value !== R) bad.push(`${w} / deep`)
    if (redact(`- name: ${join(w, '_')}\n  value: ${V}`).includes(V)) bad.push(`${w} / yaml name-value`)
    if (redact(`{"name": "${join(w, '_')}", "value": "${V}"}`).includes(V)) bad.push(`${w} / json name-value`)
  }
  expect(bad).toEqual([])
})

test('the separators of other scripts and invisible characters before the separator', () => {
  const bad: string[] = []
  for (const w of WORDS.secret) for (const t of [`${w}：${V}`, `${w}＝${V}`, `${w} : ${V}`, `${w} : ${V}`, `${w}​: ${V}`, `${w}⁩: ${V}`,
    `${w}﻿=${V}`, `${w}؜: ${V}`, `${w}　：　${V}`]) {
    const o = redact(t)
    if (o.includes(V) || !o.includes(w)) bad.push(JSON.stringify(t))
  }
  expect(bad).toEqual([])
})

test('a listed word glued to other letters is no key word; a word ending in Han / Kana / Thai / Hangul also ends a longer segment', () => {
  const bad: string[] = []
  for (const w of WORDS.secret) {
    // a word the released English / German rules already match glued (secreto, passwort, geheimnis ...) keeps that released reading
    if (!w.includes(' ') && !OPEN_END.test(w)) for (const t of [`x${w}: ${V}`, `${w}x: ${V}`]) if (redact(t) !== t && released(t) === t) bad.push(t)
    if (!w.includes(' ') && OPEN_END.test(w) && redact(`abc${w}: ${V}`).includes(V)) bad.push(`abc${w}`)
  }
  expect(bad).toEqual([])
  for (const t of ['userSenha: ' + V, 'senha2: ' + V, 'SENHA_ADMIN=' + V, 'x-senha-hash: ' + V, 'Nueva contraseña: ' + V, 'Mot de passe : ' + V, 'MOT_DE_PASSE=' + V,
    '新しいパスワード：' + V, '用户密码：' + V, 'ŞİFRE: ' + V, 'Contraseña: ' + V, 'ｓｅｎｈａ：' + V, 'HASŁO=' + V, 'Jelszó: ' + V, 'lykilorð: ' + V])
    expect([t, redact(t).includes(V)]).toEqual([t, false])
})

test('a key-class word is treated as ".key": code, literals and bare numbers stay, a plain value goes', () => {
  const bad: string[] = []
  const KEYF: ((w: string) => string)[] = [w => `x.${w}: ${V}`, w => `x.${w}=${V}`, w => `x.${w} = (a, b)`, w => `x.${w} = getValue()`, w => `x.${w}: null`,
    w => `x.${w}: 42`, w => `{"x.${w}": true, "port": 1}`, w => `x.${w} = {a: b}`, w => `x.${w}: "${V}"`, w => `x.${w}=x.${w}`, w => `f(x.${w}=x.${w}, y)`]
  for (const w of WORDS.key) for (const t of KEYF) {
    const want = visible(redact(t('key'))).split('key').join(w), got = visible(redact(t(w)))
    if (got !== want) bad.push(t(w))
  }
  expect(bad).toEqual([])
  for (const w of WORDS.key) {
    expect([w, redact(`${w}: ${V}`).includes(V), redact(`${w} = getToken()`), redact(`--${w} ${V}`).includes(V)]).toEqual([w, false, `${w} = getToken()`, false])
    expect(deepRedact({ [w]: V })[w]).toBe(R)
  }
})

test('words left out as ordinary, unlisted words and a plain word told without a separator stay readable', () => {
  for (const t of ['chave: principal', 'clave: plainword', 'parola: casa', 'ключ: значение', 'código: A123', 'šifra: X100', 'キー: 値', 'Parola chiave: redazione',
    'palabra clave: marketing', 'kata kunci: produk', 'mi contraseña es casa', 'パスワードは 忘れました', '注意：get_user_name', 'archivo: informe_final.pdf'])
    expect(redact(t)).toBe(t)
  // U2: a value of the secret shape told without a separator goes (only the value)
  expect([redact('mi contraseña es ' + V), redact('パスワードは ' + V + ' です')]).toEqual(['mi contraseña es ' + R, 'パスワードは ' + R + ' です'])
})

test('the match reading also holds for the English and German key words; every character outside a hidden span stays', () => {
  for (const t of ['ｐａｓｓｗｏｒｄ：' + V, 'password：' + V, 'token​: ' + V, 'password = ' + V, 'paſsword: ' + V, 'api_Key: ' + V,
    'CREDENTİALS: ' + V, 'Passwort﻿: ' + V, '{"\\u0070assword": "' + V + '"}', '{"identitytoKen": "abcd' + V + '"}',
    '--pass​word=' + V, '{"\\u043f\\u0430\\u0440\\u043e\\u043b\\u044c": "' + V + '"}', '{"\\u5bc6\\u7801": "' + V + '"}'])
    expect([t, redact(t).includes(V)]).toEqual([t, false])
  expect(redact('a ｓｅｎｈａ：' + V + '\n\nb ｐａｓｓｗｏｒｄ： ' + V + '\n\nc')).toBe('a ｓｅｎｈａ：' + R + '\n\nb ｐａｓｓｗｏｒｄ： ' + R + '\n\nc')
  expect(redact('x ​senha​: ' + V + '\n\ny')).toBe('x ​senha​: ' + R + '\n\ny')
  expect(redactSafe('TemperaturK: this is the weather')).toBe('TemperaturK: this is the weather')
})

test('the value on a later line after a listed word or phrase', () => {
  for (const w of ['senha', 'mot de passe', 'كلمة المرور', 'κωδικός πρόσβασης', 'パスワード', 'पासवर्ड', 'токен'])
    expect([w, redact(`${w}:\n\n${V}\n\nnext`)]).toEqual([w, `${w}:\n\n${R}\n\nnext`])
})

test('the action search, full steps on: a command with a secret after a listed word or after "password" and a full-width colon sends no value', () => {
  for (const c of [`./deploy.sh --senha=${V} --env prod`, `APP_ПАРОЛЬ=${V} npm start`, `curl -H "contraseña: ${V}" https://api.example.test/v1`,
    `echo "パスワード: ${V}" > conf.txt`, `echo password：${V} | ./tool`]) {
    const q = actionQuery({ tool: 'Bash', command: c }, CWD, HUMAN, HOME, true)
    expect([c, q === null || q.includes(V), q?.includes('[redacted')]).toEqual([c, false, true])
  }
})

test('a learn-trace step: the command and the output keep no value after a listed word', () => {
  const rec = toolRec('Bash', { command: `APP_SENHA=${V} npm test` }, { stdout: `パスワード: ${V}\nok`, stderr: `пароль=${V}`, interrupted: false }, false, undefined, 0, 1)
  expect(JSON.stringify(rec).includes(V)).toBe(false)
})

// the alternatives of a rule source: top-level '|' parts, a '(?:a|b)' group read as each of its parts
function words(src: string): string[] {
  const parts: string[] = []
  let depth = 0, cur = ''
  for (const ch of src) { if (ch === '|' && depth === 0) { parts.push(cur); cur = '' } else { if (ch === '(') depth++; if (ch === ')') depth--; cur += ch } }
  parts.push(cur)
  return parts.flatMap(p => { const g = /\(\?:([^()]*)\)/.exec(p); return g ? words(g[1]!).flatMap(x => words(p.slice(0, g.index) + x + p.slice(g.index + g[0].length))) : [p] })
}
test('every German key word of the released rules (taken from the rule source) is a secret-class word of the list', () => {
  const de = words(DE)
  expect(de.length).toBeGreaterThanOrEqual(6)
  expect(de.filter(w => keyClass(w, 0, w.length, false) !== 'secret')).toEqual([])
  // 'schlüssel' / 'schluessel' stay secret-class words of the list; only their window differs (the value, not the block: SCHL_FORMS above)
  expect(['schlüssel', 'schluessel'].filter(w => de.includes(w) && keyClass(w, 0, w.length, false) === 'secret')).toEqual(['schlüssel', 'schluessel'])
})

test('a secret-class word in a key that also ends in a weak released key word (-key, .key, auth) keeps the secret treatment', () => {
  for (const t of ['{"senha-auth": "' + V + '"}', 'senha-key: 48213907', 'wachtwoord.key: 48213907', 'x.senha.key = 48213907', '--senha-key 48213907', 'kata-sandi-auth=48213907'])
    expect([t, redact(t).includes(V) || redact(t).includes('48213907')]).toEqual([t, false])
})
