// Lost-event fixes (B report): hold release on a token-file change, error-row fields of a search timeout, one retry on 502/503/504, dead-letter counts in doctor. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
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

test('(3) timeout: the mod.search error row carries budget_ms and size_class (no retry, no late search)', async ($, on) => {
  let n = 0
  const h = host(on, { files: ENGINE, engine: () => (n++, { killed: true }) })
  await submit($)
  const err = h.rows().find((r: any) => r.event === 'error' && r.location === 'mod.search')
  expect([typeof err.budget_ms, err.size_class]).toEqual(['number', 'unknown'])
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  expect(n).toBe(1)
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

const mkDead = (n: number, ran: any[] = []): any => {
  const names = Array.from({ length: n }, (_, i) => `${String(i).padStart(32, '0')}.json`)
  return { fs: { list: async () => names.map((name, i) => ({ name, kind: 'file', isLink: false, mtimeMs: i })) },
    process: { run: async (argv: string[], init: any) => { ran.push({ argv, init }); return { exitCode: 0, stdout: argv.slice(4).map((_, i) => i % 3 === 0 ? '"last_error": "auth"' : '').join('\n') + '\n', stderr: '' } } } }
}
test('(5) doctor: dead-letter counts by last_error in ONE bounded call, counts only; none is 0', async () => {
  const ran: any[] = []
  const l = await deadLines(mkDead(4, ran), ROOT)
  expect(l).toBe('dead     4 (auth 2, unknown 2)')
  expect(ran.length).toBe(1)
  expect(await deadLines(mkDead(0), ROOT)).toBe('dead     0')
})
test('(5b) doctor: a big dead/ is sampled (<= 50 files, one call, <= 5 s) and the line says so; a failed call says "causes unavailable"', async () => {
  const ran: any[] = []
  const l = await deadLines(mkDead(120, ran), ROOT)
  expect(ran.length).toBe(1)
  expect(ran[0].argv.length - 4).toBeLessThanOrEqual(50)
  expect(ran[0].init.timeoutMs).toBeLessThanOrEqual(5000)
  expect(l).toMatch(/^dead     120 \(newest 50 sampled: /)
  const bad: any = mkDead(7); bad.process.run = async () => { throw new Error('timeout') }
  expect(await deadLines(bad, ROOT)).toBe('dead     7 (causes unavailable)')
})
