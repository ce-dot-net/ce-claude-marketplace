// 8.4.12 (3b-2): the markdown twins are gone, so the mod's table IS the command set: ONE test per command (name, description, registered under its
// `ace-<name>`, answered under it only, a representative invocation answers the shape of its contract). Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, host } from './helpers.ts'
import { COMMANDS, findCommand } from '../commands/index.ts'

// representative invocation per command: args, and the shape the answer must have (the markdown's contract: what it shows)
const SHAPE: Record<string, { args: string; shape: RegExp; spawned?: string }> = {
  search: { args: 'jq quoting', shape: /\d+ patterns?/ }, patterns: { args: '', shape: /^## \w+ \(\d+\)/m }, top: { args: '', shape: /patterns|reward/i },
  status: { args: '', shape: /^ACE · prj_t \(org org_t\)/ }, domains: { args: '', shape: /domains/i }, 'export-patterns': { args: '', shape: /^Exports the playbook of prj_t/ },
  insights: { args: '', shape: /./, spawned: 'ace_insights_analyzer.py' }, graph: { args: '', shape: /./, spawned: 'ace_graph_builder.py' },
  doctor: { args: '', shape: /^binding {2}✓ prj_t/ }, test: { args: '', shape: /\[3\/3\]/ }, cleanup: { args: '', shape: /log|Nothing older/i }, clear: { args: '', shape: /^Clears ALL \d+ patterns/ },
  delta: { args: '', shape: /^Usage: \/ace-delta/ }, 'import-patterns': { args: '', shape: /^Usage: \/ace-import-patterns <file>/ }, learn: { args: '', shape: /^Usage: \/ace-learn/ },
  bootstrap: { args: '', shape: /^Bootstrap von/ }, tune: { args: '', shape: /search_top_k/ }, configure: { args: '', shape: /^Now: prj_t/ }, login: { args: '', shape: /logged in/ },
  'install-cli': { args: '', shape: /pinned/ },
}
const twins = COMMANDS.filter(c => c.md)
const NAMES = ['search', 'patterns', 'top', 'status', 'domains', 'export-patterns', 'insights', 'graph', 'doctor', 'test', 'cleanup', 'clear', 'delta', 'import-patterns', 'learn', 'bootstrap', 'tune', 'configure', 'login', 'install-cli']

for (const c of twins) test(`parity /ace:${c.md}: name, description, argument hint, representative answer`, async ($, on) => {
  expect(c.name).toBe(c.md!.replace(/^ace-/, ''))
  expect(findCommand(c.md!)).toBe(c)                        // answered under its registered name
  expect(findCommand(`ace:${c.md}`)).toBe(undefined)         // the old plugin-prefixed form is not answered
  expect(c.description.length).toBeGreaterThan(0)           // so does the twin (the /ace overview lists it)
  expect(c.description.length).toBeLessThanOrEqual(100)
  const h = host(on, { search: () => ({ stdout: S8 }), cli: a => a[0] === 'status' ? { stdout: JSON.stringify({ playbook: { total_patterns: 3 } }) } : a[0] === 'tune' ? { stdout: '{"search_top_k":10}' }
    : a[0] === 'patterns' ? { stdout: JSON.stringify({ playbook: { strategies_and_hard_rules: [{ id: 'p1', content: 'x', helpful: 1, harmful: 0 }] } }) } : undefined })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
  const sh = SHAPE[c.name]!
  expect(h.registered).toContain(c.md!)                    // registered: the typeahead lists it
  const t = ((await $.command.run({ command: c.md!, args: sh.args } as any)) as any).text as string
  expect(typeof t).toBe('string')
  expect(t.length).toBeGreaterThan(0)
  expect(t.startsWith(`ACE ▼ ${c.name} failed`)).toBe(false)  // no exception
  if (sh.spawned) expect(h.runs.some((r: any) => r.argv.some((a: string) => a.endsWith(sh.spawned!)))).toBe(true)
  else expect(sh.shape.test(t)).toBe(true)
})

test('the table is exactly the 20 former markdown commands; the two without a twin stay markdown and are not answered here', () => {
  expect(twins.map(c => c.name).sort()).toEqual([...NAMES].sort())
  for (const n of ['ace-recap', 'ace-statusline-setup']) expect(findCommand(`ace:${n}`)).toBe(undefined)
})

test('registration: /ace, then every table command under its ace-<name>, then /ace-up and /ace-down', async ($, on) => {
  const h = host(on)
  await $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
  expect(h.registered).toEqual(['ace', ...twins.map(c => c.md!), 'ace-up', 'ace-down'])
  expect(h.regSpecs.every((s: any) => typeof s.description === 'string' && s.description.length > 0)).toBe(true)  // the aliases of the vote commands: vote_command.test.ts
  expect(h.regSpecs.find((s: any) => s.name === 'ace-search').argumentHint).toBe('<query>')
})
