// 8.4.12: the installed statusline copy follows the plugin's script at session start, but only a copy the plugin shipped earlier (was ace_install_cli.py,
// which replaced ANY differing copy; tests/test_orphan_sweep.py pinned that). Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { CWD, PROOT, drain, host, until } from './helpers.ts'
import { SHIPPED_STATUSLINE_SHA256 } from '../lib/statusline_hashes.ts'
import { sha256Hex } from '../lib/cohort.ts'
import OLD_SHIPPED from './fixtures/statusline_old.ts'

const DST = '/home/u/.claude/ace_statusline.sh', SRC = `${PROOT}/scripts/ace_statusline.sh`
const NEW = '#!/bin/sh\necho the current one\n'
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
const chmods = (h: any, p: string) => h.runs.filter((r: any) => r.argv[0] === 'chmod' && r.argv.includes(p))

test('the hash list is the plugin history (non-empty, sha256 hex, no duplicates)', () => {
  expect(SHIPPED_STATUSLINE_SHA256.length).toBeGreaterThan(5)
  expect(SHIPPED_STATUSLINE_SHA256.every(h => /^[0-9a-f]{64}$/.test(h))).toBe(true)
  expect(new Set(SHIPPED_STATUSLINE_SHA256).size).toBe(SHIPPED_STATUSLINE_SHA256.length)
})
test('a copy that equals a previously shipped version is replaced: temp file, chmod 755 BEFORE the rename, atomic mv', async ($, on) => {
  expect(SHIPPED_STATUSLINE_SHA256.includes(sha256Hex(OLD_SHIPPED))).toBe(true)
  const h = host(on, { files: { [DST]: OLD_SHIPPED, [SRC]: NEW } })
  await start($)
  const order = h.runs.filter((r: any) => ['chmod', 'mv'].includes(r.argv[0])).map((r: any) => r.argv.slice(0, 4).join(' '))
  expect(order).toEqual([`chmod 755 ${DST}.ace-tmp`, `mv -f ${DST}.ace-tmp ${DST}`])
  expect(h.files.get(`${DST}.ace-tmp`)).toBe(NEW)  // the new content went to the temp file (the mock mv moves nothing), never into the destination in place
  expect(h.files.get(DST)).toBe(OLD_SHIPPED)
})
test('a copy the user modified is left alone, one statusline_user_modified row', async ($, on) => {
  const h = host(on, { files: { [DST]: '#!/bin/sh\necho MY OWN\n', [SRC]: NEW } })
  await start($)
  expect(h.files.get(DST)).toBe('#!/bin/sh\necho MY OWN\n')
  expect(h.runs.some((r: any) => r.argv[0] === 'mv')).toBe(false)
  const mod = () => h.rows().filter((r: any) => r.event === 'statusline_user_modified')
  await until('the statusline_user_modified row', () => mod().length > 0)
  await drain()  // named last resort: exactly one row is asserted, so a late second one must have had its chance
  expect(mod().length).toBe(1)
})
test('a missing copy is never created', async ($, on) => {
  const h = host(on, { files: { [SRC]: NEW } })
  await start($)
  expect(h.files.has(DST)).toBe(false)
  expect(h.runs.some((r: any) => r.argv[0] === 'mv' || r.argv[0] === 'chmod')).toBe(false)
})
test('an identical copy is not rewritten, its mode is repaired', async ($, on) => {
  const h = host(on, { files: { [DST]: NEW, [SRC]: NEW } })
  const before = h.mtime.get(DST)
  await start($)
  expect(h.mtime.get(DST)).toBe(before)
  expect(chmods(h, DST).length).toBe(1)
})
