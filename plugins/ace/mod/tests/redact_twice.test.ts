// Standing property: redacting twice equals redacting once (a stored text is redacted again when the trace is built), over the shared key word
// cases, the matrix and targeted cells and a generated set (fixtures/redact_twice_gen.ts, fixed seed). And the differential against the released
// redaction (frozen copy redact_8433/ = v8.4.33): no character v8.4.33 hides is readable, except the two classes the sentence rule now releases on
// purpose: a token hidden only because a label before it shortened the gap, and a plain command-line flag. Values are invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact, redactPass1 } from '../lib/redact.ts'
import { redact as released, redactPass1 as releasedPass1 } from './redact_8433/redact.ts'
import CASES from './fixtures/redact_keywords_cases.ts'
import { cells } from './fixtures/redact_matrix.ts'
import { TARGETED } from './fixtures/redact_targeted.ts'
import { genTexts } from './fixtures/redact_twice_gen.ts'

const LABEL = /\[redacted(?::[A-Za-z0-9_.:-]*)?\]| \[redacted\] \|/g
const strip = (s: string) => s.replace(LABEL, '\u0000')
const caseTexts = (JSON.parse(CASES) as { input: string }[]).map(c => c.input)
// every fourth matrix cell (the whole matrix is checked against v8.4.30 in redact_keywords_cases.test.ts; here the time stays a few seconds)
const cellList = (cells().filter((c: any) => typeof c.input === 'string' && c.input) as { id: string, input: string }[]).filter((_, i) => i % 4 === 0)
const targeted = (TARGETED.cells as any[]).filter(c => c.idem !== false && typeof c.in === 'string' && c.in).map(c => c.in as string)
const generated = genTexts(4000)

// Known causes of twice != once that are not the sentence rule's counting (each still differs, so a fix shows up here and moves the case):
// (1) labels only: a hidden line break between two pass-1 labels joins them ('--password=[redacted][redacted:email]'); on the second call pass 1's
//     flag rule reads the joined row as its value and writes one label. No character changes from readable to hidden.
const labelsOnly = (a: string, b: string) => strip(a).replace(/\u0000+/g, '\u0000') === strip(b).replace(/\u0000+/g, '\u0000')
// (2) pass 1's block window (frozen v8.4.8): it counts its 500 characters on the text it is given, so behind a value already shortened to a label it
//     reaches further on the second call (the matrix 'long' cells, 'PASSWORD=<600 characters>\nPORT=3000').
const pass1Window = (a: string, b: string) => redactPass1(a) === b
// (3) an escaped JSON key whose value's opening quote went with the value (the sentence rule hides the whole run '\"hunter2', wrapping included): on
//     the second call the value reads unquoted and pass 2's key rule takes the rest of the line ('\"}').
const ESCAPED_QUOTE = /^json-escaped-raw ‖ db_password_hash ‖ /

test('twice equals once: the shared key word cases, the targeted cells and the generated set', () => {
  const bad: string[] = [], known: string[] = []
  for (const t of [...caseTexts, ...targeted, ...generated]) {
    const a = redact(t), b = redact(a)
    if (a === b) continue
    if (labelsOnly(a, b)) { known.push(t); continue }
    bad.push(JSON.stringify(t).slice(0, 120))
  }
  expect(bad).toEqual([])
  expect(caseTexts.length + targeted.length + generated.length).toBeGreaterThan(5000)
  expect(known.length).toBeLessThan(50)
})

test('twice equals once: the matrix cells, except the known causes outside the sentence rule', () => {
  const bad: string[] = []
  for (const c of cellList) {
    const a = redact(c.input), b = redact(a)
    if (a === b || labelsOnly(a, b) || pass1Window(a, b) || ESCAPED_QUOTE.test(c.id)) continue
    bad.push(c.id)
  }
  expect(bad).toEqual([])
  expect(cellList.length).toBeGreaterThan(4000)
})

test('twice differs from once in the known causes, each with its minimal example (a fix shows up here)', () => {
  for (const t of ['--password=\ne@p.de', '--token=\na@p.de']) {
    const a = redact(t)
    expect([t, a !== redact(a), labelsOnly(a, redact(a))]).toEqual([t, true, true])
  }
  const w = 'PASSWORD=' + 'x'.repeat(600) + '\nPORT=3000', aw = redact(w)
  expect([aw, redact(aw), pass1Window(aw, redact(aw))]).toEqual(['PASSWORD=[redacted]\nPORT=3000', 'PASSWORD=[redacted]', true])
  const q = '{\\"db_password_hash\\": \\"hunter2 planted\\"}', aq = redact(q)
  expect([aq, redact(aq)]).toEqual(['{\\"db_password_hash\\": [redacted]\\"}', '{\\"db_password_hash\\": [redacted]'])
})

// the characters of t a redaction output o hides (labels mark their place); null when o cannot be placed in t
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
// the two classes released on purpose, judged on the unbroken ASCII run (the sentence rule's token) that holds a released character: a plain flag
// ('--name=value', '-n=value'), or a run with a label before it on its line (in the text itself, or written by v8.4.33's pass 1)
const FLAG = /^--?[A-Za-z][A-Za-z0-9_üÜ-]*=/
const WRAP = /^["'`*_()[\]{}<>\\.,;:!?]+|["'`*_()[\]{}<>\\.,;:!?]+$/g
function releasedOnPurpose(t: string, i: number, p1: Uint8Array | null): boolean {
  if (!/[!-~]/.test(t[i]!)) return false
  let a = i, b = i
  while (a > 0 && /[!-~]/.test(t[a - 1]!)) a--
  while (b < t.length && /[!-~]/.test(t[b]!)) b++
  if (FLAG.test(t.slice(a, b).replace(WRAP, ''))) return true
  const line = t.lastIndexOf('\n', a) + 1  // the label stands on the run's line, before it
  if (t.slice(line, a).includes('[redacted')) return true
  return !!p1 && p1.subarray(line, a).includes(1)
}
test('differential: no character v8.4.33 hides is readable, except a token released by the label repair and a plain flag', () => {
  const bad: string[] = []
  let released1 = 0
  for (const t of [...caseTexts, ...targeted, ...generated, ...cellList.map(c => c.input)]) {
    const r = released(t)
    if (r === t) continue
    const n = redact(t)
    if (n === r) continue
    const mr = hidden(t, r), mn = hidden(t, n)
    if (!mr) continue
    if (!mn) { bad.push('unplaced ' + JSON.stringify(t).slice(0, 80)); continue }
    const p1 = hidden(t, releasedPass1(t)), own = new Uint8Array(t.length)  // a label written in t itself is a label in both outputs
    for (const x of t.matchAll(LABEL)) own.fill(1, x.index, x.index + x[0].length)
    for (let i = 0; i < t.length; i++) if (mr[i] && !mn[i] && !own[i]) {
      if (!releasedOnPurpose(t, i, p1)) { bad.push(JSON.stringify(t).slice(0, 120)); break }
      released1++
    }
  }
  expect(bad).toEqual([])
  expect(released1).toBeGreaterThan(0)
})
