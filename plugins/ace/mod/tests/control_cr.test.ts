// A carriage return (alone or in CRLF) is a line break for the control check: text with only carriage returns is redacted by the normal rules
// (what follows a CR starts a line), never blocked whole. Any other control character or escape sequence still takes the four readings.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { CONTROL_MARK, redact, redactSafe } from '../lib/redact.ts'

test('a lone CR and an e-mail address: normal redaction, no marker, the address redacted', () => {
  const out = redactSafe('progress 40%\rprogress 100%\rmail max.mustermann@firma-intern.de when done')
  expect([out === CONTROL_MARK, out.includes('max.mustermann@firma-intern.de'), out.includes('[redacted:email]'), out.includes('progress 100%')]).toEqual([false, false, true, true])
})
test('done<CR><token-shaped secret>: the secret starts a line and the normal rules redact it', () => {
  const tok = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'
  const out = redactSafe('done\r' + tok)
  expect([out === CONTROL_MARK, out.includes(tok), out]).toEqual([false, false, redact('done\n' + tok)])
})
test('a NUL or an SGR inside a key still gives the marker', () => {
  expect(redactSafe('the key is Zq9xT4mW8pL2vK7n\x00R3sB6yH1cF5jD0gA thanks')).toBe(CONTROL_MARK)
  expect(redactSafe('AKIAQ7ZK\x1b[31m3M5XW2RT9PLB')).toBe(CONTROL_MARK)
})
const TOK = 'ghp_' + 'Zq9xT4mW8pL2vK7nR3sB6yH1cF5jD0gA1234'
test('a token-shaped secret directly BEFORE a lone CR is redacted', () => {
  const out = redactSafe('token ' + TOK + '\rnext line')
  expect([out === CONTROL_MARK, out.includes(TOK), out.includes('next line')]).toEqual([false, false, true])
})
test('a token-shaped secret directly AFTER a lone CR is redacted', () => {
  const out = redactSafe('progress\r' + TOK + ' end')
  expect([out === CONTROL_MARK, out.includes(TOK)]).toEqual([false, false])
})
test('a secret split IN THE MIDDLE by a lone CR leaves exactly what the same split by a newline leaves', () => {
  const a = TOK.slice(0, 20), b = TOK.slice(20)
  const cr = redactSafe('token ' + a + '\r' + b + ' end'), nl = redactSafe('token ' + a + '\n' + b + ' end')
  expect(cr).toBe(nl)  // the CR case is no worse than the newline case: the same output
  // what leaves, recorded: the first half by the token rule (ghp_ prefix), the 20-character tail on its own line by the entropy rule: nothing of the secret
  expect(cr).toBe('token [redacted]\n[redacted:entropy] end')
})
