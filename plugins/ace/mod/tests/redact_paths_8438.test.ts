// 8.4.38: the five quoted key/ forms and the two named path limits of 8.4.37 (text before '://' in one word, a value after ? # & in a path that
// is no URL), '.sol' on the kept extension list, 'parola' on the shared key word list. Values are invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact, redactSafe } from '../lib/redact.ts'
import { cleanName } from '../lib/clean.ts'

const V = 'Wq2Zm8Xt5Vb1'

test('the five quoted key/ forms: the value goes, the name before it stays', () => {
  for (const [t, keep] of [[`KEY_DIR="keys/${V}"`, 'KEY_DIR="keys/'], [`--dir="keys/${V}"`, '--dir="keys/'], [`x='key/${V}'`, "x='key/"],
    [`f:"key/${V}"`, 'f:"key/'], [`a,key/${V}`, 'a,key/'], [`cp KEY_DIR="keys/${V}" /tmp`, 'cp KEY_DIR="keys/']] as const) {
    const o = redactSafe(t)
    expect([t, o.includes(V), o.includes(keep)]).toEqual([t, false, true])
    expect([t, cleanName(t).includes(V)]).toEqual([t, false])
  }
})

test('named limits closed: text before "://" in one word, a value after ? # & in a path that is no URL', () => {
  for (const t of [`run token/${V}://host/x`, `cat token/a?${V}`, `cat keys/x&${V}`, `cat secrets/x#${V}.txt`])
    expect([t, redactSafe(t).includes(V)]).toEqual([t, false])
  for (const t of ['open https://example.com/a?b=1&c=2#top', 'git clone git://example.com/repo.git', 'see docs/a?b.md and src/x#y.ts'])
    expect(redactSafe(t)).toBe(t)
})

test('.sol is a kept extension: a line suffix after it stays', () => {
  expect(cleanName('token/ERC20.sol:42:')).toBe('token/[redacted].sol:42:')
  expect(redactSafe('src/token/ERC20.sol:42: error')).toBe('src/token/[redacted].sol:42: error')
})

test('parola (Italian for password) opens a value; "parola chiave" (keyword) stays readable', () => {
  for (const t of [`parola: ${V}`, `parola=${V}`, `{"parola": "${V}"}`]) expect([t, redact(t).includes(V)]).toEqual([t, false])
  expect(redact('Parola chiave: redazione')).toBe('Parola chiave: redazione')
})

test('the closing quote after a masked value stays: the mask covers the value only', () => {
  for (const [t, want] of [[`KEY_DIR="keys/${V}"`, 'KEY_DIR="keys/[redacted]"'], [`x='key/${V}'`, "x='key/[redacted]'"], [`f:"key/${V}"`, 'f:"key/[redacted]"'],
    [`cp KEY_DIR="keys/${V}" /tmp`, 'cp KEY_DIR="keys/[redacted]" /tmp']] as const) {
    expect([t, redactSafe(t)]).toEqual([t, want])
    expect([t, cleanName(t)]).toEqual([t, want])
  }
})

test('a comma key/ value spares no run that a secret label before it in the same name hides (review of a336c3cf)', () => {
  for (const [t, v] of [['password_Hunter2xyz,key/abc', 'Hunter2xyz'], ['db_password-Hunter2xyz,keys/abc.json', 'Hunter2xyz'], ['tokenWq2Zm8Xt5,key/Zz9Yy8Xx7', 'Wq2Zm8Xt5']] as const)
    for (const o of [redactSafe(t), redactSafe(`see ${t} now`), cleanName(t)]) expect([t, o.includes(v), o.includes('Zz9Yy8Xx7')]).toEqual([t, false, false])
})

test('reading a: a labelled value before the comma goes (a1), ordinary file links and query numbers stay (a8)', () => {
  const V = 'Wq2Zm8Xt5Vb1'
  for (const t of [`cat ./token-${V},keys/abc`, `tmp/${V}.token,key/abc`, `./api_key_${V},key/x`, `${V},key/token`, `${V}="key/token"`])
    for (const o of [redactSafe(t), cleanName(t)]) expect([t, o.includes(V)]).toEqual([t, false])
  for (const t of ['./token/index.ts?raw', 'src/auth/token.ts#L10-L20', 'GET /api/tokens?page=2&limit=50']) expect(redactSafe(t)).toBe(t)
})

// reading c (last round, simpler rules): the name before a separator is judged as in 8.4.37; after ? # & only a closed list stays
test('reading c 2/4: no exception for the name before a separator: what 8.4.37 hides stays hidden, what it keeps stays', () => {
  for (const [t, want] of [['QzXwVbNmKjHg,key/token', '[redacted]/token'], ['correcthorse="key/password"', '[redacted]/password"'], ['i18n="keys/common.json"', 'i18n="keys/common.json"']] as const)
    expect([t, redactSafe(t)]).toEqual([t, want])
})
test('reading c 3: after ? # & only line anchors, ?raw, short numbers, word=number and plain lower-case anchors stay; file name and extension as in 8.4.37', () => {
  for (const [t, want] of [['src/token/util.ts#L10C5-L20C9', 'src/token/util.ts#L10C5-L20C9'], ['docs/tokens/guide.md#section-3', 'docs/tokens/[redacted].md#section-3'],
    ['./token/index.ts?raw', './token/index.ts?raw'], ['src/auth/token.ts#L10-L20', 'src/auth/token.ts#L10-L20'], ['GET /api/tokens?page=2&limit=50', 'GET /api/tokens?page=2&limit=50'],
    ['cat token/index.ts?v=abcdefghij', 'cat token/index.ts?[redacted]']] as const)
    expect([t, redactSafe(t)]).toEqual([t, want])
})
