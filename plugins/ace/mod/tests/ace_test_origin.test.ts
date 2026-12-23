// /ace-test searches through the ENGINE with origin 'test' (server: no exposure, no learning/holdout, no receipt). PLAN: payload {query, org, project, top_k 1, origin 'test'} only
// (no arm, no interactive / human_prompt_count, no session_id); engine/origin.js is the whitelist: exactly 'action' and 'test' pass for origin, arm only with 'action';
// output lines unchanged ([3/3] search ✓ N result / ✗ + failLine); no engine script -> the old unmarked ace-cli path (connectivity test stays usable);
// a /ace-test search never enqueues a show receipt and is no delivery (no state, no shown_searches).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import * as O from '../../engine/origin.js'
import * as C from '../lib/cohort.ts'
import { CWD, PRJ, PROOT, ROOT, host } from './helpers.ts'

const SW = `${ROOT}/${C.switchFileFor('show-receipt.json', 'org_t', PRJ)}`
const ON = { [SW]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }) }
const ENGINE = { [`${PROOT}/engine/search.js`]: '' }
const run = async ($: any) => (await $.command.run({ command: 'ace-test', args: '', origin: { kind: 'composer' } } as any)).text as string
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
const bodies = (h: any) => h.runs.filter((r: any) => r.argv[1] === `${PROOT}/engine/search.js`).map((r: any) => JSON.parse(r.stdin))
const cli = (argv: string[]) => argv.includes('--version') ? { stdout: '4.3.4\n' } : argv.includes('status') ? { stdout: JSON.stringify({ playbook: { total_patterns: 7 } }) } : undefined

test('engine: the payload is exactly query/org/project/top_k/origin test', async ($, on) => {
  const h = host(on, { files: { ...ENGINE, ...ON }, cli, engine: () => ({ stdout: S8 }) }); await start($)
  const t = await run($)
  expect(bodies(h)).toEqual([{ query: 'ace plugin test', org: 'org_t', project: PRJ, top_k: 1, origin: 'test' }])
  expect(t.split('\n').map(l => l.slice(0, 22))).toEqual(['[1/3] ace-cli ✓ 4.3.4', '[2/3] status ✓ 7 patt', '[3/3] search ✓ 8 resul'])
  expect(h.searches().length).toBe(0)  // no ace-cli search
})
test('engine failure: [3/3] search ✗ with a failLine', async ($, on) => {
  const h = host(on, { files: { ...ENGINE }, cli, engine: () => ({ exitCode: 1, stderr: 'boom' }) }); await start($)
  const t = await run($)
  expect(t.split('\n')[2]).toBe('[3/3] search ✗')
  expect(t.split('\n').length).toBeGreaterThan(3)
  expect(h.searches().length).toBe(0)
})
test('no engine script: the old ace-cli search, unmarked', async ($, on) => {
  const h = host(on, { files: {}, cli, search: () => ({ stdout: S8 }) }); await start($)
  const t = await run($)
  expect(t).toContain('[3/3] search ✓')
  expect(h.searches().length).toBe(1)
  expect(h.searches()[0].stdin).toBe('ace plugin test')
})
test('a /ace-test search enqueues no show receipt and is no delivery', async ($, on) => {
  const h = host(on, { files: { ...ENGINE, ...ON }, cli, engine: () => ({ stdout: S8 }) }); await start($)
  await run($)
  expect([...h.files.keys()].filter(k => k.includes('/show-receipts/'))).toEqual([])
  expect(h.state()).toBeUndefined()
})
test('whitelist: only exactly "action" and "test" pass for origin; arm only with action', () => {
  const f = (O as any).originFields
  expect(f({ origin: 'test', arm: 'control' })).toEqual({ origin: 'test' })
  expect(f({ origin: 'action', arm: 'control' })).toEqual({ origin: 'action', arm: 'control' })
  expect(f({ origin: 'action', arm: 'x' })).toEqual({ origin: 'action' })
  for (const bad of ['Test', 'test ', ' test', 'ACTION', ['test'], { a: 1 }, 'test'.repeat(30), '', null, 7]) expect(f({ origin: bad })).toEqual({})
  expect(f({ interactive: false, human_prompt_count: 0 })).toEqual({ interactive: false, human_prompt_count: 0 })
})
