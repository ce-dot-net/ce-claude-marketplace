// 8.4.12: ONE interpreter for every Python spawn (io/python.ts): the selector scripts/ace-python, cached in <data root>/python_path. The deleted
// ace_install_cli.py was the only writer of that file; a bare `python3` ran the helpers where only python3.12 is on PATH. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, host, mainTask, done, settle, until, PDIR } from './helpers.ts'

const ROOT = '/home/u/.claude/plugins/data/ace-inline'
const selectorRuns = (h: any) => h.runs.filter((r: any) => String(r.argv[0]).endsWith('/scripts/ace-python')).length
const pyArgv = (h: any, script: string) => h.runs.map((r: any) => r.argv).find((a: string[]) => a.some(x => x.endsWith(script)))
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)

test('only python3.12 on PATH: the selector finds it, EVERY spawn uses it (queue, installer, analyzers), the cache file is written', async ($, on) => {
  const h = host(on, { python: '/usr/bin/python3.12' })
  await start($)
  await until('the queue helper spawn', () => !!pyArgv(h, 'ace_trace_queue.py'))
  expect(pyArgv(h, 'ace_trace_queue.py')![0]).toBe('/usr/bin/python3.12')
  expect(h.files.get(`${ROOT}/python_path`)?.trim()).toBe('/usr/bin/python3.12')
  expect(await $.command.run({ command: 'ace-insights', args: '' })).toBeDefined()
  expect(pyArgv(h, 'ace_insights_analyzer.py')![0]).toBe('/usr/bin/python3.12')
  expect(h.runs.some((r: any) => r.argv[0] === 'python3')).toBe(false)  // never the bare name
})
test('the learn launcher uses the resolved interpreter (detached learn works with only python3.12)', async ($, on) => {
  const h = host(on, { python: '/usr/bin/python3.12', search: () => ({ stdout: S8 }) })
  await mainTask($, h)
  await done($, 'finished')
  await settle(h)
  expect(h.learns().length).toBe(1)
  expect(h.learns()[0]!.argv[0]).toBe('/usr/bin/python3.12')
})
test('cache hit: python_path is used without running the selector again', async ($, on) => {
  const h = host(on, { files: { [`${ROOT}/python_path`]: '/opt/py/python3.11\n' } })
  await start($)
  await until('the queue helper spawn', () => !!pyArgv(h, 'ace_trace_queue.py'))
  expect(pyArgv(h, 'ace_trace_queue.py')![0]).toBe('/opt/py/python3.11')
  expect(selectorRuns(h)).toBe(0)
})
test('resolved once: a second spawn reads the cache, the selector ran once', async ($, on) => {
  const h = host(on, { python: '/usr/bin/python3.12' })
  await start($)
  await $.command.run({ command: 'ace-insights', args: '' })
  await $.command.run({ command: 'ace-graph', args: '' })
  expect(selectorRuns(h)).toBe(1)
})
test('no Python >= 3.10: the commands say so, doctor names it, the learn is logged lost (nothing spawned), no bare python3', async ($, on) => {
  const h = host(on, { noPython: true, search: () => ({ stdout: S8 }) })
  await start($)
  const ins: any = await $.command.run({ command: 'ace-insights', args: '' })
  expect(ins.text).toContain('no Python >= 3.10 found')
  const doc: any = await $.command.run({ command: 'ace-doctor', args: '' })
  expect(doc.text).toMatch(/python {3}✗ no Python >= 3.10 found/)
  await mainTask($, h)
  await done($, 'finished')
  await until('the learn_lost row', () => h.rows().some((r: any) => r.event === 'learn_lost'))
  expect(h.learns().length).toBe(0)
  expect(h.rows().some((r: any) => r.event === 'learn_lost')).toBe(true)
  expect(h.runs.some((r: any) => r.argv[0] === 'python3' || r.argv[0] === '')).toBe(false)
})
test('doctor repairs a stale cache: it re-runs the selector and rewrites python_path', async ($, on) => {
  const h = host(on, { python: '/usr/bin/python3.13', files: { [`${ROOT}/python_path`]: '/gone/python3\n' } })
  await start($)
  const doc: any = await $.command.run({ command: 'ace-doctor', args: '' })
  expect(doc.text).toContain('python   ✓ /usr/bin/python3.13')
  expect(h.files.get(`${ROOT}/python_path`)?.trim()).toBe('/usr/bin/python3.13')
})

// ---- the cache is validated before every use (a removed / too old interpreter is re-resolved, for every spawn kind) ----
test('the cache names a REMOVED interpreter: the next spawn re-resolves through the selector (with CLAUDE_PLUGIN_DATA) and the learn continues', async ($, on) => {
  const h = host(on, { python: '/usr/bin/python3.13', missingPythons: ['/gone/python3'], files: { [`${ROOT}/python_path`]: '/gone/python3\n' }, search: () => ({ stdout: S8 }) })
  await mainTask($, h)
  await done($, 'finished')
  await settle(h)
  expect(h.learns()[0]!.argv[0]).toBe('/usr/bin/python3.13')
  expect(h.files.get(`${ROOT}/python_path`)?.trim()).toBe('/usr/bin/python3.13')
  const sel = h.runs.find((r: any) => String(r.argv[0]).endsWith('/scripts/ace-python'))
  expect(sel.env).toEqual({ CLAUDE_PLUGIN_DATA: ROOT })
})
test('the cache names python3.9 (too old): re-resolved', async ($, on) => {
  const h = host(on, { python: '/usr/bin/python3.13', pyVersions: { '/opt/py/python3.9': '3.9.18' }, files: { [`${ROOT}/python_path`]: '/opt/py/python3.9\n' } })
  await start($)
  await until('the queue helper spawn', () => !!pyArgv(h, 'ace_trace_queue.py'))
  expect(pyArgv(h, 'ace_trace_queue.py')![0]).toBe('/usr/bin/python3.13')
})
test('a valid cached python3.11 is used with no selector run', async ($, on) => {
  const h = host(on, { python: '/usr/bin/python3.13', pyVersions: { '/opt/py/python3.11': '3.11.4' }, files: { [`${ROOT}/python_path`]: '/opt/py/python3.11\n' } })
  await start($)
  await until('the queue helper spawn', () => !!pyArgv(h, 'ace_trace_queue.py'))
  expect(pyArgv(h, 'ace_trace_queue.py')![0]).toBe('/opt/py/python3.11')
  expect(selectorRuns(h)).toBe(0)
})
test('a spawn that THROWS ENOENT (the binary vanished after the check): the command helper re-resolves once and answers', async ($, on) => {
  const h = host(on, { python: '/usr/bin/python3.13', pyThrow: ['/opt/py/python3.12'], files: { [`${ROOT}/python_path`]: '/opt/py/python3.12\n' } })
  await start($)
  const r: any = await $.command.run({ command: 'ace-insights', args: '', origin: { kind: 'composer' } } as any)
  expect(r.text).not.toContain('python failed')
  expect(pyArgv(h, 'ace_insights_analyzer.py')).toBeDefined()
  expect(h.runs.some((x: any) => x.argv[0] === '/usr/bin/python3.13' && x.argv.some((a: string) => a.endsWith('ace_insights_analyzer.py')))).toBe(true)
})
