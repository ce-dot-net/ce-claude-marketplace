// What failed, as a count and a hash, on the task's end rows of the relevance log (execution, learn_skipped, trace_sinked; sub-agents alike):
// failed_keys / refused_keys = at most 20 entries { k: first 12 hex of the UNSALTED SHA-256 of the step's recovery key, n, rec, last } (refused: + by),
// failed_keys_n / refused_keys_n = the true number of keys when cut. LOCAL LOG ONLY: never in the trace, never in an argv / stdin of the engine, the
// CLI or the queue; the one place it rides is the learn launcher's two row arguments (rowOk / rowFail), which its child appends to the local log.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { HUMAN, REL, SID, done, execRow, host, settle, spawn, submit } from './helpers.ts'
import { keyFields } from '../lib/refused.ts'
import { toolRec } from '../lib/trace.ts'
import { sha256Hex } from '../lib/cohort.ts'

const rec = (key: string, s: 'ok' | 'failed' | 'interrupted' | 'refused', rcls = 'rule'): any => ({ tool: 'Bash', action: 'a', result: 'r', start_ms: 0, end_ms: 1, seen: true, key,
  failed: s === 'failed', ...(s === 'interrupted' ? { intr: true, failed: true } : {}), ...(s === 'refused' ? { denied: true, rcls } : {}) })
const K = (key: string) => sha256Hex(key).slice(0, 12)

// ---------- pure ----------
test('the hash: the first 12 hex digits of the unsalted SHA-256 of the key string', () => {
  expect(K('Bash:make')).toBe('c30347bb60dd')  // shasum -a 256 of the 9 bytes "Bash:make"
  expect(keyFields([rec('Bash:make', 'failed')]).failed_keys![0]!.k).toBe('c30347bb60dd')
})
test('the same command family failing twice and then ok -> one entry, n 2, rec true, last false', () => {
  expect(keyFields([rec('Bash:make', 'failed'), rec('Bash:make', 'failed'), rec('Bash:make', 'ok')]))
    .toEqual({ failed_keys: [{ k: K('Bash:make'), n: 2, rec: true, last: false }] })
})
test('the last step fails -> last true, rec false; an earlier ok does not recover a later failure', () => {
  expect(keyFields([rec('Bash:make', 'ok'), rec('Bash:make', 'failed')])).toEqual({ failed_keys: [{ k: K('Bash:make'), n: 1, rec: false, last: true }] })
})
test('two different keys, in the order they first failed; ok and interrupted steps are no failure', () => {
  expect(keyFields([rec('Bash:git', 'ok'), rec('file:/proj/a.py', 'failed'), rec('Bash:git', 'interrupted'), rec('Bash:make', 'failed'), rec('file:/proj/a.py', 'ok')]))
    .toEqual({ failed_keys: [{ k: K('file:/proj/a.py'), n: 1, rec: true, last: false }, { k: K('Bash:make'), n: 1, rec: false, last: true }] })
})
test('a refused step is in refused_keys with its class, never in failed_keys', () => {
  expect(keyFields([rec('Bash:curl', 'refused', 'hook'), rec('Bash:curl', 'failed'), rec('Bash:curl', 'refused', 'rule')])).toEqual({
    failed_keys: [{ k: K('Bash:curl'), n: 1, rec: false, last: false }],
    refused_keys: [{ k: K('Bash:curl'), n: 2, rec: false, last: true, by: 'rule' }] })
})
test('more than 20 distinct keys -> 20 entries and failed_keys_n with the true number', () => {
  const r = keyFields(Array.from({ length: 23 }, (_, i) => rec(`Bash:p${i}`, 'failed')))
  expect([r.failed_keys!.length, r.failed_keys_n, r.failed_keys![19]!.k]).toEqual([20, 23, K('Bash:p19')])
})
test('no failed or refused step -> both fields absent', () => {
  expect(keyFields([rec('Bash:make', 'ok')])).toEqual({})
  expect(keyFields([])).toEqual({})
})
test('the key is the step record\'s own recovery key (lib/trace.ts stepKey); a record without one counts by its tool name', () => {
  const r = toolRec('Bash', { command: 'make all' }, 'Exit code 2', true, undefined, 0, 1, 'Exit code 2')
  expect(keyFields([r]).failed_keys![0]!.k).toBe(K(r.key!))
  expect(keyFields([{ ...rec('x', 'failed'), key: undefined, tool: 'Grep' }]).failed_keys![0]!.k).toBe(K('Grep'))
})

// ---------- end to end ----------
const FAIL = { result: { stdout: '', stderr: 'boom', interrupted: false }, isError: true, text: 'Exit code 2\nboom' }
const bash = (command: string, id: string) => ({ tool: 'Bash', command, tool_use_id: id })
async function task($: any, h: any, calls: any[], prompt = HUMAN) {
  await submit($, prompt)
  await $.turn.start({ text: prompt, turnId: 't1' } as any)
  for (const c of calls) await $.tool.call(c as any)
  await done($)
  await settle(h, 1)
}
const keyOf = (command: string) => toolRec('Bash', { command }, 'x', false, undefined, 0, 1).key!
// every place a k value or a field name of this change appears in what the host saw handed to a process, except the relevance log's own append
function places(h: any, ks: string[]) {
  const out: string[] = []
  const hit = (t: unknown) => typeof t === 'string' && (ks.some(k => t.includes(k)) || /failed_keys|refused_keys/.test(t))
  h.runs.forEach((r: any, i: number) => {
    if (r.argv[0] === '/bin/sh' && r.argv[4] === REL) return  // APPEND_SH on the local relevance log
    r.argv.forEach((a: string, j: number) => { if (hit(a)) out.push(`run${i}.argv[${j}]`) })
    if (hit(r.stdin)) out.push(`run${i}.stdin`)
  })
  for (const q of h.enqueued) if (hit(q.body) || q.argv.some(hit)) out.push('queue')
  return out
}

test('a task: make fails twice then succeeds, curl is refused -> the execution row says so; the trace and every outgoing call do not', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), toolResult: (e: any) => e.tool_use_id === 'f1' || e.tool_use_id === 'f2' ? FAIL : e.tool_use_id === 'd1' ? { deny: 'blocked by a guard' } : undefined })
  await task($, h, [bash('make all', 'f1'), bash('make all', 'f2'), bash('make all', 'ok1'), bash('curl -s https://x.test', 'd1'), { tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }])
  const e = execRow(h)
  const km = K(keyOf('make all')), kc = K(keyOf('curl -s https://x.test'))
  expect(e.failed_keys).toEqual([{ k: km, n: 2, rec: true, last: false }])
  expect(e.refused_keys).toEqual([{ k: kc, n: 1, rec: false, last: true, by: 'hook' }])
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
  const h = host(on, { search: () => ({ stdout: S8 }), sid: () => sid, toolResult: (e: any) => e.tool_use_id === 'f1' ? FAIL : undefined })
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
  const h = host(on, { search: () => ({ stdout: S8 }), toolResult: (e: any) => e.tool === 'Read' ? { result: { error: 'boom' }, isError: true, text: 'boom' } : undefined })
  await task($, h, [{ tool: 'Read', file_path: '/proj/a.py' }])
  const r = h.rows().find((x: any) => x.event === 'learn_skipped')
  expect([r.reason, r.failed_keys]).toEqual(['no_substantial_work', [{ k: K(toolRec('Read', { file_path: '/proj/a.py' }, 'x', false, undefined, 0, 1).key!), n: 1, rec: false, last: true }]])
  expect('refused_keys' in r).toBe(false)
})
test('a sinked trace: the trace_sinked row carries the fields, the sinked trace file does not', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), env: { ACE_TRACE_SINK: 'file:/tmp/sink' }, toolResult: (e: any) => e.tool_use_id === 'f1' ? FAIL : undefined })
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call(bash('make all', 'f1') as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($)
  const r = h.rows().find((x: any) => x.event === 'trace_sinked')
  expect(r.failed_keys).toEqual([{ k: K(keyOf('make all')), n: 1, rec: false, last: true }])
  const sink = [...h.files.entries()].filter(([p]: any) => p.startsWith('/tmp/sink/')).map(([, v]: any) => v)
  expect(sink.length).toBe(1)
  expect([sink[0].includes('failed_keys'), sink[0].includes(r.failed_keys[0].k)]).toEqual([false, false])
})
test('a sub-agent task: its execution row carries the fields, its trace does not', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), toolResult: (e: any) => e.tool_use_id === 'f1' ? FAIL : undefined })
  await spawn($, 'review the domain shift python port for parity bugs')
  await $.turn.start({ text: 'review the domain shift python port for parity bugs', turnId: 'ta', agentId: 'agent-1' } as any)
  await $.tool.call({ ...bash('make all', 'f1'), agentId: 'agent-1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b', agentId: 'agent-1' } as any)
  await done($, 'ok', 'agent-1')
  await settle(h)
  const e = execRow(h)
  expect([e.agent_type, e.failed_keys]).toEqual(['general-purpose', [{ k: K(keyOf('make all')), n: 1, rec: false, last: true }]])
  expect(JSON.stringify(h.trace(h.learns()[0]!)).includes('failed_keys')).toBe(false)
})
