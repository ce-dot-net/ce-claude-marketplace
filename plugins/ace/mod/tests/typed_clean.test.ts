// A hand-typed lesson (/ace-learn, /ace-delta add) and an import (/ace-import-patterns) are cleaned in the mod (lib/clean.ts, redactSafe)
// before the program is called: no planted value in any argv, stdin or pending of the faked program; the answer names the values hidden.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { CWD, cliOf, host } from './helpers.ts'

const PW = 'PLANTpw7f3k9q', PW2 = 'PLANTpw2m8x4c'
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
const run = async ($: any, name: string, args: string) => (await $.command.run({ command: `ace-${name}`, args, origin: { kind: 'composer' } } as any)).text as string
const seen = (h: any) => JSON.stringify([h.runs.map((r: any) => [r.argv, r.stdin ?? '']), h.debug])
const ok = (a: string[]) => a[0] === 'status' ? { stdout: '{}' } : ['learn', 'delta', 'import'].includes(a[0]!) ? { stdout: '{}' } : undefined

for (const [name, args, sub] of [
  ['learn', `deploy with password: ${PW} on the staging box`, 'learn'],
  ['delta', `add [{"content":"connect with password=${PW} first","section":"strategies"}]`, 'delta'],
] as const) {
  test(`${name}: the typed text is redacted before preview, pending and the program; the answer counts the hidden values`, async ($, on) => {
    const h: any = host(on, { cli: ok })
    await start($)
    const preview = await run($, name, args)
    expect(preview).toMatch(/[1-9]\d* values hidden/)
    const t = await run($, name, `${args} --approved`)
    expect(h.runs.filter((r: any) => cliOf(r.argv)?.[0] === sub).length).toBe(1)
    expect(seen(h)).not.toContain(PW)
    expect(preview + t).not.toContain(PW)  // the preview and the typed-line hint
  })
}

test('import: every entry is redacted; the program gets the cleaned playbook on stdin, never the file', async ($, on) => {
  const pb = { playbook: { strategies: [{ content: `use password: ${PW} for the db` }, { content: 'plain lesson' }], troubleshooting: [{ content: `token=${PW2} expired` }] } }
  const h: any = host(on, { cli: ok, files: { [`${CWD}/pb.json`]: JSON.stringify(pb) } })
  await start($)
  const preview = await run($, 'import-patterns', 'pb.json')
  expect(preview).toContain('3 patterns')
  expect(preview).toMatch(/[1-9]\d* values hidden/)
  await run($, 'import-patterns', 'pb.json --approved')
  const imp = h.runs.filter((r: any) => cliOf(r.argv)?.[0] === 'import')
  expect(imp.length).toBe(1)
  expect(cliOf(imp[0].argv)).not.toContain('--file')
  expect(JSON.parse(imp[0].stdin).playbook.strategies[1].content).toBe('plain lesson')
  expect(seen(h)).not.toContain(PW)
  expect(seen(h)).not.toContain(PW2)
})

for (const [label, bullet] of [
  ['a value under a secret-named key', { content: 'connect first', password: PW }],
  ['a {name, value} pair', { content: 'set env', env: [{ name: 'API_KEY', value: PW }] }],
  ['a secret used as a key', { content: 'map', [`ghp_${'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'}`]: 'x' }],
] as const) test(`delta: ${label} is cleaned key-aware before the program`, async ($, on) => {
  const h: any = host(on, { cli: ok })
  await start($)
  const args = `add ${JSON.stringify([bullet])}`
  const preview = await run($, 'delta', args)
  expect(preview).toMatch(/[1-9]\d* values hidden/)
  await run($, 'delta', `${args} --approved`)
  expect(seen(h)).not.toContain(PW)
  expect(seen(h)).not.toContain('A1b2C3d4E5f6G7h8I9j0')
})
