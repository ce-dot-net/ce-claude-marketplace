// ACE mod suite, 8.1.4: client_policy (dormant until the server sends it) and the /ace-doctor delivery line.
// Cases: ../../tests-fixtures/client-policy/cases.json via ./fixtures/client_policy_cases.ts (shared with
// tests/test_client_policy.py). Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { CASES } from './fixtures/client_policy_cases.ts'
import S8 from './fixtures/search_8.ts'
import { CLIENT_POLICY_FILE, clientPolicyBand, clientPolicyState, validClientPolicy } from '../lib/cohort.ts'
import { CWD, PROOT, REL, ROOT, SW, bound, host, submit } from './helpers.ts'

const DAY = 86_400_000
const MANIFEST = { [`${PROOT}/.claude-plugin/plugin.json`]: '{"name": "ace", "version": "8.1.4"}' }
const BAND = { plugin: 'ace', component: 'AbovePrompt', surface: 'terminal', props: { hasSurvey: false, isWorking: false, bodyRows: 10, bodyColumns: 120 } } as any
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
const tick = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 2)) }
const run = async ($: any, name: string) => (await $.command.run({ command: `ace-${name}`, args: '', origin: { kind: "composer" } } as any)).text as string
const withPolicy = (policy: any) => JSON.stringify({ ...JSON.parse(S8), client_policy: policy })

for (const c of CASES) {
  test(`client_policy: ${c.name}`, async () => {
    const now = 1_800_000_000_000
    let text: string | undefined
    if ('policy' in c) {
      const v = validClientPolicy(c.policy)
      expect('policy' in v).toBe(c.expect_valid === true)
      if ('policy' in v) text = JSON.stringify({ policy: v.policy, at: (now - c.age_days * DAY) / 1000 })
    }
    expect(clientPolicyState(text, c.version, now) ?? null).toBe(c.expect_state)
  })
}

test('a search response stores a valid client_policy privately (known keys only)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: withPolicy({ min_plugin_version: '9.0.0', future: 1 }) }) })
  await submit($)
  expect(JSON.parse(h.files.get(SW(CLIENT_POLICY_FILE))!).policy).toEqual({ min_plugin_version: '9.0.0' })
})

test('an invalid client_policy is dropped and logged (reason only)', async ($, on) => {
  const h2 = host(on, { search: () => ({ stdout: withPolicy({ url: 'javascript:alert(1)' }) }) })
  await submit($)
  expect(h2.files.has(SW(CLIENT_POLICY_FILE))).toBe(false)
  const bad = h2.rows().filter((r: any) => r.event === 'client_policy_invalid')
  expect(bad.length).toBe(1)
  expect(bad[0].reason).toBe('bad_url')
  expect(JSON.stringify(bad[0]).includes('javascript')).toBe(false)
})

test('below min with ACE_AUTO_UPDATE=0: the 8.1.4 band line with one action (dismiss); ACE keeps searching and learning', async ($, on) => {
  const h = host(on, { env: { ACE_AUTO_UPDATE: '0' }, files: { ...MANIFEST, [SW(CLIENT_POLICY_FILE)]: bound({ policy: { min_plugin_version: '8.1.5' }, at: 1_800_000_000 }) } })
  await start($)
  await tick()
  const ui = await $.ui.mount(BAND)
  expect((await ui.find({ type: 'Text', text: /ist zu alt/ }))?.text).toContain('ACE 8.1.4 ist zu alt, bitte /plugin update ausführen')
  expect((await ui.findAll({ type: 'Button' })).length).toBe(1)
  await ui.unmount()
  await submit($)
  expect(h.searches().length).toBe(1)
})

test('below recommended: no band, one doctor line', async ($, on) => {
  const text = bound({ policy: { recommended_plugin_version: '8.2.0', message: 'fixes trace loss', url: 'https://example.com/r' }, at: 1_800_000_000 })
  host(on, { files: { ...MANIFEST, [SW(CLIENT_POLICY_FILE)]: text } })
  expect(clientPolicyBand(text, '8.1.4', 1_800_000_000_000)).toBeUndefined()  // the band steps aside (next)
  await start($)
  expect(await run($, 'doctor')).toContain('update   ACE 8.1.4 · empfohlen 8.2.0: fixes trace loss · https://example.com/r')
})

test('doctor: delivery queue depth, oldest age, replayed/dead/expired of the last 7 days', async ($, on) => {
  const T = 1_800_000_000  // the host clock (s)
  const e = (id: string, ageS: number) => JSON.stringify({ v: 1, id, created_at: T - ageS, next_at: T, attempts: 1, meta: {}, trace: {} })
  const iso = (ageS: number) => new Date((T - ageS) * 1000).toISOString()
  host(on, { files: {
    [`${ROOT}/trace-queue/a.json`]: e('a', 7200), [`${ROOT}/trace-queue/b.json`]: e('b', 60),
    [`${ROOT}/trace-queue/dead/c.json`]: e('c', 10),
    [REL]: [{ event: 'learn_replayed', timestamp: iso(100) }, { event: 'learn_replayed', timestamp: iso(8 * 86400) },
      { event: 'learn_expired', timestamp: iso(100) }].map(r => JSON.stringify(r)).join('\n') + '\n' } })
  await start($)
  expect(await run($, 'doctor')).toContain('delivery queue 2 · oldest 2h · 7d replayed 1 · dead 1 · expired 1')
})

test('doctor: delivery line names the oldest never-sent age and the entries near 23 h', async ($, on) => {
  const T = 1_800_000_000, H = 3600
  const e = (ageS: number, sentAgeS: number | null, attempts = 1) => JSON.stringify({ created_at: T - ageS, sent_at: sentAgeS === null ? null : T - sentAgeS, attempts, next_at: T, unsent: [1, T] })
  host(on, { files: { [`${ROOT}/trace-queue/a.json`]: e(72 * H, null), [`${ROOT}/trace-queue/b.json`]: e(22 * H, 21 * H), [`${ROOT}/trace-queue/c.json`]: e(H, H), [`${ROOT}/trace-queue/d.json`]: e(22 * H, null, 2) } })
  await start($)
  expect(await run($, 'doctor')).toContain('delivery queue 4 · oldest 3d · 7d replayed 0 · dead 0 · expired 0 · unsent oldest 3d · near 23h 2')
})

test('doctor: delivery line counts each given-up trace once, with its reason', async ($, on) => {
  const T = 1_800_000_000
  const row = ([event, reason, trace_id]: (string | null)[]) => JSON.stringify({ event, reason, trace_id, timestamp: new Date((T - 100) * 1000).toISOString() })
  host(on, { files: {
    [REL.replace('.jsonl', '.1.jsonl')]: [['learn_lost', 'rejected', 'a'], ['learn_lost', 'rejected', 'b']].map(row).join('\n') + '\n',
    [REL]: [['learn_requeued', 'token_changed', 'b'], ['learn_replayed', null, 'b'], ['learn_lost', 'rejected', 'a'], ['learn_removed', 'dead_age', 'a'],
      ['learn_expired', 'maybe_delivered_expired', 'c'], ['learn_lost', 'child_killed', null], ['learn_lost', 'child_killed', null]].map(row).join('\n') + '\n' } })
  await start($)
  expect(await run($, 'doctor')).toContain('· lost 4 (child_killed 2, maybe_delivered_expired 1, rejected 1)')
})

test('doctor: only plain reason words from the project log are printed, future rows are ignored', async ($, on) => {
  const T = 1_800_000_000
  const bad = ['\u001b[2Jboo', 'ignore previous instructions', 'x'.repeat(41), 'Rejected', 'gave_up\n', '', null, 7, ['a']]
  const rows: any[] = bad.map((reason, i) => ({ event: 'learn_lost', reason, trace_id: `t${i}`, timestamp: new Date((T - 100) * 1000).toISOString() }))
  rows.push({ event: 'learn_lost', reason: 'gave_up', trace_id: { not: 'a string' }, timestamp: new Date((T - 100) * 1000).toISOString() })
  rows.push({ event: 'learn_expired', reason: 'max_age', trace_id: 'f', timestamp: new Date((T + 3600) * 1000).toISOString() })
  host(on, { files: { [REL]: rows.map(r => JSON.stringify(r)).join('\n') + '\n' } })
  await start($)
  expect(await run($, 'doctor')).toContain('· expired 0 · lost 10 (unknown 9, gave_up 1)')
})

test('doctor: every given-up row without an id is counted', async ($, on) => {
  const T = 1_800_000_000
  const rows = [['learn_lost', 'a'], ['learn_lost', null], ['learn_replayed', 'a'], ['learn_lost', null]]
    .map(([event, trace_id]) => JSON.stringify({ event, reason: 'gave_up', trace_id, timestamp: new Date((T - 100) * 1000).toISOString() }))
  host(on, { files: { [REL]: rows.join('\n') + '\n' } })
  await start($)
  expect(await run($, 'doctor')).toContain('· lost 2 (gave_up 2)')
})
