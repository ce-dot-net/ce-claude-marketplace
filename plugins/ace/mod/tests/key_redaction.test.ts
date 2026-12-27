// Object KEYS are redacted like string values (an e-mail address or a token as a key); distinct keys stay distinct. Synthetic values only.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { deepRedact } from '../lib/redact.ts'

test('an e-mail address as a key is redacted', () => {
  // (a key that redacts as `key=x` already drops its value: a secret-shaped key name; the key itself now goes too)
  const out = JSON.stringify(deepRedact({ 'max.mustermann@firma-intern.de': { status: 'sent' } }))
  expect(out.includes('max.mustermann')).toBe(false)
})
test('a token-shaped key is redacted', () => {
  const tok = 'ghp_' + 'Zq9xT4mW8pL2vK7nR3sB6yH1cF5jD0gA1234'
  expect(JSON.stringify(deepRedact({ [tok]: 1 })).includes(tok)).toBe(false)
})
test('two keys that redact to the same text stay two entries', () => {
  const out = deepRedact({ 'a.person@firma-intern.de': 1, 'b.person@firma-intern.de': 2 })
  expect([Object.keys(out).length, JSON.stringify(out).includes('person@')]).toEqual([2, false])
})
test('ordinary keys are unchanged', () => {
  expect(deepRedact({ file_path: '/p/a.py', content: 'x' })).toEqual({ file_path: '/p/a.py', content: 'x' })
})
