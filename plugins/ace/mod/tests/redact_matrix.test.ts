// Redaction matrix (backslash inside quotes and more): key variants x characters inside the value x quoting
// forms (fixtures/redact_matrix.ts). No part of the invented secret may remain, outside the documented RESIDUAL cells; ordinary
// prose stays byte-identical. Twin: tests/test_redact_matrix.py (same cells, plus the TS<->Python parity of every cell).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { deepRedact, redact } from '../lib/redact.ts'
import { cells, FORMS, KEYLESS, PROSE, RESIDUAL, residual, type Cell } from './fixtures/redact_matrix.ts'

const out = (c: Cell) => typeof c.input === 'string' ? redact(c.input) : JSON.stringify(deepRedact(c.input))
const leaks = (c: Cell) => c.parts.some(p => out(c).includes(p))
const ALL = cells()

test('matrix size: every key x value x form cell is generated', () => {
  expect(ALL.length).toBeGreaterThan(20_000)
  expect(new Set(ALL.map(c => c.id)).size).toBe(ALL.length)
})
for (const [form] of [...FORMS, ...KEYLESS])
  test(`matrix [${form}]: no part of the secret remains (outside RESIDUAL)`, () => {
    expect(ALL.filter(c => c.id.startsWith(form + ' ‖') && !residual(c.id) && leaks(c)).map(c => c.id)).toEqual([])
  })
test('server cases: {\\"password\\": \\"…\\"} inside a JSON string and {"password": "a\\b"} lose the whole secret', () => {
  for (const k of ['password', 'api_key', 'token', 'PASSWORD', 'clientSecret']) {
    for (const t of [`{\\"${k}\\": \\"hunter2planted\\"}`, `{"${k}": "hunter2\\planted"}`, `MY_SERVICE_PASSWORD="hunter2\\planted"`]) {
      const r = redact(t)
      expect([t, r.includes('hunter2') || r.includes('planted')]).toEqual([t, false])
    }
  }
})
test('every RESIDUAL entry names real cells (no stale entry)', () => {
  for (const [rx] of RESIDUAL) expect([String(rx), ALL.some(c => rx.test(c.id))]).toEqual([String(rx), true])
})
test('ordinary prose with password / token / secret / auth and short ids stays unchanged', () => {
  expect(PROSE.filter(p => redact(p) !== p)).toEqual([])
})

// ---- targeted cells (fixtures/redact_targeted.ts = tests-fixtures/redact-matrix/targeted.json): flag --*-pass / --authorization,
// code after a bare auth / .key key, requested negatives, an external synthetic list. A cell fails when a 'redact' cell keeps its
// secret or loses a 'stays' part, or a 'keep' cell changes. Every failing cell must be a documented gap, and every gap must still fail.
import { TARGETED } from './fixtures/redact_targeted.ts'
const tFails = (c: any) => {
  const o = redact(c.in)
  return c.expect === 'keep' ? o !== c.in : o.includes(c.secret) || c.stays.some((s: string) => !o.includes(s))
}
const gap = (id: string) => TARGETED.gaps.some((g: any) => new RegExp(g.match).test(id))
test('targeted: every failing cell is a documented gap', () => {
  expect(TARGETED.cells.filter((c: any) => tFails(c) && !gap(c.id)).map((c: any) => c.id)).toEqual([])
})
test('targeted: every gap still names a failing cell (a fixed gap is removed)', () => {
  expect(TARGETED.gaps.filter((g: any) => !TARGETED.cells.some((c: any) => tFails(c) && new RegExp(g.match).test(c.id))).map((g: any) => g.match)).toEqual([])
})
test('targeted: a second redact pass changes nothing (idempotent)', () => {
  expect(TARGETED.cells.filter((c: any) => c.idem !== false && redact(redact(c.in)) !== redact(c.in)).map((c: any) => c.id)).toEqual([])
})
// ---- private-use chars, swallowed spans (no protect step exists; the behaviour must hold) ----
test('placeholder char in the input: nothing is protected, the 8.4.8 behaviour runs (no forged placeholder carries or swaps text)', () => {
  for (const t of ['--tokens 12 \ue100 --password Zq9Xk7WpQ', 'mycli --password \ue000\nmycli --tokens 5', '\ue000 cli --token-file ./pw.txt']) {
    const o = redact(t)
    expect([t, o.includes('Zq9Xk7WpQ') || o.includes('--tokens 5') || o.includes('./pw.txt')]).toEqual([t, false])
  }
  expect(redact('\ue000 cli --tokens 5')).toBe('\ue000 cli --tokens [redacted]')
})
test('a protected span swallowed by a rule stays blacked out (restore only an unchanged placeholder)', () => {
  for (const [t, gone] of [['mycli --password x --tokens 5', 'tokens 5'], ['API_KEY=abc --token-file ./pw.txt', './pw.txt'],
    ['password: hunter2Zq9 --tokens 5', 'tokens 5'], ['auth_token: x\n--token-file ./pw.txt', './pw.txt']] as const)
    expect([t, redact(t).includes(gone)]).toEqual([t, false])
})
test('former positive-list spans are redacted as in 8.4.8 (no positive list)', () => {
  for (const [t, v] of [['cli --tokens 1234567', '1234567'], ['cli --max-tokens 4096 --verbose', '4096'], ['cli --token-limit=25', '25'],
    ['cli --token-file ./pw.txt', './pw.txt'], ['cli --password-file /run/secrets/db', '/run/secrets/db']] as const)
    expect([t, redact(t).includes(v)]).toEqual([t, false])
})
test('addition span bound: at 20,000 or more spans in one text the remainder is hidden (fail closed), as one run', () => {
  expect(redact('auth: a\n'.repeat(20_000) + 'plain words after the bound\n').includes('plain words after')).toBe(false)
  expect(redact('auth: a\n'.repeat(19_999) + 'plain words after the bound\n').includes('plain words after')).toBe(true)
})
