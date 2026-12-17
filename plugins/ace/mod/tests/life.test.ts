// 8.4.12 (3b-1): the plugin must never silently do nothing. What a mod can say: a refused $.process.run (one line, once; a doctor line), and, on the
// next start, that an earlier session did not end cleanly (the mod may have been unloaded after crashes). A mod that is not loaded, or unloaded,
// says nothing itself: a policy that leaves the hooks module out (docs plugins/mods/admin) is not observable from here.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { CWD, MIN, PDIR, ROOT, SDIR, host } from './helpers.ts'
import { run as run_ } from '../io/fs.ts'
import { lifeLines, resetProc } from '../io/life.ts'
import { newHealth } from '../io/health.ts'

const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
const run = async ($: any, name: string) => (await $.command.run({ command: `ace-${name}`, args: '', origin: { kind: "composer" } } as any)).text as string
const REFUSED = 'ace: $.process.run refused by acme-guard: mods may not call process.run'

// the kit's core turns every throw of process.run into "no implementation", so the refusal tests drive the io layer with a fake `$`
const fake$ = (msg: string) => { const logs: string[] = [], statuses: any[] = []
  return { logs, statuses, $: { process: { run: async () => { throw new Error(msg) } }, ui: { log: (t: string) => { logs.push(t) }, status: (t: any) => { statuses.push(t) } },
    fs: { read: async () => { throw new Error('ENOENT') } }, clock: { now: async () => 1_800_000_000_000 } } as any } }

test('a refused $.process.run: ONE visible line per load (log + status), the count keeps moving, the doctor line says how often', async () => {
  resetProc()
  const f = fake$(REFUSED)
  for (let i = 0; i < 3; i++) expect(await run_(f.$, ['rm', 'x'])).toBe(null)
  expect(f.logs.filter(l => l.includes('ACE ▼') && /process/.test(l)).length).toBe(1)
  expect(f.statuses.filter(t => /process/.test(String(t))).length).toBe(1)
  expect((await lifeLines(f.$, '/root'))[0]).toMatch(/process  ✗ \$\.process\.run refused 3 times/)
})
test('a timeout or a missing binary is not a refusal: no notice, a clean doctor line', async () => {
  resetProc()
  for (const m of ['ace: $.process.run(git) aborted: still running after timeoutMs', 'ENOENT: no such file or directory, spawn rm']) {
    const f = fake$(m)
    await run_(f.$, ['git', 'x'])
    expect(f.logs.length).toBe(0)
  }
  expect((await lifeLines(fake$('x').$, '/root'))[0]).toMatch(/process  ✓/)
})
test('a new load starts with a clean count (newHealth resets it)', async () => {
  resetProc()
  const f = fake$(REFUSED); await run_(f.$, ['rm', 'x'])
  newHealth()
  expect((await lifeLines(f.$, '/root'))[0]).toMatch(/process  ✓/)
})

test('the next start after a session that never ended: ONE line says it, a counter and a last-crash marker are kept, and a second start does not repeat it', async ($, on) => {
  const old = `${PDIR}/sessions/old-sess`
  const h = host(on, { files: { [`${old}/mod-registered`]: '{"plugin_version":"8.4.11","started":1}' } })
  h.advance(30 * MIN)
  await start($)
  const lines = h.logs.filter((l: string) => /did not end cleanly/.test(l))
  expect(lines.length).toBe(1)
  expect(lines[0]).toMatch(/unloaded after crashes/)
  const m = JSON.parse(h.files.get(`${ROOT}/mod-crash.json`)!)
  expect([m.count, typeof m.last_at]).toEqual([1, 'number'])
  await start($)  // the same stale dir is claimed already
  expect(h.logs.filter((l: string) => /did not end cleanly/.test(l)).length).toBe(1)
  expect(JSON.parse(h.files.get(`${ROOT}/mod-crash.json`)!).count).toBe(1)
  expect(await run($, 'doctor')).toMatch(/crash    1 earlier session/)
})

test('a clean start: no crash notice and no marker', async ($, on) => {
  const h = host(on)
  await start($)
  expect(h.logs.some((l: string) => /did not end cleanly/.test(l))).toBe(false)
  expect(h.files.has(`${ROOT}/mod-crash.json`)).toBe(false)
  expect(await run($, 'doctor')).toContain('crash    none')
})

test('the same session reloaded after the mod was off for longer than the stale bound (no mod-ended): the same line', async ($, on) => {
  const h = host(on, { files: { [`${SDIR}/mod-registered`]: '{"plugin_version":"8.4.11","started":1}', [`${SDIR}/mod-alive`]: '1' } })
  h.advance(30 * MIN)
  await start($)
  expect(h.logs.filter((l: string) => /did not end cleanly/.test(l)).length).toBe(1)
})
