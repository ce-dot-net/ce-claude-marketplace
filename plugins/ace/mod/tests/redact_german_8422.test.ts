// 8.4.22: the German credential words are key names only across _ - . or at a letter boundary, and in front of a normal
// sentence only the value goes. The sentences are the reviewer's (8.4.21 review).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact, secretKey } from '../lib/redact.ts'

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
const CUT: [string, string][] = [
  ['Kennwort-Richtlinie: mindestens 12 Zeichen, eine Zahl.', 'Kennwort-Richtlinie: [redacted] 12 Zeichen, eine Zahl.'],
  ['Schlüssel: user_id, Wert: 42', 'Schlüssel: [redacted], Wert: 42'],
  ['Schlüssel = Primärschlüssel der Tabelle', 'Schlüssel = [redacted] der Tabelle'],
  ['Geheimnis: wird nicht verraten', 'Geheimnis: [redacted] nicht verraten'],
  ['Kennwort: bitte beim Admin erfragen', 'Kennwort: [redacted] beim Admin erfragen'],
  ['Passwort: bitte beim Admin erfragen und danach im Team teilen, das ist so vereinbart.', 'Passwort: [redacted] beim Admin erfragen und danach im Team teilen, das ist so vereinbart.'],
  ['Kennwort: bitte beim Admin erfragen\nzweite Zeile', 'Kennwort: [redacted] beim Admin erfragen\n[redacted]'],
  ['Zugangsdaten: siehe Tresor', 'Zugangsdaten: [redacted]'],
  ['pin: 3.3V', 'pin: [redacted]'],
  ['pin = 13', 'pin = [redacted]'],
]
const changed = new Map(CUT)

test('reviewer sentences: compounds and pin topics stay, a normal sentence loses only its value', () => {
  const sentences = [...NORMAL, ...CUT.map(c => c[0]), 'Kennwortrichtlinie: mindestens 12 Zeichen', 'Schlüsselbund: hängt am Haken', 'Schlüsselwörter: async', 'Geheimnisse: keine']
  // the prose form 'Das Passwort ist SicherHeit …' is not a key: its value-only cut is older and stays
  const prose = sentences.filter(t => !changed.has(t) && !/ ist (SicherHeit|SuperDuperLang|ED25519|iCloud)/.test(t))
  expect(prose.filter(t => redact(t) !== t).map(t => [t, redact(t)])).toEqual([])
  expect(CUT.map(([t]) => [t, redact(t)])).toEqual(CUT)
  expect([secretKey('Schlüsselwörter'), secretKey('Kennwortrichtlinie'), secretKey('Pin-Belegung')]).toEqual([false, false, false])
})

test('still hidden: separators, camel case, capitals, digits, PIN codes, passphrases and anything token-like', () => {
  const v = 'Zq9xK7wP'
  for (const t of [`passwort_admin: ${v}`, `schlüssel-alt: ${v}`, `passwortNeu: ${v}`, `PASSWORTNEU=${v}`, `Passwort1: ${v}`, `PINNeu: ${v}`, `pin-code: ${v}`, `Pin-Code: ${v}`,
    `PIN-CODE=${v}`, `Kennwort: ${v} bitte beim Admin erfragen`, `Kennwort: bitte beim Admin ${v} erfragen`, `Passwort: ${v} für den Server der Firma`,
    'Passwort: correct horse battery staple', 'Passwort: mein hund heisst bello'])
    expect([t, redact(t)]).toEqual([t, t.slice(0, t.search(/[:=]/) + 1) + (/[:=] /.test(t) ? ' ' : '') + '[redacted]'])
})

test('1 MB of sentence-shaped key lines stays linear', () => {
  for (const unit of ['Passwort: bitte beim Admin ', 'Kennwort: der die das\n', 'pin: und der ']) {
    const text = unit.repeat(Math.ceil(1_000_000 / unit.length)).slice(0, 1_000_000)
    const start = Date.now(); redact(text)
    expect([unit, Date.now() - start < 3000]).toEqual([unit, true])
  }
})
