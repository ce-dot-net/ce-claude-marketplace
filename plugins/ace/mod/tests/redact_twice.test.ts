// Standing property of a second redaction (a stored text is redacted again when the trace is built), over the shared key word cases, the targeted
// cells, every fourth matrix cell and a generated set (fixtures/redact_twice_gen.ts, fixed seed): (i) monotone: the second pass never makes a
// character readable that the first pass hid, and changes a readable character only by hiding it; (ii) exact: twice equals once for every text
// whose first-pass output has no label between a secret key word and a secret-shaped token within the sentence rule's reach (the first pass counts
// on the original, so a label there may bring a token within reach of the second pass: a known limit, it only hides more), apart from three
// pinned causes outside the sentence rule. And the differential against the released redaction (frozen copy redact_8433/ = v8.4.33): no character
// v8.4.33 hides on the first pass is readable, except a plain command-line flag and a token v8.4.33 hid only because a pass-1 label shortened the
// gap; a label typed in the text releases nothing. Values are invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact, redactPass1, sentenceSpans } from '../lib/redact.ts'
import { redact as released, redactPass1 as releasedPass1, sentenceSpans as releasedSentence } from './redact_8433/redact.ts'
import { back, norm } from './redact_8433/redact_words.ts'
import { keyClass } from '../lib/redact_words.ts'
import { ADD_RULES, PROSE_PATH, PROSE_SEGMENT } from '../lib/redact_rules.ts'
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
const all = [...caseTexts, ...targeted, ...generated, ...cellList.map(c => c.input)]
// one and two passes, computed once for all tests of this file
const memo = new Map<string, string>()
const R = (t: string) => { let o = memo.get(t); if (o === undefined) { o = redact(t); memo.set(t, o) } return o }

// the characters of t a redaction output o hides (labels mark their place); null when o cannot be placed in t
function hidden(t: string, o: string): Uint8Array | null {
  const m = new Uint8Array(t.length)
  if (o === t) { for (const x of t.matchAll(LABEL)) m.fill(1, x.index, x.index + x[0].length); return m }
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

test('second pass is monotone: every position hidden after one pass is hidden after two, nothing else changes', () => {
  const bad: string[] = []
  for (const t of all) {
    const a = R(t), b = R(a)
    if (a === b) continue
    const m1 = hidden(t, a), m2 = hidden(t, b)
    if (!m1 || !m2) { bad.push('unplaced ' + JSON.stringify(t).slice(0, 80)); continue }
    for (let i = 0; i < t.length; i++) if (m1[i] && !m2[i]) { bad.push(JSON.stringify(t).slice(0, 100)); break }
  }
  expect(bad).toEqual([])
  expect(all.length).toBeGreaterThan(9000)
})

// Pinned causes of twice != once outside the sentence rule (all three only hide more; each still differs, so a fix shows up in the last test):
// (1) labels only: a hidden line break between two pass-1 labels joins them ('--password=[redacted][redacted:email]'); on the second call pass 1's
//     flag rule reads the joined row as its value and writes one label. No character changes from readable to hidden.
const labelsOnly = (a: string, b: string) => strip(a).replace(/\u0000+/g, '\u0000') === strip(b).replace(/\u0000+/g, '\u0000')
// (2) pass 1's block window (frozen v8.4.8): it counts its 500 characters on the text it is given, so behind a value already shortened to a label it
//     reaches further on the second call (the matrix 'long' cells, 'PASSWORD=<600 characters>\nPORT=3000').
const pass1Window = (a: string, b: string) => redactPass1(a) === b
// (3) an escaped JSON key whose value's opening quote went with the value (the sentence rule hides the whole run '\"hunter2', wrapping included): on
//     the second call the value reads unquoted and pass 2's key rule takes the rest of the line ('\"}').
const ESCAPED_QUOTE = /^json-escaped-raw ‖ db_password_hash ‖ /
// the second pass's sentence rule reaching a token across a label of the first-pass output: every character the second pass newly hides lies in a
// span of the sentence rule on a whose window (its line, at most 104 characters back: the rule's) holds a label
function labelInReach(a: string, b: string): boolean {
  const m = hidden(a, b), own = hidden(a, a)!
  if (!m) return false
  const spans = sentenceSpans(a)
  for (let i = 0; i < a.length; i++) if (m[i] && !own[i]) {
    const s = spans.find(([x, y]) => x <= i && i < y)
    if (!s) return false
    const from = Math.max(a.lastIndexOf('\n', s[0]) + 1, s[0] - 104)
    if (!a.slice(from, s[0]).includes('[redacted')) return false
  }
  return true
}
test('twice equals once unless the first-pass output has a label within the reach (or a pinned cause outside the sentence rule)', () => {
  const ids = new Map(cellList.map(c => [c.input, c.id]))
  const bad: string[] = []
  let reach = 0
  for (const t of all) {
    const a = R(t), b = R(a)
    if (a === b || labelsOnly(a, b) || pass1Window(a, b) || ESCAPED_QUOTE.test(ids.get(t) ?? '')) continue
    if (labelInReach(a, b)) { reach++; continue }
    bad.push(JSON.stringify(t).slice(0, 120))
  }
  expect(bad).toEqual([])
  expect(reach).toBeGreaterThan(0)  // the known limit occurs in the generated set
})

test('twice differs from once in the named limit and the pinned causes, each with its minimal example (a fix shows up here)', () => {
  const r = 'the password Zq9xK7wPzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz and then Ab3dEf7h', ar = redact(r)
  expect([ar, redact(ar), labelInReach(ar, redact(ar))]).toEqual(['the password [redacted] and then Ab3dEf7h', 'the password [redacted] and then [redacted]', true])
  for (const t of ['--password=\ne@p.de', '--token=\na@p.de']) {
    const a = redact(t)
    expect([t, a !== redact(a), labelsOnly(a, redact(a))]).toEqual([t, true, true])
  }
  const w = 'PASSWORD=' + 'x'.repeat(600) + '\nPORT=3000', aw = redact(w)
  expect([aw, redact(aw), pass1Window(aw, redact(aw))]).toEqual(['PASSWORD=[redacted]\nPORT=3000', 'PASSWORD=[redacted]', true])
  const q = '{\\"db_password_hash\\": \\"hunter2 planted\\"}', aq = redact(q)
  expect([aq, redact(aq)]).toEqual(['{\\"db_password_hash\\": [redacted]\\"}', '{\\"db_password_hash\\": [redacted]'])
})

// the two classes released on purpose, judged on the unbroken ASCII run (the sentence rule's token) that holds a released character:
// (1) a plain flag, restated here from lib/redact.ts plainFlag (not imported: the differential fails if the exemption ever accepts more)
// (2) a run the released sentence rule reaches on pass 1's OUTPUT (or its match reading) and not on the original nor its reading: hidden only
//     because a pass-1 label shortened the gap. A label typed in the text is part of the original: it releases nothing.
const FLAG_WORDS = new RegExp((ADD_RULES.find(r => r[0] === 'flag+')![1] as [RegExp, RegExp])[1].source, 'i')
const FLAG_ABBR = new Set(['p', 'pw', 'pwd', 'psw', 'pass', 'passcode', 'pin', 'k', 'key', 'auth', 'tok', 'cred', 'creds',
  'otp', 'totp', 'seed', 'salt', 'code', 'sig', 'hash', 'cert', 'jwt', 'bearer', 'nonce'])
const SHORT_NUM = (v: string) => /^[0-9]+(?:\.[0-9]+)?$/.test(v) && v.replace('.', '').length <= 5
const SHORT_DUR = (v: string) => /^[0-9]{1,5}(?:ms|s|m|h|d|w)$/.test(v)
const DATES = [/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/, /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?(?:\.[0-9]{1,9})?(?:Z|[+-][0-9]{2}:?[0-9]{2})?$/]
const PATH_OK = (v: string) => PROSE_PATH.test(v) && v.replace(/^[A-Za-z]:/, '').split(/[\/\\]/).every(x => (x === '~' || PROSE_SEGMENT.test(x)) && !shape(x))
const shape = (v: string) => v.length >= 8 && v.length <= 256 && /[0-9]/.test(v) && /[A-Za-z]/.test(v) && ((/[a-z]/.test(v) && /[A-Z]/.test(v)) || /[^A-Za-z0-9]/.test(v))
function plainFlagOracle(run: string): boolean {
  const m = /^--?([a-z][a-z0-9-]*)=(.+)$/s.exec(run)
  if (!m) return false
  const name = m[1]!, value = m[2]!, parts = name.split('-')
  if (name.length < 2 || parts.some(x => !x || FLAG_ABBR.has(x) || keyClass(x, 0, x.length) !== null) || FLAG_WORDS.test(name)) return false
  return SHORT_NUM(value) || SHORT_DUR(value) || DATES.some(r => r.test(value)) || /^[a-z]+$/.test(value) || PATH_OK(value)
}
const WRAP = /^["'`*_()[\]{}<>\\.,;:!?]+|["'`*_()[\]{}<>\\.,;:!?]+$/g
// the released sentence rule on s and its match reading
const releasedRule = (s: string): [number, number][] => {
  const out = releasedSentence(s), v = norm(s)
  if (v.n !== s) for (const [a, b] of releasedSentence(v.n)) if (b > a) out.push(back(v, a, b))
  return out
}
// the released rule's spans on pass 1's output o1, carried to t through the literal pieces between labels (null when o1 cannot be placed)
function onOutput(t: string, o1: string): Uint8Array | null {
  const m = new Uint8Array(t.length), map = new Int32Array(o1.length).fill(-1)
  let last = 0, op = 0
  const place = (a: number, b: number) => { if (b <= a) return true; const k = t.indexOf(o1.slice(a, b), op); if (k < 0) return false; for (let i = a; i < b; i++) map[i] = k + i - a; op = k + b - a; return true }
  for (const x of o1.matchAll(LABEL)) { if (!place(last, x.index)) return null; last = x.index + x[0].length }
  if (!place(last, o1.length)) return null
  for (const [a, b] of releasedRule(o1)) for (let i = a; i < b; i++) if (map[i]! >= 0) m[map[i]!] = 1
  return m
}
function releasedOnPurpose(t: string, i: number, out: Uint8Array | null, orig: [number, number][]): 'flag' | 'label' | false {
  if (!/[!-~]/.test(t[i]!)) return false
  let a = i, b = i
  while (a > 0 && /[!-~]/.test(t[a - 1]!)) a--
  while (b < t.length && /[!-~]/.test(t[b]!)) b++
  if (plainFlagOracle(t.slice(a, b).replace(WRAP, ''))) return 'flag'
  if (orig.some(([x, y]) => x < b && a < y)) return false
  return !!out && out[i] === 1 ? 'label' : false
}
test('differential: no character v8.4.33 hides on the first pass is readable, except a plain flag and a token a pass-1 label brought within reach', () => {
  const bad: string[] = []
  const count = { flag: 0, label: 0 }
  for (const t of all) {
    const r = released(t)
    if (r === t) continue
    const n = R(t)
    if (n === r) continue
    const mr = hidden(t, r), mn = hidden(t, n)
    if (!mr) continue
    if (!mn) { bad.push('unplaced ' + JSON.stringify(t).slice(0, 80)); continue }
    const o1 = releasedPass1(t), out = o1 === t ? null : onOutput(t, o1), orig = releasedRule(t)
    for (let i = 0; i < t.length; i++) if (mr[i] && !mn[i]) {
      const why = releasedOnPurpose(t, i, out, orig)
      if (!why) { bad.push(JSON.stringify(t).slice(0, 120)); break }
      count[why]++
    }
  }
  expect(bad).toEqual([])
  expect([count.flag > 0, count.label > 0]).toEqual([true, true])  // both classes occur in the set
})
