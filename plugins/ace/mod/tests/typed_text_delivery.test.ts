// A typed text belongs to the running task only on the HOST's proof: a `prompt.attachment` of type `queued_command` (the engine injecting that queued text into
// the running turn for the model, once per delivered text). A host that raises it (seen once in this session, or on this host version in this data root) is a
// NEW host: there a tool call's end is no proof; a text without its event stays waiting and is the task text of its own turn. A session that never saw the
// event is an OLD host: the old rule (a main tool call of the same turn ended after the typing) holds unchanged (user_messages*.test.ts run in that mode).
// ASSUMPTION: `wrap` below is NOT a captured host text. The engine's real framing of a queued_command is unverified; the mod matches the typed text only as a
// whole line (or lines) of the attachment text, so a framing that puts it inside a line proves nothing (the text is then simply not proven: safe).
import { expect } from 'claude-code/testing'
import { both, answerNow } from './both.ts'
import S8 from './fixtures/search_8.ts'
import { PRJ, ROOT, SDIR, defaults, host, mainTask, settle, until } from './helpers.ts'
import { USER_MESSAGES_FILE, switchFileFor } from '../lib/cohort.ts'
import { test } from './t.ts'
import { pendingHead, pendingMatches } from '../io/state.ts'

const ON = { [`${ROOT}/${switchFileFor(USER_MESSAGES_FILE, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }), '/home/u/.config/ace/config.json': JSON.stringify({ userMessages: true }) }
// the engine's framing around the typed text (the mod compares the typed text inside it, never the framing)
const wrap = (t: string) => `The user sent the following message:\n${t}\n\nPlease address this message and continue with your tasks.`
const delivered = ($: any, t: string, extra: any = {}) => $.prompt.attachment({ type: 'queued_command', text: wrap(t), origin: { kind: 'engine' }, ...extra } as any)
const NOTE = '<task-notification><task-id>b1</task-id><status>completed</status></task-notification>'
const typed = ($: any, text: string, kind = 'composer') => $.prompt.submit({ text, wait: false, origin: { kind }, turnId: 't1' } as any)
const complete = ($: any, turnId: string, answer = 'done') => $.turn.complete({ answer, durationMs: 5, isAborted: false, turnId, reason: 'answer' } as any)
const traces = (h: any) => h.learns().map((l: any) => h.trace(l))
const attachedRows = (h: any) => h.rows().filter((r: any) => r.event === 'user_messages_attached')
const slowHost = (on: any, o: any = {}) => {
  const slow = { running: false, release: () => {} }
  const h = host(on, { search: () => ({ stdout: S8 }), files: { ...ON, ...(o.files ?? {}) },
    toolResult: (e: any) => e.command === 'slow' ? new Promise(r => { slow.running = true; slow.release = () => { slow.running = false; r({ result: { stdout: 'ok', stderr: '', interrupted: false } }) } }) as any : undefined })
  return { h, slow }
}
// a new host: a machine text (a background task's notification) was delivered into the first turn, so this session has seen the event
const newHost = async ($: any, h: any) => { await mainTask($, h); await delivered($, NOTE) }
const slowCall = async ($: any, slow: { running: boolean }) => { const p = $.tool.call({ tool: 'Bash', command: 'slow' } as any); await until('the slow call running in the host', () => slow.running); return { p } }  // wrapped: an async function returning the promise would wait for it

both('new host: a typed text with its queued_command event stays with the running task, at the step after which it was injected', async ($, on) => {
  const { h } = slowHost(on)
  await newHost($, h)                                  // steps 1, 2
  h.advance(100); await typed($, 'no, use the other file instead please'); h.advance(100)
  await $.tool.call({ tool: 'Bash', command: 'cat x' } as any)   // step 3 ends: no proof by itself
  await delivered($, 'no, use the other file instead please')    // the engine injects it with the next request
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  expect(traces(h)[0].user_messages.map((m: any) => [m.text, m.after_step])).toEqual([['no, use the other file instead please', 3]])
  expect([attachedRows(h)[0].delivered, attachedRows(h)[0].undelivered]).toEqual([1, 0])
})

both('new host, twin of "the delivering tool may have started before the typing": the call ended after the typing, but only the event proves delivery', async ($, on) => {
  const { h, slow } = slowHost(on)
  await newHost($, h)
  const { p } = await slowCall($, slow)
  h.advance(100); await typed($, 'and also rename the helper please'); h.advance(100)
  slow.release(); await p                              // step 3
  await delivered($, 'and also rename the helper please')
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  expect(traces(h)[0].user_messages.map((m: any) => m.after_step)).toEqual([3])
})

both('new host: a text without the event is not attached; it runs as its own turn and travels once, as that task\'s text', async ($, on) => {
  const { h, slow } = slowHost(on)
  await newHost($, h)
  const P = 'and also rename the helper to typedProbe please'
  const { p } = await slowCall($, slow)
  h.advance(100); await typed($, P); h.advance(100)
  slow.release(); await p
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  await $.turn.start({ text: P, turnId: 't2' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/z.py', old_string: 'a', new_string: 'b' } as any)
  await complete($, 't2', 'renamed'); await answerNow(); await settle(h, 2)
  expect(traces(h)[0].user_messages).toBe(undefined)
  expect(traces(h)[1].task).toBe('User request: ' + P)
  expect(traces(h).reduce((n: number, x: any) => n + JSON.stringify(x).split(P).length - 1, 0)).toBe(1)
})

both('new host: several texts behind one call, only the second gets its event: only that one is attached, the others are undelivered', async ($, on) => {
  const { h, slow } = slowHost(on)
  await newHost($, h)
  const T = ['first queued text, about the parser', 'second queued text, about the band', 'third queued text, about the docs']
  const { p } = await slowCall($, slow)
  for (const t of T) { h.advance(100); await typed($, t) }
  h.advance(100); slow.release(); await p
  await delivered($, T[1]!)
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  expect(traces(h)[0].user_messages.map((m: any) => [m.text, m.after_step])).toEqual([[T[1], 3]])
  expect(attachedRows(h)[0].undelivered).toBe(2)
})

both('first turn on a new host: no event seen before; the tool end marks both, the one event proves one: the other is not attached', async ($, on) => {
  const { h, slow } = slowHost(on)
  await mainTask($, h)                                 // no event yet in this session
  const { p } = await slowCall($, slow)
  h.advance(100); await typed($, 'the absorbed one, please read it'); h.advance(100); await typed($, 'the queued one, it runs on its own'); h.advance(100)
  slow.release(); await p
  await delivered($, 'the absorbed one, please read it')
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  expect(traces(h)[0].user_messages.map((m: any) => m.text)).toEqual(['the absorbed one, please read it'])
})

both('an event for a machine message, for a text of another origin or of a subagent is no proof for a typed text', async ($, on) => {
  const { h } = slowHost(on)
  await newHost($, h)
  h.advance(100); await typed($, 'a peer text that is long enough', 'peer'); h.advance(100)
  await typed($, 'my own correction, typed here'); h.advance(100)
  await $.tool.call({ tool: 'Bash', command: 'cat x' } as any)
  await delivered($, NOTE)
  await delivered($, 'a peer text that is long enough')
  await delivered($, 'my own correction, typed here', { agentId: 'sub-1' })   // a subagent's request carried it: not the main turn
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  expect(traces(h)[0].user_messages).toBe(undefined)
  expect(attachedRows(h)[0].undelivered).toBe(1)
})

both('the join is the whole typed text: "yes" and "yes please" both wait, the event of "yes please" proves only that one', async ($, on) => {
  const { h } = slowHost(on)
  await newHost($, h)
  h.advance(100); await typed($, 'yes'); h.advance(100); await typed($, 'yes please'); h.advance(100)
  await $.tool.call({ tool: 'Bash', command: 'cat x' } as any)
  await delivered($, 'yes please')
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  expect(traces(h)[0].user_messages.map((m: any) => m.text)).toEqual(['yes please'])
})

both('the attachment is passed on unchanged', async ($, on) => {
  const { h } = slowHost(on)
  await mainTask($, h)
  h.advance(100); await typed($, 'no, use the other file instead please')
  const r = await delivered($, 'no, use the other file instead please')
  expect(r.text).toBe(wrap('no, use the other file instead please'))
  expect((await $.prompt.attachment({ type: 'todo_reminder', text: 'a reminder', origin: { kind: 'engine' } } as any)).text).toBe('a reminder')
})

both('a host version that showed the event in this data root is a new host from the first turn of a later session', async ($, on) => {
  on('session.version', () => ({ value: { version: '2.1.346', base: '2.1.346', buildTime: '' } }))
  const { h, slow } = slowHost(on, { files: { [`${ROOT}/host-queued-command-2.1.346`]: '1' } })
  await mainTask($, h)
  const { p } = await slowCall($, slow)
  h.advance(100); await typed($, 'typed behind the call, never injected'); h.advance(100)
  slow.release(); await p
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  expect(traces(h)[0].user_messages).toBe(undefined)
})

both('the first queued_command marks the session and this host version (a machine text is enough; no text is ever written)', async ($, on) => {
  on('session.version', () => ({ value: { version: '2.1.346', base: '2.1.346', buildTime: '' } }))
  const { h } = slowHost(on)
  await mainTask($, h)
  expect(h.files.has(`${ROOT}/host-queued-command-2.1.346`)).toBe(false)
  await delivered($, NOTE)
  expect([h.files.get(`${ROOT}/host-queued-command-2.1.346`), h.files.get(`${SDIR}/host-queued-command`)]).toEqual(['1', '1'])
})

both('a short waiting text ("no", "ok") is never proven by a machine message holding those letters inside words or as a word in a sentence', async ($, on) => {
  const { h } = slowHost(on)
  await newHost($, h)
  h.advance(100); await typed($, 'no'); h.advance(10); await typed($, 'ok'); h.advance(100)
  await $.tool.call({ tool: 'Bash', command: 'cat x' } as any)
  await $.prompt.attachment({ type: 'queued_command', text: '<task-notification>\nthe notification is ok, no errors; token booked\n</task-notification>', origin: { kind: 'engine' } } as any)
  await delivered($, 'there was no error, it is ok now')   // not a machine wrapper: the words only inside a sentence
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  expect(traces(h)[0].user_messages).toBe(undefined)
  const r = attachedRows(h)[0]
  expect([r.undelivered, r.proof_host_event, r.proof_tool_end, r.inf_dropped, r.host_known, r.qc_unmatched]).toEqual([2, 0, 0, 0, true, 2])
})

both('a machine message whose framed text is the typed text on a line of its own proves nothing (the mod\'s machine check)', async ($, on) => {
  const { h } = slowHost(on)
  await newHost($, h)
  h.advance(100); await typed($, 'please continue with the docs'); h.advance(100)
  await $.tool.call({ tool: 'Bash', command: 'cat x' } as any)
  await $.prompt.attachment({ type: 'queued_command', text: '<task-notification>\nplease continue with the docs\n</task-notification>', origin: { kind: 'engine' } } as any)
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  expect(traces(h)[0].user_messages).toBe(undefined)
})

both('a typed text of several lines is proven when the attachment holds it as whole lines', async ($, on) => {
  const { h } = slowHost(on)
  await newHost($, h)
  const T = 'first line of my note\nsecond line of it'
  h.advance(100); await typed($, T); h.advance(100)
  await $.tool.call({ tool: 'Bash', command: 'cat x' } as any)
  await delivered($, T)
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  expect(traces(h)[0].user_messages.map((m: any) => m.text)).toEqual([T])
  const r = attachedRows(h)[0]
  expect([r.proof_host_event, r.proof_tool_end, r.inf_dropped, r.host_known, r.qc_unmatched]).toEqual([1, 0, 0, true, 0])
})

both('rows: the first turn on a new host counts the event proof and the dropped tool-end step', async ($, on) => {
  const { h, slow } = slowHost(on)
  await mainTask($, h)
  const { p } = await slowCall($, slow)
  h.advance(100); await typed($, 'the absorbed one, please read it'); h.advance(100); await typed($, 'the queued one, it runs on its own'); h.advance(100)
  slow.release(); await p
  await delivered($, 'the absorbed one, please read it')
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  const r = attachedRows(h)[0]
  expect([r.delivered, r.undelivered, r.proof_host_event, r.proof_tool_end, r.inf_dropped, r.host_known, r.qc_unmatched]).toEqual([1, 1, 1, 0, 1, true, 0])
})

both('old host (no event ever): the tool end proves it, as before; the rows say so', async ($, on) => {
  const { h } = slowHost(on)
  await mainTask($, h)
  h.advance(100); await typed($, 'no, use the other file instead please'); h.advance(100)
  await $.tool.call({ tool: 'Bash', command: 'cat x' } as any)
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  expect(traces(h)[0].user_messages.map((m: any) => m.after_step)).toEqual([3])
  const r = attachedRows(h)[0]
  expect([r.proof_host_event, r.proof_tool_end, r.inf_dropped, r.host_known, r.qc_unmatched]).toEqual([0, 1, 0, false, 0])
})

both('old host: the host check reads the version once per load, not at every tool end with a waiting text', async ($, on) => {
  let asked = 0
  on('session.version', () => { asked++; return { value: { version: '2.1.311', base: '2.1.311', buildTime: '' } } })
  const { h } = slowHost(on)
  await mainTask($, h)
  const before = asked
  h.advance(100); await typed($, 'no, use the other file instead please'); h.advance(100)
  for (let i = 0; i < 4; i++) await $.tool.call({ tool: 'Bash', command: 'cat x' } as any)
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  expect(asked - before <= 1 && asked <= 1).toBe(true)
})

// OLD HOST, the "immediate" shape: the old task's trace is sent at its turn end with the text marked delivered by the tool end; the text then runs as its own
// turn. Today's rule, kept on a host never seen raising the event: with the answer at once the old trace carries it at the tool-end step (sent before the own
// turn starts); with the self-eval window the own turn's start takes it back out of the old trace (dropPromoted). Either way the own turn has it as task text.
both('old host, immediate shape: the old trace carries the tool-end text unless the own turn starts inside the self-eval window; the own turn learns it as its task', async ($, on) => {
  const { h, slow } = slowHost(on)
  await mainTask($, h)
  const P = 'and also rename the helper to typedProbe please'
  const { p } = await slowCall($, slow)
  h.advance(100); await typed($, P); h.advance(100)
  slow.release(); await p
  await complete($, 't1'); await until('the old learn is sent (plain) or its self-eval is pending (default): t2 must start inside that window', () => h.learns().length >= 1 || defaults.held.length >= 1)
  await $.turn.start({ text: P, turnId: 't2' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/z.py', old_string: 'a', new_string: 'b' } as any)
  await complete($, 't2', 'renamed'); await answerNow(); await settle(h, 2)
  expect(traces(h)[1].task).toBe('User request: ' + P)
  expect(traces(h)[0].user_messages?.map((m: any) => [m.text, m.after_step])).toEqual(defaults.selfEval ? undefined : [[P, 3]])
})

both('a re-asked old event (resume, a newly hooking plugin) outside a running main turn proves nothing; its text runs as its own turn once', async ($, on) => {
  const { h, slow } = slowHost(on)
  await newHost($, h)
  const P = 'typed behind the call, queued by the host'
  const { p } = await slowCall($, slow)
  h.advance(100); await typed($, P); h.advance(100)
  slow.release(); await p
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  await delivered($, P)                                 // between turns: no main turn is running
  await $.turn.start({ text: P, turnId: 't2' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/z.py', old_string: 'a', new_string: 'b' } as any)
  await complete($, 't2'); await answerNow(); await settle(h, 2)
  expect(traces(h)[0].user_messages).toBe(undefined)
  expect(traces(h).reduce((n: number, x: any) => n + JSON.stringify(x).split(P).length - 1, 0)).toBe(1)
})

// LIMIT, pinned: the event carries no turn id, no delivery id and no time of the delivery. A re-asked OLD event whose text equals a text typed in the RUNNING
// turn and waiting there cannot be told from that text's own delivery: it proves it.
both('LIMIT: a re-asked old event with the same text as a newly waiting text of the running turn proves that text (indistinguishable)', async ($, on) => {
  const { h } = slowHost(on)
  await newHost($, h)
  await $.turn.complete({ answer: 'done', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' } as any); await answerNow(); await settle(h, 1)
  await $.prompt.submit({ text: 'a second task about the band, please', wait: false, origin: { kind: 'composer' } } as any)
  await $.turn.start({ text: 'a second task about the band, please', turnId: 't2' } as any)
  await $.tool.call({ tool: 'Bash', command: 'cat x' } as any)
  h.advance(100); await $.prompt.submit({ text: 'yes, go on', wait: false, origin: { kind: 'composer' }, turnId: 't2' } as any); h.advance(100)
  await delivered($, 'yes, go on')                      // stands for a re-ask of an older delivery of the same words: nothing tells them apart
  await complete($, 't2'); await answerNow(); await settle(h, 2)
  expect(traces(h)[1].user_messages.map((m: any) => m.text)).toEqual(['yes, go on'])
})

// the join compares Unicode NFC with line ends unified (\r\n, \r -> \n), on both sides; only the hash sees that form, nothing stored or sent
const NFD = (t: string) => t.normalize('NFD'), NFC = (t: string) => t.normalize('NFC')
const FORMS = ['un café noir, merci', '한국어 문장을 확인해', 'Tiếng Việt có dấu nhé']
both('a text typed in decomposed form (NFD) is proven by its composed form (NFC) in the attachment, and the reverse; the trace keeps the typed form', async ($, on) => {
  const { h } = slowHost(on)
  await newHost($, h)
  for (const t of FORMS) { h.advance(100); await typed($, NFD(t)); h.advance(10); await typed($, NFC(t) + ' (composed)') }
  await $.tool.call({ tool: 'Bash', command: 'cat x' } as any)
  for (const t of FORMS) { await delivered($, NFC(t)); await delivered($, NFD(t + ' (composed)')) }
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  const got = traces(h)[0].user_messages.map((m: any) => m.text)
  expect(got).toEqual(FORMS.flatMap(t => [NFD(t), NFC(t) + ' (composed)']))   // exactly as typed (redaction aside): the normal form is for the hash only
  expect(attachedRows(h)[0].proof_host_event).toBe(6)
})

both('a typed text of several lines with \\r\\n line ends is proven by its attachment with \\n', async ($, on) => {
  const { h } = slowHost(on)
  await newHost($, h)
  h.advance(100); await typed($, 'first line of my note\r\nsecond line of it\rthird'); h.advance(100)
  await $.tool.call({ tool: 'Bash', command: 'cat x' } as any)
  await delivered($, 'first line of my note\nsecond line of it\nthird')
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  expect(traces(h)[0].user_messages.length).toBe(1)
  expect(attachedRows(h)[0].proof_host_event).toBe(1)
})

both('own turn, exact match in NFD and NFC: a tool-end-marked text typed in NFD whose own turn starts with the NFC text is that turn\'s own (old host)', async ($, on) => {
  const { h, slow } = slowHost(on)
  await mainTask($, h)
  const P = 'renommer la méthode café en thé, s’il vous plaît'
  const { p } = await slowCall($, slow)
  h.advance(100); await typed($, NFD(P)); h.advance(100)
  slow.release(); await p
  await complete($, 't1'); await until('the old learn is sent (plain) or its self-eval is pending (default): t2 must start inside that window', () => h.learns().length >= 1 || defaults.held.length >= 1)
  await $.turn.start({ text: NFC(P), turnId: 't2' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/z.py', old_string: 'a', new_string: 'b' } as any)
  await complete($, 't2', 'renamed'); await answerNow(); await settle(h, 2)
  // with the answer at once the old trace was sent before t2 started (today's rule); in the self-eval window t2's start takes it back out by the exact match
  expect(traces(h)[0].user_messages?.map((m: any) => m.text)).toEqual(defaults.selfEval ? undefined : [NFD(P)])
})

// the origin an attachment names (PromptAttachmentOrigin: engine | hook | plugin): a queued delivery is the engine's; any other origin proves nothing
both('an event that is not the engine\'s own (a settings hook, a plugin, an unknown kind) proves nothing, even with the whole text', async ($, on) => {
  const { h } = slowHost(on)
  await newHost($, h)
  h.advance(100); await typed($, 'continue'); h.advance(100)
  await $.tool.call({ tool: 'Bash', command: 'cat x' } as any)
  for (const origin of [{ kind: 'hook', event: 'UserPromptSubmit' }, { kind: 'plugin', event: 'prompt.submit' }, { kind: 'scheduled-trigger' }, { kind: 'coordinator' }])
    await $.prompt.attachment({ type: 'queued_command', text: 'continue', origin } as any)
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  expect(traces(h)[0].user_messages).toBe(undefined)
  expect(attachedRows(h)[0].qc_unmatched).toBe(4)
})

both('one event carrying two waiting texts, each as its own lines, proves both', async ($, on) => {
  const { h } = slowHost(on)
  await newHost($, h)
  h.advance(100); await typed($, 'first message, on the parser'); h.advance(10); await typed($, 'second message, on the band'); h.advance(100)
  await $.tool.call({ tool: 'Bash', command: 'cat x' } as any)
  await delivered($, 'first message, on the parser\n\nsecond message, on the band')
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  expect(traces(h)[0].user_messages.map((m: any) => m.text)).toEqual(['first message, on the parser', 'second message, on the band'])
})

both('two identical waiting texts: one stretch proves one (the oldest); two stretches prove both', async ($, on) => {
  const { h } = slowHost(on)
  await newHost($, h)
  h.advance(100); const t0 = h.now(); await typed($, 'yes, go on'); h.advance(10); await typed($, 'yes, go on'); h.advance(100)
  await $.tool.call({ tool: 'Bash', command: 'cat x' } as any)
  await delivered($, 'yes, go on')
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  expect(traces(h)[0].user_messages.map((m: any) => m.ts)).toEqual([new Date(t0).toISOString()])
  expect(attachedRows(h)[0].undelivered).toBe(1)
})
both('two identical waiting texts, two stretches in one event: both proven', async ($, on) => {
  const { h } = slowHost(on)
  await newHost($, h)
  h.advance(100); await typed($, 'yes, go on'); h.advance(10); await typed($, 'yes, go on'); h.advance(100)
  await $.tool.call({ tool: 'Bash', command: 'cat x' } as any)
  await delivered($, 'yes, go on\nyes, go on')
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  expect(traces(h)[0].user_messages.length).toBe(2)
})

both('tie-break, longest first: "a\\nb" and "b" wait, one stretch "a\\nb" proves the longer one only (a line is used once)', async ($, on) => {
  const { h } = slowHost(on)
  await newHost($, h)
  h.advance(100); await typed($, 'the second line again'); h.advance(10); await typed($, 'my first line here\nthe second line again'); h.advance(100)
  await $.tool.call({ tool: 'Bash', command: 'cat x' } as any)
  await delivered($, 'my first line here\nthe second line again')
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  expect(traces(h)[0].user_messages.map((m: any) => m.text)).toEqual(['my first line here\nthe second line again'])
})

both('a typed text with a line that starts like a machine prefix is not proven; it runs as its own turn and travels once', async ($, on) => {
  const { h } = slowHost(on)
  await newHost($, h)
  const P = 'please look at this output\n<task-notification> is what it printed'
  h.advance(100); await typed($, P); h.advance(100)
  await $.tool.call({ tool: 'Bash', command: 'cat x' } as any)
  await delivered($, P)
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  await $.turn.start({ text: P, turnId: 't2' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/z.py', old_string: 'a', new_string: 'b' } as any)
  await complete($, 't2'); await answerNow(); await settle(h, 2)
  expect(traces(h)[0].user_messages).toBe(undefined)
  expect(traces(h).reduce((n: number, x: any) => n + JSON.stringify(x).split('is what it printed').length - 1, 0)).toBe(1)
})

both('host_known in the queue-only learn reads the markers (the first learn of a load with no typed text of its own)', async ($, on) => {
  on('session.version', () => ({ value: { version: '2.1.346', base: '2.1.346', buildTime: '' } }))
  const rec = { task: null, ts: 1_800_000_000_000, text: 'an earlier undelivered text', truncated: false, head: 'x', n: 1, source: 'midturn_undelivered' }
  const { h } = slowHost(on, { files: { [`${ROOT}/host-queued-command-2.1.346`]: '1', [`${SDIR}/user-messages-queue.json`]: JSON.stringify({ records: [rec], dropped: 0 }) } })
  await mainTask($, h)
  await complete($, 't1'); await answerNow(); await settle(h, 1)
  expect(attachedRows(h)[0].host_known).toBe(true)
})

test('pending head: a megabyte turn text gives the same answer for a head inside the scan window (only the reachable part is normalised)', () => {
  const P = 'Tiếng Việt có dấu nhé, and a café'.normalize('NFD')
  const pend = pendingHead(P, '')
  expect(pendingMatches(pend, 'x'.repeat(100) + P.normalize('NFC') + 'y'.repeat(1_000_000))).toBe(true)
  expect(pendingMatches(pend, 'x'.repeat(5000) + P + 'y'.repeat(1_000_000))).toBe(false)   // beyond the window, as before
  expect(pendingMatches(pend, 'é'.repeat(4000) + P + 'y'.repeat(1_000_000))).toBe(true)  // decomposed before it: NFC shortens, still inside
})
