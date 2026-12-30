// File I/O through `$`: process runner, rm, JSON/text reads, private (0600, atomic) writes via lib/sh.ts PRIVATE_WRITE_SH.
import { pyLoads } from '../lib/pyjson'
import { PRIVATE_APPEND_SH, PRIVATE_WRITE_SH } from '../lib/sh'

import { noteProcFailure } from './life'
export async function run($: any, argv: string[], init: any = {}) {
  try { return await $.process.run(argv, { timeoutMs: 5000, ...init }) } catch (err) { noteProcFailure($, err); return null }
}
export function rm($: any, ...paths: string[]) { return run($, ['rm', '-rf', ...paths]) }
export async function readJson($: any, path: string): Promise<any> {
  try { return pyLoads(await $.fs.read(path) as string) } catch { return undefined }
}
export async function readText($: any, path: string): Promise<string | undefined> {
  try { return await $.fs.read(path) as string } catch { return undefined }
}
// §24: prompts, tool records and traces are 0600 in 0700 dirs. Throws on failure, like $.fs.write.
export async function writePrivate($: any, path: string, text: string) {
  const r = await $.process.run(['/bin/sh', '-c', PRIVATE_WRITE_SH, 'sh', path], { stdin: text, timeoutMs: 5000 })
  if (!r || r.exitCode !== 0) throw new Error('private write failed: ' + path)
}
// The hot-path twin of writePrivate: append (O_APPEND, 0600 via umask 077). The mod $.fs API has no append.
export async function appendPrivate($: any, path: string, text: string) {
  const r = await $.process.run(['/bin/sh', '-c', PRIVATE_APPEND_SH, 'sh', path], { stdin: text, timeoutMs: 5000 })
  if (!r || r.exitCode !== 0) throw new Error('private append failed: ' + path)
}
// The data root's own salt for the relevance log's failed_keys hashes (`<data root>/local-salt`): 32 random bytes as 64 hex digits, 0600, never sent,
// its own file (the trace queue's integrity key is never read or touched here). Missing: created with a private 0600 write to a temp name beside it,
// `ln` = link(2), which never replaces an existing name, the temp removed, then READ BACK: whatever is there wins (a concurrent creator's value too; the
// link's exit code is never trusted). Randomness: crypto.getRandomValues (the runtime's CSPRNG); without it nothing is created ('no_random').
// Refused ('no_salt'), never followed or replaced: a `local-salt` that is a symbolic link (the folder listing says so, as io/log.ts logsSafe reads it),
// a file that is not 64 hex digits, a read that fails, no data root. Looked up only by a task end that has something to hash (handlers/turn.ts), once
// per load: the IN-FLIGHT promise is kept in the load, so two learns ending at once share one attempt; its outcome, a failure too, stays for the load.
export type Salt = { v: string | null; why?: 'no_salt' | 'no_random' }
const VALUE_RE = /^[0-9a-f]{64}$/
// rnd: the random source (the runtime's crypto; a test passes null for a runtime without one)
export function localValue($: any, L: { localSalt?: Promise<Salt> }, root: string, rnd: any = (globalThis as any).crypto): Promise<Salt> {
  return L.localSalt ??= lookupSalt($, root, rnd).catch((): Salt => ({ v: null, why: 'no_salt' }))
}
async function lookupSalt($: any, root: string, c: any): Promise<Salt> {
  if (!root) return { v: null, why: 'no_salt' }
  const name = 'local-salt', path = `${root}/${name}`
  const entry = async () => ((await $.fs.list(root).catch(() => [])) as any[]).find(f => f?.name === name)
  const read = async (): Promise<Salt> => {
    const f = await entry()
    if (!f || f.isLink || f.kind !== 'file') return { v: null, why: 'no_salt' }  // gone, a link or no plain file: never read through it
    const t = (await readText($, path))?.trim()
    return t !== undefined && VALUE_RE.test(t) ? { v: t } : { v: null, why: 'no_salt' }
  }
  if (await entry()) return read()
  if (typeof c?.getRandomValues !== 'function') return { v: null, why: 'no_random' }
  const hex = (n: number) => Array.from(c.getRandomValues(new Uint8Array(n)) as Uint8Array, (x: number) => x.toString(16).padStart(2, '0')).join('')
  const tmp = `${path}.${hex(8)}.tmp`
  try {
    await writePrivate($, tmp, hex(32) + '\n')
    await run($, ['ln', tmp, path])
  } finally { await rm($, tmp) }
  return read()
}
