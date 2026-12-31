// 8.2.0 /ace-bootstrap: both argument forms, validated passthrough, a short facts preview (argv-only git), the honest warning about
// what leaves the machine, and ONE readable result line after the CLI run (report formatter chosen by name).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { parseBootstrapArgs } from '../lib/bootstrap_args.ts'
import { bootstrapReport, reportLine } from '../lib/reports.ts'
import { leftLine, planCopy } from '../io/bootstrap_copy.ts'
import { CWD, HOME, PRJ, cliOf, host } from './helpers.ts'

const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
const run = async ($: any, args = '') => (await $.command.run({ command: 'ace-bootstrap', args, origin: { kind: "composer" } } as any)).text as string
const cliRuns = (h: any, sub: string) => h.runs.filter((r: any) => cliOf(r.argv)?.[0] === sub)
const flagOf = (argv: string[], f: string) => { const i = argv.indexOf(f); return i < 0 ? undefined : argv[i + 1] }
const FILES = ['CLAUDE.md', 'README.md', 'docs/a.md', 'docs/b.md', 'docs/img/x.png', 'src/a.ts', 'src/b.ts', 'src/c.py', 'package.json'].join('\n') + '\n'
const gitStub = (commits: number) => (argv: string[]) => argv.includes('ls-files') ? FILES : argv.includes('rev-list') ? `${commits}\n` : undefined
const status = (n: number) => (a: string[]) => a[0] === 'status' ? { stdout: JSON.stringify({ playbook: { total_patterns: n } }) } : undefined

test('args: positional [mode] [level], flags, the = form, a mix; nothing given gives nothing (server defaults)', () => {
  expect(parseBootstrapArgs('')).toEqual({ ok: true, flags: [] })
  expect(parseBootstrapArgs('hybrid light')).toEqual({ ok: true, mode: 'hybrid', level: 'light', flags: [] })
  expect(parseBootstrapArgs('docs-only')).toEqual({ ok: true, mode: 'docs-only', flags: [] })
  expect(parseBootstrapArgs('light')).toEqual({ ok: true, level: 'light', flags: [] })
  expect(parseBootstrapArgs('--mode git-history --thoroughness deep')).toEqual({ ok: true, mode: 'git-history', level: 'deep', flags: [] })
  expect(parseBootstrapArgs('--mode=docs-only --thoroughness=medium')).toEqual({ ok: true, mode: 'docs-only', level: 'medium', flags: [] })
  expect(parseBootstrapArgs('docs-only --commit-limit 200 --days-back 30 --max-files 100'))
    .toEqual({ ok: true, mode: 'docs-only', flags: ['--commit-limit', '200', '--days-back', '30', '--max-files', '100'] })
  expect(parseBootstrapArgs('--days-back=7 both')).toEqual({ ok: true, mode: 'both', flags: ['--days-back', '7'] })
})

test('args: invalid values, conflicts, unknown flags and extra words are refused with the usage', () => {
  for (const bad of ['nope', 'hybrid nope', 'hybrid light extra', '--mode nope', '--mode', '--thoroughness huge', '--commit-limit 0', '--commit-limit -5',
    '--commit-limit abc', '--commit-limit 1.5', '--days-back 1e3', '--max-files 99999999999', '--max-files', '--evil 1', '--repo-path /etc',
    'hybrid --mode docs-only', 'light --thoroughness deep', '--mode hybrid --mode both', '--commit-limit 5 --commit-limit 6', '--commit-limit=', '--mode=x=y'])
    expect([bad, (parseBootstrapArgs(bad) as any).ok]).toEqual([bad, false])
  expect((parseBootstrapArgs('nope') as any).usage).toContain('/ace-bootstrap')
  expect(parseBootstrapArgs('hybrid --mode hybrid')).toEqual({ ok: true, mode: 'hybrid', flags: [] })  // the same value twice is no conflict
})

test('nothing given: the mode is always passed (C744: local-files, the history part of the default hybrid is off), no --thoroughness; both forms reach the CLI', async ($, on) => {
  const h = host(on, { cli: status(7), git: gitStub(50) })
  await start($)
  const t = await run($)
  expect(t).toContain('mode hybrid')
  const a = h.pending().argv
  expect(a[0]).toBe('bootstrap')
  expect(flagOf(a, '--mode')).toBe('local-files')
  expect(a).not.toContain('--thoroughness')
  expect(flagOf(a, '--repo-path')).toBe(CWD)
  expect(flagOf(a, '--project')).toBe(PRJ)
  await run($, 'docs-only light')
  const p = h.pending().argv
  expect(p.slice(p.indexOf('--mode'), p.indexOf('--mode') + 4)).toEqual(['--mode', 'docs-only', '--thoroughness', 'light'])
  await run($, '--mode local-files --thoroughness deep --commit-limit 250 --days-back 60 --max-files 10')
  const b = h.pending().argv
  expect([flagOf(b, '--mode'), flagOf(b, '--thoroughness'), flagOf(b, '--commit-limit'), flagOf(b, '--days-back'), flagOf(b, '--max-files')]).toEqual(['local-files', 'deep', '250', '60', '10'])
  expect(h.pending().report).toBe('bootstrap')
  expect(cliRuns(h, 'bootstrap').length).toBe(0)
})

test('a bad argument stores nothing', async ($, on) => {
  const h = host(on, { cli: status(0), git: gitStub(50) })
  await start($)
  expect(await run($, '--commit-limit 0')).toContain('Usage')
  expect(h.pending()).toBe(null)
})

test('preview facts: files by extension, commits in the window, docs, playbook size; short; git argv-only', async ($, on) => {
  const h = host(on, { cli: status(42), git: gitStub(50) })
  await start($)
  const t = await run($, 'docs-only medium')
  expect(t).toContain('9 files')
  expect(t).toMatch(/ts 2/)
  expect(t).toContain('50 commits')
  expect(t).toContain('90 days')
  expect(t).toContain('CLAUDE.md')
  expect(t).toContain('README.md')
  expect(t).not.toContain('ARCHITECTURE.md')
  expect(t).toMatch(/docs\/\*\.md.*2/)
  expect(t).toContain('42 patterns')
  expect(t.split('\n').length).toBeLessThanOrEqual(15)
  const g = h.runs.filter((r: any) => r.argv[0] === 'git')
  expect(g.some((r: any) => r.argv.includes('ls-files'))).toBe(true)
  expect(g.some((r: any) => r.argv.includes('--count') && r.argv.some((x: string) => x.startsWith('--since=')))).toBe(true)
  expect(h.runs.filter((r: any) => r.argv.includes('ls-files') || r.argv.includes('rev-list')).every((r: any) => r.argv[0] === 'git' && !r.argv.includes('-c'))).toBe(true)
})

test('the window follows the arguments: --days-back wins over the level', async ($, on) => {
  const h = host(on, { cli: status(0), git: gitStub(50) })
  await start($)
  expect(await run($, 'hybrid deep')).toContain('180 days')
  expect(await run($, '--days-back 14')).toContain('14 days')
  expect(h.runs.some((r: any) => r.argv.includes('--since=14 days ago'))).toBe(true)
})

test('the preview names the cleaned copy for hybrid, both, local-files, the unset default and docs-only; git-history is refused (C744: history off)', async ($, on) => {
  host(on, { cli: status(0), git: gitStub(50) })
  await start($)
  for (const m of ['hybrid', 'both', 'local-files', '', 'docs-only']) {
    const t = await run($, m)
    expect([m, t.includes('private cleaned copy'), t.includes('unredacted')]).toEqual([m, true, false])
    expect(t).toContain('files copied')
  }
  expect(await run($, 'docs-only')).toContain('docs only')
  const g = await run($, 'git-history')
  expect(g).toContain('git-history is off')
  expect(g).not.toContain('files copied')
})

test('warnings: playbook >= 100 patterns and fewer than 20 commits: online learning is usually better', async ($, on) => {
  host(on, { cli: status(120), git: gitStub(12) })
  await start($)
  const t = await run($, 'docs-only')
  expect(t).toContain('online learning is usually better')
  expect(t).toContain('120 patterns')
  expect(t).toContain('12 commits')
})

test('a failing status or git leaves the preview intact (facts say unknown)', async ($, on) => {
  const h = host(on, { cli: a => a[0] === 'status' ? { exitCode: 1, stderr: 'boom' } : undefined, git: () => { throw new Error('git missing') } })
  await start($)
  const t = await run($, 'docs-only')
  expect(t).toContain('Nothing changed yet')
  expect(t).toContain('unknown')
  expect(h.pending().argv[0]).toBe('bootstrap')
})

test('result line: counts, dedup, time, from the --json stdout', () => {
  const ok = JSON.stringify({ success: true, patternsExtracted: 42, patternsAfterDedup: 30, statistics: { compression_percentage: 28.6 }, processingTime: 12.34, message: 'x' })
  expect(bootstrapReport(ok)).toBe('Bootstrap done: 42 patterns extracted, 30 after dedup, compression 28.6%, 12.3 s')
  expect(bootstrapReport(JSON.stringify({ success: true, patternsExtracted: 5, patternsAfterDedup: 5 }))).toBe('Bootstrap done: 5 patterns extracted')
  expect(bootstrapReport(JSON.stringify({ success: true, patternsExtracted: 0, message: 'No patterns found in codebase' }))).toBe('Bootstrap done: no patterns found')
  expect(bootstrapReport(JSON.stringify({ success: false, message: 'quota' }))).toBe('Bootstrap failed: quota')
  expect(bootstrapReport('not json')).toBe(undefined)
  expect(bootstrapReport('[1]')).toBe(undefined)
  expect(bootstrapReport('{}')).toBe(undefined)
  expect(reportLine('bootstrap', ok)).toContain('42 patterns')
  expect(reportLine('unknown', ok)).toBe(undefined)
})

test('the run (--approved) answers with the ONE readable line, not the raw JSON; other commands keep the raw stdout', async ($, on) => {
  const raw = JSON.stringify({ success: true, patternsExtracted: 42, patternsAfterDedup: 30, processingTime: 3, message: 'Playbook initialized successfully' })
  const h = host(on, { cli: a => status(1)(a) ?? (a[0] === 'bootstrap' ? { stdout: raw } : a[0] === 'learn' ? { stdout: '{"stored":true}' } : undefined), git: gitStub(50) })
  await start($)
  const t = await run($, 'docs-only --approved')
  expect(cliRuns(h, 'bootstrap').length).toBe(1)
  expect(t).toContain('done')
  expect(t).toContain('Bootstrap done: 42 patterns extracted, 30 after dedup, 3.0 s')
  expect(t).not.toContain('"patternsExtracted"')
  const l = (await $.command.run({ command: 'ace-learn', args: 'a lesson --approved', origin: { kind: "composer" } } as any)).text as string
  expect(l).toContain('{"stored":true}')
})

test('an unparseable bootstrap stdout is not shown (the program\'s lines name the folder): one plain line instead', async ($, on) => {
  host(on, { cli: a => status(1)(a) ?? (a[0] === 'bootstrap' ? { stdout: 'plain output' } : undefined), git: gitStub(50) })
  await start($)
  const t = await run($, 'docs-only --approved')
  expect(t).toContain('result not readable')
  expect(t).not.toContain('plain output')
})

// ---- the cleaned copy (io/bootstrap_copy.ts); the real program against a local listener: tests/test_bootstrap_copy.py
const PW = 'PLANTpw7f3k9q'
const FN = (body: string) => `export async function f() {\n  try {\n${body}\n  } catch (e) {\n    throw e\n  }\n}\n`
const PROJ: Record<string, string> = {
  [`${CWD}/src/a.js`]: FN(`    const password = "${PW}"`), [`${CWD}/src/b.ts`]: FN('    await g()'), [`${CWD}/src/c.py`]: 'password = "x"',
  [`${CWD}/.env`]: `K=${PW}`, [`${CWD}/credentials.json`]: `{"k":"${PW}"}`, [`${CWD}/node_modules/x/i.js`]: FN('x'),
  [`${CWD}/docs/a.md`]: '# A', [`${CWD}/docs/1/2/3/deep.md`]: '# too deep', [`${CWD}/README.md`]: '# R', [`${CWD}/package.json`]: '{}',
  [`${CWD}/src/ctl.js`]: FN(`    const m = "\x1b[31K"; const password = "${PW}"`),
}
const OK = JSON.stringify({ success: true, patternsExtracted: 3, patternsAfterDedup: 3 })
const copyOf = (h: any) => [...h.files.keys()].filter((k: string) => k.includes('/ace-boot-'))

test('the run: a private copy with only what the program reads, every text redacted; the program gets the copy, the mode, the ids and the guard; nothing stays', async ($, on) => {
  let snap: [string, string][] = [], argv: string[] = []
  const h: any = host(on, { files: PROJ, links: [`${CWD}/src/link.js`], git: gitStub(50),
    cli: a => status(1)(a) ?? (a[0] === 'bootstrap' ? (snap = copyOf(h).map((k: string) => [k, h.files.get(k)]), argv = a, { stdout: OK }) : undefined) })
  await start($)
  const t = await run($, 'local-files --approved')
  const rels = snap.map(([k]) => k.replace(/^.*\/ace-boot-[^/]+\/repo\//, '')).sort()
  expect(rels).toEqual(['README.md', 'docs/a.md', 'package.json', 'src/a.js', 'src/b.ts'])
  expect(snap.every(([, v]) => !v.includes(PW))).toBe(true)
  expect(flagOf(argv, '--mode')).toBe('local-files')
  expect(flagOf(argv, '--repo-path')).toMatch(/\/plugins\/data\/ace-inline\/tmp\/ace-boot-[^/]+\/repo$/)
  expect(flagOf(argv, '--project')).toBe(PRJ)
  const run1 = h.runs.find((r: any) => cliOf(r.argv)?.[0] === 'bootstrap')
  expect(run1.env.NODE_OPTIONS).toContain('/engine/net_guard.cjs')
  expect(run1.env.ACE_NET_ALLOW).toBe('https://ace-api.code-engine.app')
  expect(t).toContain('Bootstrap done: 3 patterns extracted')
  expect(t).toContain('5 files copied; left out: 1 links, 2 secrets names, 1 dot files or folders, 0 too large, 1 redaction failed')
  expect(t).toMatch(/[1-9]\d* values hidden/)
  expect(t).toContain('Network guard: only ace-api.code-engine.app allowed; count unknown.')  // the faked program loads no guard: unknown
  expect(copyOf(h)).toEqual([])
})

const STAY: [string, () => any][] = [
  ['a failing program', () => ({ cli: (a: string[]) => status(1)(a) ?? (a[0] === 'bootstrap' ? { exitCode: 1, stderr: 'boom' } : undefined) })],
  ['a thrown error while copying', () => ({ cli: status(1), beforeWrite: async (p: string) => { if (p.includes('/ace-boot-')) throw new Error('disk full') } })],
  ['an aborted run', () => ({ cli: (a: string[]) => status(1)(a) ?? (a[0] === 'bootstrap' ? { killed: true } : undefined) })],
]
for (const [name, mk] of STAY) test(`nothing stays on disk: ${name}`, async ($, on) => {
  const h: any = host(on, { files: PROJ, git: gitStub(50), ...mk() })
  await start($)
  const t = await run($, 'local-files --approved')
  expect(t).not.toContain('Bootstrap done')
  expect(copyOf(h)).toEqual([])
})

test('a 401 of the program: one plain line, login expired', async ($, on) => {
  host(on, { files: PROJ, git: gitStub(50), cli: a => status(1)(a) ?? (a[0] === 'bootstrap' ? { exitCode: 1, stderr: '{"error":{"message":"Bootstrap request failed: 401 Unauthorized"}}' } : undefined) })
  await start($)
  expect(await run($, 'local-files --approved')).toContain('login expired, please run /ace-login')
})

test('guard: a missing count file is "count unknown", never "no other host"; the answer names the allowed host', async ($, on) => {
  const h: any = host(on, { files: PROJ, git: gitStub(50), cli: a => status(1)(a) ?? (a[0] === 'bootstrap' ? { stdout: OK } : undefined) })
  await start($)
  const t = await run($, 'local-files --approved')
  expect(t).toContain('Network guard: only ace-api.code-engine.app allowed; count unknown.')
  expect(t).not.toContain('no other host')
  void h
})

test('sweep: a leftover older than an hour goes; a younger copy (another session) and a link stay', async ($, on) => {
  const T = `${HOME}/.claude/plugins/data/ace-inline/tmp`
  const h: any = host(on, { files: { ...PROJ, [`${T}/ace-boot-old/repo/a.js`]: 'x', [`${T}/ace-boot-young/repo/a.js`]: 'y' }, links: [`${T}/ace-boot-link`], git: gitStub(50),
    cli: a => status(1)(a) ?? (a[0] === 'bootstrap' ? { stdout: OK } : undefined) })
  h.mtime.set(`${T}/ace-boot-old`, 1_800_000_000_000 - 2 * 3_600_000)
  h.mtime.set(`${T}/ace-boot-young`, 1_800_000_000_000 - 60_000)
  await start($)
  await run($, 'local-files --approved')
  expect(h.files.has(`${T}/ace-boot-old/repo/a.js`)).toBe(false)
  expect(h.files.has(`${T}/ace-boot-young/repo/a.js`)).toBe(true)
  expect(h.runs.some((r: any) => r.argv.includes(`${T}/ace-boot-link`))).toBe(false)
})

test('a file left out for its size is named (project-relative, redacted); the new secrets names are never copied', async ($, on) => {
  const names = ['secret.txt', 'credential.yml', 'id_ed25519', 'id_ecdsa.pub', 'id_dsa', 'service-account-prod.json', 'a.jks', 'b.p8', 'c.p12', 'd.pfx', 'e.ppk', 'f.kdbx', 'g.gpg']
  let snap: string[] = []
  const h: any = host(on, { files: { ...PROJ, [`${CWD}/src/huge.js`]: 'x'.repeat(200_001), ...Object.fromEntries(names.map(n => [`${CWD}/src/${n}`, 'k'])) }, git: gitStub(50),
    cli: a => status(1)(a) ?? (a[0] === 'bootstrap' ? (snap = copyOf(h), { stdout: OK }) : undefined) })
  await start($)
  const t = await run($, 'local-files --approved')
  expect(t).toContain('1 too large (src/huge.js)')
  expect(t).toContain(`${2 + names.length} secrets names`)
  expect(snap.some(k => names.some(n => k.endsWith('/' + n)))).toBe(false)
})

test('a failing program: one closed error word, never its text', async ($, on) => {
  host(on, { files: PROJ, git: gitStub(50), cli: a => status(1)(a) ?? (a[0] === 'bootstrap' ? { exitCode: 1, stderr: 'Server error (502): /secret/path/of/the/folder' } : undefined) })
  await start($)
  const t = await run($, 'local-files --approved')
  expect(t).toContain('failed (exit 1, server error)')
  expect(t).not.toContain('/secret/path')
})

// C744: the secret shapes of the brief, all invented, in the files the program reads.
const C744: [string, string, string][] = [
  ['a password key', 'password=Hunter2-invented-0000', 'Hunter2-invented-0000'],
  ['an AWS-like key id', 'const id = "AKIAINVENTED0000TEST"', 'AKIAINVENTED0000TEST'],
  ['a PEM private key', '-----BEGIN RSA PRIVATE KEY-----\nMIIEinventedBODYinventedBODY0000\n-----END RSA PRIVATE KEY-----', 'MIIEinventedBODY'],
  ['URL userinfo', 'const url = "postgres://user:invented-pg-0000@host/db"', 'invented-pg-0000'],
  ['a .env line', 'DB_PASSWORD=invented-env-0000', 'invented-env-0000'],
]
for (const [label, value, secret] of C744) {
  test(`C744 copy: ${label} in a source file and a doc never reaches the copy; an ordinary file is copied unchanged`, async ($, on) => {
    let snap: [string, string][] = []
    const files = { ...PROJ, [`${CWD}/src/a.js`]: FN(`    // ${value.split('\n').join('\n    // ')}`), [`${CWD}/docs/a.md`]: `# Setup\n\n${value}\n` }
    const h: any = host(on, { files, git: gitStub(50),
      cli: a => status(1)(a) ?? (a[0] === 'bootstrap' ? (snap = copyOf(h).map((k: string) => [k, h.files.get(k)]), { stdout: OK }) : undefined) })
    await start($)
    await run($, 'local-files --approved')
    expect(snap.length).toBeGreaterThan(0)
    expect(snap.filter(([, v]) => v.includes(secret)).map(([k]) => k)).toEqual([])
    expect(snap.find(([k]) => k.endsWith('/repo/src/b.ts'))?.[1]).toBe(FN('    await g()'))
  })
}

// C744: a value only in a copied file's own path (a file name, a folder name) never reaches the copy: each name the shared cleaning changes
// is copied under its cleaned form (content cleaned as always), named in the result in that form; ordinary names stay as they are.
test('C744 copy: a value in a file or folder name is copied under its cleaned name, named in the result; ordinary names unchanged', async ($, on) => {
  let snap: string[] = []
  const files = { ...PROJ, [`${CWD}/docs/password=Hunter2-invented-0000.md`]: '# notes', [`${CWD}/src/AKIAINVENTED0000TEST/k.js`]: FN('    await k()'),
    [`${CWD}/src/sk-SK-translations.ts`]: FN('    await t()') }
  const h: any = host(on, { files, git: gitStub(50),
    cli: a => status(1)(a) ?? (a[0] === 'bootstrap' ? (snap = copyOf(h).map((k: string) => k.replace(/^.*\/ace-boot-[^/]+\/repo\//, '')), { stdout: OK }) : undefined) })
  await start($)
  const t = await run($, 'local-files --approved')
  expect(snap.filter(k => /Hunter2-invented-0000|AKIAINVENTED0000TEST/.test(k))).toEqual([])
  expect(snap).toContain('src/b.ts')
  expect(snap.length).toBe(8)  // the 5 ordinary files and the 3 renamed ones: nothing left out for its name
  expect(t).toMatch(/3 names cleaned \(.*docs\/password=\[redacted.*\)/)
  expect(t).toContain('left out: 0 links, 2 secrets names')
  expect(JSON.stringify(h.runs.map((r: any) => r.argv)) + t).not.toMatch(/Hunter2-invented-0000|AKIAINVENTED0000TEST/)
})

// C744: the walk's entry cap is said in the result (count and a plain line), never a silent stop; a small injected cap, not 20,000 files
test('C744 walk cap: past the cap the walk stops and the result says so', async () => {
  const fake: any = { fs: { list: async (d: string) => d === '/r' ? ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'].map(name => ({ name, kind: 'file', size: 10 })) : [],
    read: async () => FN('    await g()') } }
  const plan = await planCopy(fake, '/r', 50, 3)
  expect(plan.files.map((f: any) => f.rel)).toEqual(['a.ts', 'b.ts', 'c.ts'])
  expect(leftLine(plan)).toContain('Walk stopped after 3 entries: the rest of the project was not read.')
  expect(leftLine(await planCopy(fake, '/r', 50, 10))).not.toContain('Walk stopped')
})

// C744: a key word in a FOLDER name and the value in the FILE name is read as one (the output path, its segments as words): the file is
// copied under a neutral name, named in the result; per-segment cleaning alone missed it.
test('C744 copy: a key word in the folder and the value in the file name never reach the copy', async ($, on) => {
  let snap: string[] = []
  const files = { ...PROJ, [`${CWD}/src/password/Hunter2-invented-0000.ts`]: FN('    await p()'), [`${CWD}/src/auth/password/reset.ts`]: FN('    await r()') }
  const h: any = host(on, { files, git: gitStub(50),
    cli: a => status(1)(a) ?? (a[0] === 'bootstrap' ? (snap = copyOf(h).map((k: string) => k.replace(/^.*\/ace-boot-[^/]+\/repo\//, '')), { stdout: OK }) : undefined) })
  await start($)
  const t = await run($, 'local-files --approved')
  expect(snap.filter(k => k.includes('Hunter2-invented-0000'))).toEqual([])
  expect(snap).toContain('src/auth/password/reset.ts')  // an ordinary path stays as it is
  expect(snap).toContain('src/password/[redacted].ts')  // C744: the extension stays
  expect(t).toMatch(/1 names cleaned \(src\/password\/\[redacted\]\.ts\)/)
  expect(JSON.stringify(h.runs.map((r: any) => r.argv)) + t).not.toContain('Hunter2-invented-0000')
})
test('C744 copy: a value in a middle folder after a key word folder never reaches the copy (the value folder is the one renamed)', async ($, on) => {
  let snap: string[] = []
  const files = { ...PROJ, [`${CWD}/src/password/Hunter2-invented-0000/index.ts`]: FN('    await i()') }
  const h: any = host(on, { files, git: gitStub(50),
    cli: a => status(1)(a) ?? (a[0] === 'bootstrap' ? (snap = copyOf(h).map((k: string) => k.replace(/^.*\/ace-boot-[^/]+\/repo\//, '')), { stdout: OK }) : undefined) })
  await start($)
  const t = await run($, 'local-files --approved')
  expect(snap.filter(k => k.includes('Hunter2-invented-0000'))).toEqual([])
  expect(snap).toContain('src/password/[redacted]/index.ts')
  expect(t).not.toContain('Hunter2-invented-0000')
})

// C744: the history modes are OFF. ace-cli's history mode reads the real project folder (git log subjects, author names, numstat names incl.
// a renamed file's old name, git show added lines, its project DNA of the folder), which no scan here covers in full: a value in a commit
// body, author, removed or context line, old name, older commit, other branch, tag, note or stash would not stop it. So history is never
// read and never sent; the preview claims nothing about history.
const histRuns = (h: any) => h.runs.filter((r: any) => r.argv[0] === 'git' && (r.argv.includes('log') || r.argv.includes('show')))
test('C744 history off: git-history is refused with one plain line; nothing runs, the history is never read', async ($, on) => {
  const h: any = host(on, { files: PROJ, git: gitStub(50), cli: a => status(1)(a) ?? (a[0] === 'bootstrap' ? { stdout: OK } : undefined) })
  await start($)
  const t = await run($, 'git-history') + await run($, 'git-history --approved')
  expect(t).toContain('ACE: git-history is off')
  expect(cliRuns(h, 'bootstrap').length).toBe(0)
  expect(histRuns(h).length).toBe(0)
})
for (const args of ['hybrid', 'both', ''] as const) test(`C744 history off: ${args || 'no mode'} runs only the files part on the copy and says the history part is off`, async ($, on) => {
  const h: any = host(on, { files: PROJ, git: gitStub(50), cli: a => status(1)(a) ?? (a[0] === 'bootstrap' ? { stdout: OK } : undefined) })
  await start($)
  const preview = await run($, args)
  const t = await run($, `${args} --approved`.trim())
  expect(preview).toContain('History part: off')
  expect(preview).not.toMatch(/scan found no value|go to the ACE server as they are/)
  expect(t).toContain('History part: off')
  expect(cliRuns(h, 'bootstrap').map((r: any) => [flagOf(cliOf(r.argv)!, '--mode'), flagOf(cliOf(r.argv)!, '--repo-path')!.includes('/ace-boot-')])).toEqual([['local-files', true]])
  expect(histRuns(h).length).toBe(0)
})

// C744: a renamed file KEEPS its extension, so the program still reads it as what it is ('token=[redacted].tsx', not 'token=[redacted]')
test('C744 copy: a file renamed for a value in its name keeps its extension', async ($, on) => {
  let snap: string[] = []
  const files = { ...PROJ, [`${CWD}/docs/password=Hunter2-invented-0000.md`]: '# notes', [`${CWD}/src/app/token=Hunter2-invented-0000.tsx`]: FN('    await t()'),
    [`${CWD}/src/sk-SK-translations.ts`]: FN('    await s()'), [`${CWD}/src/password/Hunter2-invented-0000.ts`]: FN('    await p()') }
  const h: any = host(on, { files, git: gitStub(50),
    cli: a => status(1)(a) ?? (a[0] === 'bootstrap' ? (snap = copyOf(h).map((k: string) => k.replace(/^.*\/ace-boot-[^/]+\/repo\//, '')), { stdout: OK }) : undefined) })
  await start($)
  await run($, 'local-files --approved')
  expect(snap).toContain('docs/password=[redacted].md')
  expect(snap.filter(k => k.startsWith('src/app/'))).toEqual(['src/app/token=[redacted].tsx'])
  expect(snap).toContain('src/[redacted].ts')
  expect(snap).toContain('src/password/[redacted].ts')
  expect(snap.filter(k => k.includes('Hunter2-invented-0000'))).toEqual([])
})

// C744 review of 0cbd6cb3: only an extension on a closed list is re-added (a tail like '.Hunter2abc' is part of the value), and "names cleaned"
// counts copied files only (a renamed file the program does not read, or a folder, is not listed)
test('C744 copy: no secret tail comes back as an extension; names cleaned lists copied files only', async ($, on) => {
  let snap: string[] = []
  const files = { ...PROJ, [`${CWD}/docs/password=Hunter2abc0.md`]: '# a', [`${CWD}/src/token=Hunter2-invented-0000.Zq9xK7wP`]: 'x', [`${CWD}/src/AKIAINVENTED0000TEST/k.js`]: FN('    await k()') }
  const h: any = host(on, { files, git: gitStub(50),
    cli: a => status(1)(a) ?? (a[0] === 'bootstrap' ? (snap = copyOf(h).map((k: string) => k.replace(/^.*\/ace-boot-[^/]+\/repo\//, '')), { stdout: OK }) : undefined) })
  await start($)
  const t = await run($, 'local-files --approved')
  expect(JSON.stringify(snap) + t).not.toMatch(/Hunter2|Zq9xK7wP|AKIAINVENTED/)
  const listed = /(\d+) names cleaned \(([^)]*)\)/.exec(t)
  expect(listed && listed[2]!.split(', ').every(n => snap.includes(n))).toBe(true)
})

// C744: the same key-word folder check in the copy: a value segment after 'token/' / 'api_key/' gets a neutral name (closed-list extension kept)
test('C744 copy: a key-word folder followed by a value segment; ordinary names under key-word folders unchanged', async ($, on) => {
  let snap: string[] = []
  const files = { ...PROJ, [`${CWD}/src/token/Hunter2-invented-0000/x.ts`]: FN('    await x()'), [`${CWD}/src/api_key/Hunter2-invented-0000.ts`]: FN('    await y()'),
    [`${CWD}/src/auth/password/reset.ts`]: FN('    await r()'), [`${CWD}/src/token/index.ts`]: FN('    await i()') }
  const h: any = host(on, { files, git: gitStub(50),
    cli: a => status(1)(a) ?? (a[0] === 'bootstrap' ? (snap = copyOf(h).map((k: string) => k.replace(/^.*\/ace-boot-[^/]+\/repo\//, '')), { stdout: OK }) : undefined) })
  await start($)
  const t = await run($, 'local-files --approved')
  expect(JSON.stringify(snap) + t).not.toContain('Hunter2-invented-0000')
  expect(snap).toContain('src/auth/password/reset.ts')
  expect(snap).toContain('src/token/index.ts')
  expect(snap.some(k => /^src\/token\/\[redacted\][^/]*\/\[redacted\]\.ts$/.test(k))).toBe(true)  // label rule: 'x' is no harmless word
  expect(snap.some(k => /^src\/api_key\/\[redacted\][^/]*\.ts$/.test(k))).toBe(true)
})

// C744 label rule in the copy: a value below a secret label at any depth (or in the label's own name) never reaches the copy; harmless names stay
test('C744 planCopy label rule: values at or below a label are renamed; harmless names under labels stay', async () => {
  const files = ['src/password/prod/eu/Zk7Qm2Xv9Tb4.ts', 'src/secrets/lowercasevalue.ts', 'src/token-9876543210.ts', 'src/keys/Wq2Zm8Xt5Vb1.ts', 'src/password/reset.ts', 'src/token/index.ts', 'src/auth/login.ts']
  const tree: Record<string, Set<string>> = {}
  for (const f of files) { const s = f.split('/'); for (let i = 0; i < s.length; i++) { const d = '/r' + (i ? '/' + s.slice(0, i).join('/') : ''); (tree[d] ??= new Set()).add(s[i]!) } }
  const fake: any = { fs: { list: async (d: string) => [...(tree[d] ?? [])].map(name => ({ name, kind: tree[`${d}/${name}`] ? 'dir' : 'file', size: 10 })), read: async () => FN('    await g()') } }
  const rels = (await planCopy(fake, '/r', 50)).files.map((f: any) => f.rel)
  expect(rels.filter((r: string) => /Zk7Qm2Xv9Tb4|lowercasevalue|9876543210|Wq2Zm8Xt5Vb1/.test(r))).toEqual([])
  for (const keep of ['src/password/reset.ts', 'src/token/index.ts', 'src/auth/login.ts']) expect(rels).toContain(keep)
})
