// 8.4.24: every relevance-log row written by the mod carries plugin_version (a string from the manifest's `version`), read once per
// load and cached; an unreadable manifest = field absent, the row is still written.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { PROOT, done, host, mainTask, settle, submit } from './helpers.ts'

const MANIFEST = `${PROOT}/.claude-plugin/plugin.json`

test('a row carries the manifest version as a string; two rows carry the same value', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), files: { [MANIFEST]: '{"name":"ace","version":"9.8.7"}' } })
  await mainTask($, h)
  await submit($)
  const rows = h.rows()
  expect(rows.length).toBeGreaterThan(1)
  for (const r of rows) { expect(typeof r.plugin_version).toBe('string'); expect(r.plugin_version).toBe('9.8.7') }
})

test('an unreadable manifest: rows are still written, without the field', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), files: { [MANIFEST]: 'not json {' } })
  await mainTask($, h)
  const rows = h.rows()
  expect(rows.length).toBeGreaterThan(0)
  for (const r of rows) expect('plugin_version' in r).toBe(false)
})

test('a non-string version is left out', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), files: { [MANIFEST]: '{"version":8}' } })
  await mainTask($, h)
  expect(h.rows().length).toBeGreaterThan(0)
  for (const r of h.rows()) expect('plugin_version' in r).toBe(false)
})

for (const bad of ['1.2.3\\nX', '\\u001b[31m1.2.3', '9'.repeat(100), 'v1.2.3', '1.2', '1.2.3-rc1']) {
  test(`a manifest version that is not strictly N.N.N is left out: ${bad.slice(0, 12)}`, async ($, on) => {
    const h = host(on, { search: () => ({ stdout: S8 }), files: { [MANIFEST]: `{"version":"${bad}"}` } })
    await mainTask($, h)
    expect(h.rows().length).toBeGreaterThan(0)
    for (const r of h.rows()) expect('plugin_version' in r).toBe(false)
  })
}

test('the execution rows the detached learn child writes (success and failure) carry the same plugin_version as the mod rows', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), files: { [MANIFEST]: '{"name":"ace","version":"9.8.7"}' } })
  await mainTask($, h)
  await done($)
  await settle(h)
  const argv: string[] = h.learns()[0]!.argv
  const ex = argv.filter(x => x.includes('"event": "execution"')).map(x => JSON.parse(x))
  expect(ex.map(r => r.learning_sent).sort()).toEqual([false, true])
  for (const r of ex) expect(r.plugin_version).toBe('9.8.7')
  const retry = argv.map(x => { try { return JSON.parse(x) } catch { return null } }).find(r => r?.event === 'learn_retry')
  expect(retry?.plugin_version).toBe('9.8.7')
})

test('an unreadable manifest: the execution rows of the learn child carry no plugin_version either', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), files: { [MANIFEST]: 'not json {' } })
  await mainTask($, h)
  await done($)
  await settle(h)
  for (const x of h.learns()[0]!.argv.filter((x: string) => x.includes('"event": "execution"'))) expect('plugin_version' in JSON.parse(x)).toBe(false)
})
