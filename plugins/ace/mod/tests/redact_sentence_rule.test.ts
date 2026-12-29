// The sentence rule (lib/redact.ts sentenceSpans): two limits repaired. (1) It counts its 40 characters on the text it is given: a value already
// replaced by a label ('[redacted]', '[redacted:<kind>]'), by pass 1 in the same call or by an earlier call on a stored text, shortened the gap,
// so a later token came within reach and redacting twice hid one token more than redacting once. A label between the key word and the token now
// ends the reach. (2) A plain command-line flag ('--limit=100', '-n=value', its name no secret word, its value not of the secret shape) is no
// secret value; the flag rules (a flag NAMED by a secret word) are unchanged. Values are invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact } from '../lib/redact.ts'

const V = 'Zq9xK7wP', T = 'Ab3dEf7h'
const LONG = 'Zq9xK7wPzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz'
const twice = (t: string) => redact(redact(t))

// every label form the code writes (lib/redact.ts header layers 1-11, the union's ' [redacted] |' of the echo rule)
const LABELS = ['[redacted]', '[redacted:email]', '[redacted:phone]', '[redacted:iban]', '[redacted:env]', '[redacted:entropy]', '[redacted:url-cred]',
  '[redacted:name-value]', '[redacted:prefix:aws]', '[redacted:prefix:private-key]', '[redacted:php-define]', '[redacted:netrc]', '[redacted:pgpass]',
  '[redacted:docker-auth]', '[redacted:cookie]', '[redacted:control-text]', ' [redacted] |']

test('sentence rule: redacting twice equals once when a long value before a later token is replaced by a label (the release example)', () => {
  const t = `the password ${LONG} and then ${T}`
  expect(redact(t)).toBe(`the password [redacted] and then ${T}`)
  expect(twice(t)).toBe(redact(t))
})

test('sentence rule: a label written by pass 1 in the same call does not shorten the gap; the first call hides what the rule means on the original', () => {
  // more than 40 characters from 'password' to the token in the original; within 40 once the address is '[redacted:email]'
  const far = `the password owner is john.doe.longer.name@corp-mail.de and then ${T}`
  expect(redact(far)).toBe(`the password owner is [redacted:email] and then ${T}`)
  expect(twice(far)).toBe(redact(far))
  // within 40 in the original: the token goes, across what becomes a label
  const near = `the password owner a@corp-mail.de is ${T}`
  expect(redact(near).includes(T)).toBe(false)
  expect(twice(near)).toBe(redact(near))
})

test('sentence rule: a key word followed directly by a label does not reach on, once or twice', () => {
  for (const L of LABELS) for (const t of [`the password ${L} and then ${T}`, `my password ${L} ${T}`, `das Passwort ${L} lautet ${T}`, `mi contraseña ${L} es ${T}`]) {
    expect([t, redact(t).includes(T)]).toEqual([t, true])
    expect([t, twice(t)]).toEqual([t, redact(t)])
  }
})

test('sentence rule: a label inside the 40 characters ends the reach; a token before the label is still hidden', () => {
  for (const L of LABELS) {
    const t = `the password for the user ${L} is ${T}`
    expect([t, redact(t).includes(T)]).toEqual([t, true])
    expect([t, twice(t)]).toEqual([t, redact(t)])
    const u = `the password is ${V} for the user ${L}`
    expect([u, redact(u).includes(V)]).toEqual([u, false])
    expect([u, twice(u)]).toEqual([u, redact(u)])
  }
  // a later key word after the label reaches as before
  const w = `the password [redacted] and the secret is ${T}`
  expect(redact(w).includes(T)).toBe(false)
})

test('sentence rule: a plain command-line flag after a secret word stays readable', () => {
  for (const t of ['password --dry-run --limit=100', 'reset the password with --limit=100 and --since=2026', 'the secret flag -n=build42x', 'password `--output=dist/v2`,',
    'my password tool --max-age=86400 --retries=3', 'das Passwort mit --timeout=300s', 'la contraseña --format=json5 -j=4'])
    expect(redact(t)).toBe(t)
})

test('sentence rule: a flag named by a secret word, a flag value of the secret shape and a value that only starts with dashes stay hidden', () => {
  for (const t of ['--password=' + V, '--token=' + V, 'password --secret=' + V, 'the password is --' + V + '!', 'password --api-key=' + V, 'the password is -p=' + V,
    'the password is --value=' + V, 'my secret --user=' + V + ',', 'password --db-pass=' + V, 'the password is --passwort=' + V, 'the token is --auth=' + V])
    expect([t, redact(t).includes(V)]).toEqual([t, false])
})
