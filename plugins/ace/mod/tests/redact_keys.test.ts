// Table test: every key shape in five positions, German credential words, and what must stay readable.
// All keys are invented and built from parts, so no scanner reads this file as a leak.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { deepRedact, redact, secretKey } from '../lib/redact.ts'

const A = 'q7Rk2mZp9Lx4Tv8Nc3Wd6Hj1Bf5Gs0Ya', B = A + 'Ue4Io8Pn2Mq6', HEX = '3f9a1c7e', UUID = `${HEX}-4b2d-4e6f-9a1b-0c2d4e6f8a9b`
const jwt = 'ey' + 'JhbGciOiJIUzI1NiJ9.ey' + 'JzdWIiOiJ1c2VyMSJ9.c2lnbmF0dXJlMTIzNDU2'
// [name, the key, the part that must be gone (default: the key)]
const KEYS: [string, string, string?][] = [
  ['anthropic api', 'sk-ant-' + 'api03-' + B], ['anthropic oauth', 'sk-ant-' + 'oat01-' + B],
  ['hubspot eu1', 'pat-' + 'eu1-' + UUID], ['hubspot na1', 'pat-' + 'na1-' + UUID], ['hubspot na2', 'pat-' + 'na2-' + UUID], ['hubspot ap1', 'pat-' + 'ap1-' + UUID],
  ['google AQ.', 'AQ.' + 'Ab8RN6' + B], ['google AIza', 'AI' + 'za' + B.slice(0, 35)],
  ['openai project', 'sk-' + 'proj-' + B], ['openai legacy', 'sk-' + B],
  ['github ghp', 'gh' + 'p_' + A.slice(0, 32) + 'a1B2'], ['github fine-grained', 'github_' + 'pat_' + B + B.slice(0, 20)],
  ['linear', 'lin_' + 'api_' + B.slice(0, 40)],
  ['cloudflare prefixed', 'cf' + 'ut_' + B.slice(0, 40) + HEX], ['cloudflare bare', B.slice(0, 40)],
  ['slack bot', 'xo' + 'xb-' + '123456789012-1234567890123-' + A.slice(0, 24)], ['slack app', 'xa' + 'pp-1-A0123456789-1234567890-' + HEX + HEX],
  ['aws access key', 'AK' + 'IA' + 'Q7RK2MZP9LX4TV8N'], ['aws temporary', 'AS' + 'IA' + 'Q7RK2MZP9LX4TV8N'],
  ['stripe secret', 'sk_' + 'live_' + A], ['stripe restricted', 'rk_' + 'test_' + A], ['stripe webhook', 'wh' + 'sec_' + A],
  ['jwt', jwt], ['logfire', 'py' + 'lf_v1_eu_' + B], ['logfire v2', 'py' + 'lf_v2_us_' + B],
  ['postgres dsn', 'postgresql://app:' + 'Zq9xK7wPm3@db.internal:5432/app', 'Zq9xK7wPm3'],
]
const POSITIONS: [string, (k: string) => string][] = [
  ['start', k => `${k} is what I got`], ['end', k => `what I got: ${k}`], ['glued before', k => `value abc7_x${k} done`],
  ['glued after', k => `value ${k}xyz_9 done`], ['in a sentence', k => `bitte nimm ${k} für den Test und melde dich.`],
]
for (const [name, key, part] of KEYS)
  test(`key table: ${name}`, () => {
    expect(POSITIONS.filter(([, at]) => redact(at(key)).includes(part ?? key)).map(([p]) => p)).toEqual([])
  })
for (const glue of ['x', '7', '_', 'A', '-', '.'])
  test(`key table: anthropic and hubspot glued after ${glue}`, () => {
    for (const k of ['sk-ant-' + 'api03-' + B, 'pat-' + 'eu1-' + UUID]) expect(redact(glue + k).includes(k)).toBe(false)
  })

const HIDDEN = ['Passwort: Sommer2026!', 'passwort=hunterXyz', 'Kennwort ist geheim123', 'Das Kennwort lautet abcDEF', 'Zugangsdaten: admin/Zq9xK7', 'Schlüssel lautet K7wPm3x',
  'Der Schlüssel: „K7wPm3x“', 'Geheimnis = s3cr3tWert', 'PIN: 482913', 'die PIN ist 482913.', 'PIN-Code lautet 482913', 'password ist Zq9xK7wP', 'the password is Zq9xK7wP', 'my password is "tr0ubador"',
  'WLAN-Passwort lautet: Fritz7490box', 'Datenbankpasswort=Zq9xK7wP']
test('german credential words: the value goes', () => {
  expect(HIDDEN.filter(t => !redact(t).includes('[redacted'))).toEqual([])
  for (const v of ['Sommer2026', 'hunterXyz', 'geheim123', 'abcDEF', 'Zq9xK7', 'K7wPm3x', 's3cr3tWert', '482913', 'tr0ubador', 'Fritz7490box'])
    expect(HIDDEN.filter(t => redact(t).includes(v))).toEqual([])
})
const KEPT = ['das passwort ist falsch', 'Das Passwort ist falsch.', 'Das Passwort ist Falsch', 'das password ist falsch', 'the password is wrong again', 'Das Geheimnis ist Teamarbeit.',
  'Der Schlüssel ist unter der Matte.', 'Die PIN ist gesperrt', 'Das Passwort ist "falsch"', 'das passwort ist **falsch**', 'Das Kennwort lautet anders als gedacht.', 'der Spin ist 123456', 'pinned: version123',
  'Ich habe das Passwort geändert und teste Version 8.4.21 morgen.', 'Der Commit c3eb6572 liegt unter plugins/ace/mod/lib/redact.ts.',
  'sha 844a5f1c3d2e1f00aa11bb22cc33dd44ee55ff66 ok', 'Projekt prj_1a2b3c4d5e6f7g8h ist gebunden', `request ${UUID} done`, `patch pat-ch ${UUID}`, 'spat-eu1-notakey', 'the task-ant-colony-optimization run',
  'risk-assessment-and-mitigation-plan', 'AQ.md and AQ. Then we continue.', 'eyJ is how base64 of a brace starts.', 'EURASIA UNION and ASIAPACIFICREGIONALOFFICE']
test('normal german sentences, hashes, versions, paths, ids and plain uuids stay unchanged', () => {
  expect(KEPT.filter(t => redact(t) !== t)).toEqual([])
})

const gone = (text: string, v: string) => [text, redact(text).includes(v)]
test('explicit assignments hide the value like the English key rule: to the line end or the closing quote', () => {
  for (const [t, v] of [['{"passwort":"Sommer2026!"}', 'Sommer2026'], ['{"Kennwort": "nurklein"}', 'nurklein'], ['{\\"passwort\\":\\"Sommer2026!\\"}', 'Sommer2026'],
    ["{'geheimnis': 'ab cd ef'}", 'cd ef'], ['Passwort: nurkleinbuchstaben', 'nurklein'], ['Passwort: mein hund heisst bello', 'bello'], ['Kennwort=abc', 'abc'], ['PIN: 1234', '1234'],
    ['pin = 482913', '482913'], ['**Passwort**: nurklein', 'nurklein'], ['**Passwort:** nurklein', 'nurklein'], ['Zugangsdaten: admin / geheim', 'geheim'], ['Schlüssel: "zwei worte" ok', 'zwei worte']] as [string, string][])
    expect(gone(t, v)).toEqual([t, false])
  expect(redact('{"passwort": "Sommer2026!", "port": 5432}')).toBe('{"passwort": "[redacted]", "port": 5432}')
})
test("the prose forms skip markdown emphasis and do not stop at a quote inside a word", () => {
  for (const [t, v] of [['Das Passwort ist **Sommer2026!**', 'Sommer2026'], ['das Passwort lautet _Zq9xK7wP_', 'Zq9xK7wP'], ["Das Kennwort ist Ab'cd1234ef", 'cd1234ef'],
    ['the password is `Zq9x"K7wPm3`', 'K7wPm3'], ['**Passwort** ist Zq9xK7wP', 'Zq9xK7wP']] as [string, string][])
    expect(gone(t, v)).toEqual([t, false])
})
test('german credential keys: secretKey, deepRedact and name / value pairs drop the whole value', () => {
  for (const k of ['passwort', 'Kennwort', 'db_passwort', 'Zugangsdaten', 'Schlüssel', 'schluessel', 'geheimnis', 'PIN', 'pin_code']) expect([k, secretKey(k)]).toEqual([k, true])
  for (const k of ['pinned', 'spin', 'opinion', 'name']) expect([k, secretKey(k)]).toEqual([k, false])
  expect(deepRedact({ passwort: 'nurklein', a: { Kennwort: 'x', Schlüssel: ['y'] }, env: [{ name: 'Passwort', value: 'nurklein' }] }))
    .toEqual({ passwort: '[redacted]', a: { Kennwort: '[redacted]', Schlüssel: '[redacted]' }, env: [{ name: 'Passwort', value: '[redacted]' }] })
  for (const t of ['{"name": "Passwort", "value": "nurklein"}', '- name: Schlüssel\n  value: nurklein', '{\\"name\\": \\"Kennwort\\", \\"value\\": \\"nurklein\\"}'])
    expect(gone(t, 'nurklein')).toEqual([t, false])
})
