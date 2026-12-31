// 8.4.16: a child that dies by SIGSEGV / SIGABRT (exit 139 / 134) after the server answered ended as "Search failed or returned no
// results" (a better-sqlite3 module built for another Node; the CLI cannot be changed). Now the line says what died and what repairs it;
// no CLI fallback after an engine crash, no unpinned re-run after a CLI crash; any other failure keeps its old line. The repair itself
// is the installer's (tests/test_cli_abi_crash.py); the doctor shows its status line.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, PROOT, host, submit } from './helpers.ts'
import { crashCode, crashed, crashMessage } from '../io/spawn.ts'
import { crashAnsweredLine } from '../io/health.ts'

const ENGINE = { [`${PROOT}/engine/search.js`]: '' }
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
const line = (h: any, re: RegExp) => h.logs.find((l: string) => re.test(l))
const CRASH = (n: number) => `ACE's local client crashed (exit ${n}). If it keeps happening, run /ace-install-cli: it repairs the native module.`

test('crashCode: only SIGSEGV / SIGABRT (139, 134, -11, -6, names) are a native crash; nothing else is relabelled', () => {
  for (const [r, c] of [[{ exitCode: 139 }, 139], [{ exitCode: 134 }, 134], [{ exitCode: -11 }, 139], [{ exitCode: -6 }, 134], [{ exitCode: null, signal: 'SIGSEGV' }, 139], [{ exitCode: null, signal: 'SIGABRT' }, 134]] as const) expect(crashCode(r)).toBe(c)
  for (const r of [{ exitCode: 0 }, { exitCode: 1 }, { exitCode: 3 }, { exitCode: 132 }, { exitCode: 143 }, { exitCode: -9 }, { exitCode: null, signal: 'SIGKILL' }, { exitCode: null }]) expect([r, crashed(r)]).toEqual([r, false])
  expect(crashMessage(139)).toBe(CRASH(139))
})

test('engine exit 139: the crash line (never "no results"), no ace-cli fallback; the next search spawns again (nothing is suppressed)', async ($, on) => {
  let engine = 0, cli = 0
  const h = host(on, { files: ENGINE, engine: () => (engine++, engine === 1 ? { exitCode: 139 } : { stdout: S8 }), search: () => (cli++, { stdout: S8 }) })
  await start($)
  await submit($)
  expect(line(h, /local client/)).toBe('❌ [ACE] ' + CRASH(139))
  expect(h.logs.some((l: string) => /no results/.test(l))).toBe(false)
  expect(cli).toBe(0)
  expect(h.rows().find((r: any) => r.error === 'native_crash')?.stderr_chars).toBeGreaterThan(0)  // C744: the length, never the text ('exit 139')
  await submit($, 'second prompt, search must run again please')
  expect(engine).toBe(2)
})

test('engine exit 134 (SIGABRT) is named with its own code', async ($, on) => {
  const h = host(on, { files: ENGINE, engine: () => ({ exitCode: 134 }) })
  await start($)
  await submit($)
  expect(line(h, /local client/)).toContain('(exit 134)')
})

test('CLI path: a crash of the pinned search is ONE spawn (no unpinned re-run)', async ($, on) => {
  let cli = 0
  const h = host(on, { search: () => (cli++, { exitCode: 139 }) })
  await start($)
  await submit($)
  expect(cli).toBe(1)
  expect(line(h, /local client/)).toContain('(exit 139)')
})

test('CLI path: a crash of the unpinned RE-RUN is classified too, never "no results"', async ($, on) => {
  const h = host(on, { search: (argv: string[]) => argv.includes('--pin-session') ? { exitCode: 0, stdout: '' } : { exitCode: 139 } })
  await start($)
  await submit($)
  expect(line(h, /local client/)).toContain('(exit 139)')
  expect(h.logs.some((l: string) => /no results/.test(l))).toBe(false)
})

test('another failing exit (143, 132) keeps the old line: it is not a native crash', async ($, on) => {
  const h = host(on, { search: () => ({ exitCode: 143 }) })
  await start($)
  await submit($)
  expect(h.logs.some((l: string) => /Search failed or returned no results/.test(l))).toBe(true)
  expect(line(h, /local client/)).toBeUndefined()
})

test('doctor shows the installer status line for the native module', async ($, on) => {
  host(on, { installer: (a: string[]) => a.includes('--status') ? { state: 'ok', detail: '4.4.7', sqlite: 'off (abi mismatch (exit 139, module does not match Node v22.14.0); repair starts at the next session; /ace-install-cli runs it now)' } : { state: 'ok', detail: '' } })
  await start($)
  const t = (await $.command.run({ command: 'ace-doctor', args: '', origin: { kind: 'composer' } } as any)).text as string
  expect(t).toContain('SQLite cache: off (abi mismatch (exit 139, module does not match Node v22.14.0)')
})

// ---- the segfault can come AFTER the complete answer (seen in the field: 36 rows on stdout, then exit 139) ----
const noCrashLine = (h: any) => expect(h.logs.some((l: string) => /local client/.test(l) || /no results/.test(l))).toBe(false)
const injected = (res: any) => JSON.stringify(res).includes('ace-patterns')
const noted = (h: any) => h.rows().filter((r: any) => r.event === 'native_crash_after_answer')

test('engine: exit 139 AFTER a complete answer: the rows are used, no crash line, the crash is logged (once)', async ($, on) => {
  let cli = 0
  const h = host(on, { files: ENGINE, engine: () => ({ exitCode: 139, stdout: S8 }), search: () => (cli++, { stdout: S8 }) })
  await start($)
  const res = await submit($)
  expect(injected(res)).toBe(true)
  noCrashLine(h)
  expect(cli).toBe(0)
  expect(noted(h).map((r: any) => [r.exit_code, r.engine])).toEqual([[139, 'lib']])
})

for (const [name, out] of [['TRUNCATED', S8.slice(0, 300)], ['EMPTY', '']] as const) test(`engine: exit 139 + ${name} stdout: the crash line, nothing noted`, async ($, on) => {
  const h = host(on, { files: ENGINE, engine: () => ({ exitCode: 139, stdout: out }) })
  await start($)
  await submit($)
  expect(line(h, /local client/)).toContain('(exit 139)')
  expect(noted(h).length).toBe(0)
})

test('engine: exit 139 + an answer with an error field is not an answer', async ($, on) => {
  const h = host(on, { files: ENGINE, engine: () => ({ exitCode: 139, stdout: JSON.stringify({ error: 'boom', similar_patterns: [] }) }) })
  await start($)
  await submit($)
  expect(line(h, /local client/)).toContain('(exit 139)')
})

test('exit 139 + an answer whose error key is falsy (null) is no complete answer: crash line', async ($, on) => {
  const h = host(on, { files: ENGINE, engine: () => ({ exitCode: 139, stdout: JSON.stringify({ error: null, similar_patterns: [] }) }) })
  await start($)
  await submit($)
  expect(line(h, /local client/)).toContain('(exit 139)')
})

test('CLI pinned: exit 139 after a complete answer = one normal result (no retry), logged', async ($, on) => {
  let cli = 0
  const h = host(on, { search: () => (cli++, { exitCode: 139, stdout: S8 }) })
  await start($)
  const res = await submit($)
  expect(cli).toBe(1)
  expect(injected(res)).toBe(true)
  noCrashLine(h)
  expect(noted(h).map((r: any) => [r.exit_code, r.engine])).toEqual([[139, 'cli']])
})

test('CLI unpinned re-run: exit 139 after a complete answer is used; truncated is the crash line', async ($, on) => {
  const pinned = (argv: string[]) => argv.includes('--pin-session')
  let h = host(on, { search: (argv: string[]) => pinned(argv) ? { exitCode: 0, stdout: '' } : { exitCode: 139, stdout: S8 } })
  await start($)
  const res = await submit($)
  expect(injected(res)).toBe(true)
  noCrashLine(h)
  expect(noted(h).length).toBe(1)
})

test('CLI unpinned re-run: exit 139 + truncated stdout is the crash line', async ($, on) => {
  const h = host(on, { search: (argv: string[]) => argv.includes('--pin-session') ? { exitCode: 0, stdout: '' } : { exitCode: 139, stdout: S8.slice(0, 200) } })
  await start($)
  await submit($)
  expect(line(h, /local client/)).toContain('(exit 139)')
})

test('doctor line: counts the logged crashes after an answer (the answer was used, repair pending)', async () => {
  const $ = { fs: { exists: async () => true }, process: { run: async (argv: string[]) => ({ exitCode: 0, stdout: argv.includes('-c') ? (String(argv[argv.length - 1]).endsWith('.1.jsonl') ? '1\n' : '2\n') : '' }) } }
  const l = await crashAnsweredLine($, '/logs')
  expect(l).toContain('local client ✗ crashed after answering 3 times (the answer was used); repair pending')
  expect(await crashAnsweredLine({ fs: { exists: async () => false }, process: { run: async () => ({ exitCode: 1, stdout: '' }) } }, '/logs')).toBeUndefined()
})
