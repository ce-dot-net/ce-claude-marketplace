// 8.4.21 C515: text a human types into a RUNNING turn travels in that task's trace (`user_messages`), at the step where it was DELIVERED.
// Probe facts (Claude Code 2.1.347 / 2.1.353, probe/RESULT.md): a typed text fires prompt.submit once, at TYPING, with origin composer + midTurn
// (turnId present). It is delivered into the running turn at the next tool result, OR (typed after the last tool result) it becomes its own turn
// (a turn.start with that text, no second prompt.submit). So the proof of delivery into THIS turn is: a main tool.call of the SAME turn that
// ENDED after the typing time; a text without that proof is `undelivered` (counted, never attached).
// The field travels only with the server's `supports` announcement "user_messages", the config key userMessages: true (default off), and the existing privacy gates.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, HUMAN, PRJ, PROOT, ROOT, SDIR, done, host, mainTask, spawn, submit } from './helpers.ts'
import { USER_MESSAGES_FILE, switchFileFor } from '../lib/cohort.ts'
import { PRIVATE_WRITE_SH } from '../lib/sh.ts'

const T0S = 1_800_000_000
const SW = `${ROOT}/${switchFileFor(USER_MESSAGES_FILE, 'org_t', PRJ)}`
const ON = { [SW]: JSON.stringify({ on: true, at: T0S, org: 'org_t', project: PRJ }) }
const BUF = `${SDIR}/user-messages-main.json`
// the setting lives in the repo's .ace/config.json (the binding file), key `userMessages: true`; absent or anything but true = off (no env variable)
const CFG = `${CWD}/.ace/config.json`
const cfg = (v: unknown) => ({ [CFG]: JSON.stringify({ orgId: 'org_t', projectId: PRJ, ...(v === undefined ? {} : { userMessages: v }) }) })
const base = (o: any = {}) => ({ search: () => ({ stdout: S8 }), files: { ...(o.announce === false ? {} : ON), ...cfg('config' in o ? o.config : true), ...(o.files ?? {}) }, env: o.env ?? {}, ...(o.opts ?? {}) })
const typed = ($: any, text: string, kind: string = 'composer', extra: any = {}) =>
  $.prompt.submit({ text, wait: false, ...(kind ? { origin: { kind } } : {}), turnId: 't1', ...extra } as any)
const tool = ($: any, command = 'cat x') => $.tool.call({ tool: 'Bash', command } as any)
const rowsOf = (h: any) => h.rows().filter((r: any) => /^user_message/.test(r.event))
const attached = (h: any) => rowsOf(h).filter((r: any) => r.event === 'user_messages_attached')
const lastTrace = (h: any) => h.trace(h.learns()[h.learns().length - 1]!)
const CORR = 'no, use the other file instead please'
const iso = (ms: number) => new Date(ms).toISOString()

// ---------- (a) delivered into the running turn ----------
test('a composer text typed mid-turn and followed by a tool step of the same turn is attached: after_step = the delivery step, ts = typing time', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)                       // steps 1, 2
  h.advance(100); const at = h.now()
  await typed($, CORR)
  h.advance(100)
  await tool($)                              // step 3 delivers it
  await done($)
  expect(h.learns().length).toBe(1)
  expect(lastTrace(h).user_messages).toEqual([{ after_step: 3, text: CORR, truncated: false, ts: iso(at) }])
  expect(Object.keys(lastTrace(h).user_messages[0]).sort()).toEqual(['after_step', 'text', 'truncated', 'ts'])
  expect(lastTrace(h).user_messages_omitted).toBe(undefined)
  const row = attached(h)[0]
  expect([row.sent, row.undelivered, row.omitted]).toEqual([1, 0, 0])
})
test('a short correction (below the 12-character prompt minimum) is kept too', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  h.advance(50); await typed($, 'no, use X'); h.advance(50)
  await tool($); await done($)
  expect(lastTrace(h).user_messages.map((m: any) => [m.text, m.after_step])).toEqual([['no, use X', 3]])
})
test('two texts typed at different times are delivered at different steps; the order is the typing order', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  h.advance(10); await typed($, 'first correction here'); h.advance(10)
  await tool($)                              // 3
  h.advance(10); await typed($, 'second correction here'); h.advance(10)
  await tool($); await tool($)               // 4, 5
  await done($)
  expect(lastTrace(h).user_messages.map((m: any) => [m.text, m.after_step])).toEqual([['first correction here', 3], ['second correction here', 4]])
})
test('the delivering tool may have started before the typing (it ended after it): that is proof', async ($, on) => {
  let release!: () => void
  const h = host(on, { ...base(), toolResult: (e: any) => e.command === 'slow' ? new Promise(r => { release = () => r({ result: { stdout: 'ok', stderr: '', interrupted: false } }) }) as any : undefined })
  await mainTask($, h)
  const p = tool($, 'slow')                  // in flight
  await new Promise(r => setTimeout(r, 5))
  h.advance(100); await typed($, CORR); h.advance(100)
  release(); await p
  await done($)
  expect(lastTrace(h).user_messages.map((m: any) => m.after_step)).toEqual([3])
})

// ---------- (b) only human text ----------
const NOT_HUMAN = ['peer', 'peer-send-message', 'task-notification', 'scheduled-trigger', 'bridge', 'sdk', 'channel', 'plugin', 'slack-ping', 'coordinator', 'observer', 'projects-relay', 'auto-continuation', 'unclassified']
test('every origin kind but composer is never attached and is counted not_human; a missing origin is origin_unknown', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  for (const k of NOT_HUMAN) { h.advance(5); await typed($, `a text from ${k} that is long enough`, k) }
  h.advance(5); await typed($, 'a text without any origin at all', '')
  h.advance(5); await tool($); await done($)
  expect(lastTrace(h).user_messages).toBe(undefined)
  const r = attached(h)[0]
  expect([r.sent, r.not_human, r.origin_unknown]).toEqual([0, NOT_HUMAN.length, 1])
  expect(r.kinds).toEqual(Object.fromEntries(NOT_HUMAN.map(k => [k, 1])))
  const checks = rowsOf(h).filter((x: any) => x.event === 'user_message_check')
  expect(checks.map((x: any) => x.reason)).toEqual([...NOT_HUMAN.map(() => 'not_human'), 'origin_unknown'])
  expect(checks.every((x: any) => x.kept === false)).toBe(true)
})
test('a composer text that is a machine wrapper is machine_text, not sent; a command or isMeta entry is never buffered', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  h.advance(5); await typed($, '<task-notification>background job done</task-notification>')
  h.advance(5); await typed($, '[SYSTEM NOTIFICATION from the agent]')
  h.advance(5); await typed($, 'a meta entry typed mid turn', 'composer', { isMeta: true })
  h.advance(5); await typed($, '/ace-status', 'composer', { command: { name: 'ace-status', args: 'x' } })
  h.advance(5); await tool($); await done($)
  expect(lastTrace(h).user_messages).toBe(undefined)
  expect(rowsOf(h).filter((x: any) => x.event === 'user_message_check').map((x: any) => x.reason)).toEqual(['machine_text', 'machine_text', 'meta', 'command'])
  expect(attached(h)[0].machine_text).toBe(2)
})
test('a text typed with no running main task (unknown turn, no state) is not buffered', async ($, on) => {
  const h = host(on, base())
  await typed($, CORR, 'composer', { turnId: 'tX' })
  expect(h.files.has(BUF)).toBe(false)
  expect(rowsOf(h).map((x: any) => x.reason)).toEqual(['no_running_task'])
})

// ---------- (c) redact first, then cut ----------
const SECRET = 'ghp_' + 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6'
test('a secret straddling code point 2000 never leaves in part (redact before cut); the cut never ends inside a marker', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  const raw = 'x'.repeat(1990) + ' ' + SECRET + ' and then the rest'
  h.advance(5); await typed($, raw); h.advance(5)
  await tool($); await done($)
  const m = lastTrace(h).user_messages[0]
  expect(m.truncated).toBe(true)
  expect([...m.text].length <= 2000).toBe(true)
  expect(m.text.includes('ghp_')).toBe(false)
  expect(m.text.includes(SECRET.slice(4, 12))).toBe(false)
  expect(/\[redacted[^\]]*$/.test(m.text)).toBe(false)
  expect(m.text.startsWith('x'.repeat(1990))).toBe(true)
})
test('a text of exactly 2000 code points is not truncated, 2001 is (truncated: true exactly above 2000)', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  h.advance(5); await typed($, 'a'.repeat(2000)); h.advance(1); await typed($, 'b'.repeat(2001)); h.advance(5)
  await tool($); await done($)
  expect(lastTrace(h).user_messages.map((m: any) => [[...m.text].length, m.truncated])).toEqual([[2000, false], [2000, true]])
})
test('a text that is only markers after redaction is not sent, and is counted', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  h.advance(5); await typed($, SECRET); h.advance(5)
  await tool($); await done($)
  expect(lastTrace(h).user_messages).toBe(undefined)
  expect(attached(h)[0].empty_after_redaction).toBe(1)
  expect(rowsOf(h).some((x: any) => x.reason === 'empty_after_redaction')).toBe(true)
})
test('a secret inside a normal correction is a marker in the trace (the same redact as the task text)', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  h.advance(5); await typed($, `no, the token is ${SECRET} please use it`); h.advance(5)
  await tool($); await done($)
  const t = lastTrace(h).user_messages[0].text
  expect([t.includes(SECRET), t.includes('[redacted'), t.includes('please use it')]).toEqual([false, true, true])
})

// ---------- (d) caps ----------
test('11 delivered texts: the newest 10 are kept in typing order, the omitted count is in the trace and in the log row', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  for (let i = 1; i <= 11; i++) { h.advance(2); await typed($, `correction number ${i} for this task`) }
  h.advance(5); await tool($); await done($)
  const t = lastTrace(h)
  expect(t.user_messages.map((m: any) => m.text)).toEqual(Array.from({ length: 10 }, (_, i) => `correction number ${i + 2} for this task`))
  expect(t.user_messages_omitted).toBe(1)
  expect([attached(h)[0].sent, attached(h)[0].omitted]).toEqual([10, 1])
})
test('over 8,000 code points in total: the newest are kept, the rest is counted as omitted (trace and log)', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  for (let i = 1; i <= 5; i++) { h.advance(2); await typed($, `${i}`.repeat(1900)) }
  h.advance(5); await tool($); await done($)
  const t = lastTrace(h)
  expect(t.user_messages.map((m: any) => m.text[0])).toEqual(['2', '3', '4', '5'])
  expect(t.user_messages.reduce((n: number, m: any) => n + [...m.text].length, 0) <= 8000).toBe(true)
  expect(t.user_messages_omitted).toBe(1)
  expect([attached(h)[0].sent, attached(h)[0].omitted, attached(h)[0].total_chars]).toEqual([4, 1, 7600])
})

// ---------- (e) / (f) undelivered ----------
test('a text typed after the last step that becomes its OWN turn is not in the ended turn\'s trace; the next trace has it only as its task', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  h.advance(100); await typed($, CORR)       // no later tool: the turn ends first (probe case 3)
  h.advance(100)
  await done($)
  expect(h.learns().length).toBe(1)
  expect(lastTrace(h).user_messages).toBe(undefined)
  expect([attached(h)[0].sent, attached(h)[0].undelivered]).toEqual([0, 1])
  await $.turn.start({ text: CORR, turnId: 't2' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/z.py', old_string: 'a', new_string: 'b' } as any)
  await $.turn.complete({ answer: 'two', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' } as any)
  expect(h.learns().length).toBe(2)
  const t2 = lastTrace(h)
  expect(t2.task).toBe('User request: ' + CORR)
  expect(t2.user_messages).toBe(undefined)
  expect(JSON.stringify(t2).split(CORR).length - 1).toBe(1)   // the text once: its task
})
test('a turn that ends with the text still waiting: undelivered, counted, not attached; only an EARLIER tool does not prove delivery', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)                       // tools ended at the start time
  h.advance(100); await typed($, CORR)
  await done($)
  expect(lastTrace(h).user_messages).toBe(undefined)
  expect(attached(h).map((r: any) => [r.sent, r.undelivered])).toEqual([[0, 1]])
})
test('a tool step of ANOTHER turn is no proof (the text waits for its own turn)', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  h.advance(100); await typed($, CORR); h.advance(100)
  await $.turn.start({ text: 'a machine turn start', turnId: 't9' } as any)   // another turn begins; t1's text was not delivered
  await tool($)
  await done($)
  expect(h.learns().every((l: any) => h.trace(l).user_messages === undefined)).toBe(true)
})
test('a turn.start that carries the waiting text drops the buffered entry (a deferred learn must not double-book it)', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  h.advance(100); await typed($, CORR)
  expect(JSON.parse(h.files.get(BUF)!).entries.length).toBe(1)
  await $.turn.start({ text: CORR, turnId: 't2' } as any)
  const left = JSON.parse(h.files.get(BUF) ?? '{"entries":[]}').entries
  expect(left.length).toBe(0)
  expect(rowsOf(h).some((x: any) => x.event === 'user_message_promoted' && x.count === 1)).toBe(true)
})

// ---------- (g) the server's announcement and the setting ----------
const sent = (h: any) => lastTrace(h).user_messages !== undefined
async function flow($: any, h: any) {
  await mainTask($, h); h.advance(10); await typed($, CORR); h.advance(10); await tool($); await done($)
}
test('no announcement: the field is absent, nothing is buffered, the row says not_announced', async ($, on) => {
  const h = host(on, base({ announce: false }))
  await flow($, h)
  expect([sent(h), h.files.has(BUF)]).toEqual([false, false])
  expect(rowsOf(h).map((x: any) => x.reason)).toEqual(['not_announced'])
})
test('announcement present and the setting on: present', async ($, on) => {
  const h = host(on, base()); await flow($, h)
  expect(sent(h)).toBe(true)
})
test('setting unset (no userMessages key in .ace/config.json): absent even when announced, nothing buffered, the row says switch_off', async ($, on) => {
  const h = host(on, base({ config: undefined })); await flow($, h)
  expect([sent(h), h.files.has(BUF)]).toEqual([false, false])
  expect(rowsOf(h).map((x: any) => x.reason)).toEqual(['switch_off'])
})
for (const v of [false, 'true', 1, null, 'yes'])
  test(`userMessages: ${JSON.stringify(v)} is not exactly true: off`, async ($, on) => {
    const h = host(on, base({ config: v })); await flow($, h)
    expect([sent(h), h.files.has(BUF)]).toEqual([false, false])
  })
test('an env variable ACE_USER_MESSAGES does nothing (no env switch exists)', async ($, on) => {
  const h = host(on, base({ config: undefined, env: { ACE_USER_MESSAGES: '1' } })); await flow($, h)
  expect(sent(h)).toBe(false)
})
test('the setting on but no announcement: still absent', async ($, on) => {
  const h = host(on, base({ announce: false })); await flow($, h)
  expect(sent(h)).toBe(false)
})
test('withdrawn between buffering and learn: dropped as not_announced, counted, not sent', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  h.advance(10); await typed($, CORR); h.advance(10); await tool($)
  h.put(SW, JSON.stringify({ on: false, at: T0S, org: 'org_t', project: PRJ }))
  await done($)
  expect(sent(h)).toBe(false)
  expect([attached(h)[0].sent, attached(h)[0].dropped]).toEqual([0, 'not_announced'])
})
test('a stale (> 7 days) announcement is no announcement', async ($, on) => {
  const h = host(on, base({ announce: false, files: { [SW]: JSON.stringify({ on: true, at: T0S - 8 * 86400, org: 'org_t', project: PRJ }) } }))
  await flow($, h)
  expect(sent(h)).toBe(false)
})
test('the search answer\'s supports list is stored per binding (engine answer: present key counts, absent key withdraws)', async ($, on) => {
  let supports: string[] | undefined = ['user_messages']
  const eng = () => { const o = JSON.parse(S8); if (supports) o.supports = supports; return { stdout: JSON.stringify(o) } }
  const h = host(on, { ...base({ announce: false }), search: undefined, files: { [`${PROOT}/engine/search.js`]: '' }, engine: eng })
  await submit($)
  expect(JSON.parse(h.files.get(SW)!)).toEqual({ on: true, at: Math.floor(h.now() / 1000), org: 'org_t', project: PRJ })
  supports = ['vote_scope']; await submit($, 'second prompt please')
  expect(JSON.parse(h.files.get(SW)!).on).toBe(false)
  supports = undefined; await submit($, 'third prompt please')
  expect(JSON.parse(h.files.get(SW)!).on).toBe(false)
})

// ---------- (h) the existing privacy switches ----------
test('ACE_REJECTION_MODEL=0: nothing buffered, nothing sent', async ($, on) => {
  const h = host(on, base({ env: { ACE_REJECTION_MODEL: '0' } })); await flow($, h)
  expect([sent(h), h.files.has(BUF)]).toEqual([false, false])
  expect(rowsOf(h).map((x: any) => x.reason)).toEqual(['model_off'])
})
test('disabled.flag: nothing buffered, nothing sent', async ($, on) => {
  const h = host(on, base({ files: { [`${SDIR}/disabled.flag`]: '' } })); await flow($, h)
  expect([h.learns().length, h.files.has(BUF)]).toEqual([0, false])
})
test('headless (isInteractive false): nothing buffered, nothing sent', async ($, on) => {
  const h = host(on, base())
  await $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
  await flow($, h)
  expect([sent(h), h.files.has(BUF)]).toEqual([false, false])
  expect(rowsOf(h).map((x: any) => x.reason)).toEqual(['headless'])
})
test('a gate that fails at learn time (ACE_REJECTION_MODEL set after buffering) drops the entries, counted', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  h.advance(10); await typed($, CORR); h.advance(10); await tool($)
  h.env.ACE_REJECTION_MODEL = '0'
  await done($)
  expect(sent(h)).toBe(false)
  expect([attached(h)[0].sent, attached(h)[0].dropped]).toEqual([0, 'model_off'])
})
test('ACE_TRACE_SINK: the field is only in the sink file; no learn is spawned, nothing is sent', async ($, on) => {
  const h = host(on, base({ env: { ACE_TRACE_SINK: 'file:/home/u/sink' } }))
  await flow($, h)
  expect(h.learns().length).toBe(0)
  const files = [...h.files.keys()].filter(k => k.startsWith('/home/u/sink/'))
  expect(files.length).toBe(1)
  expect(JSON.parse(h.files.get(files[0]!)!).user_messages.map((m: any) => m.text)).toEqual([CORR])
})

// ---------- (i) subagents ----------
test('a subagent trace never carries user_messages (main traces only)', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  await spawn($, 'research the second module and report back to me')
  h.advance(10); await typed($, CORR); h.advance(10)
  await $.tool.call({ tool: 'Bash', command: 'sub work', agentId: 'agent-1' } as any)
  await tool($)                              // the main turn's own step delivers it
  await done($, 'sub result', 'agent-1')
  await done($, 'main result')
  const traces = h.learns().map((l: any) => h.trace(l))
  expect(traces.length).toBe(2)
  const [subT, mainT] = traces.sort((a: any, b: any) => (a.agent_id ? 0 : 1) - (b.agent_id ? 0 : 1))
  expect(subT.agent_id).toBeDefined()
  expect(subT.user_messages).toBe(undefined)
  expect(subT.user_messages_omitted).toBe(undefined)
  expect(mainT.user_messages.map((m: any) => m.text)).toEqual([CORR])
})

// ---------- (j) counts only in the log, 0600 buffer ----------
const PROBE = 'PROBE-ZEBRA-4711 tell nobody about the walrus'
test('log rows carry counts only: no text (not even redacted) in any user_message row; the buffer is a private (0600) write, gone after the learn', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  h.advance(10); await typed($, PROBE); h.advance(10)
  await typed($, `${PROBE} from a peer`, 'peer')
  expect(h.runs.some((r: any) => r.argv[0] === '/bin/sh' && r.argv[2] === PRIVATE_WRITE_SH && r.argv[4] === BUF)).toBe(true)
  await tool($); await done($)
  const mine = JSON.stringify(rowsOf(h))
  expect(rowsOf(h).length >= 3).toBe(true)
  expect([mine.includes('ZEBRA'), mine.includes('walrus')]).toEqual([false, false])
  expect(lastTrace(h).user_messages[0].text).toBe(PROBE)
  expect(h.files.has(BUF)).toBe(false)
  const other = [...h.files].filter(([k]) => !k.includes('user-messages-main') && !k.includes('ace-trace-') && !k.includes('mod-pending-main'))
  expect(other.filter(([, v]) => v.includes('ZEBRA')).map(([k]) => k)).toEqual([])
})
