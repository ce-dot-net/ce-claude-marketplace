// 8.4.22: a secret key word with its value on a following line ('Passwort lautet:\n\nX', 'password:\n\nX', single \n too) hides the first non-empty line
// after it, in every text redact covers; the paragraph after that line stays. Side by side against the frozen 4116044e copy (tests/redact_4116/,
// = git show 4116044e): over generated texts and structured inputs plus the existing corpora, 0 hidden less.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { deepRedact, redact } from '../lib/redact.ts'
import { deepRedact as oldDeep, redact as oldRedact } from './redact_4116/redact.ts'
import { cells } from './fixtures/redact_matrix.ts'
import { TARGETED } from './fixtures/redact_targeted.ts'
import { lastParagraphs } from '../io/usermsg.ts'
import { cps } from '../lib/text.ts'

const V = 'Hund7Katze'
for (const t of [`Passwort lautet:\n\n${V}`, `password:\n\n${V}`, `password:\n${V}`, `Kennwort lautet:\n${V}`, `Das Passwort ist:\n\n\n  ${V}`, `token:\n\n${V}`,
  `PIN:\n\n${V}`, `api_key =\n\n${V}`, `"password":\n\n"${V}"`, `Zugangsdaten:\r\n\r\n${V}`, `Schlüssel lautet:\n\n${V}`, `**Passwort:**\n\n${V}`, `Passwörter:\n\n${V}`])
  test(`linebreak: ${JSON.stringify(t)} hides the value`, () => { expect(redact(t).includes(V)).toBe(false) })
test('linebreak: only the first non-empty line goes; the following paragraph stays', () => {
  const o = redact(`Kennwort lautet:\n\n${V}\n\nDanach kommt der Deploy-Schritt.`)
  expect([o.includes(V), o.includes('Danach kommt der Deploy-Schritt.')]).toEqual([false, true])
})
// review of d43bc3d3 (B2): a filler without ':' / '=' is prose: hard-wrapped lines stay as in 4116044e
for (const [t, next] of [['The tokens are\nrotated every day.', 'rotated every day.'], ['The secret was\nleaked in a log', 'leaked in a log'],
  ['auth is\nhandled by the gateway', 'handled by the gateway'], ['Your PIN is\nnot stored anywhere.', 'not stored anywhere.'], ['Das Passwort ist\nnicht gespeichert.', 'nicht gespeichert.']] as [string, string][])
  test(`linebreak: prose ${JSON.stringify(t)} keeps its next line (as 4116044e)`, () => {
    expect([redact(t).includes(next), redact(t)]).toEqual([true, oldRedact(t)])
  })
test('linebreak: an unrelated label is not a key word', () => {
  expect(redact('Key:\n\nThe main point stays.')).toBe('Key:\n\nThe main point stays.')
})
test('linebreak: structured data (deepRedact) and the answer paragraph', () => {
  expect(JSON.stringify(deepRedact({ note: `Passwort lautet:\n\n${V}`, list: [`password:\n\n${V}`] })).includes(V)).toBe(false)
  expect((lastParagraphs(`Hier:\n\nPasswort lautet:\n\n${V}`) ?? '').includes(V)).toBe(false)
})

// ---- side by side against 4116044e ----
const ALNUM = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'.split('')
const rng = (seed: number) => {
  let s = seed
  const pick = <T>(xs: T[]): T => { s = s * 48271 % 2147483647; return xs[s % xs.length]! }
  const secret = () => { let x = 'Zq'; for (let k = 0; k < 8; k++) x += pick(ALNUM); return x + 'Vk' }
  return { pick, secret }
}
const WORDS = ['password', 'Passwort', 'passwort', 'Kennwort', 'PIN', 'pin', 'Zugangsdaten', 'Schlüssel', 'Geheimnis', 'token', 'secret', 'api_key', 'API_KEY', 'apikey',
  'credentials', 'auth', 'pwd', 'passwd', 'Passwörter', 'PINs', 'db_password', 'access-token', 'Key', 'note', 'Ergebnis']
const LEAD = ['', 'Das ', 'Here is the ', '- ', '**', '"', '# ', 'Neues ']
const FILL = ['', ' lautet', ' ist', ' is', '**', '"']
const SEP = [':', ' :', '=', ' = ', ': ', '', ':**']
const BREAK = ['\n', '\n\n', '\r\n\r\n', '\n\n\n', '\n  \n', '\n\t']
const VAL = ['S', '"S"', '  S', 'S and more words', '`S`', '**S**']
const AFTER = ['', '\n', '\n\nNext paragraph stays here.', '\nsecond line', '\n\n```\ncode\n```', '\n\n', '\n  \n', '\r\n\r\n', '   ', '\r\n \r\n', '\n\n\t']
function gen(seed = 8422, n = 3000): string[] {
  const r = rng(seed), out: string[] = []
  for (let i = 0; i < n; i++) {
    const s = r.secret()
    out.push((r.pick(LEAD) + r.pick(WORDS) + r.pick(FILL) + r.pick(SEP) + r.pick(BREAK) + r.pick(VAL) + r.pick(AFTER)).split('S').join(s))
  }
  return out
}
const tokens = (s: string) => new Set(s.replace(/\[redacted(?::[^\]\s]*)?\]/g, ' ').split(/[^\p{L}\p{N}]+/u).filter(Boolean))
// hidden less = a word of the input that the new output shows and 4116044e's does not
const less = (inp: string, o: string, n: string) => { const ot = tokens(o); return [...tokens(n)].filter(w => !ot.has(w) && tokens(inp).has(w)) }
function compare(inputs: unknown[]) {
  let hiddenLess = 0, hiddenMore = 0, same = 0
  const bad: string[] = []
  for (const inp of inputs) {
    const [o, n] = typeof inp === 'string' ? [oldRedact(inp), redact(inp)] : [JSON.stringify(oldDeep(inp)), JSON.stringify(deepRedact(inp))]
    const raw = typeof inp === 'string' ? inp : JSON.stringify(inp)
    const l = less(raw, o, n)
    if (l.length) { hiddenLess++; if (bad.length < 5) bad.push(raw.slice(0, 120)) }
    else if (o !== n) hiddenMore++
    else same++
  }
  return { inputs: inputs.length, same, hiddenMore, hiddenLess, bad }
}
test('linebreak: side by side against 4116044e: 0 hidden less (generated texts, structured, existing corpora)', { timeoutMs: 600_000 }, () => {
  const texts = gen()
  const structured = texts.slice(0, 1000).map((t, i) => i % 2 ? { msg: t, nested: [{ text: t }] } : { [t.split(/[\s:=]/)[0] || 'k']: t })
  const corp: unknown[] = [...cells().map(c => c.input), ...TARGETED.cells.map(c => c.in)]
  const r = { generated: compare(texts), structured: compare(structured), corpora: compare(corp) }
  console.log('linebreak-vs-4116044e', JSON.stringify(r))
  expect([r.generated.hiddenLess, r.structured.hiddenLess, r.corpora.hiddenLess, r.generated.bad, r.structured.bad, r.corpora.bad]).toEqual([0, 0, 0, [], [], []])
  expect(r.generated.hiddenMore > 100).toBe(true)
})

// lastParagraphs against 44a85e60 (its redact = 4116044e's; the whole answer redacted, then its last paragraph): generated answers, short and over 8,000 characters,
// ending in blank lines / whitespace / CRLF. 0 hidden less.
const oldLast = (text: string) => { const para = oldRedact(text).split(/\n\s*\n/).map(x => x.trim()).filter(Boolean).pop() ?? ''; return cps(para).slice(-1000).join('') }
const LONG = ['', 'filler line with plain words\n'.repeat(320), 'Short paragraph.\n\n'.repeat(600), 'p\n\n'.repeat(10) + 'x'.repeat(9000) + '\n']
const ENDS = ['', '\n', '\n\n', '\n  \n', '\r\n\r\n', '\n\n\n  ', '\r\n \r\n', '  ']
test('linebreak: lastParagraphs against 44a85e60: 0 hidden less (short and long answers, trailing blank lines / whitespace / CRLF)', { timeoutMs: 600_000 }, () => {
  const r = rng(4485), texts: string[] = []
  for (let i = 0; i < 1500; i++) {
    const body = (r.pick(LEAD) + r.pick(WORDS) + r.pick(FILL) + r.pick(SEP) + r.pick(BREAK) + r.pick(VAL)).split('S').join(r.secret())
    texts.push('intro\n\n' + r.pick(LONG) + body + r.pick(ENDS))
  }
  let hiddenLess = 0, same = 0, differ = 0
  const bad: string[] = []
  for (const t of texts) {
    const o = oldRedact(t), n = lastParagraphs(t) ?? ''  // the picked paragraphs against 44a85e60's whole-text redaction
    const l = less(t, o, n)
    if (l.length) { hiddenLess++; if (bad.length < 5) bad.push(JSON.stringify(t.slice(-120))) } else if (oldLast(t) === n) same++; else differ++
  }
  console.log('lastParagraphs-vs-44a85e60', JSON.stringify({ inputs: texts.length, same, differ, hiddenLess }))
  expect([hiddenLess, bad]).toEqual([0, []])
})
