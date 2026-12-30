// Fired counters per hook and background job (io/parts.ts): counts in per-load memory, the registered set known without firing,
// the doctor line, the mod_parts row at session end, the heartbeat file and the no_end row of a session that never ended. Counts and names only.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { CWD, MIN, PDIR, PROOT, SDIR, SID, host } from './helpers.ts'
import { enterPart, newParts, partsLine, partsRow, seed, track, JOBS, PARTS_FILE } from '../io/parts.ts'
import { caught } from '../io/health.ts'
import { newLoad } from '../io/state.ts'

const MANIFEST = `${PROOT}/.claude-plugin/plugin.json`
const NAME = /^[a-zA-Z.*_]{3,40}$/
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
const end = ($: any) => $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)
const next = (event?: string) => Object.assign(async (e: any) => e, { event })
const fake$ = () => { const out: any[] = []; return { out, $: { clock: { now: async () => 1_800_000_000_000 }, process: { run: async (_a: string[], i: any) => { out.push(JSON.parse(i.stdin)); return { exitCode: 0, stdout: '', stderr: '' } } } } as any } }
const ROW_KEYS = new Set(['timestamp', 'event', 'parts', 'never', 'registered', 'seen', 'failed', 'ended', 'session_id', 'source', 'plugin_version'])
const textFree = (r: any) => {
  for (const k of Object.keys(r)) expect(ROW_KEYS.has(k)).toBe(true)
  for (const [k, v] of Object.entries(r.parts)) { expect(NAME.test(k)).toBe(true); expect(Object.keys(v as any).sort()).toEqual(['n', 'slow_ms']) }
  for (const n of r.never) expect(NAME.test(n)).toBe(true)
  expect(JSON.stringify(r)).not.toContain(CWD)
}

// a hook as register.ts writes it: track(enterPart(P, name[, next.event]), handler(...))
const hook = (P: any, name: string, fn: (...a: any[]) => any) => ($: any, e: any, n: any) => track(enterPart(P, name, name.includes('*') ? n?.event : undefined), fn($, e, n))

test('(P1-red) a hook registered and never fired is named under "never seen" in the doctor line and in the row', async () => {
  const L = newLoad(), P = L.health.parts
  seed(P, ['session.start', 'session.compact'])
  expect(await hook(P, 'session.start', async (_$, e, n) => n(e))({}, { a: 1 }, next())).toEqual({ a: 1 })
  const line = partsLine(P, L.health.failed)
  expect(line.startsWith('parts    ✓')).toBe(true)
  expect(/never seen: [^(]*session\.compact/.test(line)).toBe(true)
  expect(/never seen: [^(]*session\.start/.test(line)).toBe(false)
  expect(line).toContain('(a call another plugin answers first never reaches ACE and is not counted)')
  const row = partsRow(P, L.health.failed)
  expect(row.never).toContain('session.compact'); expect(row.never).not.toContain('session.start')
  expect(row.parts['session.start'].n).toBe(1)
  expect(row.registered).toBe(2 + JOBS.length); expect(row.seen).toBe(1); expect(row.failed).toBe(0)
})

test('(P1) the registered set is known without firing: the seeded hooks and the four background jobs', async () => {
  const L = newLoad()
  seed(L.health.parts, ['turn.start'])
  expect([...L.health.parts.reg].sort()).toEqual(['job.heartbeat', 'job.learn_dispatch', 'job.receipt_drain', 'job.vote_send', 'turn.start'])
  expect(partsRow(L.health.parts, L.health.failed).never).toEqual(['job.heartbeat', 'job.learn_dispatch', 'job.receipt_drain', 'job.vote_send', 'turn.start'])
})

test('(P1) a glob counts the concrete event and the glob; a name that is not a plain event name is never a key', async () => {
  const L = newLoad(), P = L.health.parts
  seed(P, ['tool.*'])
  const h = hook(P, 'tool.*', async (_$, e, n) => n(e))
  await h({}, {}, next('tool.check')); await h({}, {}, next('tool.check')); await h({}, {}, next('tool.judge'))
  const row = partsRow(P, L.health.failed)
  expect([row.parts['tool.*'].n, row.parts['tool.check'].n, row.parts['tool.judge'].n]).toEqual([3, 2, 1])
  expect(P.reg.has('tool.*')).toBe(true); expect(P.reg.has('tool.check')).toBe(false)
  expect(row.never).not.toContain('tool.*')
  await h({}, {}, next('x; rm -rf /'))
  expect(Object.keys(partsRow(P, L.health.failed).parts).every(k => NAME.test(k))).toBe(true)
})

test('(P1) a counter that throws changes nothing: the same promise, the same value, a sync throw and a rejection stay as they were', async () => {
  const P: any = newParts()
  P.reg = { add() { throw new Error('reg') } }
  P.seen = { get() { throw new Error('get') }, set() { throw new Error('set') }, has() { throw new Error('has') }, get size() { throw new Error('size') } }
  expect(() => seed(P, ['a.b'])).not.toThrow()
  const pr = Promise.resolve('result')
  expect(track(enterPart(P, 'tool.call'), pr)).toBe(pr)
  expect(await hook(P, 'tool.call', async () => 'result')({}, {}, next())).toBe('result')
  expect(hook(P, 'ui.render', () => 'sync')({}, {}, next())).toBe('sync')
  let sync = ''; try { hook(P, 'turn.start', () => { throw new Error('boom') })({}, {}, next()) } catch (e) { sync = String(e) }
  expect(sync).toContain('boom')
  expect(await hook(P, 'turn.complete', async () => { throw new Error('later') })({}, {}, next()).then(() => 'resolved', (e: any) => String(e))).toContain('later')
  const bad: any = { then() { throw new Error('then') } }  // a thenable whose then throws: handed back as it is
  expect(track(enterPart(P, 'x.y'), bad)).toBe(bad)
  expect(() => enterPart(P, 'job.heartbeat')()).not.toThrow()
})

test('(P1) a hook that throws is counted as entered and the existing failure count still rises through its .catch handler', async () => {
  const { $ } = fake$()
  const L = newLoad(); L.sess = { sessionId: SID, logs: `${CWD}/.claude/data/logs`, logRoot: CWD, sdir: SDIR } as any
  const h = hook(L.health.parts, 'tool.call', async () => { throw new Error('boom') })
  const run = async () => h($, {}, next()).catch(() => caught($, L, 'tool.call', {}, Object.assign(async () => 'x', { called: false, error: { kind: 'throw' } })))
  expect(await run()).toBeUndefined()
  expect(L.health.parts.seen.get('tool.call')!.n).toBe(1)
  expect(L.health.failed.get('tool.call:throw')).toBe(1)
  const line = partsLine(L.health.parts, L.health.failed)
  expect(line.startsWith('parts    ✗')).toBe(true); expect(line).toContain('failed: tool.call')
})

test('(P1) the slowest call is kept in milliseconds, the count saturates, the never list is bounded at 12 names', async () => {
  const P = newParts()
  const d = enterPart(P, 'job.heartbeat'); const t = Date.now(); while (Date.now() - t < 15) { /* spin */ } d()
  expect(P.seen.get('job.heartbeat')!.slow >= 10).toBe(true)
  enterPart(P, 'job.heartbeat')()
  expect(P.seen.get('job.heartbeat')!.n).toBe(2)
  expect(P.seen.get('job.heartbeat')!.slow >= 10).toBe(true)
  for (let i = 0; i < 20; i++) P.reg.add(`hook.n${String.fromCharCode(97 + i)}`)
  const line = partsLine(P, new Map())
  const listed = /never seen: (.*?) \(/.exec(line)![1]!
  expect(listed.split(', ').filter(x => !x.startsWith('+')).length).toBe(12)
  expect(listed).toContain(`+${P.reg.size - 1 - 12} more`)
})

