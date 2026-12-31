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

// C744: the secret shapes of the brief, all invented: a password key, an AWS-like key id, a PEM private key, URL userinfo, a .env line.
// Each must not reach the program (argv, stdin, pending) nor the preview, on /ace-learn and /ace-import-patterns.
const C744: [string, string, string][] = [
  ['a password key', 'password=Hunter2-invented-0000', 'Hunter2-invented-0000'],
  ['an AWS-like key id', 'aws key AKIAINVENTED0000TEST in ci', 'AKIAINVENTED0000TEST'],
  ['a PEM private key', '-----BEGIN RSA PRIVATE KEY-----\nMIIEinventedBODYinventedBODY0000\n-----END RSA PRIVATE KEY-----', 'MIIEinventedBODY'],
  ['URL userinfo', 'connect to postgres://user:invented-pg-0000@host/db', 'invented-pg-0000'],
  ['a .env line', 'DB_PASSWORD=invented-env-0000', 'invented-env-0000'],
]
for (const [label, value, secret] of C744) {
  test(`C744 learn: ${label} never reaches the program or the preview`, async ($, on) => {
    const h: any = host(on, { cli: ok })
    await start($)
    const preview = await run($, 'learn', `lesson:\n${value}\nend`)
    const t = await run($, 'learn', `lesson:\n${value}\nend --approved`)
    expect(h.runs.filter((r: any) => cliOf(r.argv)?.[0] === 'learn').length).toBe(1)
    expect(seen(h) + preview + t).not.toContain(secret)
  })
  test(`C744 import: ${label} in an entry never reaches the program`, async ($, on) => {
    const pb = { playbook: { strategies: [{ content: `setup:\n${value}` }, { content: 'plain lesson' }] } }
    const h: any = host(on, { cli: ok, files: { [`${CWD}/pb.json`]: JSON.stringify(pb) } })
    await start($)
    const preview = await run($, 'import-patterns', 'pb.json')
    await run($, 'import-patterns', 'pb.json --approved')
    const imp = h.runs.filter((r: any) => cliOf(r.argv)?.[0] === 'import')
    expect(imp.length).toBe(1)
    expect(JSON.parse(imp[0].stdin).playbook.strategies[1].content).toBe('plain lesson')
    expect(seen(h) + preview).not.toContain(secret)
  })
}

test('C744 learn: ordinary text reaches the program unchanged, nothing hidden', async ($, on) => {
  const h: any = host(on, { cli: ok })
  await start($)
  const text = 'run the migrations before the seed step; use --limit=100 and the users table'
  expect(await run($, 'learn', text)).toContain('(0 values hidden)')
  await run($, 'learn', `${text} --approved`)
  const argv = cliOf(h.runs.find((r: any) => cliOf(r.argv)?.[0] === 'learn').argv)!
  expect(argv).toContain(`--output=${text}`)
})

// C744: /ace-tune, /ace-top, /ace-patterns check characters only; a value the shared cleaning changes is refused with a plain line and
// never reaches the program; ordinary values still run.
for (const [name, args, sub] of [
  ['tune', 'constitution-threshold=AKIAINVENTED0000TEST', 'tune'],
  ['top', '5 AKIAINVENTED0000TEST', 'top'],
  ['patterns', 'AKIAINVENTED0000TEST', 'patterns'],
  ['patterns', 'strategies AKIAINVENTED0000TEST', 'patterns'],
] as const) test(`C744 ${name} ${args.split(' ').length > 1 ? 'second' : 'first'} value: a key id is refused, nothing reaches the program`, async ($, on) => {
  const h: any = host(on, { cli: ok })
  await start($)
  const t = await run($, name, args) + await run($, name, `${args} --approved`)
  expect(t).toContain('ACE ▼ not sent: a value looks like a secret')
  expect(h.runs.filter((r: any) => cliOf(r.argv)?.[0] === sub).length).toBe(0)
  expect(seen(h) + t).not.toContain('AKIAINVENTED0000TEST')
})
test('C744 tune, top, patterns: ordinary values still run', async ($, on) => {
  const h: any = host(on, { cli: (a: string[]) => ok(a) ?? { stdout: '{"playbook":{}}' } })
  await start($)
  expect(await run($, 'tune', 'max-playbook-tokens=5000')).toContain('max-playbook-tokens=5000')
  await run($, 'top', '5 strategies')
  await run($, 'patterns', 'strategies 0.5')
  expect(h.runs.filter((r: any) => ['top', 'patterns'].includes(cliOf(r.argv)?.[0] ?? '')).length).toBe(2)
})

// C744: ace-cli learn in its --task form adds the folder's git context by itself (branch, raw commit subject, author, raw file names:
// @ace-sdk/cli dist/commands/learn.js:88-95, services/git-context.js:230-241); /ace-learn turns it off, the lesson is the only text sent.
test('C744 learn: the program is told not to add git context of its own', async ($, on) => {
  const h: any = host(on, { cli: ok })
  await start($)
  await run($, 'learn', 'run the migrations before the seed step --approved')
  const argv = cliOf(h.runs.find((r: any) => cliOf(r.argv)?.[0] === 'learn').argv)!
  expect(argv).toContain('--no-git-context')
})
