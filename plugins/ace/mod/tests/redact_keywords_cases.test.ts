// The shared key word cases (tests-fixtures/redact-keywords/cases_keywords_v3.json, twin fixtures/redact_keywords_cases.ts) and the differential
// against the released redaction (frozen copy redact_8430/ = v8.4.30): no character v8.4.30 hides is readable here.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redactSafe } from '../lib/redact.ts'
import { redactSafe as released } from './redact_8430/redact.ts'
import CASES from './fixtures/redact_keywords_cases.ts'
import { cells } from './fixtures/redact_matrix.ts'
import { TARGETED } from './fixtures/redact_targeted.ts'

type Case = { id: string; group: string; input: string; must_hide: string[]; must_keep: string[]; note?: string }
const cases: Case[] = JSON.parse(CASES)
const jl = (s: string) => JSON.stringify(s).slice(1, -1)
const left = (o: string, s: string) => o.includes(s) || o.includes(jl(s))

test('key word cases: hide, keep and engine-trap cases hold; a readable-by-design case is readable in v8.4.30 too', () => {
  const bad: string[] = []
  for (const c of cases) {
    const o = redactSafe(c.input)
    if (c.must_hide.some(h => left(o, h)) || c.must_keep.some(k => !o.includes(k))) bad.push(c.id)
    if (c.group === 'readable_by_design' && c.must_keep.some(k => !released(c.input).includes(k))) bad.push(c.id + ' (v8.4.30)')
  }
  expect(bad).toEqual([])
  expect(cases.length).toBeGreaterThan(700)
})

// the characters of t a redaction output o hides (labels mark their place; a text that cannot be placed is reported)
const LABEL = /\[redacted(?::[A-Za-z0-9_.:-]*)?\]| \[redacted\] \|/g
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
test('differential: no character v8.4.30 hides is readable (key word cases, the matrix cells, the targeted cells)', () => {
  // each text carries the source that produced it (its class), so the discarded count is pinned per class
  const tagged: [string, string][] = [...cases.map((c): [unknown, string] => [c.input, 'keyword-case']), ...cells().map((c: any): [unknown, string] => [c.input, 'matrix-cell']), ...TARGETED.cells.map((c: any): [unknown, string] => [c.in, 'targeted-cell'])]
    .filter(([t]) => typeof t === 'string' && t) as [string, string][]
  const texts = tagged.map(x => x[0]), tagOf = new Map<string, string>(tagged)
  const bad: string[] = [], T = { same: 0, discarded: 0, compared: 0, by: {} as Record<string, number> }  // discarded: v8.4.30's output the alignment helper cannot place (nothing is compared for it)
  for (const t of texts as string[]) {
    const r = released(t)
    if (r === t) { T.same++; continue }
    const mr = hidden(t, r), mn = hidden(t, redactSafe(t))
    if (!mr) { T.discarded++; const g = tagOf.get(t) ?? 'untagged'; T.by[g] = (T.by[g] ?? 0) + 1; continue }
    T.compared++
    if (!mn) { bad.push('unplaced ' + JSON.stringify(t).slice(0, 60)); continue }
    for (let i = 0; i < t.length; i++) if (mr[i] && !mn[i]) { bad.push(JSON.stringify(t).slice(0, 60)); i = t.length }
  }
  expect(bad).toEqual([])
  // today's numbers (8.4.38: +16 shared cases, all unchanged by v8.4.30), discarded per class: 3 targeted cells are not compared (their output cannot be placed). A text two sources share counts under the later source.
  try { expect([texts.length, T]).toEqual([19528, { same: 1027, discarded: 3, compared: 18498, by: { 'targeted-cell': 3 } }]) } catch (e) { throw new Error(`pinned numbers of fixture 'key word cases + matrix cells + targeted cells' changed: ${(e as Error).message}\nre-pin on a deliberate fixture change`) }
  expect(texts.length).toBeGreaterThan(1000)
})
