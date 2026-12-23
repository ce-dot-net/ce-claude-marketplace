// 8.4.24: every relevance-log row written by the mod carries plugin_version (a string from the manifest's `version`), read once per
// load and cached; an unreadable manifest = field absent, the row is still written.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { PROOT, host, mainTask, submit } from './helpers.ts'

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
