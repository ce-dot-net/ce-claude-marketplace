// 8.2.0 /ace-bootstrap: both argument forms, validated passthrough, a short facts preview (argv-only git), the honest warning about
// what leaves the machine, and ONE readable result line after the CLI run (report formatter chosen by name).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { parseBootstrapArgs } from '../lib/bootstrap_args.ts'
const SUBJ = '\x1eACE-SUBJECT\x1e', COMMIT = '\x1eACE-COMMIT\x1e'  // io/bootstrap_copy.ts SUBJ / COMMIT (literal: the red run uses the code before them)
import { bootstrapReport, reportLine } from '../lib/reports.ts'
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

test('nothing given: the mode is always passed (hybrid, the program\'s own default), no --thoroughness; both forms reach the CLI', async ($, on) => {
  const h = host(on, { cli: status(7), git: gitStub(50) })
  await start($)
  const t = await run($)
  expect(t).toContain('mode hybrid')
  const a = h.pending().argv
  expect(a[0]).toBe('bootstrap')
  expect(flagOf(a, '--mode')).toBe('hybrid')
  expect(a).not.toContain('--thoroughness')
  expect(flagOf(a, '--repo-path')).toBe(CWD)
  expect(flagOf(a, '--project')).toBe(PRJ)
  await run($, 'docs-only light')
  const p = h.pending().argv
  expect(p.slice(p.indexOf('--mode'), p.indexOf('--mode') + 4)).toEqual(['--mode', 'docs-only', '--thoroughness', 'light'])
  await run($, '--mode git-history --thoroughness deep --commit-limit 250 --days-back 60 --max-files 10')
  const b = h.pending().argv
  expect([flagOf(b, '--mode'), flagOf(b, '--thoroughness'), flagOf(b, '--commit-limit'), flagOf(b, '--days-back'), flagOf(b, '--max-files')]).toEqual(['git-history', 'deep', '250', '60', '10'])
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

test('the preview names the cleaned copy for hybrid, both, local-files, the unset default and docs-only; the history modes say diffs go as they are', async ($, on) => {
  host(on, { cli: status(0), git: gitStub(50) })
  await start($)
  for (const m of ['hybrid', 'both', 'local-files', '', 'docs-only']) {
    const t = await run($, m)
    expect([m, t.includes('private cleaned copy'), t.includes('unredacted')]).toEqual([m, true, false])
    expect(t).toContain('files copied')
  }
  expect(await run($, 'docs-only')).toContain('docs only')
  const g = await run($, 'git-history')
  expect(g).toContain('diffs')
  expect(g).toContain('no value found')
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
  [`${CWD}/src/ctl.js`]: FN(`    const m = "\x1b[31m"; const password = "${PW}"`),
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

test('history modes: a value in the window: git-history is refused whole; hybrid, both and no mode run only the files part, with the count', async ($, on) => {
  const dirty = (argv: string[]) => argv.includes('show') ? SUBJ + 'fix login\n' + 'diff --git a/a b/a\n@@ -0,0 +1 @@\n+const password = "hunter2xyz"\n' : argv.includes('log') ? `${COMMIT}a1b2c3d4e5f6a7b8\na\0` : gitStub(50)(argv)
  const h: any = host(on, { files: PROJ, git: dirty, cli: a => status(1)(a) ?? (a[0] === 'bootstrap' ? { stdout: OK } : undefined) })
  await start($)
  for (const m of ['hybrid', 'both', 'git-history', '']) {
    const t = await run($, `${m} --approved`)
    expect([m, /[1-9]\d* values in the history of the window; history mode not started/.test(t)]).toEqual([m, true])
  }
  expect(cliRuns(h, 'bootstrap').map((r: any) => flagOf(cliOf(r.argv)!, '--mode'))).toEqual(['local-files', 'local-files', 'local-files'])
})

test('a clean history: hybrid runs local-files on the copy, then git-history on the project; git log argv-only in the same window', async ($, on) => {
  const h: any = host(on, { files: PROJ, git: gitStub(50), cli: a => status(1)(a) ?? (a[0] === 'bootstrap' ? { stdout: OK } : undefined) })
  await start($)
  await run($, 'hybrid --days-back 14 --approved')
  const b = cliRuns(h, 'bootstrap').map((r: any) => [flagOf(cliOf(r.argv)!, '--mode'), flagOf(cliOf(r.argv)!, '--repo-path')!.includes('/ace-boot-')])
  expect(b).toEqual([['local-files', true], ['git-history', false]])
  expect(h.runs.some((r: any) => r.argv[0] === 'git' && r.argv.includes('log') && r.argv.includes('--since=16 days ago'))).toBe(true)  // two days more than passed
})

// ---- fix round: the history scan reads what the program reads (the call WITHOUT a mode = hybrid)
const H1 = 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0', H2 = 'b1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0'
const hunk = (lines: string) => `diff --git a/db.js b/db.js\nnew file mode 100644\n--- /dev/null\n+++ b/db.js\n@@ -0,0 +1,3 @@\n${lines}`
const SHOWS: Record<string, string> = {
  'a value in a commit subject': SUBJ + 'fix login with password hunter2xyzq\n' + hunk('+const n = 1\n'),
  'a value in an added line of an old commit': SUBJ + 'add db\n' + hunk('+const token = "abcDEF123456ghiJKL"\n+x\n'),
  'a value in a file deleted since': SUBJ + 'add old config loader\n' + hunk('+module.exports = { apiKey: "sk_live_ZQ8wLm3pXv7tR2nB" }\n'),
  'a two-line value (key on one line, value on the next)': SUBJ + 'add db\n' + hunk('+const password =\n+  "Hq7zLm2pXw9vT4"\n'),
  "a merge commit's combined diff": SUBJ + 'Merge branch x\n\ndiff --cc a.js\nindex 1,2..3\n--- a/a.js\n+++ b/a.js\n@@@ -1,1 -1,1 +1,2 @@@\n  x\n++const secret = "Zq8wLm3pXv7tR2"\n',
  'an added line that starts with ++': SUBJ + 'add loop\n' + hunk('+++i; const token = "abcDEF123456ghiJKL"\n'),
}
const LOG = (names = 'db.js') => `${COMMIT}${H1}\nsrc/a.js\0\0${COMMIT}${H2}\n${names}\0`
const histGit = (show: string, names?: string) => (argv: string[]) => argv.includes('show') ? (argv.includes(H2) ? show : SUBJ + 'clean subject\n' + hunk('+const n = 2\n'))
  : argv.includes('log') ? LOG(names) : gitStub(50)(argv)
const OK2 = (h: any) => (a: string[]) => status(1)(a) ?? (a[0] === 'bootstrap' ? (h.files.set(h.runs[h.runs.length - 1].env.ACE_NET_GUARD_OUT, '{"refused":0,"hosts":[],"loaded":true}'), { stdout: OK }) : undefined)
for (const [name, show] of Object.entries(SHOWS)) test(`no mode: ${name} stops the history part with one line; the files part on the copy runs and its result is shown`, async ($, on) => {
  const h: any = host(on, { files: PROJ, git: histGit(show), cli: a => OK2(h)(a) })
  await start($)
  const t = await run($, '--approved')
  expect(t).toMatch(/History part: [1-9]\d* values in the history of the window; history mode not started\./)
  expect(cliRuns(h, 'bootstrap').map((r: any) => flagOf(cliOf(r.argv)!, '--mode'))).toEqual(['local-files'])
  expect(t).toContain('Bootstrap done: 3 patterns extracted')
  expect(t).not.toMatch(/hunter2|abcDEF|Hq7z|Zq8w|sk_live/)
})

test('no mode, a clean window: both parts run and BOTH results are shown; the program gets the window explicitly; the scan reads one day more, the same limit, git show per commit', async ($, on) => {
  const h: any = host(on, { files: PROJ, git: histGit(SUBJ + 'clean\n' + hunk('+const n = 3\n')), cli: a => OK2(h)(a) })
  await start($)
  const t = await run($, '--approved')
  expect(t).toContain('Files part: Bootstrap done: 3 patterns extracted')
  expect(t).toContain('History part: Bootstrap done: 3 patterns extracted')
  const gh = cliRuns(h, 'bootstrap').map((r: any) => cliOf(r.argv)!).find((a: string[]) => flagOf(a, '--mode') === 'git-history')!
  expect([flagOf(gh, '--days-back'), flagOf(gh, '--commit-limit')]).toEqual(['90', '500'])
  const logs = h.runs.filter((r: any) => r.argv[0] === 'git' && r.argv.includes('log') && r.argv.includes('--name-only'))
  expect(logs.length).toBe(1)  // ONE scan for the preview and the run (the run reuses it: same HEAD, same window)
  expect([logs[0].argv.includes('--since=92 days ago'), logs[0].argv[logs[0].argv.indexOf('-n') + 1], logs[0].argv.includes('--no-show-signature')]).toEqual([true, '500', true])
  expect(h.runs.filter((r: any) => r.argv[0] === 'git' && r.argv.includes('show')).map((r: any) => r.argv[r.argv.length - 1])).toEqual([H1, H2])  // N show calls for N commits
})

test('git-history by name with a value: refused whole, nothing runs', async ($, on) => {
  const h: any = host(on, { files: PROJ, git: histGit(SHOWS['a value in a commit subject']!), cli: a => OK2(h)(a) })
  await start($)
  expect(await run($, 'git-history --approved')).toMatch(/values in the history of the window; history mode not started/)
  expect(cliRuns(h, 'bootstrap').length).toBe(0)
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

// ---- last round: the preview's scan binds the run; the subject behind a marker; file names; the program's own join
test("the preview's stop binds: the history turns clean (a new HEAD) before the run, the history still does not run", async ($, on) => {
  let dirty = true, head = 'abc123'
  const git = (argv: string[]) => argv.includes('rev-parse') && argv.includes('HEAD') && !argv.includes('--abbrev-ref') ? head + '\n'
    : histGit(dirty ? SHOWS['a value in a commit subject']! : SUBJ + 'clean\n' + hunk('+const n = 3\n'))(argv)
  const h: any = host(on, { files: PROJ, git, cli: a => OK2(h)(a) })
  await start($)
  expect(await run($, '')).toContain('Only the files part runs')
  expect(flagOf(h.pending().argv, '--mode')).toBe('local-files')
  dirty = false; head = 'def456'
  const ui = await $.ui.mount(BAND); await ui.press({ key: 'confirm' }); for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 2)); await ui.unmount()  // the button runs the STORED pending
  expect(cliRuns(h, 'bootstrap').map((r: any) => flagOf(cliOf(r.argv)!, '--mode'))).toEqual(['local-files'])
})
const BAND = { plugin: 'ace', component: 'AbovePrompt', surface: 'terminal', props: { hasSurvey: false, isCollapsed: false, isWorking: false, bodyRows: 10, bodyColumns: 120 } } as any

for (const [name, show, names] of [
  ['signature lines before the subject', 'gpg: Signature made Mon\ngpg: Good signature from "x"\n' + SUBJ + 'fix login with password hunter2xyzq\n' + hunk('+const n = 1\n'), undefined],
  ['a value only in a file name', SUBJ + 'add notes\n' + hunk('+const n = 1\n'), 'config/password=hunter2xyzq.txt'],
  ['an e-mail address only in a file name', SUBJ + 'add notes\n' + hunk('+const n = 1\n'), 'notes/jane.doe@acme-corp.de.txt'],
  ["a value adjacent only in the program's join of a combined diff", SUBJ + 'Merge branch y\n\ndiff --cc a.js\n--- a/a.js\n+++ b/a.js\n@@@ -1,1 -1,1 +1,2 @@@\n+-const password =\n++  "Hq7zLm2pXw9vT4"\n', undefined],
] as const) test(`no mode: ${name} stops the history part`, async ($, on) => {
  const h: any = host(on, { files: PROJ, git: histGit(show, names), cli: a => OK2(h)(a) })
  await start($)
  const t = await run($, '--approved')
  expect(t).toMatch(/History part: [1-9]\d* values in the history of the window/)
  expect(cliRuns(h, 'bootstrap').map((r: any) => flagOf(cliOf(r.argv)!, '--mode'))).toEqual(['local-files'])
})

test('a show without the subject marker is an unread history: refused, never read as clean', async ($, on) => {
  const h: any = host(on, { files: PROJ, git: histGit('no marker here\n' + hunk('+const n = 1\n')), cli: a => OK2(h)(a) })
  await start($)
  expect(await run($, '--approved')).toContain('History part: The history of the window could not be scanned completely')
  expect(cliRuns(h, 'bootstrap').map((r: any) => flagOf(cliOf(r.argv)!, '--mode'))).toEqual(['local-files'])
})
