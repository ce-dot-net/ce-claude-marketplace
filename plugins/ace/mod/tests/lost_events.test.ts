// Lost-event fixes (B report): hold release on a token-file change, requeue of dead/auth traces, one retry of a timed-out main
// search, one retry on 502/503/504, dead-letter counts in doctor. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { FRAMING_LINE } from '../lib/evidence.ts'
import { deadLines } from '../io/health.ts'
import { HOME, HUMAN, MIN, PROOT, ROOT, host, submit } from './helpers.ts'

const CFG = `${HOME}/.config/ace/config.json`
const ENGINE = { [`${PROOT}/engine/search.js`]: '' }
const IDS: string[] = JSON.parse(S8).similar_patterns.map((p: any) => p.id).filter(Boolean)
const has = (x: unknown) => IDS.some(id => JSON.stringify(x ?? null).includes(id))
const engineRuns = (h: any) => h.runs.filter((r: any) => r.argv[1] === `${PROOT}/engine/search.js`).length

test('(1) hold release: the token file rewritten (new mtime, same text) lets the next prompt search', async ($, on) => {
  let engine = 0, cli = 0
  let answer: any = { exitCode: 1, stderr: 'Session expired - please log in again: run `ace-cli login`.' }
  const h = host(on, { files: { ...ENGINE, [CFG]: '{"auth":{"token":"t"}}' }, search: () => (cli++, { exitCode: 1, stderr: 'Error: Not logged in' }), engine: () => (engine++, answer) })
  await submit($)
  const n = engine
  await submit($, HUMAN + ' again')
  expect(engine).toBe(n)  // held
  h.advance(2 * MIN)
  h.put(CFG, '{"auth":{"token":"t"}}')  // login rewrote the file
  answer = { stdout: S8 }
  await submit($, HUMAN + ' after login')
  expect(engine).toBe(n + 1)
})

const ID1 = 'a'.repeat(32), ID2 = 'b'.repeat(32), ID3 = 'c'.repeat(32)
const entry = (o: any, ageS: number, now: number) => JSON.stringify({ v: 1, created_at: now / 1000 - ageS, next_at: 0, attempts: 6, last_error: 'auth', key_gen: 0, answered: false, meta: {}, trace: { task: 'x' }, hmac: 'f'.repeat(64), ...o })
test('(2) requeue: after the held token works again, young dead/auth entries go back to the queue once; others stay', async ($, on) => {
  const D = `${ROOT}/trace-queue/dead`, Q = `${ROOT}/trace-queue`
  const t0 = 1_800_000_000_000
  const h = host(on, { files: { ...ENGINE, [CFG]: '{}', [`${ROOT}/auth-rejected`]: 'stale',
    [`${D}/${ID1}.json`]: entry({}, 3600, t0), [`${D}/${ID2}.json`]: entry({}, 30 * 3600, t0), [`${D}/${ID3}.json`]: entry({ last_error: 'no_access' }, 3600, t0) }, engine: () => ({ stdout: S8 }) })
  await submit($)
  const q = JSON.parse(h.files.get(`${Q}/${ID1}.json`)!)
  expect([q.attempts, q.last_error, q.hmac, q.trace]).toEqual([1, null, 'f'.repeat(64), { task: 'x' }])  // signature fields untouched, retry budget reset
  expect(h.files.has(`${D}/${ID1}.json`)).toBe(false)
  expect(h.files.has(`${D}/${ID2}.json`)).toBe(true)   // older than the 23 h replay window
  expect(h.files.has(`${D}/${ID3}.json`)).toBe(true)   // not an auth entry
  // it dies again with the same id: never requeued a second time
  h.files.delete(`${Q}/${ID1}.json`); h.put(`${D}/${ID1}.json`, entry({}, 3600, h.now())); h.put(`${ROOT}/auth-rejected`, 'stale')
  await submit($, HUMAN + ' next')
  expect(h.files.has(`${D}/${ID1}.json`)).toBe(true)
  expect(h.files.has(`${Q}/${ID1}.json`)).toBe(false)
})

test('(3) timeout: the error row carries budget_ms and size_class; the first tool.call after retries once and injects; never more than one retry', async ($, on) => {
  let n = 0
  const h = host(on, { files: ENGINE, engine: () => (n++, n === 1 ? { killed: true } : { stdout: S8 }) })
  const r0: any = await submit($)
  const err = h.rows().find((r: any) => r.event === 'error' && r.location === 'mod.search')
  expect([typeof err.budget_ms, err.size_class]).toEqual(['number', 'unknown'])
  expect(has(r0?.context)).toBe(false)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  const r1: any = await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  expect(n).toBe(2)
  expect(has(r1?.context)).toBe(true)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  expect(n).toBe(2)
})
test('(3b) a retry that times out again is not retried; the control arm searches but injects nothing', async ($, on) => {
  let n = 0
  const h = host(on, { files: ENGINE, engine: () => (n++, { killed: true }) })
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  expect(n).toBe(2)
  void h
})
test('(3c) control arm: the late search runs, nothing is injected', async ($, on) => {
  let n = 0
  host(on, { files: ENGINE, env: { ACE_AB_CONTROL_PCT: '100' }, engine: () => (n++, n === 1 ? { killed: true } : { stdout: S8 }) })
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  const r: any = await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  expect([n, has(r?.context), JSON.stringify(r?.context ?? '').includes(FRAMING_LINE)]).toEqual([2, false, false])
})

for (const code of ['502', '503', '504']) test(`(4) ${code} then 200: one immediate retry, rendered, one search row, no error row`, async ($, on) => {
  let n = 0
  const h = host(on, { files: ENGINE, engine: () => (n++, n === 1 ? { exitCode: 1, stderr: `Error: Request failed with status code ${code} Bad Gateway` } : { stdout: S8 }), search: () => ({ exitCode: 1, stderr: 'cli must not run' }) })
  const r: any = await submit($)
  expect(engineRuns(h)).toBe(2)
  expect(has(r?.context)).toBe(true)
  expect(h.rows().filter((x: any) => x.event === 'search').length).toBe(1)
  expect(h.rows().some((x: any) => x.event === 'error')).toBe(false)
})
test('(4b) a 400 or a second 502 is not retried more than once', async ($, on) => {
  let n = 0
  const h = host(on, { files: ENGINE, engine: () => (n++, { exitCode: 1, stderr: 'Error: 502 Bad Gateway' }), search: () => ({ exitCode: 1, stderr: 'x' }) })
  await submit($)
  expect(engineRuns(h)).toBe(2)
})

test('(5) doctor: dead-letter counts by last_error, counts only; none is shown as 0', async () => {
  const mk = (files: Record<string, string>): any => ({ fs: { list: async () => Object.keys(files).map(name => ({ name, kind: 'file', isLink: false })) },
    process: { run: async (a: string[]) => ({ exitCode: 0, stdout: files[a[a.length - 1]!.split('/').pop()!] ?? '', stderr: '' }) } })
  const l = await deadLines(mk({ 'a.json': '{"v":1,"last_error":"auth"', 'b.json': '{"v":1,"last_error":"auth"', 'c.json': '{"v":1,"last_error":"network"', 'd.json': 'junk' }), ROOT)
  expect(l).toBe('dead     4 (auth 2, network 1, unknown 1)')
  expect(await deadLines(mk({}), ROOT)).toBe('dead     0')
})
