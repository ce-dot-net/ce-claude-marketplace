// 8.4.22: the German credential words redact as in 8.4.21 (compounds included), plus the inflected forms 8.4.21 did not see.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { deepRedact, redact, secretKey } from '../lib/redact.ts'

const R = '[redacted]', V = 'Zq9xK7wP'

test('inflected forms are key words: the value goes', () => {
  for (const w of ['Passwörter', 'Kennwörter', 'Passwörtern', 'Kennwörtern', 'PASSWÖRTER', 'db_passwörter', 'PINs', 'Pins',
    'Passworte', 'Passworten', 'Passworter', 'Passwortern', 'Passworts', 'Kennworten', 'Schlüssels', 'Geheimnisse'])
    for (const sep of [': ', '=']) expect([w, redact(`${w}${sep}${V}`)]).toEqual([w, `${w}${sep}${R}`])
  expect(redact(`{"passwörter": "${V}", "port": 1}`).includes(V)).toBe(false)
  expect([secretKey('Passwörter'), secretKey('PINs'), deepRedact({ name: 'Kennwörter', value: V }).value]).toEqual([true, true, R])
  for (const t of ['pins: 13, 14', 'spins: 5', 'SPINS=5', 'Die Passwörter sind sicher.']) expect(redact(t)).toBe(t)
})

test('compounds are hidden as in 8.4.21, in text and in structured data', () => {
  for (const w of ['Passwortfeld', 'Schlüsselwörter', 'Kennwortrichtlinie', 'Pin-Belegung']) {
    expect(redact(`${w}: ${V} und mehr`)).toBe(`${w}: ${R}`)
    expect(deepRedact({ [w]: 'kurz' })).toEqual({ [w]: R })
  }
})

test('1 MB of inflected key lines stays linear', () => {
  for (const unit of ['Passwörter', 'Passwörter: a ', 'Kennwörter:\n', 'PINs: 1 ', 'passwörter_']) {
    const text = unit.repeat(Math.ceil(1_000_000 / unit.length)).slice(0, 1_000_000)
    const start = Date.now(); redact(text)
    expect([unit, Date.now() - start < 3000]).toEqual([unit, true])
  }
})
