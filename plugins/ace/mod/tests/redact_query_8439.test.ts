// 8.4.39: the value after a label in the query of a path WITHOUT a host (no 'scheme://'): '/api/x?key=V' hides V as 'key=V' is hidden
// elsewhere ('?token=V', '?api_key=V' were hidden already). A web address with a host and every query piece without a label stay as before.
// Values are invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact, redactSafe } from '../lib/redact.ts'
import { cleanName, cleanText } from '../lib/clean.ts'

const V = 'Wq2Zm8Xt5Vb1'
const ALL: [string, (s: string) => string][] = [['redact', redact], ['redactSafe', redactSafe], ['cleanText', s => cleanText(s)?.text ?? String(cleanText(s))], ['cleanName', cleanName]]
const out = (f: (s: string) => string, s: string) => { const o = f(s) as any; return typeof o === 'string' ? o : JSON.stringify(o) }

const HIDE: [string, string[]][] = [
  [`curl /api/x?key=${V}`, ['curl /api/x?key=']],
  [`GET /v1/items?key=${V}&page=2`, ['/v1/items?key=', '&page=2']],
  [`./x.html?KEY=${V}`, ['./x.html?KEY=']],
  [`/a?page=2&key=${V}#top`, ['/a?page=2&key=', '#top']],
  [`open "/v1/items?key=${V}" now`, ['/v1/items?key=', '" now']],
  [`src\\a.html?Key=${V}`, ['?Key=']],
  [`GET /v1/items?token=${V}&page=2`, ['/v1/items?token=']],
  [`./x.html?api_key=${V}`, ['./x.html?api_key=']],
  [`/a?password=${V}`, ['/a?password=']],
]
test('a value after a label in a host-less query is hidden (redact, redactSafe, cleanText, cleanName)', () => {
  const bad: string[] = []
  for (const [t, keep] of HIDE) for (const [n, f] of ALL) {
    const o = out(f, t)
    if (o.includes(V) || o.includes(V.slice(0, 5)) || o.includes(V.slice(-5))) bad.push(`${n} shows the value: ${JSON.stringify(t)} => ${JSON.stringify(o)}`)
    if (n !== 'cleanName') for (const k of keep) if (!o.includes(k)) bad.push(`${n} lost ${JSON.stringify(k)}: ${JSON.stringify(t)} => ${JSON.stringify(o)}`)
  }
  expect(bad).toEqual([])
})

const KEEP = ['/a?page=2&limit=50', 'GET /v1/items?page=2&limit=50', 'cat ./x.html?raw', 'src/a.ts#L10-L20', '/s?q=search+words', '/a?key=', '/a?key=&page=2', '/a?keys=a', '/a?monkey=b',
  'https://h.test/v1/items?page=2&limit=50', 'see https://h.test/a/b#L10-L20']
test('query pieces without a label and web addresses with a host stay as they are', () => {
  const bad: string[] = []
  for (const t of KEEP) { const o = redact(t); if (o !== t) bad.push(`${JSON.stringify(t)} => ${JSON.stringify(o)}`) }
  expect(bad).toEqual([])
})
test('a web address with a host keeps its route as before', () => {
  const t = `curl https://h.test/api/x?key=${V}&page=2`
  expect(redact(t)).toContain('https://h.test/api/x?key=')
  expect(redact(t)).toContain('&page=2')
})
test('cleanName: the value stops at a "/" (each part is still cleaned as before) and a home right after it stays masked', () => {
  const Z = 'Kp4Rt7Lm2Nq9'
  const a = cleanName(`x.ts?KEY=${V};file:///tmp/x?page=Wd3&auth=&key_id=${Z};monkey=L10-L20`)
  expect(a).not.toContain(V); expect(a).not.toContain(Z)
  const b = cleanName(`https://h.test/a?p=/Users/vwhg/y=C:\\Users\\jdoe\\a.html?key=${V},dk=/Users/jdoe/x?limit=2`)
  expect(b).not.toContain(V); expect(b).not.toContain('/Users/jdoe')
  expect(redact(`/a?key=${V}/rest&page=2`)).toBe('/a?key=[redacted]/rest&page=2')
})
