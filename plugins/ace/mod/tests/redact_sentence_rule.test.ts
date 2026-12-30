// The sentence rule (lib/redact.ts sentenceSpans): two limits repaired. (1) Within one call it counts its 40 characters on the original text and
// its match reading only, not on pass 1's output: a value pass 1 already replaced by a short label no longer brings a later token within reach, so
// the first pass hides exactly what the rule means on the original. A label typed in the text is plain text: it releases nothing. A second pass
// over an already-redacted text may still hide one token more (a known limit; it only ever hides more). (2) A plain command-line flag (a lower-case
// kebab name of 2 or more characters that is no credential word, a harmless value) is no secret value; the flag rules are unchanged. Invented values.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact } from '../lib/redact.ts'

const V = 'Zq9xK7wP', T = 'Ab3dEf7h'
const LONG = 'Zq9xK7wPzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz'

// every label form the code writes (lib/redact.ts header layers 1-11, the union's ' [redacted] |' of the echo rule)
const LABELS = ['[redacted]', '[redacted:email]', '[redacted:phone]', '[redacted:iban]', '[redacted:env]', '[redacted:entropy]', '[redacted:url-cred]',
  '[redacted:name-value]', '[redacted:prefix:aws]', '[redacted:prefix:private-key]', '[redacted:php-define]', '[redacted:netrc]', '[redacted:pgpass]',
  '[redacted:docker-auth]', '[redacted:cookie]', '[redacted:control-text]', ' [redacted] |']

test('sentence rule: a label written by pass 1 in the same call does not shorten the gap; the first pass is exact on the original', () => {
  // more than 40 characters from 'password' to the token in the original; within 40 once the address is '[redacted:email]'
  const far = `the password owner is john.doe.longer.name@corp-mail.de and then ${T}`
  expect(redact(far)).toBe(`the password owner is [redacted:email] and then ${T}`)
  // within 40 in the original: the token goes, across what becomes a label
  const near = `the password owner a@corp-mail.de is ${T}`
  expect(redact(near).includes(T)).toBe(false)
  // the release example: first pass keeps the far token; the second pass over the stored output may hide it (known limit: only more)
  const t = `the password ${LONG} and then ${T}`
  expect(redact(t)).toBe(`the password [redacted] and then ${T}`)
  expect(redact(redact(t))).toBe('the password [redacted] and then [redacted]')
})

test('sentence rule: a label typed in the text releases nothing (an already-redacted log line followed by a new secret)', () => {
  for (const L of LABELS) for (const t of [`password ${L} rotate to ${V}`, `the password ${L} and then ${T}`, `the password for the user ${L} is ${T}`,
    `senha ${L} nova é ${V}`, `das Passwort ${L} lautet ${T}`]) {
    // hidden as v8.4.33 hides it: within 40 characters of the key word, the label counted as typed (the longest labels put some tokens beyond)
    const far = t.indexOf(t.includes(V) ? V : T) - (t.search(/password|Passwort|senha/i) + (/senha/.test(t) ? 5 : 8)) > 40
    expect([t, redact(t).includes(V) || redact(t).includes(T)]).toEqual([t, far])
  }
  for (const t of ['password [redacted] rotate to ' + V, 'password [redacted:email] rotate to ' + V, 'senha [redacted] nova é ' + V]) expect(redact(t)).not.toContain(V)
  expect(redact("define('DB_PASSWORD', '[redacted] Zq9xK7wP');").includes('Zq9x')).toBe(false)
})

test('sentence rule: a plain command-line flag with a harmless value after a secret word stays readable', () => {
  for (const t of ['password --dry-run --limit=100', 'password --since=2026-01-01T10:00', 'password --timeout=30s', 'password --format=json',
    'password --verbose=true', 'password --out=./build/report.txt', 'reset the password with --limit=100 and --since=2026', 'my password tool --max-age=86400 --retries=3',
    'das Passwort mit --timeout=300s', 'the secret --ratio=0.75 --since=2026-01-01', 'password --log-level=debug --enabled=false',
    'password --port=8080', 'password --ratio=0.25', 'password --limit=99999', 'password --out=./build/hunter2024'])
    expect(redact(t)).toBe(t)
})

test('sentence rule: a flag named by a credential word, a flag of another shape and a value that is not provably harmless stay hidden', () => {
  for (const [t, v] of [['--password=' + V, V], ['--token=' + V, V], ['password --secret=' + V, V], ['the password is --' + V + '!', V], ['password --api-key=' + V, V],
    ['the password is -p=hunter2024', 'hunter2024'], ['the password is --pw=hunter2024', 'hunter2024'], ['the password is --passcode=hunter2024', 'hunter2024'],
    ['the secret is -Zq9xK7wPab3=', 'Zq9xK7wPab3'], ['the passphrase is --Zq9xK7wP=ab', 'Zq9xK7wP'], ['the password is --user=' + V, V],
    ['the password is --limit=' + V, V], ['password --db-pass=' + V, V], ['the password is --passwort=' + V, V], ['the token is --auth=' + V, V],
    ['the password is --psw=hunter2024', 'hunter2024'], ['the password is --key=hunter2024', 'hunter2024'], ['the password is --cred=hunter2024', 'hunter2024'],
    ['the password is --tok=hunter2024', 'hunter2024'], ['the password is --pin=hunter2024', 'hunter2024'], ['the password is --db-pw=hunter2024', 'hunter2024'],
    ['the password is --x=hunter2024', 'hunter2024'], ['the password is --out=dist/hunter2024', 'hunter2024'], ['the password is --mode=Hunter2024', 'Hunter2024'],
    ['password --format=json5x!', 'json5x'],
    // a number behind a flag name on no list is harmless only when short (5 digits in all); one-time codes, seeds and the like are credential names
    ['the password is --otp=48291355', '48291355'], ['password --seed=12345678', '12345678'], ['password --id=48291355', '48291355'], ['password --limit=123456', '123456'],
    ['password --ratio=1234.56', '1234.56'], ['password --ttl=1234567s', '1234567s'], ['password --totp=482913', '482913'], ['password --salt=abcdefgh1', 'abcdefgh1'],
    ['password --code=4829135', '4829135'], ['password --sig=deadbeef12', 'deadbeef12'], ['password --hash=abc12345', 'abc12345'], ['password --cert=./ca/k2024.pem', 'k2024'],
    ['password --jwt=abcdefg1', 'abcdefg1'], ['password --bearer=abcdefg1', 'abcdefg1'], ['password --nonce=48291', '48291'], ['password --otp-code=48291', '48291']] as [string, string][])
    expect([t, redact(t).includes(v) && t.includes(v)]).toEqual([t, false])
})
