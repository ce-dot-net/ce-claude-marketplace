// ACE mod suite: the server's own search duration (server_ms) and the reduced-answer flag (degraded) of a search answer, from server 5.15.230.
// They go on the local log row of the search only (never into what the model gets or the cache); an odd value leaves the field out, never breaks the search.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import S100 from './fixtures/search_100.ts'
import { CWD, HUMAN, PRJ, PROOT, ROOT, done, host, spawn, submit } from './helpers.ts'
import { switchFileFor } from '../lib/cohort.ts'
import { serverTiming } from '../io/log.ts'
import { PyFloat } from '../lib/pyjson.ts'

const T0S = 1_800_000_000
const ACT = { [`${ROOT}/${switchFileFor('action-trigger-async.json', 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: T0S, org: 'org_t', project: PRJ }), [`${PROOT}/engine/search.js`]: '' }
const rowsOf = (h: any, ev: string) => h.rows().filter((r: any) => r.event === ev)
const withT = (extra: any, base = S8) => JSON.stringify({ ...JSON.parse(base), ...extra })
const TIMED = { server_ms: 123.6, degraded: true }

const TABLE: Array<[string, any, any]> = [
  ['integer', { server_ms: 40 }, { server_ms: 40 }],
  ['float is rounded', { server_ms: 40.6 }, { server_ms: 41 }],
  ['boxed float (as parsed)', { server_ms: new PyFloat(40.4) }, { server_ms: 40 }],
  ['boxed NaN', { server_ms: new PyFloat(NaN) }, {}],
  ['zero', { server_ms: 0 }, { server_ms: 0 }],
  ['upper bound 600000', { server_ms: 600000 }, { server_ms: 600000 }],
  ['above the bound', { server_ms: 600001 }, {}],
  ['negative', { server_ms: -1 }, {}],
  ['string', { server_ms: '40' }, {}],
  ['NaN', { server_ms: NaN }, {}],
  ['Infinity', { server_ms: Infinity }, {}],
  ['null', { server_ms: null }, {}],
  ['object', { server_ms: { a: 1 } }, {}],
  ['array', { server_ms: [40] }, {}],
  ['boolean as number', { server_ms: true }, {}],
  ['degraded true', { degraded: true }, { degraded: true }],
  ['degraded false', { degraded: false }, { degraded: false }],
  ['degraded string', { degraded: 'true' }, {}],
  ['degraded 1', { degraded: 1 }, {}],
  ['degraded null', { degraded: null }, {}],
  ['both', { server_ms: 5, degraded: false }, { server_ms: 5, degraded: false }],
  ['neither', {}, {}],
]
for (const [name, resp, want] of TABLE) test(`serverTiming: ${name}`, () => { expect(serverTiming(resp)).toEqual(want) })
test('serverTiming: no answer at all', () => { expect([serverTiming(undefined), serverTiming(null), serverTiming('x')]).toEqual([{}, {}, {}]) })

// one host per test: each writer is run twice, with an answer that carries the fields and with an old server's answer that carries neither
const CASES: Array<[string, string, [number, boolean] | null]> = [['with the fields', withT(TIMED), [124, true]], ['old server: neither', S8, null]]
const check = (r: any, want: [number, boolean] | null) => expect(want ? [r.server_ms, r.degraded] : ['server_ms' in r, 'degraded' in r]).toEqual(want ?? [false, false])
for (const [name, ans, want] of CASES) {
  test(`prompt search row, ${name}`, async ($, on) => {
    const h = host(on, { search: () => ({ stdout: ans }) })
    await submit($)
    check(rowsOf(h, 'search')[0], want)
  })
  test(`sub-agent start search row, ${name}`, async ($, on) => {
    const h = host(on, { search: () => ({ stdout: ans }) })
    await spawn($, 'review the domain shift python port for parity bugs')
    check(rowsOf(h, 'search').find((x: any) => x.hook === 'SubagentStart'), want)
  })
  test(`late search row, ${name}`, async ($, on) => {
    const h = host(on, { search: () => ({ stdout: ans }) })
    await spawn($, 'review the domain shift python port for parity bugs')
    await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
    await done($, 'first', 'agent-1')
    await spawn($, 'continue with the second half of the parity review please', { resume: { agentId: 'agent-1' } })
    await $.tool.call({ tool: 'Read', file_path: '/proj/z.py', agentId: 'agent-1' } as any)
    check(rowsOf(h, 'search').find((r: any) => r.late === true), want)
  })
  test(`action search row, ${name}`, async ($, on) => {
    const h = host(on, { engine: (stdin?: string) => { const b = JSON.parse(stdin ?? '{}'); return { stdout: JSON.stringify({ ...JSON.parse(b.origin === 'action' ? ans : S100), supports: ['action_trigger_async'] }) } }, files: ACT })
    await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
    await submit($, HUMAN)
    await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
    await $.tool.call({ tool: 'Read', file_path: `${CWD}/src/deep/foo.py` } as any)
    check(rowsOf(h, 'action_trigger')[0], want)
  })
}
test('an odd server_ms leaves the field out and the search still injects', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: withT({ server_ms: 'fast', degraded: 'yes' }) }) })
  await submit($)
  const r = rowsOf(h, 'search')[0]
  expect([r.patterns_injected > 0, 'server_ms' in r, 'degraded' in r]).toEqual([true, false, false])
})
test('the fields are not in what the model gets, nor in the stored search cache', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: withT(TIMED) }) })
  const res: any = await submit($)
  const sub: any = await spawn($, 'review the domain shift python port for parity bugs')
  expect(JSON.stringify(res).includes('ace-patterns')).toBe(true)  // an injected context text exists, so the check below looks at something
  expect(JSON.stringify([res, sub])).not.toMatch(/server_ms|degraded/)
  const cached = [...h.files.entries()].filter(([k]) => k.includes('/cache/search/'))
  expect(cached.length).toBeGreaterThan(0)
  for (const [, text] of cached) expect(String(text)).not.toMatch(/server_ms|degraded/)
})
test('serverTiming: a getter that throws gives {} and never breaks', () => {
  const bad = { get server_ms(): number { throw new Error('x') }, degraded: true }
  expect(serverTiming(bad)).toEqual({})
})
