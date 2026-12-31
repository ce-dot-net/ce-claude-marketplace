// Control characters and terminal escape sequences cannot hide a secret from redaction: the helper lib/redact.ts redactSafe.
// Its use at every sender: control_text_senders.test.ts. Synthetic secrets only.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { CONTROL_MARK, redact, redactSafe, deepRedact } from '../lib/redact.ts'

const KA = 'Zq9xT4mW8pL2vK7n', KB = 'R3sB6yH1cF5jD0gA'   // one high-entropy key in two halves
const HALVES = [KA, KB, 'hunter2secret', 'AKIAQ7ZK', '3M5XW2RT9PLB']
const split = (c: string) => `please check the deploy, the key is ${KA}${c}${KB} thanks`
const SPLIT = split('\x00')
const none = (s: unknown) => HALVES.filter(x => String(s).includes(x) || String(s).toLowerCase().includes(x.toLowerCase()))


test('redactSafe: a prefix-style key split by a colour sequence', () => {
  expect(redactSafe('AKIAQ7ZK\x1b[31m3M5XW2RT9PLB')).toBe(CONTROL_MARK)
})
// a lone CR is a line break now (control_cr.test.ts): the halves of a key split by it are two lines
for (const [n, c] of [['NUL', '\x00'], ['VT', '\x0b'], ['FF', '\x0c'], ['NEL', '\x85']])
  test(`redactSafe: a high-entropy key split by ${n}`, () => expect(none(redactSafe(split(c)))).toEqual([]))
test('redactSafe: password + ESC [ 0 m + colon + value', () => expect(none(redactSafe('password\x1b[0m: hunter2secret'))).toEqual([]))
test('redactSafe: a coloured Password: label, the value on the next line', () => expect(none(redactSafe('\x1b[1mPassword:\x1b[0m\nhunter2secret'))).toEqual([]))
test('redactSafe: ESC [ directly followed by password: value', () => expect(none(redactSafe('\x1b[password: hunter2secret'))).toEqual([]))
test('redactSafe: a window-title sequence holding the cue, the value after BEL', () => expect(none(redactSafe('\x1b]0;password: \x07hunter2secret'))).toEqual([]))
test('redactSafe: an unterminated OSC with the value on the next line', () => expect(none(redactSafe('\x1b]0;password:\nhunter2secret'))).toEqual([]))
test('redactSafe: a CRLF PEM block is redacted by the normal multi-line rules', () => {
  const pem = '-----BEGIN RSA PRIVATE KEY-----\r\nMIIEowIBAAKCAQEAfakefakefakeFAKE\r\n-----END RSA PRIVATE KEY-----'
  const out = redactSafe(pem)
  expect([out.includes('MIIEow'), out === CONTROL_MARK, out.includes('[redacted')]).toEqual([false, false, true])
})
test('redactSafe: a harmless coloured text comes out readable without its colour codes (8.4.38)', () => {
  expect(redactSafe('\x1b[32mtests passed\x1b[0m in 3s')).toBe('tests passed in 3s')
  expect(redactSafe('\x1b[2Ktests passed in 3s')).toBe(' tests passed in 3s')  // another sequence still reads as a space
})
test('redactSafe: a text without controls is byte-identical to redact(text); idempotent', () => {
  for (const t of ['plain https://user:Kq7Wd9Pz2Lm4Xv8@example.org/x', 'nothing here', 'tab\there\nline two']) expect(redactSafe(t)).toBe(redact(t))
  for (const t of [SPLIT, '\x1b[32mok\x1b[0m', 'a\r\nb', 'password\x1b[0m: x', 'plain']) expect(redactSafe(redactSafe(t))).toBe(redactSafe(t))
})
test('deepRedact: every string value through the same rule', () => {
  expect(none(JSON.stringify(deepRedact({ out: { stdout: SPLIT }, list: [SPLIT] })))).toEqual([])
})

// 8.4.38 (the server side's decision): a plain colour / style code (ESC [ digits ; m) is removed before the redaction reads the text; the tests above use
// other sequences (erase in line, ESC [ .. K) for the control-text rules, which still hold for every sequence that is no colour code
test('a colour code is removed first: a coloured text is readable without it, a secret split by one is found', () => {
  expect(redactSafe('\x1b[32mtests passed\x1b[0m in 3s')).toBe('tests passed in 3s')
  for (const t of ['password\x1b[0m: hunter2secret', '\x1b[1mPassword:\x1b[0m\nhunter2secret', 'AKIAQ7ZK\x1b[31m3M5XW2RT9PLB'])
    expect([JSON.stringify(t), /hunter2secret|3M5XW2RT9PLB/.test(redactSafe(t))]).toEqual([JSON.stringify(t), false])
})
