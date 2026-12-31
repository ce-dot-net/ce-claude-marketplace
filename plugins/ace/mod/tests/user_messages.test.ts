// 8.4.21 C515: text a human types into a RUNNING turn travels in that task's trace (`user_messages`), at the step where it was DELIVERED.
// Probe facts (Claude Code 2.1.347 / 2.1.353, probe/RESULT.md): a typed text fires prompt.submit once, at TYPING, with origin composer + midTurn
// (turnId present). It is delivered into the running turn at the next tool result, OR (typed after the last tool result) it becomes its own turn
// (a turn.start with that text, no second prompt.submit). So the proof of delivery into THIS turn is: a main tool.call of the SAME turn that
// ENDED after the typing time; a text without that proof is `undelivered` (counted, never attached).
// The field travels only with the server's `supports` announcement "user_messages", the USER's config key userMessages: true (default off; the repo file can only disable), and the existing privacy gates.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { both, answerNow } from './both.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, HUMAN, PRJ, PROOT, ROOT, SDIR, done, host, mainTask, spawn, submit, until } from './helpers.ts'
import { USER_MESSAGES_FILE, switchFileFor } from '../lib/cohort.ts'
import { PRIVATE_WRITE_SH } from '../lib/sh.ts'
import { USER_MESSAGES_LINE } from '../io/usermsg.ts'

const T0S = 1_800_000_000
const SW = `${ROOT}/${switchFileFor(USER_MESSAGES_FILE, 'org_t', PRJ)}`
const ON = { [SW]: JSON.stringify({ on: true, at: T0S, org: 'org_t', project: PRJ }) }
const BUF = `${SDIR}/user-messages-main.json`
// CONSENT: `userMessages: true` in the USER's global config (~/.config/ace/config.json); the repo's .ace/config.json can only disable it (false). No env variable.
const GCFG = '/home/u/.config/ace/config.json', CFG = `${CWD}/.ace/config.json`
const repo = (v: unknown) => ({ [CFG]: JSON.stringify({ orgId: 'org_t', projectId: PRJ, ...(v === undefined ? {} : { userMessages: v }) }) })
const base = (o: any = {}) => ({ search: () => ({ stdout: S8 }), files: { ...(o.announce === false ? {} : ON),
  ...('user' in o ? (o.user === undefined ? {} : { [GCFG]: typeof o.user === 'string' ? o.user : JSON.stringify({ userMessages: o.user }) }) : { [GCFG]: JSON.stringify({ userMessages: true }) }),
  ...('repo' in o ? repo(o.repo) : {}), ...(o.files ?? {}) }, env: o.env ?? {}, ...(o.opts ?? {}) })
const typed = ($: any, text: string, kind: string = 'composer', extra: any = {}) =>
  $.prompt.submit({ text, wait: false, ...(kind ? { origin: { kind } } : {}), turnId: 't1', ...extra } as any)
const tool = ($: any, command = 'cat x') => $.tool.call({ tool: 'Bash', command } as any)
const rowsOf = (h: any) => h.rows().filter((r: any) => /^user_message/.test(r.event))
const attached = (h: any) => rowsOf(h).filter((r: any) => r.event === 'user_messages_attached')
const lastTrace = (h: any) => h.trace(h.learns()[h.learns().length - 1]!)
const CORR = 'no, use the other file instead please'
const iso = (ms: number) => new Date(ms).toISOString()

// ---------- (a) delivered into the running turn ----------
both('a composer text typed mid-turn and followed by a tool step of the same turn is attached: after_step = the delivery step, ts = typing time', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)                       // steps 1, 2
  h.advance(100); const at = h.now()
  await typed($, CORR)
  h.advance(100)
  await tool($)                              // step 3 delivers it
  await done($); await answerNow()
  expect(h.learns().length).toBe(1)
  expect(lastTrace(h).user_messages).toEqual([{ after_step: 3, text: CORR, truncated: false, ts: iso(at), kind: 'note' }])
  expect(Object.keys(lastTrace(h).user_messages[0]).sort()).toEqual(['after_step', 'kind', 'text', 'truncated', 'ts'])
  expect(lastTrace(h).user_messages_omitted).toBe(undefined)
  const row = attached(h)[0]
  expect([row.sent, row.undelivered, row.omitted]).toEqual([1, 0, 0])
})
both('a short correction (below the 12-character prompt minimum) is kept too', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  h.advance(50); await typed($, 'no, use X'); h.advance(50)
  await tool($); await done($); await answerNow()
  expect(lastTrace(h).user_messages.map((m: any) => [m.text, m.after_step])).toEqual([['no, use X', 3]])
})
both('two texts typed at different times are delivered at different steps; the order is the typing order', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  h.advance(10); await typed($, 'first correction here'); h.advance(10)
  await tool($)                              // 3
  h.advance(10); await typed($, 'second correction here'); h.advance(10)
  await tool($); await tool($)               // 4, 5
  await done($); await answerNow()
  expect(lastTrace(h).user_messages.map((m: any) => [m.text, m.after_step])).toEqual([['first correction here', 3], ['second correction here', 4]])
})
both('the delivering tool may have started before the typing (it ended after it): that is proof', async ($, on) => {
  let release!: () => void, started = false
  const h = host(on, { ...base(), toolResult: (e: any) => e.command === 'slow' ? new Promise(r => { started = true; release = () => r({ result: { stdout: 'ok', stderr: '', interrupted: false } }) }) as any : undefined })
  await mainTask($, h)
  const p = tool($, 'slow')                  // in flight
  await until('the slow tool call reached the host', () => started)
  h.advance(100); await typed($, CORR); h.advance(100)
  release(); await p
  await done($); await answerNow()
  expect(lastTrace(h).user_messages.map((m: any) => m.after_step)).toEqual([3])
})

// ---------- (b) only human text ----------
const NOT_HUMAN = ['peer', 'peer-send-message', 'task-notification', 'scheduled-trigger', 'bridge', 'sdk', 'channel', 'plugin', 'slack-ping', 'coordinator', 'observer', 'projects-relay', 'auto-continuation', 'unclassified']
both('every origin kind but composer is never attached and is counted not_human; a missing origin is origin_unknown', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  for (const k of NOT_HUMAN) { h.advance(5); await typed($, `a text from ${k} that is long enough`, k) }
  h.advance(5); await typed($, 'a text without any origin at all', '')
  h.advance(5); await tool($); await done($); await answerNow()
  expect(lastTrace(h).user_messages).toBe(undefined)
  const r = attached(h)[0]
  expect([r.sent, r.not_human, r.origin_unknown]).toEqual([0, NOT_HUMAN.length, 1])
  expect(r.kinds).toEqual(Object.fromEntries(NOT_HUMAN.map(k => [k, 1])))
  const checks = rowsOf(h).filter((x: any) => x.event === 'user_message_check')
  expect(checks.map((x: any) => x.reason)).toEqual([...NOT_HUMAN.map(() => 'not_human'), 'origin_unknown'])
  expect(checks.every((x: any) => x.kept === false)).toBe(true)
})
both('a composer text that is a machine wrapper is machine_text, not sent; a command or isMeta entry is never buffered', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  h.advance(5); await typed($, '<task-notification>background job done</task-notification>')
  h.advance(5); await typed($, '[SYSTEM NOTIFICATION from the agent]')
  h.advance(5); await typed($, 'a meta entry typed mid turn', 'composer', { isMeta: true })
  h.advance(5); await typed($, '/ace-status', 'composer', { command: { name: 'ace-status', args: 'x' } })
  h.advance(5); await tool($); await done($); await answerNow()
  expect(lastTrace(h).user_messages).toBe(undefined)
  expect(rowsOf(h).filter((x: any) => x.event === 'user_message_check').map((x: any) => x.reason)).toEqual(['machine_text', 'machine_text', 'meta', 'command'])
  expect(attached(h)[0].machine_text).toBe(2)
})
both('a text typed with no running main task (unknown turn, no state) is not buffered', async ($, on) => {
  const h = host(on, base())
  await typed($, CORR, 'composer', { turnId: 'tX' })
  expect(h.files.has(BUF)).toBe(false)
  expect(rowsOf(h).map((x: any) => x.reason)).toEqual(['no_running_task'])
})

// ---------- (c) redact first, then paste marking, then cut (8,000 per text) ----------
const SECRET = 'ghp_' + 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6'
const deliver = async ($: any, h: any, ...texts: string[]) => {
  await mainTask($, h)
  for (const x of texts) { h.advance(5); await typed($, x) }
  h.advance(5); await tool($); await done($); await answerNow()
  return lastTrace(h)
}
both('a secret straddling code point 8000 never leaves in part (redact before cut); the cut never ends inside a marker', async ($, on) => {
  const h = host(on, base())
  const t = await deliver($, h, 'x'.repeat(7990) + ' ' + SECRET + ' and then the rest')
  const m = t.user_messages[0]
  expect(m.truncated).toBe(true)
  expect([...m.text].length <= 8000).toBe(true)
  expect(m.truncated_chars > 0).toBe(true)
  expect(m.text.includes('ghp_') || m.text.includes(SECRET.slice(4, 12))).toBe(false)
  expect(/\[redacted[^\]]*$/.test(m.text)).toBe(false)
  expect(m.text.startsWith('x'.repeat(7990))).toBe(true)
})
both('exactly 8000 code points is not truncated; 8001 is: truncated true and truncated_chars 1', async ($, on) => {
  const h = host(on, base())
  const t = await deliver($, h, 'a'.repeat(8000), 'b'.repeat(8001))
  expect(t.user_messages.map((m: any) => [[...m.text].length, m.truncated, m.truncated_chars])).toEqual([[8000, false, undefined], [8000, true, 1]])
  expect(attached(h)[0].truncated_chars).toBe(1)
})
both('a text that is only markers after redaction is not sent, and is counted', async ($, on) => {
  const h = host(on, base())
  const t = await deliver($, h, SECRET)
  expect(t.user_messages).toBe(undefined)
  expect(attached(h)[0].empty_after_redaction).toBe(1)
})
both('a secret inside a normal correction is a marker in the trace (the same redact as the task text)', async ($, on) => {
  const h = host(on, base())
  const t = (await deliver($, h, `no, the token is ${SECRET} please use it`)).user_messages[0].text
  expect([t.includes(SECRET), t.includes('[redacted'), t.includes('please use it')]).toEqual([false, true, true])
})
both('(1) a ~3,000 character explanation with the correction in the LAST sentence arrives whole', async ($, on) => {
  const h = host(on, base())
  const body = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} explains how the release process works here.`).join(' ')
  const last = ' So please never treat GitHub CI as a gate for the server release.'
  const t = await deliver($, h, body + last)
  const m = t.user_messages[0]
  expect([[...m.text].length > 2500, m.truncated, m.text.endsWith(last)]).toEqual([true, false, true])
})
both('(2) a 200-line stack trace pasted in the middle: his sentences stay, the paste is ONE marker with its length, pasted_chars counted', async ($, on) => {
  const h = host(on, base())
  const trace = Array.from({ length: 200 }, (_, i) => `    at Object.fn${i} (/app/src/module${i}.js:${i + 1}:5)`).join('\n')
  const t = await deliver($, h, `Please look at this error first.\n<pasted_content id="1">${trace}</pasted_content id="1">\nBut the real problem is the config, not the code.`)
  const m = t.user_messages[0]
  const mk = /\[pasted block, (\d+) chars\]/.exec(m.text)!
  expect([m.text.includes('Please look at this error first.'), m.text.includes('But the real problem is the config, not the code.'), m.text.includes('at Object.fn')]).toEqual([true, true, false])
  expect([Number(mk[1]) > 8000, m.pasted_chars]).toEqual([true, Number(mk[1])])
  expect(attached(h)[0].pasted_chars).toBe(m.pasted_chars)
  expect([...m.text].length < 200).toBe(true)
})
both('untagged text is his text: a fenced block and console lines stay as typed (only a pasted_content tag marks a paste)', async ($, on) => {
  const h = host(on, base())
  const text = 'see this\n```\nconst a = 1\n```\nand also\n    at a (x.js:1:1)\n    at b (x.js:2:1)\nthat is all'
  const m = (await deliver($, h, text)).user_messages[0]
  expect([m.text, m.pasted_chars]).toEqual([text, undefined])
})
both('(3) over 8,000 own characters: cut, truncated_chars right, counted in the log', async ($, on) => {
  const h = host(on, base())
  const t = await deliver($, h, 'word '.repeat(2000) + 'THE END')
  const m = t.user_messages[0]
  expect([[...m.text].length, m.truncated, m.truncated_chars]).toEqual([8000, true, 10007 - 8000])
  expect(attached(h)[0].truncated_chars).toBe(m.truncated_chars)
})
both('(4) a secret inside a pasted block is redacted BEFORE marking (redaction first): neither the secret nor its block text leaves; the marker counts the redacted length', async ($, on) => {
  const h = host(on, base())
  const t = await deliver($, h, `my notes before\n<pasted_content id="1">curl -H "x: ${SECRET}" https://h.example/a</pasted_content id="1">\nmy notes after`)
  const m = t.user_messages[0]
  expect([m.text.includes('ghp_'), m.text.includes(SECRET.slice(4, 12)), /\[pasted block, \d+ chars\]/.test(m.text), m.text.includes('my notes after')]).toEqual([false, false, true, true])
  expect([m.pasted_chars > 0, m.pasted_chars < 'curl -H "x: "'.length + SECRET.length + 40]).toEqual([true, true])
})
both('a <pasted_content> block with code is replaced by the marker, his typed sentence around it stays; untagged lines stay', async ($, on) => {
  const h = host(on, base())
  const code = Array.from({ length: 8 }, (_, i) => `    at Object.fn${i} (/app/x${i}.js:1:1)`).join('\n')
  const t = await deliver($, h, `why does this fail?\n<pasted_content id="p1">${code}</pasted_content id="p1">\nand this one is not a paste:\n    at a (x.js:1:1)\n    at b (x.js:2:1)\n    at c (x.js:3:1)\n    at d (x.js:4:1)\n    at e (x.js:5:1)\n    at f (x.js:6:1)`)
  const m = t.user_messages[0]
  expect([m.text.includes('why does this fail?'), m.text.includes('at Object.fn'), m.text.includes('at f (x.js:6:1)'), /\[pasted block, \d+ chars\]/.test(m.text)]).toEqual([true, false, true, true])
})
both('a pasted PROSE paragraph (dictation) stays whole inside its pasted_content tags, counted as pasted_prose_chars', async ($, on) => {
  const h = host(on, base())
  const prose = 'I think we should wait with the release until the server team has confirmed the new field, because otherwise the lessons would be wrong.'
  const t = await deliver($, h, `ok, listen:\n<pasted_content id="p2">${prose}</pasted_content id="p2">`)
  const m = t.user_messages[0]
  expect([m.text.includes(`<pasted_content id="p2">${prose}</pasted_content id="p2">`), m.pasted_chars, m.pasted_prose_chars]).toEqual([true, undefined, prose.length])
  expect(attached(h)[0].pasted_prose_chars).toBe(prose.length)
})
both('mixed: a tagged prose block and a tagged code block in one text: prose kept, code replaced', async ($, on) => {
  const h = host(on, base())
  const prose = 'Please do not touch the second file, only the first one needs a change today.'
  const code = Array.from({ length: 6 }, (_, i) => `{"k${i}": [1, 2, ${i}], "x": (a == b)};`).join('\n')
  const t = await deliver($, h, `<pasted_content id="a">${prose}</pasted_content id="a"> and <pasted_content id="b">${code}</pasted_content id="b"> end`)
  const m = t.user_messages[0]
  expect([m.text.includes(prose), m.text.includes('"k0"'), /\[pasted block, \d+ chars\]/.test(m.text), m.text.endsWith(' end')]).toEqual([true, false, true, true])
})

// ---------- (d) caps ----------
both('11 delivered texts: the newest 10 are kept in typing order, the omitted count is in the trace and in the log row', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  for (let i = 1; i <= 11; i++) { h.advance(2); await typed($, `correction number ${i} for this task`) }
  h.advance(5); await tool($); await done($); await answerNow()
  const t = lastTrace(h)
  expect(t.user_messages.map((m: any) => m.text)).toEqual(Array.from({ length: 10 }, (_, i) => `correction number ${i + 2} for this task`))
  expect([t.user_messages_omitted, t.user_messages_omitted_chars]).toEqual([1, 'correction number 1 for this task'.length])
  expect([attached(h)[0].sent, attached(h)[0].omitted, attached(h)[0].omitted_chars]).toEqual([10, 1, 'correction number 1 for this task'.length])
})
both('over 24,000 code points in total: the newest are kept, the rest is counted as omitted entries and characters (trace and log)', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  for (let i = 1; i <= 5; i++) { h.advance(2); await typed($, `${i} `.repeat(3500)) }   // 7000 chars each
  h.advance(5); await tool($); await done($); await answerNow()
  const t = lastTrace(h)
  expect(t.user_messages.map((m: any) => m.text[0])).toEqual(['3', '4', '5'])
  expect(t.user_messages.reduce((n: number, m: any) => n + [...m.text].length, 0) <= 24000).toBe(true)
  expect([t.user_messages_omitted, t.user_messages_omitted_chars]).toEqual([2, 14000])
  expect([attached(h)[0].sent, attached(h)[0].omitted, attached(h)[0].omitted_chars, attached(h)[0].total_chars]).toEqual([3, 2, 14000, 21000])
})

// ---------- (e) / (f) undelivered ----------
both('a text typed after the last step that becomes its OWN turn is not in the ended turn\'s trace; the next trace has it only as its task', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  h.advance(100); await typed($, CORR)       // no later tool: the turn ends first (probe case 3)
  h.advance(100)
  await done($); await answerNow()
  expect(h.learns().length).toBe(1)
  expect(lastTrace(h).user_messages).toBe(undefined)
  expect([attached(h)[0].sent, attached(h)[0].undelivered]).toEqual([0, 1])
  await $.turn.start({ text: CORR, turnId: 't2' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/z.py', old_string: 'a', new_string: 'b' } as any)
  await $.turn.complete({ answer: 'two', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' } as any); await answerNow()
  expect(h.learns().length).toBe(2)
  const t2 = lastTrace(h)
  expect(t2.task).toBe('User request: ' + CORR)
  expect(t2.user_messages).toBe(undefined)
  expect(JSON.stringify(t2).split(CORR).length - 1).toBe(1)   // the text once: its task
})
both('a turn that ends with the text still waiting: undelivered, counted, not attached; only an EARLIER tool does not prove delivery', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)                       // tools ended at the start time
  h.advance(100); await typed($, CORR)
  await done($); await answerNow()
  expect(lastTrace(h).user_messages).toBe(undefined)
  expect(attached(h).map((r: any) => [r.sent, r.undelivered])).toEqual([[0, 1]])
})
both('a tool step of ANOTHER turn is no proof (the text waits for its own turn)', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  h.advance(100); await typed($, CORR); h.advance(100)
  await $.turn.start({ text: 'a machine turn start', turnId: 't9' } as any)   // another turn begins; t1's text was not delivered
  await tool($)
  await done($); await answerNow()
  expect(h.learns().every((l: any) => h.trace(l).user_messages === undefined)).toBe(true)
})
both('a turn.start that carries the waiting text drops the buffered entry (a deferred learn must not double-book it)', async ($, on) => {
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
  await mainTask($, h); h.advance(10); await typed($, CORR); h.advance(10); await tool($); await done($); await answerNow()
}
both('no announcement: the field is absent, nothing is buffered, the row says not_announced', async ($, on) => {
  const h = host(on, base({ announce: false }))
  await flow($, h)
  expect([sent(h), h.files.has(BUF)]).toEqual([false, false])
  expect(rowsOf(h).map((x: any) => x.reason)).toEqual(['not_announced'])
})
both('announcement present and the setting on: present', async ($, on) => {
  const h = host(on, base()); await flow($, h)
  expect(sent(h)).toBe(true)
})
both('(a) the repo file says true, the user config is silent: OFF, nothing buffered or sent (a cloned repo cannot grant consent)', async ($, on) => {
  const h = host(on, base({ user: undefined, repo: true })); await flow($, h)
  expect([sent(h), h.files.has(BUF)]).toEqual([false, false])
  expect(rowsOf(h).map((x: any) => x.reason)).toEqual(['switch_off'])
})
both('(b) the user config says true, the repo file says false: OFF (the repo may disable)', async ($, on) => {
  const h = host(on, base({ repo: false })); await flow($, h)
  expect([sent(h), h.files.has(BUF)]).toEqual([false, false])
})
both('(c) the user config says true, the repo file is silent or true: ON (still needs the announcement)', async ($, on) => {
  const h = host(on, base({ repo: true })); await flow($, h)
  expect(sent(h)).toBe(true)
})
both('(c2) the user config true, no repo file: ON; without the announcement: still off', async ($, on) => {
  const h = host(on, base({ announce: false })); await flow($, h)
  expect(sent(h)).toBe(false)
})
for (const v of ['not json{', '{"userMessages":"true"}', '{"userMessages":1}', '[true]', '{}', 'null'])
  both(`(e) a malformed or non-true user config (${v}) is OFF (fail closed)`, async ($, on) => {
    const h = host(on, base({ user: v })); await flow($, h)
    expect([sent(h), h.files.has(BUF)]).toEqual([false, false])
  })
both('(e2) a malformed repo file: the session is not bound, nothing is buffered or sent', async ($, on) => {
  const h = host(on, base({ files: { [CFG]: '{broken' } })); await flow($, h)
  expect([h.learns().length, h.files.has(BUF)]).toEqual([0, false])
})
both('an env variable ACE_USER_MESSAGES does nothing (no env switch exists)', async ($, on) => {
  const h = host(on, base({ user: undefined, env: { ACE_USER_MESSAGES: '1' } })); await flow($, h)
  expect(sent(h)).toBe(false)
})
both('(d) the one-time notice is shown once per user before the first text is buffered, states what travels and how to turn it off, never any text', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  h.advance(5); await typed($, CORR); h.advance(5); await typed($, 'a second correction text'); h.advance(5); await tool($); await done($); await answerNow()
  const lines = h.logs.filter((l: string) => l.startsWith('ACE: with userMessages'))
  expect(lines).toEqual([USER_MESSAGES_LINE])
  expect([USER_MESSAGES_LINE.includes('userMessages'), USER_MESSAGES_LINE.includes('config.json'), h.logs.join('\n').includes('second correction')]).toEqual([true, true, false])
  expect(h.files.has(`${ROOT}/user-messages-notice-v3`)).toBe(true)
})
both('the notice is not shown while a gate is closed (nothing is buffered)', async ($, on) => {
  const h = host(on, base({ user: undefined })); await flow($, h)
  expect(h.logs.some((l: string) => l.startsWith('ACE: with userMessages'))).toBe(false)
})
both('withdrawn between buffering and learn: dropped as not_announced, counted, not sent', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  h.advance(10); await typed($, CORR); h.advance(10); await tool($)
  h.put(SW, JSON.stringify({ on: false, at: T0S, org: 'org_t', project: PRJ }))
  await done($); await answerNow()
  expect(sent(h)).toBe(false)
  expect([attached(h)[0].sent, attached(h)[0].dropped]).toEqual([0, 'not_announced'])
})
both('a stale (> 7 days) announcement is no announcement', async ($, on) => {
  const h = host(on, base({ announce: false, files: { [SW]: JSON.stringify({ on: true, at: T0S - 8 * 86400, org: 'org_t', project: PRJ }) } }))
  await flow($, h)
  expect(sent(h)).toBe(false)
})
both('the search answer\'s supports list is stored per binding (engine answer: present key counts, absent key withdraws)', async ($, on) => {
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
both('ACE_REJECTION_MODEL=0: nothing buffered, nothing sent', async ($, on) => {
  const h = host(on, base({ env: { ACE_REJECTION_MODEL: '0' } })); await flow($, h)
  expect([sent(h), h.files.has(BUF)]).toEqual([false, false])
  expect(rowsOf(h).map((x: any) => x.reason)).toEqual(['model_off'])
})
both('disabled.flag: nothing buffered, nothing sent', async ($, on) => {
  const h = host(on, base({ files: { [`${SDIR}/disabled.flag`]: '' } })); await flow($, h)
  expect([h.learns().length, h.files.has(BUF)]).toEqual([0, false])
})
both('headless (isInteractive false): nothing buffered, nothing sent', async ($, on) => {
  const h = host(on, base())
  await $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
  await flow($, h)
  expect([sent(h), h.files.has(BUF)]).toEqual([false, false])
  expect(rowsOf(h).map((x: any) => x.reason)).toEqual(['headless'])
})
both('a gate that fails at learn time (ACE_REJECTION_MODEL set after buffering) drops the entries, counted', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  h.advance(10); await typed($, CORR); h.advance(10); await tool($)
  h.env.ACE_REJECTION_MODEL = '0'
  await done($); await answerNow()
  expect(sent(h)).toBe(false)
  expect([attached(h)[0].sent, attached(h)[0].dropped]).toEqual([0, 'model_off'])
})
both('ACE_TRACE_SINK: the field is only in the sink file; no learn is spawned, nothing is sent', async ($, on) => {
  const h = host(on, base({ env: { ACE_TRACE_SINK: 'file:/home/u/sink' } }))
  await flow($, h)
  expect(h.learns().length).toBe(0)
  const files = [...h.files.keys()].filter(k => k.startsWith('/home/u/sink/'))
  expect(files.length).toBe(1)
  expect(JSON.parse(h.files.get(files[0]!)!).user_messages.map((m: any) => m.text)).toEqual([CORR])
})

// ---------- (i) subagents ----------
both('a subagent trace never carries user_messages (main traces only)', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  await spawn($, 'research the second module and report back to me')
  h.advance(10); await typed($, CORR); h.advance(10)
  await $.tool.call({ tool: 'Bash', command: 'sub work', agentId: 'agent-1' } as any)
  await tool($)                              // the main turn's own step delivers it
  await done($, 'sub result', 'agent-1')
  await done($, 'main result'); await answerNow()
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
both('log rows carry counts only: no text (not even redacted) in any user_message row; the buffer is a private (0600) write, gone after the learn', async ($, on) => {
  const h = host(on, base())
  await mainTask($, h)
  h.advance(10); await typed($, PROBE); h.advance(10)
  await typed($, `${PROBE} from a peer`, 'peer')
  expect(h.runs.some((r: any) => r.argv[0] === '/bin/sh' && r.argv[2] === PRIVATE_WRITE_SH && r.argv[4] === BUF)).toBe(true)
  await tool($); await done($); await answerNow()
  const mine = JSON.stringify(rowsOf(h))
  expect(rowsOf(h).length >= 3).toBe(true)
  expect([mine.includes('ZEBRA'), mine.includes('walrus')]).toEqual([false, false])
  expect(lastTrace(h).user_messages[0].text).toBe(PROBE)
  expect(h.files.has(BUF)).toBe(false)
  const other = [...h.files].filter(([k]) => !k.includes('user-messages-main') && !k.includes('ace-trace-') && !k.includes('mod-pending-main'))
  expect(other.filter(([, v]) => v.includes('ZEBRA')).map(([k]) => k)).toEqual([])
})

// the real shape (probe): the CLOSING tag carries the id too
both('<pasted_content id="1"> ... </pasted_content id="1">: two different blocks, both tags with ids', async ($, on) => {
  const h = host(on, base())
  const code = Array.from({ length: 6 }, (_, i) => `{"k${i}": [1, 2, ${i}], "x": (a == b)};`).join('\n')
  const t = await deliver($, h, `first: <pasted_content id="7">${code}</pasted_content id="7"> then <pasted_content id="8">${code}x</pasted_content id="8">`)
  const m = t.user_messages[0]
  expect([(m.text.match(/\[pasted block, \d+ chars\]/g) ?? []).length, m.text.includes('pasted_content'), m.text.includes('"k0"'), m.text.startsWith('first: ')]).toEqual([2, false, false, true])
})

// ---------- server contract: kept pasted PROSE stays marked exactly as Claude Code writes it (a quote counts as his words only outside the mark; a message that is exactly one paste counts as his) ----------
const O = (id: string) => `<pasted_content id="${id}">`, C = (id: string) => `</pasted_content id="${id}">`
const PROSE = 'I think we should wait with the release until the server team has confirmed the new field today.'
const opens = (x: string) => (x.match(/<pasted_content\b[^>]*>/g) ?? []).length, closes = (x: string) => (x.match(/<\/pasted_content\b[^>]*>/g) ?? []).length
both('tags: a prose paste is kept with both tags and their id; a message that is exactly one paste is sent as exactly that', async ($, on) => {
  const h = host(on, base())
  const t = await deliver($, h, O('4821') + PROSE + C('4821'))
  expect(t.user_messages[0].text).toBe(O('4821') + PROSE + C('4821'))
})
both('tags: two pastes, one prose (kept with tags) one code (marker), his sentence between them', async ($, on) => {
  const h = host(on, base())
  const code = Array.from({ length: 6 }, (_, i) => `{"k${i}": [1, 2, ${i}], "x": (a == b)};`).join('\n')
  const t = await deliver($, h, `look: ${O('1')}${PROSE}${C('1')} and this log ${O('2')}${code}${C('2')} ok`)
  expect(t.user_messages[0].text).toBe(`look: ${O('1')}${PROSE}${C('1')} and this log [pasted block, ${code.length} chars] ok`)
})
both('tags: an opening tag without its close makes the whole message a marker: nothing of it counts as his words, so it is not sent', async ($, on) => {
  const h = host(on, base())
  const t = await deliver($, h, 'listen: ' + O('7') + PROSE.repeat(3))
  expect(t.user_messages).toBe(undefined)
})
both('tags: the 8,000 cut inside a paste shortens its inner text and re-adds the closing tag within the limit, counted in truncated_chars', async ($, on) => {
  const h = host(on, base())
  const long = 'we wait for the server team before the release. '.repeat(250)
  const raw = 'before ' + O('9') + long + C('9')
  const m = (await deliver($, h, raw)).user_messages[0]
  expect([[...m.text].length <= 8000, [...m.text].length > 7900, m.text.startsWith('before ' + O('9')), m.text.endsWith(C('9')), opens(m.text), closes(m.text), m.truncated]).toEqual([true, true, true, true, 1, 1, true])
  expect(m.truncated_chars).toBe(raw.length - ([...m.text].length - C('9').length))
})
both('tags: a cut that falls on the tag syntax itself never leaves half a tag or an empty unclosed paste', async ($, on) => {
  const h = host(on, base())
  for (const pad of [7975, 7985, 7999]) {
    const m = (await deliver($, h, 'a'.repeat(pad) + ' ' + O('123456') + PROSE + C('123456'))).user_messages.at(-1)
    expect([[...m.text].length <= 8000, opens(m.text), closes(m.text), /<\/?pasted[^>]*$/.test(m.text), m.truncated]).toEqual([true, opens(m.text), opens(m.text), false, true])
  }
})
both('tags: redaction inside a tagged block and next to the tag keeps the tags', async ($, on) => {
  const h = host(on, base())
  const t = await deliver($, h, `${SECRET} ${O('5')}we wait, the token is ${SECRET} and then we release it all.${C('5')} ${SECRET}`)
  const x = t.user_messages[0].text
  expect([x.includes(SECRET.slice(4, 12)), x.includes(O('5')), x.includes(C('5'))]).toEqual([false, true, true])
})
both('tags: where redaction would swallow a tag the whole message counts as pasted: here only a redaction is left, so it is not sent', async ($, on) => {
  const h = host(on, base())
  const t = await deliver($, h, `deploy with password: ${O('6')}hunter2hunter2 and the rest of my words here${C('6')} thanks`)
  expect([t.user_messages, JSON.stringify(t).includes('hunter2')]).toEqual([undefined, false])
})
both('tags: a tagged paste of markers only is not sent', async ($, on) => {
  const h = host(on, base())
  const t = await deliver($, h, O('3') + SECRET + C('3'))
  expect(t.user_messages).toBe(undefined)
})
