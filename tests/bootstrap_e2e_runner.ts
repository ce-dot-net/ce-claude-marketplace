// Runs the mod's REAL /ace-bootstrap code (preview, then the confirmed run) on real disk with a minimal real `$`, for tests/test_bootstrap_copy.py.
// argv: <plugin root> <project root> <args>. env BOOT_ABORT=1: the program's spawn throws like a killed command. Prints {preview, toast, out}.
import { readdirSync, lstatSync, statSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { dirname } from 'node:path'
import { spawnSync } from 'node:child_process'

const [pluginRoot, root, args] = process.argv.slice(2) as [string, string, string]
const state = new Map<string, any>()
const $: any = {
  plugin: { root: pluginRoot, name: 'ace' },
  env: { get: async (n: string) => process.env[n] },
  clock: { now: async () => Date.now() },
  ui: { log: () => {} },
  state: { get: async (k: any) => ({ value: state.get(k.key) ?? null }), set: async (k: any, v: any) => { state.set(k.key, v) } },
  fs: {
    list: async (d: string) => readdirSync(d).map((name) => { const s = lstatSync(`${d}/${name}`); return { name, kind: s.isSymbolicLink() ? 'other' : s.isFile() ? 'file' : s.isDirectory() ? 'dir' : 'other', size: s.isFile() ? s.size : 0, mtimeMs: s.mtimeMs, isLink: s.isSymbolicLink() } }),
    read: async (p: string) => readFileSync(p, 'utf8'),
    exists: async (p: string) => existsSync(p),
    stat: async (p: string) => { const s = statSync(p); return { kind: s.isFile() ? 'file' : s.isDirectory() ? 'dir' : 'other', size: s.size, mtimeMs: s.mtimeMs } },
    write: async (p: string, t: string) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, t) },
  },
  process: {
    run: async (argv: string[], init: any = {}) => {
      if (process.env.BOOT_ABORT && argv.includes('bootstrap')) throw new Error('ace: $.process.run aborted: still running after timeoutMs')
      const r = spawnSync(argv[0]!, argv.slice(1), { input: init.stdin ?? '', env: { ...process.env, ...(init.env ?? {}) }, cwd: init.cwd, timeout: init.timeoutMs, encoding: 'utf8', maxBuffer: 64 << 20 })
      return { exitCode: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
    },
  },
}
const { bootstrapCmd } = await import(`${pluginRoot}/mod/commands/bootstrap.ts`)
const { execPending } = await import(`${pluginRoot}/mod/io/pending.ts`)
const c = { root, orgId: 'org_fake', projectId: 'prj_fake', bound: true }
const preview = await bootstrapCmd($, { c, args, cli: async () => ({ exitCode: 1, stdout: '', stderr: '' }) })
const p = state.get('pending')
const done = p ? await execPending($, c, p) : { toast: '', out: '' }
process.stdout.write(JSON.stringify({ preview, toast: done.toast, out: done.out }))
