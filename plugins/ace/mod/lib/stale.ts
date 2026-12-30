// stale_check, LOG ONLY: which names in the task's injected lessons are missing at the task's start HEAD, and which of those
// history knows (gone). Counts and lesson ids only: never a name or lesson text. Lesson text is untrusted: argv only, no shell.
import { run } from '../io/fs'
import { CONTENT_CAP } from './evidence'

// 3 s where nobody waits (the learn behind the self-eval), else the caller passes BUDGET_WAITED_MS
export const BUDGET_MS = 3000, BUDGET_WAITED_MS = 300
const LOOKUPS = 10, MAX_NAMES = 200, FILE_MAX = 200, IDENT_MAX = 80
const FILE = /^(?:[\w.-]+\/)*[\w.-]*\w\.(?:[cm]?[jt]sx?|py|sh|bash|zsh|jsonl?|mdx?|ya?ml|toml|ini|cfg|lock|txt|html|s?css|sql|go|rs|java|kt|swift|rb|php|[ch](?:pp)?|cc|cs|xml|vue|svelte|proto|tf|gradle)$/i
// Node.js, Next.js, Vue.js: a capitalised bare *.js names a framework, not a file
const FRAMEWORK = /^[A-Z][A-Za-z0-9]*\.js$/
// `path.ts:12` / `file.py::test` -> the path; a URL, an absolute or a `..` path never matches
// by index, not trailing-run patterns (they retried from every start of a run that a character ends): the lesson text is cut to 600 code points only
// where it is written, and mergeState copies earlier contents without cutting them again
export const dropEndMarks = (s: string) => { let e = s.length; while (e > 0 && (s[e - 1] === '.' || s[e - 1] === '!' || s[e - 1] === '?')) e--; return s.slice(0, e) }
export const dropLastToken = (s: string) => { let i = s.length; while (i > 0 && !/\s/.test(s[i - 1]!)) i--; return s.slice(0, i) }
const fileName = (chunk: string): string | null => {
  const c = dropEndMarks(chunk.split(':')[0]!).replace(/^\.\//, '')
  return c.length <= FILE_MAX && !FRAMEWORK.test(c) && !c.startsWith('-') && !c.includes('..') && FILE.test(c) ? c : null
}

// identifiers: tokens of >= 4 characters with `_` or a camelCase change, from inside backtick spans.
// strict = the subset that fills its whole span (`name`, `name()`, `obj.name`), logged beside the broad count.
const isIdent = (w: string) => w.length >= 4 && w.length <= IDENT_MAX && /[A-Za-z]/.test(w) && (w.includes('_') || /[a-z][A-Z]/.test(w))
export function lessonNames(text: string): { files: string[]; idents: string[]; strict: string[] } {
  const files = new Set<string>(), idents = new Set<string>(), strict = new Set<string>()
  for (const chunk of text.split(/[\s`'"()[\]{}<>,;=|*]+/)) { const f = fileName(chunk); if (f) files.add(f) }
  for (const [, span] of text.matchAll(/`([^`\n]+)`/g)) {
    const whole = span!.trim().replace(/\([^()]*\)$/, '')
    for (const chunk of span!.split(/\s+/)) {
      if (chunk.includes('/') || fileName(chunk)) continue  // a path or a file name is no identifier
      for (const w of chunk.match(/[A-Za-z_]\w*/g) ?? []) if (isIdent(w)) {
        idents.add(w)
        if (/^[A-Za-z_][\w.]*$/.test(whole) && whole.split('.').includes(w)) strict.add(w)
      }
    }
  }
  return { files: [...files], idents: [...idents], strict: [...strict] }
}

// per HEAD: name ('f:' file, 'i:' identifier) -> present | missing (history not asked yet) | gone | unknown (history does not know it)
type Known = Map<string, 'present' | 'missing' | 'gone' | 'unknown'>
const CACHE = new WeakMap<object, { head: string; names: Known }>()  // one HEAD per load

// undefined = no injected lesson. Never throws.
export async function staleCheck($: any, load: object, cwd: string, head: unknown, ids: string[], contents: Record<string, string>,
  headFrom?: 'task' | 'parent' | 'learn', budgetMs = BUDGET_MS) {
  const lessons = [...new Set(ids)].filter(id => contents?.[id])
  if (!lessons.length) return undefined
  const out = { lessons_checked: lessons.length, names_checked: 0, names_missing: 0, names_gone: 0, ms: 0,
    gone_ids: [] as string[], missing_ids: [] as string[], capped: false, head_from: headFrom, reason: undefined as 'shallow' | 'partial' | 'git_failed' | 'no_head' | 'timeout' | undefined,
    names_missing_strict: 0, missing_strict_ids: [] as string[], unasked_ids: [] as string[] }
  // the budget holds whatever git does: the engine kills a child at its timeoutMs, this timer stops the waiting by itself
  const stop = new AbortController()
  const late = (async () => {
    try { await $.clock.sleep(budgetMs, { signal: stop.signal }); return true } catch { return new Promise<never>(() => {}) }  // aborted (or no timer): the check wins
  })()
  const work = (async () => { try {
    const t0 = await $.clock.now()
    const done = async () => { out.ms = await $.clock.now() - t0; return out }
    if (typeof head !== 'string' || !head) { out.reason = 'no_head'; return await done() }
    const all = new Set<string>()
    const byLesson = lessons.map(id => {
      // a lesson cut at the stored cap ends in a partial word: not a name
      const c = contents[id]!, n = lessonNames(c.length >= CONTENT_CAP ? dropLastToken(c) : c)
      const keys = [...n.files.map(f => 'f:' + f), ...n.idents.map(i => 'i:' + i)]
      for (const k of keys) if (all.size < MAX_NAMES) all.add(k); else if (!all.has(k)) out.capped = true
      return { id, keys, strict: new Set([...n.files.map(f => 'f:' + f), ...n.strict.map(i => 'i:' + i)]) }
    })
    if (!all.size) return await done()

    // every git call gets only what is left of the budget; null = failed, timed out or no time left
    const call = async (args: string[]) => {
      const left = budgetMs - (await $.clock.now() - t0)
      return left <= 0 ? null : await run($, ['git', ...args], { cwd, timeoutMs: left })
    }
    const git = async (args: string[]): Promise<string | null> => {
      const r = await call(args)
      return r && !r.isStdoutTruncated && r.exitCode === 0 ? String(r.stdout) : null
    }
    const failed = async () => { if (await $.clock.now() - t0 >= budgetMs) { out.capped = true; out.reason = 'timeout' } else out.reason = 'git_failed' }
    const shallow = (await git(['rev-parse', '--is-shallow-repository']))?.trim()
    if (shallow === undefined) { await failed(); return await done() }
    if (shallow === 'true') { out.reason = 'shallow'; return await done() }

    // a partial clone would fetch the missing objects from the remote during grep / log: not searched at all
    const promisor = (await call(['config', '--get-regexp', '^(remote\\..*\\.promisor|extensions\\.partialclone)$']))?.exitCode
    if (promisor === 0) { out.reason = 'partial'; return await done() }
    if (promisor !== 1) { await failed(); return await done() }

    const key = `${cwd}\0${head}`
    let cache = CACHE.get(load)
    if (cache?.head !== key) CACHE.set(load, cache = { head: key, names: new Map() })
    const known = cache.names, fresh = (kind: string) => [...all].filter(k => k.startsWith(kind) && !known.has(k)).map(k => k.slice(2))

    const files = fresh('f:'), idents = fresh('i:')
    if (files.length) {
      const tree = await git(['ls-tree', '-r', '--name-only', '--full-tree', '-z', head])
      if (tree === null) { await failed(); return await done() }
      const wanted = new Set(files), there = new Set<string>()
      for (let p of tree.split('\0'))  // a bare or partial path names every file it is a suffix of
        for (;;) { if (wanted.has(p)) there.add(p); const i = p.indexOf('/'); if (i < 0) break; p = p.slice(i + 1) }
      for (const f of files) known.set('f:' + f, there.has(f) ? 'present' : 'missing')
    }
    // one quiet grep per name: it stops at the first hit (`grep -o` over all names took 48 s on one lesson)
    for (const n of idents) {
      const code = (await call(['grep', '-q', '-F', '-e', n, head, '--', ':/']))?.exitCode
      if (code !== 0 && code !== 1) { await failed(); break }
      known.set('i:' + n, code === 0 ? 'present' : 'missing')  // substring, like -S below
    }

    let lookups = 0
    for (const k of all) {
      if (known.get(k) !== 'missing') continue
      if (lookups === LOOKUPS) { out.capped = true; break }
      lookups++
      const name = k.slice(2)
      const log = await git(['log', '-1', '--format=%H',
        ...(k[0] === 'f' ? [head, '--', `:(top,glob)**/${name}`] : [`-S${name}`, head, '--'])])
      if (log === null) { await failed(); break }
      known.set(k, log.trim() ? 'gone' : 'unknown')
    }

    const state = (k: string) => known.get(k)
    const checked = [...all].filter(k => state(k))
    out.names_checked = checked.length
    out.names_missing = checked.filter(k => state(k) !== 'present').length
    out.names_gone = checked.filter(k => state(k) === 'gone').length
    out.gone_ids = byLesson.filter(l => l.keys.some(k => all.has(k) && state(k) === 'gone')).map(l => l.id)
    out.missing_ids = byLesson.filter(l => l.keys.some(k => all.has(k) && state(k) === 'unknown')).map(l => l.id)
    // strict: only names that fill their span; unasked: missing, but the lookup cap or the budget ended before history was asked
    out.names_missing_strict = checked.filter(k => state(k) !== 'present' && byLesson.some(l => l.strict.has(k))).length
    out.missing_strict_ids = byLesson.filter(l => [...l.strict].some(k => all.has(k) && state(k) && state(k) !== 'present')).map(l => l.id)
    out.unasked_ids = byLesson.filter(l => l.keys.some(k => all.has(k) && state(k) === 'missing')).map(l => l.id)
    return await done()
  } catch { out.reason = 'git_failed'; return out } })()
  if (await Promise.race([work.then(() => false), late])) return { ...out, ms: budgetMs, capped: true, reason: 'timeout' as const }  // a copy: the abandoned check may still write
  stop.abort()
  return work
}
