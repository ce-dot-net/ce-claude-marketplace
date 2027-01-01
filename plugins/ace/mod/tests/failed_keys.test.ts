// What failed, as a count and a hash, on the task's end rows of the relevance log (execution, learn_skipped, trace_sinked; sub-agents alike):
// failed_keys / refused_keys = at most 20 entries { k, n, rec, last } (refused: + by, class -> count), failed_keys_n / refused_keys_n = the true number of
// keys when cut. k = the first 12 hex of SHA-256(<the data root's local-salt> + "\n" + "failed-keys-v1" + "\n" + <the step's recovery key>): the same
// call gives the same k on this data root, another k on another. No readable value: the entries are left out, the counts stay. LOCAL LOG ONLY: never
// in the trace, never in an argv / stdin / env of the engine, the CLI or the queue; the one place it rides is the learn launcher's two row arguments
// (rowOk / rowFail), which its child appends to the local log. The value itself is in no row, trace, argv, stdin or env.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { HUMAN, REL, ROOT, SID, done, execRow, host, settle, spawn, submit, until } from './helpers.ts'
import { APPEND_SH, PRIVATE_WRITE_SH } from '../lib/sh.ts'
import { keyFields } from '../lib/refused.ts'
import { localValue } from '../io/fs.ts'
import { toolRec } from '../lib/trace.ts'
import { sha256Hex } from '../lib/cohort.ts'

const rec = (key: string, s: 'ok' | 'failed' | 'interrupted' | 'refused', rcls = 'rule'): any => ({ tool: 'Bash', action: 'a', result: 'r', start_ms: 0, end_ms: 1, seen: true, key,
  failed: s === 'failed', ...(s === 'interrupted' ? { intr: true, failed: true } : {}), ...(s === 'refused' ? { denied: true, rcls } : {}) })
const A = 'a'.repeat(64), B = 'b'.repeat(64), KEYFILE = `${ROOT}/local-salt`, QUEUE_KEY = `${ROOT}/queue.key`
const K = (key: string, salt = A) => sha256Hex(`${salt}\nfailed-keys-v1\n${key}`).slice(0, 12)
const kf = (recs: any[], salt: string | null = A) => keyFields(recs, salt)

// ---------- pure ----------
// CHANGED (fix round): the hash was the unsalted SHA-256 of the key ('c30347bb60dd' for Bash:make); it is now salted with the data root's value
test('the hash: the first 12 hex of SHA-256(value + "\\n" + "failed-keys-v1" + "\\n" + key); another value gives another k', () => {
  expect(K('Bash:make')).toBe('a1b757fda18a')  // printf '<64 x a>\nfailed-keys-v1\nBash:make' | shasum -a 256
  expect(kf([rec('Bash:make', 'failed')]).failed_keys![0]!.k).toBe('a1b757fda18a')
  expect(kf([rec('Bash:make', 'failed')], B).failed_keys![0]!.k).toBe('12d010a3482f')
})
test('no value: the entries are left out, the counts stay', () => {
  expect(kf([rec('Bash:make', 'failed'), rec('Bash:curl', 'refused')], null)).toEqual({ failed_keys_n: 1, refused_keys_n: 1, keys_omitted: 'no_salt' })
  expect(keyFields([rec('Bash:make', 'failed')], null, 'no_random')).toEqual({ failed_keys_n: 1, keys_omitted: 'no_random' })
  expect(kf([rec('Bash:make', 'ok')], null)).toEqual({})
})
test('the same command family failing twice and then ok -> one entry, n 2, rec true, last false', () => {
// CHANGED (log times): every entry carries t = the end time (epoch ms) of the key's latest such step; the fixture steps end at 1, a real call at its clock
  expect(kf([rec('Bash:make', 'failed'), rec('Bash:make', 'failed'), rec('Bash:make', 'ok')]))
    .toEqual({ failed_keys: [{ k: K('Bash:make'), n: 2, rec: true, last: false, t: 1 }] })
})
test('the last step fails -> last true, rec false; an earlier ok does not recover a later failure', () => {
  expect(kf([rec('Bash:make', 'ok'), rec('Bash:make', 'failed')])).toEqual({ failed_keys: [{ k: K('Bash:make'), n: 1, rec: false, last: true, t: 1 }] })
})
test('two different keys, in the order they first failed; ok and interrupted steps are no failure', () => {
  expect(kf([rec('Bash:git', 'ok'), rec('file:/proj/a.py', 'failed'), rec('Bash:git', 'interrupted'), rec('Bash:make', 'failed'), rec('file:/proj/a.py', 'ok')]))
    .toEqual({ failed_keys: [{ k: K('file:/proj/a.py'), n: 1, rec: true, last: false, t: 1 }, { k: K('Bash:make'), n: 1, rec: false, last: true, t: 1 }] })
})
test('a refused step is in refused_keys with its class, never in failed_keys', () => {
  expect(kf([rec('Bash:curl', 'refused', 'hook'), rec('Bash:curl', 'failed'), rec('Bash:curl', 'refused', 'rule'), rec('Bash:curl', 'refused', 'rule')])).toEqual({
    failed_keys: [{ k: K('Bash:curl'), n: 1, rec: false, last: false, t: 1 }],
    refused_keys: [{ k: K('Bash:curl'), n: 3, rec: false, last: true, t: 1, by: { hook: 1, rule: 2 } }] })
})
test('more than 20 distinct keys -> 20 entries and failed_keys_n with the true number', () => {
  const r = kf(Array.from({ length: 23 }, (_, i) => rec(`Bash:p${i}`, 'failed')))
  expect([r.failed_keys!.length, r.failed_keys_n, r.failed_keys![19]!.k]).toEqual([20, 23, K('Bash:p19')])
})
test('no failed or refused step -> both fields absent', () => {
  expect(kf([rec('Bash:make', 'ok')])).toEqual({})
  expect(kf([])).toEqual({})
})
test('the key is the step record\'s own recovery key (lib/trace.ts stepKey); a record without one counts by its tool name', () => {
  const r = toolRec('Bash', { command: 'make all' }, 'Exit code 2', true, undefined, 0, 1, 'Exit code 2')
  expect(kf([r]).failed_keys![0]!.k).toBe(K(r.key!))
  expect(kf([{ ...rec('x', 'failed'), key: undefined, tool: 'Grep' }]).failed_keys![0]!.k).toBe(K('Grep'))
})

// ---------- end to end ----------
const FAIL = { result: { stdout: '', stderr: 'boom', interrupted: false }, isError: true, text: 'Exit code 2\nboom' }
const bash = (command: string, id: string) => ({ tool: 'Bash', command, tool_use_id: id })
async function task($: any, h: any, calls: any[], prompt = HUMAN, skipped = false) {
  await submit($, prompt)
  await $.turn.start({ text: prompt, turnId: 't1' } as any)
  for (const c of calls) await $.tool.call(c as any)
  await done($)
  if (skipped) await until('a learn_skipped row', () => h.rows().some((r: any) => r.event === 'learn_skipped'))  // a skipped task sends nothing
  else await settle(h, 1)
}
const keyOf = (command: string) => toolRec('Bash', { command }, 'x', false, undefined, 0, 1).key!
// every place a k value, the data root's value or a field name of this change appears in what the host saw: argv, stdin and env of every run, the queue,
// every file the host holds. Excluded: the relevance log's own append (argv[0] /bin/sh, argv[2] APPEND_SH, argv[4] the log path), whose rows are
// scanned without their own two fields (k values and names may sit only there); the value's own file and the private write that created it
function places(h: any, ks: string[], salt = A) {
  const out: string[] = []
  const hit = (t: unknown) => typeof t === 'string' && (ks.some(k => t.includes(k)) || t.includes(salt) || /failed_keys|refused_keys/.test(t))
  h.runs.forEach((r: any, i: number) => {
    if (r.argv[0] === '/bin/sh' && r.argv[2] === APPEND_SH && r.argv[4] === REL) {
      for (const l of String(r.stdin ?? '').split('\n').filter(Boolean)) { const o = JSON.parse(l); delete o.failed_keys; delete o.refused_keys; if (hit(JSON.stringify(o))) out.push(`run${i}.row`) }
      return
    }
    if (r.argv[0] === '/bin/sh' && r.argv[2] === PRIVATE_WRITE_SH && String(r.argv[4]).startsWith(KEYFILE + '.')) return  // the value's creation
    r.argv.forEach((a: string, j: number) => { if (hit(a)) out.push(`run${i}.argv[${j}]`) })
    if (hit(r.stdin)) out.push(`run${i}.stdin`)
    if (hit(JSON.stringify(r.env ?? {}))) out.push(`run${i}.env`)
  })
  for (const q of h.enqueued) if (hit(q.body) || q.argv.some(hit)) out.push('queue')
  for (const [p, v] of [...h.files.entries(), ...h.wrote.entries()]) if (p !== KEYFILE && !String(p).startsWith(KEYFILE + '.') && hit(String(v))) out.push(`file:${p}`)
  return out
}
const KEYED = { [KEYFILE]: A + '\n' }

test('a task: make fails twice then succeeds, curl is refused -> the execution row says so; the trace and every outgoing call do not', async ($, on) => {
  const h = host(on, { files: KEYED, search: () => ({ stdout: S8 }), toolResult: (e: any) => e.tool_use_id === 'f1' || e.tool_use_id === 'f2' ? FAIL : e.tool_use_id === 'd1' ? { deny: 'blocked by a guard' } : undefined })
  await task($, h, [bash('make all', 'f1'), bash('make all', 'f2'), bash('make all', 'ok1'), bash('curl -s https://x.test', 'd1'), { tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }])
  const e = execRow(h)
  const km = K(keyOf('make all')), kc = K(keyOf('curl -s https://x.test'))
  expect(e.failed_keys).toEqual([{ k: km, n: 2, rec: true, last: false, t: expect.any(Number) }])
  expect(e.refused_keys).toEqual([{ k: kc, n: 1, rec: false, last: true, t: expect.any(Number), by: { hook: 1 } }])
  expect(e.refused).toEqual({ hook: 1 })
  // the trace built for the same task: neither field, no k value
  const t = JSON.stringify(h.trace(h.learns()[0]!))
  expect([/failed_keys|refused_keys/.test(t), t.includes(km), t.includes(kc)]).toEqual([false, false, false])
  // the only place outside the local log's append: the learn launcher's rowOk / rowFail (argv[7] / argv[8], after python, -I, -c, the launcher code,
  // the trace, the lock and the log path); its child appends exactly that row to the log (lib/trace.ts LEARN_CHILD: rows -> APPEND_SH on `log`) and
  // hands the sender only argv[10:] (the learn command), never the rows
  const L = h.runs.indexOf(h.learns()[0]!)
  expect(h.learns()[0]!.argv[6]).toBe(REL)
  expect(places(h, [km, kc])).toEqual([`run${L}.argv[7]`, `run${L}.argv[8]`])
  expect(JSON.parse(h.learns()[0]!.argv[8]).failed_keys).toEqual(e.failed_keys)  // the failure row carries it too
})
test('the same failing call in two tasks of two sessions gives the same k', async ($, on) => {
  let sid = SID
  const h = host(on, { files: KEYED, search: () => ({ stdout: S8 }), sid: () => sid, toolResult: (e: any) => e.tool_use_id === 'f1' ? FAIL : undefined })
  await task($, h, [bash('make all', 'f1'), { tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }])
  sid = 'sess-2'
  await submit($, HUMAN + ' in a new conversation')
  await $.turn.start({ text: HUMAN + ' in a new conversation', turnId: 't2' } as any)
  await $.tool.call(bash('make all', 'f1') as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/y.py', old_string: 'a', new_string: 'b' } as any)
  await $.turn.complete({ answer: 'done', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any)
  await settle(h, 2)
  const rows = h.learns().map((l: any) => JSON.parse(l.argv[7]))
  expect(rows.map((r: any) => r.session_id)).toEqual([SID, 'sess-2'])
  expect(rows[0].failed_keys[0].k).toBe(rows[1].failed_keys[0].k)
  expect(rows[0].failed_keys[0].k).toBe(K(keyOf('make all')))
})
test('a skipped task (no substantial work) carries the fields on its learn_skipped row', async ($, on) => {
  const h = host(on, { files: KEYED, search: () => ({ stdout: S8 }), toolResult: (e: any) => e.tool === 'Read' ? { result: { error: 'boom' }, isError: true, text: 'boom' } : undefined })
  await task($, h, [{ tool: 'Read', file_path: '/proj/a.py' }], HUMAN, true)
  const r = h.rows().find((x: any) => x.event === 'learn_skipped')
  expect([r.reason, r.failed_keys]).toEqual(['no_substantial_work', [{ k: K(toolRec('Read', { file_path: '/proj/a.py' }, 'x', false, undefined, 0, 1).key!), n: 1, rec: false, last: true, t: expect.any(Number) }]])
  expect('refused_keys' in r).toBe(false)
})
test('a sinked trace: the trace_sinked row carries the fields, the sinked trace file does not', async ($, on) => {
  const h = host(on, { files: KEYED, search: () => ({ stdout: S8 }), env: { ACE_TRACE_SINK: 'file:/tmp/sink' }, toolResult: (e: any) => e.tool_use_id === 'f1' ? FAIL : undefined })
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call(bash('make all', 'f1') as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($)
  const r = h.rows().find((x: any) => x.event === 'trace_sinked')
  expect(r.failed_keys).toEqual([{ k: K(keyOf('make all')), n: 1, rec: false, last: true, t: expect.any(Number) }])
  const sink = [...h.files.entries()].filter(([p]: any) => p.startsWith('/tmp/sink/')).map(([, v]: any) => v)
  expect(sink.length).toBe(1)
  expect([sink[0].includes('failed_keys'), sink[0].includes(r.failed_keys[0].k)]).toEqual([false, false])
})
test('a sub-agent task: its execution row carries the fields, its trace does not', async ($, on) => {
  const h = host(on, { files: KEYED, search: () => ({ stdout: S8 }), toolResult: (e: any) => e.tool_use_id === 'f1' ? FAIL : undefined })
  await spawn($, 'review the domain shift python port for parity bugs')
  await $.turn.start({ text: 'review the domain shift python port for parity bugs', turnId: 'ta', agentId: 'agent-1' } as any)
  await $.tool.call({ ...bash('make all', 'f1'), agentId: 'agent-1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b', agentId: 'agent-1' } as any)
  await done($, 'ok', 'agent-1')
  await settle(h)
  const e = execRow(h)
  expect([e.agent_type, e.failed_keys]).toEqual(['general-purpose', [{ k: K(keyOf('make all')), n: 1, rec: false, last: true, t: expect.any(Number) }]])
  expect(JSON.stringify(h.trace(h.learns()[0]!)).includes('failed_keys')).toBe(false)
})

// ---------- the data root's value ----------
const oneTask = async ($: any, h: any) => task($, h, [bash('make all', 'f1'), { tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }])
const failing = (e: any) => e.tool_use_id === 'f1' ? FAIL : undefined
test('another data root (another value): another k for the same call', async ($, on) => {
  const h = host(on, { files: { [KEYFILE]: B + '\n' }, search: () => ({ stdout: S8 }), toolResult: failing })
  await oneTask($, h)
  expect(execRow(h).failed_keys[0].k).toBe(K(keyOf('make all'), B))
  const L = h.runs.indexOf(h.learns()[0]!)
  expect(places(h, [K(keyOf('make all'), B)], B)).toEqual([`run${L}.argv[7]`, `run${L}.argv[8]`])  // rowOk and rowFail only
})
test('no value yet: one is created in the data root (a private write, then a link that never replaces), and k uses it', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), toolResult: failing })
  await oneTask($, h)
  const v = String(h.files.get(KEYFILE) ?? '').trim()
  expect(/^[0-9a-f]{64}$/.test(v)).toBe(true)
  expect(execRow(h).failed_keys[0].k).toBe(K(keyOf('make all'), v))
  expect(h.runs.some((r: any) => r.argv[0] === 'ln' && r.argv[2] === KEYFILE)).toBe(true)
  expect([...h.files.keys()].filter((p: string) => p.startsWith(KEYFILE + '.'))).toEqual([])  // the temp file is gone
  const L = h.runs.indexOf(h.learns()[0]!)
  expect(places(h, [K(keyOf('make all'), v)], v)).toEqual([`run${L}.argv[7]`, `run${L}.argv[8]`])
})
test('two sessions create the value at the same moment: the one that lost the link reads and uses the other value', async ($, on) => {
  let h: any
  h = host(on, { search: () => ({ stdout: S8 }), toolResult: failing, beforeWrite: async (p: string) => { if (p.startsWith(KEYFILE + '.')) h.put(KEYFILE, B + '\n') } })
  await oneTask($, h)
  expect(h.files.get(KEYFILE)).toBe(B + '\n')
  expect(execRow(h).failed_keys[0].k).toBe(K(keyOf('make all'), B))
})
test('a value that is not 64 hex digits is never replaced; the rows keep the counts only', async ($, on) => {
  const h = host(on, { files: { [KEYFILE]: 'broken\n' }, search: () => ({ stdout: S8 }), toolResult: failing })
  await oneTask($, h)
  const e = execRow(h)
  expect(['failed_keys' in e, e.failed_keys_n, e.keys_omitted, h.files.get(KEYFILE)]).toEqual([false, 1, 'no_salt', 'broken\n'])
})
test('a value that cannot be read: the rows keep the counts only', async ($, on) => {
  const h = host(on, { files: KEYED, failRead: (p: string) => p === KEYFILE, search: () => ({ stdout: S8 }), toolResult: (e: any) => e.tool === 'Read' ? { result: { error: 'boom' }, isError: true, text: 'boom' } : undefined })
  await task($, h, [{ tool: 'Read', file_path: '/proj/a.py' }], HUMAN, true)
  const r = h.rows().find((x: any) => x.event === 'learn_skipped')
  expect(['failed_keys' in r, r.failed_keys_n, r.keys_omitted]).toEqual([false, 1, 'no_salt'])
})
test('the value is read once per load, at the task end path', async ($, on) => {
  const h = host(on, { files: KEYED, search: () => ({ stdout: S8 }), toolResult: failing })
  await oneTask($, h)
  await submit($, HUMAN + ' again')
  await $.turn.start({ text: HUMAN + ' again', turnId: 't2' } as any)
  await $.tool.call(bash('make all', 'f1') as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/y.py', old_string: 'a', new_string: 'b' } as any)
  await $.turn.complete({ answer: 'done', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any)
  await settle(h, 2)
  expect(h.reads.filter((p: string) => p === KEYFILE).length).toBe(1)
})
test('a data root holding the queue\'s queue.key and no salt: queue.key stays byte-identical and untouched, a new local-salt is created beside it', async ($, on) => {
  const Q = 'c'.repeat(64) + '\n'
  const h = host(on, { files: { [QUEUE_KEY]: Q }, search: () => ({ stdout: S8 }), toolResult: failing })
  await oneTask($, h)
  const v = String(h.files.get(KEYFILE) ?? '').trim()
  expect([h.files.get(QUEUE_KEY), /^[0-9a-f]{64}$/.test(v), v === 'c'.repeat(64)]).toEqual([Q, true, false])
  expect(execRow(h).failed_keys[0].k).toBe(K(keyOf('make all'), v))
  expect(h.reads.includes(QUEUE_KEY)).toBe(false)
  expect(h.runs.some((r: any) => r.argv.some((a: string) => typeof a === 'string' && a.includes('queue.key')))).toBe(false)
})

// ---------- only when there is something to hash; one attempt per load; never through a link; why it was left out ----------
const saltRuns = (h: any) => h.runs.filter((r: any) => r.argv.some((a: unknown) => typeof a === 'string' && a.includes('local-salt')))
test('a task without a failed or refused step never looks the salt up: no read, write, link or stat of the file', async ($, on) => {
  const stats: string[] = []
  const h = host(on, { search: () => ({ stdout: S8 }), statFail: (p: string) => { if (p.includes('local-salt')) stats.push(p); return undefined } })
  await task($, h, [bash('make all', 'ok1'), { tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }])
  const e = execRow(h)
  expect(['failed_keys' in e, 'failed_keys_n' in e, 'keys_omitted' in e]).toEqual([false, false, false])
  expect([h.reads.filter((p: string) => p.includes('local-salt') || p === ROOT).length, saltRuns(h).length, stats.length, h.files.has(KEYFILE)]).toEqual([0, 0, 0, false])
})
// the task kit runs the hooks of one load one after another, so two task ends cannot overlap there: the lookup itself is driven here with a made-up `$`
// whose calls take turns (each one yields) and of which none answers before both lookups are under way, exactly as two learns ending at once in one load would call it
test('two lookups at once in one load share one creation attempt (one private write, one link, one value)', async () => {
  const files = new Map<string, string>(), runs: string[][] = []
  let open!: () => void
  const underWay = new Promise<void>(r => { open = r })
  const $f: any = {
    fs: { list: async (d: string) => { await underWay; return [...files.keys()].filter(k => k.startsWith(d + '/') && !k.slice(d.length + 1).includes('/')).map(k => ({ name: k.slice(d.length + 1), kind: 'file', isLink: false })) },
      read: async (p: string) => { await underWay; if (!files.has(p)) throw new Error('ENOENT'); return files.get(p) },
      exists: async (p: string) => { await underWay; return files.has(p) } },
    process: { run: async (argv: string[], init: any = {}) => { await underWay; runs.push(argv)
      if (argv[2] === PRIVATE_WRITE_SH) files.set(argv[4]!, init.stdin)
      else if (argv[0] === 'ln') { if (files.has(argv[2]!)) return { exitCode: 1 }; files.set(argv[2]!, files.get(argv[1]!)!) }
      else if (argv[0] === 'rm') for (const a of argv.slice(2)) files.delete(a)
      return { exitCode: 0, stdout: '', stderr: '' } } },
  }
  const L: any = {}
  const two = Promise.all([localValue($f, L, '/root'), localValue($f, L, '/root')])
  open()
  const [a, b] = await two
  expect(runs.filter(r => r[0] === 'ln').length).toBe(1)
  expect(runs.filter(r => r[2] === PRIVATE_WRITE_SH).length).toBe(1)
  expect(a).toEqual(b)
  expect(a.v).toBe(String(files.get('/root/local-salt')).trim())
})
test('a local-salt that is a symbolic link is refused: not read, not followed, not replaced; the row says no_salt', async ($, on) => {
  const h = host(on, { links: [KEYFILE], files: { [KEYFILE]: A + '\n' }, search: () => ({ stdout: S8 }), toolResult: failing })
  await oneTask($, h)
  const e = execRow(h)
  expect(['failed_keys' in e, e.failed_keys_n, e.keys_omitted]).toEqual([false, 1, 'no_salt'])
  expect([h.reads.includes(KEYFILE), saltRuns(h).length, h.files.get(KEYFILE)]).toEqual([false, 0, A + '\n'])
})
// the task kit's mod runs in its own realm, so the runtime's crypto cannot be taken away there: the lookup is driven with a made-up `$` and no source
test('no secure random source to create the salt: no_random, nothing is written; the row says so beside the counts', async () => {
  const runs: string[][] = []
  const $f: any = { fs: { list: async () => [], read: async () => { throw new Error('ENOENT') } }, process: { run: async (argv: string[]) => { runs.push(argv); return { exitCode: 0 } } } }
  expect(await localValue($f, {}, '/root', null)).toEqual({ v: null, why: 'no_random' })
  expect(runs).toEqual([])
  expect(keyFields([rec('Bash:make', 'failed')], null, 'no_random')).toEqual({ failed_keys_n: 1, keys_omitted: 'no_random' })
})
