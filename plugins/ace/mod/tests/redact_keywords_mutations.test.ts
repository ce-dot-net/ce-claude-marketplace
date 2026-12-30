// Mutation differential against the released redaction (frozen copy redact_8430/ = v8.4.30): a combining mark, an invisible character, a full-width
// character or an escape before, inside or after an English / German key word or a secret name segment (START_SEGS / ENV_SEGS), in same-line and
// later-line forms, and the same insertions into the shared case and fixture inputs: nothing v8.4.30 hides becomes readable. Values are invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redactSafe } from '../lib/redact.ts'
import { redactSafe as released } from './redact_8430/redact.ts'
import { ENV_SEGS, START_SEGS } from '../lib/redact_rules.ts'
import CASES from './fixtures/redact_keywords_cases.ts'
import { cells } from './fixtures/redact_matrix.ts'
import { TARGETED } from './fixtures/redact_targeted.ts'

const V = 'Zq9xK7wP'
const LABEL = /\[redacted(?::[A-Za-z0-9_.:-]*)?\]| \[redacted\] \|/g
// the characters of t an output o hides; null when o cannot be placed on t
function hidden(t: string, o: string): Uint8Array | null {
  const m = new Uint8Array(t.length)
  if (o === t) return m
  if (o === '[redacted:control-text]') return m.fill(1)
  m.fill(1)
  let last = 0, op = 0
  const pieces: string[] = []
  LABEL.lastIndex = 0
  for (let x; (x = LABEL.exec(o)); ) { pieces.push(o.slice(last, x.index)); last = x.index + x[0].length }
  pieces.push(o.slice(last))
  for (const p of pieces) { if (!p) continue; const k = t.indexOf(p, op); if (k < 0) return null; m.fill(0, k, k + p.length); op = k + p.length }
  return m
}
// the inputs on which a character v8.4.30 hides is readable here (or the output cannot be placed)
// T counts what happened to every text: same (v8.4.30 left it alone), discarded (the alignment helper cannot place v8.4.30's output: nothing is compared), compared.
// Every test pins its tally, so the comparable subset cannot shrink to nothing while the test stays green.
type Tally = { same: number; discarded: number; compared: number }
const newTally = (): Tally => ({ same: 0, discarded: 0, compared: 0 })
function readableAgain(texts: string[], T: Tally = newTally()): string[] {
  const bad: string[] = []
  for (const t of texts) {
    const r = released(t)
    if (r === t) { T.same++; continue }
    const mr = hidden(t, r), mn = hidden(t, redactSafe(t))
    if (!mr) { T.discarded++; continue }
    T.compared++
    if (!mn || mr.some((x, i) => x === 1 && mn[i] === 0)) bad.push(JSON.stringify(t).slice(0, 80))
  }
  return bad
}
const INSERTS = ['́', '̈', '​', '﻿', 'Ａ', '\\u00e9']
// a word with each insert before it, after its first character, in its middle and after it
const mutate = (w: string) => INSERTS.flatMap(x => [x + w, w.slice(0, 1) + x + w.slice(1), w.slice(0, w.length >> 1) + x + w.slice(w.length >> 1), w + x])
const EN = ['password', 'passwd', 'passphrase', 'pwd', 'secret', 'token', 'credential', 'authorization', 'cookie', 'api_key', 'apikey', 'pass', 'auth', 'pin',
  'pincode', 'passwort', 'kennwort', 'zugangsdaten', 'schlüssel', 'schluessel', 'geheimnis', 'db_key', 'x.key', 'sort-key']
const SEGS = [...new Set([...START_SEGS, ...ENV_SEGS])]
const FORMS: ((w: string) => string)[] = [
  w => `${w}: ${V}`, w => `${w}=${V}`, w => `{"${w}": "${V}", "port": 1}`, w => `./run --${w} ${V}`, w => `x ${w} lautet: ${V}`,
  w => `${w}:\n\n${V}\n\nTAIL`, w => `x ${w} lautet:\n\n${V}`, w => `${w} =\n\n${V}`, w => `"${w}":\n\n"${V}"`,
]
const SEG_FORMS: ((w: string) => string)[] = [
  w => `DATABASE_${w}=${V}`, w => `export APP_${w}="${V}"`, w => `DATABASE_${w}: ${V}`, w => `DATABASE_${w}: \n>-\n  ${V}`, w => `DATABASE_${w}:\r\n  ${V}`,
  w => `- name: APP_${w}\n  value: ${V}`, w => `${w.toLowerCase()}:\n\n${V}\n\nTAIL`, w => `x ${w.toLowerCase()} lautet:\n\n${V}`,
]

test('the reported inputs: a combining mark glued to a secret name, value on a later line', () => {
  const T = newTally()
  expect(readableAgain(['́salt:\n\nZq9xK7wP\n\nTAIL', 'x ́salt lautet:\n\nZq9xK7wP', 'DATABASE_́DSN: \n>-\n  Zq9xK7wP', 'DATABASE_̈DSN:\r\n  Zq9xK7wP'], T)).toEqual([])
  expect(T).toEqual({ same: 0, discarded: 1, compared: 3 })  // one of the four reported inputs is not compared today (its output cannot be placed): that stays one
})

test('mutated English / German key words and secret name segments, same-line and later-line forms', () => {
  const texts: string[] = []
  for (const w of EN) for (const m of mutate(w)) for (const f of FORMS) texts.push(f(m))
  for (const s of SEGS) for (const w of [s, s.toLowerCase()]) for (const m of mutate(w)) for (const f of [...SEG_FORMS, ...FORMS]) texts.push(f(m))
  const T = newTally()
  expect(readableAgain(texts, T)).toEqual([])
  expect([texts.length, T]).toEqual([23136, { same: 19206, discarded: 1032, compared: 2898 }])  // today's numbers: a growing discarded share or a shrinking compared set is red
  expect(texts.length).toBeGreaterThan(20_000)
})

// the first key word or secret segment of an input, with each insert before, inside and after it
const WORD = new RegExp(`(?:${[...EN, ...SEGS].map(w => w.replace(/[.\-]/g, '\\$&')).join('|')})`, 'i')
// one test was too big for the kit's per-test limit on a loaded machine (one call over > 10,000 texts): the SAME texts and the SAME assertion,
// in PARTS tests by a stable index range of the base inputs; a last test proves the parts together are exactly the texts of the whole
const sharedBase = () => [...JSON.parse(CASES).map((c: any) => c.input), ...cells().map((c: any) => c.input), ...TARGETED.cells.map((c: any) => c.in)].filter((t: unknown) => typeof t === 'string') as string[]
const mutatedTexts = (base: string[]) => {
  const texts: string[] = []
  for (const t of base) {
    const m = WORD.exec(t)
    if (!m) continue
    const a = m.index, b = a + m[0].length, mid = a + (m[0].length >> 1)
    for (const x of INSERTS) for (const p of [a, a + 1, mid, b]) texts.push(t.slice(0, p) + x + t.slice(p))
  }
  return texts
}
const PARTS = 8
const PART_TALLY: Tally[] = [
  { same: 24178, discarded: 0, compared: 12470 }, { same: 34932, discarded: 0, compared: 19980 }, { same: 34996, discarded: 0, compared: 19940 }, { same: 34942, discarded: 0, compared: 19970 },
  { same: 34942, discarded: 0, compared: 19970 }, { same: 34933, discarded: 0, compared: 19979 }, { same: 34994, discarded: 0, compared: 19918 }, { same: 35902, discarded: 216, compared: 18074 },
]
const partRange = (n: number, i: number) => [Math.floor(n * i / PARTS), Math.floor(n * (i + 1) / PARTS)] as const
for (let i = 0; i < PARTS; i++) test(`mutated shared case and fixture inputs, part ${i + 1} of ${PARTS}`, () => {
  const base = sharedBase(), [from, to] = partRange(base.length, i)
  const T = newTally()
  expect(readableAgain(mutatedTexts(base.slice(from, to)), T)).toEqual([])
  expect(T).toEqual(PART_TALLY[i]!)  // today's numbers per part
})
test('mutated shared case and fixture inputs: the parts together are exactly the texts of the whole', () => {
  const base = sharedBase(), whole = mutatedTexts(base), parts: string[] = []
  for (let i = 0; i < PARTS; i++) { const [from, to] = partRange(base.length, i); parts.push(...mutatedTexts(base.slice(from, to))) }
  expect(partRange(base.length, 0)[0]).toBe(0); expect(partRange(base.length, PARTS - 1)[1]).toBe(base.length)
  expect(parts).toEqual(whole)
  expect(parts.length).toBeGreaterThan(10_000)
})
