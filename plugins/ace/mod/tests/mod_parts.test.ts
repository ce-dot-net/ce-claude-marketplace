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
  expect(/ · longest call, the chain below included: job\.heartbeat \d+ ms/.test(line)).toBe(true)
  const listed = /never seen: (.*?) \(/.exec(line)![1]!
  expect(listed.split(', ').filter(x => !x.startsWith('+')).length).toBe(12)
  expect(listed).toContain(`+${P.reg.size - 1 - 12} more`)
})

test('(P3) /ace-doctor prints the parts line of the current load: session.start seen, session.compact never seen', async ($, on) => {
  host(on)
  await start($)
  const t = (await $.command.run({ command: 'ace-doctor', args: '', origin: { kind: 'composer' } } as any)).text as string
  const line = t.split('\n').find(l => l.startsWith('parts    '))!
  expect(line).toBeDefined()
  expect(/✓ \d+ of \d+ seen in this session/.test(line)).toBe(true)
  expect(/never seen: [^(]*session\.compact/.test(line)).toBe(true)
  expect(/never seen: [^(]*session\.start\b/.test(line)).toBe(false)
  expect(/never seen: [^(]*command\.run/.test(line)).toBe(false)
  expect(line).toContain('(a call another plugin answers first never reaches ACE and is not counted)')
  expect(/ of 22 seen/.test(line)).toBe(true)  // 18 registrations of register.ts + 4 background jobs
})

test('(P2) session.end writes ONE mod_parts row: counts and names only, plugin_version, ended session_end', async ($, on) => {
  const h = host(on, { files: { [MANIFEST]: '{"name":"ace","version":"9.8.7"}' } })
  await start($)
  await end($)
  const r = h.rows().filter((x: any) => x.event === 'mod_parts')
  expect(r.length).toBe(1)
  expect(r[0].ended).toBe('session_end'); expect(r[0].plugin_version).toBe('9.8.7'); expect(r[0].session_id).toBe(SID)
  expect(r[0].parts['session.start'].n).toBe(1); expect(r[0].parts['session.end'].n).toBe(1)
  expect(r[0].never).toContain('session.compact')
  expect(r[0].registered).toBe(r[0].seen + r[0].never.length)
  expect(r[0].failed).toBe(0)
  expect(r[0].registered).toBe(22)
  expect([...r[0].never, ...Object.keys(r[0].parts)].filter(n => !n.startsWith('job.')).length >= 18).toBe(true)
  textFree(r[0])
})

test('(P2) the heartbeat writes the counts to a small file in the session folder; the start alone does not', async ($, on) => {
  const h = host(on, { mockClock: true })
  await start($)
  expect(h.files.has(`${SDIR}/${PARTS_FILE}`)).toBe(false)
  await h.clock.advance(3 * MIN)
  const txt = h.files.get(`${SDIR}/${PARTS_FILE}`)!
  expect(typeof txt).toBe('string'); expect(txt.length < 8192).toBe(true)
  const j = JSON.parse(txt)
  expect(j.parts['session.start'].n).toBe(1); expect(j.parts['job.heartbeat'].n >= 2).toBe(true)
  expect(txt).not.toContain(CWD); expect(txt).not.toContain(SID)
})

const OLD = `${PDIR}/sessions/old-sess`
const FILE = JSON.stringify({ v: 1, parts: { 'session.start': { n: 1, slow_ms: 40 }, 'turn.start': { n: 3, slow_ms: 9 } }, never: ['session.compact'], registered: 3, seen: 2, failed: 1 })
test('(P2) a session without its end: the stale scan writes its mod_parts row from the heartbeat file, ended no_end, exactly once', async ($, on) => {
  const h = host(on, { files: { [`${OLD}/mod-registered`]: '{"plugin_version":"8.4.5","started":1}', [`${OLD}/${PARTS_FILE}`]: FILE } })
  h.advance(30 * MIN)
  await start($)
  const r = h.rows().filter((x: any) => x.event === 'mod_parts')
  expect(r.length).toBe(1)
  expect(r[0].ended).toBe('no_end'); expect(r[0].session_id).toBe('old-sess')
  expect(r[0].parts).toEqual({ 'session.start': { n: 1, slow_ms: 40 }, 'turn.start': { n: 3, slow_ms: 9 } })
  expect([r[0].never, r[0].registered, r[0].seen, r[0].failed]).toEqual([['session.compact'], 3, 2, 1])
  textFree(r[0])
  await start($)
  expect(h.rows().filter((x: any) => x.event === 'mod_parts').length).toBe(1)
})

test('(P2) a session shorter than one heartbeat without its end: stale noted, no mod_parts row (nothing is known); a hostile file is not copied', async ($, on) => {
  const B = `${PDIR}/sessions/bad-sess`
  const h = host(on, { files: { [`${OLD}/mod-registered`]: '{}', [`${B}/mod-registered`]: '{}',
    [`${B}/${PARTS_FILE}`]: JSON.stringify({ v: 1, parts: { '/home/u/secret': { n: 1, slow_ms: 1 } }, never: ['x'.repeat(500)], registered: 1, seen: 1, failed: 0 }) } })
  h.advance(30 * MIN)
  await start($)
  expect(h.rows().filter((x: any) => x.event === 'mod_stale_suspected').length).toBe(2)
  const r = h.rows().filter((x: any) => x.event === 'mod_parts')
  expect(r.length <= 1).toBe(true)
  for (const x of r) { textFree(x); expect(JSON.stringify(x)).not.toContain('secret') }
})

test('(P2) the same session started again after a gap without its end (a crash unload, then a reload): its own file becomes its no_end row, once', async ($, on) => {
  const h = host(on, { files: { [`${SDIR}/mod-registered`]: '{"plugin_version":"8.4.5","started":1}', [`${SDIR}/${PARTS_FILE}`]: FILE } })
  h.advance(30 * MIN)
  await start($)
  const r = h.rows().filter((x: any) => x.event === 'mod_parts')
  expect(r.length).toBe(1)
  expect([r[0].ended, r[0].session_id, r[0].parts['turn.start'].n]).toEqual(['no_end', SID, 3])
  expect(h.files.has(`${SDIR}/${PARTS_FILE}`)).toBe(false)
  await start($)
  expect(h.rows().filter((x: any) => x.event === 'mod_parts').length).toBe(1)
})

test('(P2) a no_end row carries the DEAD session version from its heartbeat file, never the scanning session version', async ($, on) => {
  const A = `${PDIR}/sessions/dead-v`, B = `${PDIR}/sessions/dead-nov`
  const withV = JSON.stringify({ ...JSON.parse(FILE), plugin_version: '8.4.30' })
  const h = host(on, { files: { [MANIFEST]: '{"name":"ace","version":"9.8.7"}', [`${A}/mod-registered`]: '{}', [`${A}/${PARTS_FILE}`]: withV, [`${B}/mod-registered`]: '{}', [`${B}/${PARTS_FILE}`]: FILE } })
  h.advance(30 * MIN)
  await start($)
  const r = h.rows().filter((x: any) => x.event === 'mod_parts')
  expect(r.length).toBe(2)
  expect(r.find((x: any) => x.session_id === 'dead-v').plugin_version).toBe('8.4.30')
  expect('plugin_version' in r.find((x: any) => x.session_id === 'dead-nov')).toBe(false)
  expect(h.rows().find((x: any) => x.event === 'mod_stale_suspected').plugin_version).toBe('9.8.7')  // the scanner's own rows keep its version
})

test('(P2) the heartbeat file carries the session plugin version with the counts', async ($, on) => {
  const h = host(on, { mockClock: true, files: { [MANIFEST]: '{"name":"ace","version":"9.8.7"}' } })
  await start($)
  await h.clock.advance(3 * MIN)
  expect(JSON.parse(h.files.get(`${SDIR}/${PARTS_FILE}`)!).plugin_version).toBe('9.8.7')
})
