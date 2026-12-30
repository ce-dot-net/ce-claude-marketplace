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
// link's exit code is never trusted). Randomness: crypto.getRandomValues (the runtime's CSPRNG); without it nothing is created. A file that is not 64 hex
// digits is refused, never replaced. Read once per load (L.localValue); null = unreadable / not creatable: the hashes are left out (lib/refused.ts keyFields).
const VALUE_RE = /^[0-9a-f]{64}$/
export async function localValue($: any, L: { localValue?: string | null }, root: string): Promise<string | null> {
  if (L.localValue !== undefined) return L.localValue
  const path = `${root}/local-salt`
  const read = async () => { const t = (await readText($, path))?.trim(); return t !== undefined && VALUE_RE.test(t) ? t : null }
  let v: string | null = null
  try {
    if (await $.fs.exists(path)) v = await read()
    else {
      const c: any = (globalThis as any).crypto
      if (typeof c?.getRandomValues === 'function') {
        const b = c.getRandomValues(new Uint8Array(32)) as Uint8Array
        const tmp = `${path}.${Array.from(c.getRandomValues(new Uint8Array(8)) as Uint8Array, (x: number) => x.toString(16).padStart(2, '0')).join('')}.tmp`
        try {
          await writePrivate($, tmp, Array.from(b, x => x.toString(16).padStart(2, '0')).join('') + '\n')
          await run($, ['ln', tmp, path])
        } finally { await rm($, tmp) }
        v = await read()
      }
    }
  } catch { v = null }
  L.localValue = v
  return v
}
