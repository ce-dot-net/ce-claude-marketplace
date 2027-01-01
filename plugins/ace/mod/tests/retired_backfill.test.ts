// 8.4.12: the historical backfill is deleted (server 5.15.161 drops /traces/backfill and the bootstrap_backfill capability). What an OLDER version left behind
// is tolerated and dropped: a stored capability file, a run marker, a resume time. Nothing spawns engine/backfill.js, nothing reads the flag.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { drain, host, ROOT, CWD, HOME } from './helpers.ts'
import { sha256Hex, switchFileFor } from '../lib/cohort.ts'

const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
const OLD_FLAG = `${ROOT}/${switchFileFor('bootstrap-backfill.json', 'org_t', 'prj_t')}`

test('session start drops an old run marker and an old capability file, never crashes, never spawns the retired engine script', async ($, on) => {
  const h = host(on, { mockClock: true, files: { [OLD_FLAG]: JSON.stringify({ on: true, at: 1_799_999_000, org: 'org_t', project: 'prj_t' }) } })
  h.setMarker({ startedAt: 1, args: { projectId: 'prj_t' } })
  await start($); await drain()
  expect([h.marker(), h.files.has(OLD_FLAG), h.spawns.some((a: any) => JSON.stringify(a).includes('backfill'))]).toEqual([null, false, false])
})

test('a search answer carrying bootstrap_backfill:true writes no capability file any more', async ($, on) => {
  const resp = JSON.stringify({ similar_patterns: [], retrieval_id: 'r', bootstrap_backfill: true })
  const h = host(on, { search: () => ({ stdout: resp }) })
  await start($)
  await $.prompt.submit({ text: 'please fix the domain shift hook so it injects patterns when reading plugin files', wait: false, origin: { kind: 'composer' } } as any)
  await drain()
  expect([...h.files.keys()].filter(k => k.includes('backfill'))).toEqual([])
})

test('/ace-bootstrap has no backfill flags (a usage line, nothing stored) and its preview carries no backfill lines', async ($, on) => {
  host(on, { cli: a => a[0] === 'status' ? { stdout: JSON.stringify({ playbook: { total_patterns: 3 } }) } : undefined })
  await start($)
  const run = async (args: string) => (await $.command.run({ command: 'ace-bootstrap', args, origin: { kind: 'composer' } } as any)).text as string
  const refused = await run('--backfill-only'), plain = await run('')
  expect(refused.startsWith('Usage: /ace-bootstrap')).toBe(true)
  expect([refused, plain].some(t => t.toLowerCase().includes('backfill'))).toBe(false)
})

// argument validation comes FIRST: an invalid /ace-bootstrap line (the retired --backfill-only) answers the usage, also unbound and with the auth held
const runBoot = async ($: any, args: string) => (await $.command.run({ command: 'ace-bootstrap', args, origin: { kind: 'composer' } } as any)).text as string
test('--backfill-only answers the usage line also when the project is unbound', async ($, on) => {
  host(on, { noSettings: true })
  await start($)
  await drain()  // the start's detached work (status, auth check) is done
  expect((await runBoot($, '--backfill-only')).startsWith('Usage: /ace-bootstrap')).toBe(true)
})
test('--backfill-only answers the usage line also while the auth is held', async ($, on) => {
  const CFG = `${HOME}/.config/ace/config.json`
  host(on, { files: { [CFG]: '{}', [`${ROOT}/auth-rejected`]: sha256Hex('{}') }, cli: a => a[0] === 'status' ? { exitCode: 4, stderr: '{"error":{"code":"token_expired","status":401}}' } : undefined })
  await start($)
  await drain()  // the start's detached work (status, auth check) is done
  expect(await runBoot($, 'docs-only')).toContain('not logged in')  // the hold is really on: a valid line gets the login line
  expect((await runBoot($, '--backfill-only')).startsWith('Usage: /ace-bootstrap')).toBe(true)
})
