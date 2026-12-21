// 8.4.22: ONLY the word matching of the German credential words is narrower: a real compound ('Schlüsselwörter', 'Kennwortrichtlinie') is
// no key. Plural and inflected forms are the word; behind ':' or '=' the rest of the line goes as in 8.4.21. After a hyphen only
// 'Pin-Belegung' / 'Pin-Zuordnung' with a digit-free prose value is free. The first list are the reviewer's sentences (8.4.21 review).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { deepRedact, redact, secretKey } from '../lib/redact.ts'

const NORMAL = [
    'Ich habe mein Passwort vergessen, kannst du mir helfen?', 'Das Passwort ist falsch.', 'Das Passwort ist zu kurz und muss mindestens 12 Zeichen haben.',
    'Bitte setze das Passwort zurück.', 'Der Schlüssel liegt im Tresor.', 'Die Zugangsdaten stehen im 1Password Eintrag "Prod DB".', 'Die PIN ist vierstellig.',
    'Wir brauchen einen neuen Schlüssel für den Serverraum.', 'Das Geheimnis des Erfolgs ist Geduld.', 'Kennwort-Richtlinie: mindestens 12 Zeichen, eine Zahl.',
    'Passwort-Reset funktioniert nicht im Safari.', 'Der Schlüssel ist ein Ed25519 Key.', 'Das Passwort ist Pflicht.', 'Das Passwort lautet: siehe Tresor.',
    'projectId: prj_1f2e3d4c5b6a', 'commit 4f8a9c2e1b7d6f3a0e5c9b8a7d6e5f4c3b2a1908', 'Version 8.4.21 ist raus, Node v20.11.1.', 'Pfad: /Users/me/repos/app/src/index.ts',
    'sha256: e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 'Die Spin-Rate ist 3000rpm.', 'Pinned dependency: react@18.2.0', 'Die Pinnwand ist voll.',
    'Ein Passwortmanager wie Bitwarden ist sinnvoll.', 'Schlüsselwörter: async, await, yield.', 'Der Schlüssel "user_id" ist Pflicht im JSON.', 'Die Geheimnisse der Physik.',
    'pinia store: useUserStore', 'Opinion: the pin count is 40 on this chip.', 'PIN-Eingabe dreimal falsch, Karte gesperrt.', 'Das Passwort ist SicherHeit nicht wert.',
    'Das Kennwort ist abgelaufen.', 'Hast du das Passwort schon geändert? Das alte ist Winter2024.', 'Zugangsdaten: siehe Tresor', 'pin = 13',
    'Der Schlüssel ist im Ordner keys/prod.', 'Das Passwort ist SuperDuperLang ohne Zahlen.', 'PIN ist 1234', 'Die PIN lautet 4711.',
    'Der Schlüssel ist ED25519-basiert.', 'Das Passwort ist iCloud-gebunden.', 'Schlüssel: user_id, Wert: 42', 'Die Pin-Belegung: GPIO17 an Pin 11.',
    'Schlüssel = Primärschlüssel der Tabelle', 'Der Schlüssel ist 2048 Bit lang.', 'The password is stored in Vault.', 'Geheimnis: wird nicht verraten',
    'Die Zugangsdaten sind abgelaufen, bitte neu anmelden.', 'Kennwort: bitte beim Admin erfragen', 'pin: 3.3V', 'Pin 13 ist die LED.',
]
test('compounds and a digit-free pin topic stay', () => {
  const kept = ['Schlüsselwörter: async, await, yield.', 'Kennwortrichtlinie: mindestens 12 Zeichen', 'Schlüsselbund: hängt am Haken', 'Passwortfeld: leer lassen',
    'Zugangsdatenverwaltung: siehe Wiki', 'Geheimnisträger: niemand', 'Passwörterliste: im Wiki', 'Pin-Belegung: siehe das Datenblatt']
  expect(kept.filter(t => redact(t) !== t)).toEqual([])
  expect([secretKey('Schlüsselwörter'), secretKey('Kennwortrichtlinie'), secretKey('Passwortfeld')]).toEqual([false, false, false])
})

test('plural and inflected forms are the word: the value goes', () => {
  for (const w of ['Passworte', 'Passwörter', 'Passworts', 'Passwortes', 'Passwörtern', 'Kennwörter', 'Kennworts', 'Kennworte', 'Schlüssels', 'Schlüsseln',
    'Geheimnisse', 'Geheimnisses', 'PINs', 'DB_PASSWORTE', 'passworts',
    'Die Passworten', 'Passworten', 'Kennworten', 'Passworter', 'Passwortern', 'Kennwörtern'])
    for (const sep of [': ', '=']) expect([w, redact(`${w}${sep}Zq9xK7wP und mehr`)]).toEqual([w, `${w}${sep}[redacted]`])
})

test('to the end of the line, as before: a sentence behind a key word, a passphrase that starts like prose, a hyphen with a digit or a key', () => {
  for (const [t, want] of [['Kennwort: bitte beim Admin erfragen', 'Kennwort: [redacted]'], ['Passwort: Salz und Pfeffer gemischt', 'Passwort: [redacted]'],
    ['PIN-Admin: 1234', 'PIN-Admin: [redacted]'], ['Die Pin-Belegung: GPIO17 an Pin 11.', 'Die Pin-Belegung: [redacted]'], ['PIN-Admin: geheim', 'PIN-Admin: [redacted]'],
    ['PIN-Admin: hunterXyz und so', 'PIN-Admin: [redacted]'], ['PIN-Konto: geheim ok', 'PIN-Konto: [redacted]'], ['PIN-Admin: Salz und Pfeffer gemischt', 'PIN-Admin: [redacted]'], ['Pin-Belegung: siehe GPIO17 unten', 'Pin-Belegung: [redacted]'], ['Pin-Code: siehe Tresor', 'Pin-Code: [redacted]'], ['Kennwort-Richtlinie: mindestens Zeichen', 'Kennwort-Richtlinie: [redacted]'],
    ['passwortNeu: Zq9', 'passwortNeu: [redacted]'], ['PINNeu: 12', 'PINNeu: [redacted]']] as [string, string][])
    expect([t, redact(t)]).toEqual([t, want])
  // a pin topic with more lines behind it: hidden, the block would go with it
  expect(redact('Pin-Belegung: siehe unten hier\nZq9xK7wP').includes('Zq9xK7wP')).toBe(false)
})

test('inflection endings do not swallow compounds', () => {
  for (const t of ['Passworterneuerung: folgt morgen', 'Passwortersatz: keiner', 'Kennwortentropie: hoch genug']) expect(redact(t)).toBe(t)
})

test('behind a compound a key-like value goes, only the value', () => {
  const R = '[redacted]', K = 'Zk8vQ2mTr5Lw9Xb3Nd'
  for (const [t, want] of [[`Passwortfeld: ${K}`, `Passwortfeld: ${R}`], ['db_passwortfeld=Ab12cd34', `db_passwortfeld=${R}`], [`Schlüsselbund: ${K} und der Rest`, `Schlüsselbund: ${R} und der Rest`],
    [`Kennwortrichtlinie = hunterXyzab.`, `Kennwortrichtlinie = ${R}.`], [`**Passwortfeld**: \`${K}\``, `**Passwortfeld**: \`${R}\``], [`{"passwortfeld": "${K}", "port": 1}`, `{"passwortfeld": "${R}", "port": 1}`],
    [`Passwortfeld:\n  ${K}\nrest`, `Passwortfeld:\n  ${R}\nrest`], [`- name: Passwortfeld\n  value: ${K}`, `- name: Passwortfeld\n  value: ${R}`],
    [`{"name": "passwortfeld", "value": "${K}"}`, `{"name": "passwortfeld", "value": "${R}"}`], [`Pin-Belegung: ${K} und`, `Pin-Belegung: ${R}`]] as [string, string][])
    expect([t, redact(t)]).toEqual([t, want])
})

// structured data: no compound rule of its own; the walk is the one of every other key, string leaves are plain text
test('below a compound key: a {name, value} secret is hidden', () => {
  expect(deepRedact({ passwortfeld: { name: 'password', value: 'abc' } })).toEqual({ passwortfeld: { name: 'password', value: '[redacted]' } })
})

test('below a compound key: a PII key still hides its value', () => {
  expect(deepRedact({ passwortfeld: { telefon: 491701234567 } })).toEqual({ passwortfeld: { telefon: '[redacted:phone]' } })
})

test('below a compound key: a line-start rule in a string leaf sees the start of the line', () => {
  const line = 'db.intern:5432:app:admin:hunter2'
  expect(redact(line).includes('hunter2')).toBe(false)
  expect(deepRedact({ passwortfeld: line })).toEqual({ passwortfeld: redact(line) })
})

test('behind a compound plain words and short values stay', () => {
  const kept = ['Passwortfeld: Benutzername', 'Schlüsselwörter: async, await', 'Passwortfeld: leer', 'Kennwortrichtlinie: mindestens 12 Zeichen', 'Passwortfeld: Ab12cd3',
    'Zugangsdatenverwaltung: https://wiki.local/seite', 'spinner: version123', 'pinned: version123']
  expect(kept.filter(t => redact(t) !== t)).toEqual([])
})

test('1 MB of German key lines stays linear', () => {
  for (const unit of ['Passwort: bitte beim Admin ', 'Schlüsselwörter: ', 'Passwortfeld', 'Passwortfeld: Ab12cd34 ', 'Passwortfeld:', 'passwortfeld=?', 'Passwortfeld\\n', 'Pin-Belegung: a b ', 'Pin-Belegung: a b\n\n']) {
    const text = unit.repeat(Math.ceil(1_000_000 / unit.length)).slice(0, 1_000_000)
    const start = Date.now(); redact(text)
    expect([unit, Date.now() - start < 3000]).toEqual([unit, true])
  }
})
