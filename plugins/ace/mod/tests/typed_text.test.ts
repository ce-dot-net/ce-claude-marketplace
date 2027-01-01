// Two faults of texts a person types into a RUNNING turn (io/usermsg.ts, handlers/prompt.ts, handlers/turn.ts).
// DOUBLE: a text whose own turn proves it never arrived in the turn it was typed into (the host ran it as its own turn) must not travel as a message of
//   the OLD task too: it is the new task's text, once. A text truly delivered into the running turn stays with that task.
// LOST: a text typed into a turn a MACHINE opened (bound to no person's task) is never dropped: it reaches a learned trace, once.
import { expect } from 'claude-code/testing'
import { both, answerNow } from './both.ts'
import S8 from './fixtures/search_8.ts'
import { test } from './t.ts'
import { HUMAN, PRJ, ROOT, SDIR, SID, defaults, host, mainTask, quiet, settle, submit, until } from './helpers.ts'
import { PARTIAL_TRACES_FILE, USER_MESSAGES_FILE, switchFileFor } from '../lib/cohort.ts'

const ANN = (f: string) => ({ [`${ROOT}/${switchFileFor(f, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }) })
const GC = '/home/u/.config/ace/config.json'
const P = 'and also rename the helper to typedProbe please'
const Q = HUMAN + ' and now the second part, the band'
const EDIT = { tool: 'Edit', file_path: '/proj/z.py', old_string: 'a', new_string: 'b' }
const NOTE = '<task-notification>\n<task-id>b7x2k9q1</task-id>\n<status>completed</status>\n<summary>Background command "npm test" completed (exit code 0)</summary>\n</task-notification>'
const PEER = '<cross-session-message from="bridge:session_x" from-name="Peer">please probe the nuc over ssh and fix the broken unit file there</cross-session-message>'
const PEER_SHORT = '<cross-session-message from="bridge:session_x" from-name="Peer">ok</cross-session-message>'
// a host with a slow Bash `slow` that ends when the test releases it
function mk(on: any, partial = false) {
  const slow = { running: false, release: () => {} }
  const h = host(on, { search: () => ({ stdout: S8 }), mockClock: true, files: { ...ANN(USER_MESSAGES_FILE), ...(partial ? ANN(PARTIAL_TRACES_FILE) : {}), [GC]: JSON.stringify({ userMessages: true, partialTraces: true }) },
    toolResult: (e: any) => (e.command === 'slow' || e.file_path === '/slow') ? new Promise(r => { slow.running = true; slow.release = () => { slow.running = false; r({ result: { stdout: 'ok', stderr: '', interrupted: false } }) } }) as any : undefined })
  return Object.assign(h, { slow })
}
const typed = ($: any, text: string, turnId = 't1') => $.prompt.submit({ text, wait: false, origin: { kind: 'composer' }, turnId } as any)
const complete = ($: any, turnId: string, answer = 'done') => $.turn.complete({ answer, durationMs: 5, isAborted: false, turnId, reason: 'answer' } as any)
const traces = (h: any) => h.learns().map((l: any) => h.trace(l))
const times = (h: any, text: string) => traces(h).reduce((n: number, t: any) => n + JSON.stringify(t).split(text).length - 1, 0)
const msgs = (t: any) => (t?.user_messages ?? []).map((m: any) => m.text)
const bg = ($: any) => $.classic.Stop({ session_id: SID, background_tasks: [{ type: 'subagent', status: 'running' }] } as any)
// time between two events: the file times and the injected clock move together (a real host timer, e.g. the 3 s bound of a finished stale check, would hold every drain)
const pass = async (h: any) => { h.advance(100); await h.clock.advance(100) }
// waits for n learns, then lets the host fake go quiet and pins the count: an extra (wrong) learn is seen, not only a missing one
const settleExact = async (h: any, n: number) => { await settle(h, n); await quiet(h); expect(h.learns().length).toBe(n) }
// a text typed while a main tool call is ALREADY running; that call ends after the typing (today: "delivered")
async function typedDuringRunningCall($: any, h: any, text = P, turnId = 't1', call: any = { tool: 'Bash', command: 'slow' }) {
  const p = $.tool.call(call)
  await until('the slow call running in the host', () => h.slow.running)
  await pass(h); await typed($, text, turnId); await pass(h)
  h.slow.release(); await p
}
// the text then runs as its OWN turn, with work of its own, and is learned
// n: the learns there are when its turn is learned (an old task that was skipped or never learned leaves only this one)
async function ownTurn($: any, h: any, text = P, turnId = 't2', n = 2) {
  await $.turn.start({ text, turnId } as any)
  await $.tool.call(EDIT as any); await $.tool.call({ tool: 'Bash', command: 'pytest -q' } as any)
  await complete($, turnId, 'renamed'); await answerNow(); await settleExact(h, n)
}

// ---------- DOUBLE ----------
// the old task's learn waits for its self-eval (the default configuration: the model answers late) while the text's own turn starts. (Its trace already dispatched
// before that turn starts, with no self-eval, is typed_text_immediate.pending.ts: no fix without changing a pinned test, see there.)
test('DOUBLE: typed while a call ran, that call ended, the turn ended without it: its own turn has it as the task text, the old trace not; sent once', async ($, on) => {
  defaults.selfEval = true; defaults.held.length = 0
  try {
    const h = mk(on)
    await mainTask($, h)
    await typedDuringRunningCall($, h)
    await complete($, 't1')
    expect([h.learns().length, defaults.held.length]).toEqual([0, 1])   // the old task's self-eval is pending
    await $.turn.start({ text: P, turnId: 't2' } as any)
    await answerNow(); await settleExact(h, 1)
    await $.tool.call(EDIT as any); await $.tool.call({ tool: 'Bash', command: 'pytest -q' } as any)
    await complete($, 't2', 'renamed'); await answerNow(); await settleExact(h, 2)
    expect(h.learns().length).toBe(2)
    expect(msgs(traces(h)[0])).toEqual([])
    expect(h.rows().filter((r: any) => r.event === 'user_messages_attached')[0]?.delivered ?? 0).toBe(0)
    expect(traces(h)[1].task).toBe('User request: ' + P)
    expect(times(h, P)).toBe(1)
  } finally { defaults.selfEval = false; defaults.held.length = 0 }
})
both('DOUBLE deferred: the old task waits for background work and is learned later (partial trace at the own turn): it never carries the text', async ($, on) => {
  const h = mk(on, true)
  await mainTask($, h)
  await typedDuringRunningCall($, h)
  await bg($); await complete($, 't1', 'waiting for the agent')
  await until('a learn_deferred row (the path finished)', () => h.rows().some((r: any) => r.event === 'learn_deferred'))
  expect(h.learns().length).toBe(0)
  await ownTurn($, h)
  expect(h.learns().length).toBe(2)
  expect(traces(h)[0].partial_deferred).toBe(true)
  expect(msgs(traces(h)[0])).toEqual([])
  expect(traces(h)[1].task).toBe('User request: ' + P)
  expect(times(h, P)).toBe(1)
})
both('DOUBLE skipped: the old task is not learned (no substantial work), its "delivered" text is queued; its own turn takes it as the task text only', async ($, on) => {
  const h = mk(on)
  await submit($); await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await typedDuringRunningCall($, h, P, 't1', { tool: 'Read', file_path: '/slow' })   // a read only: no substantial work
  await complete($, 't1'); await answerNow()
  await until('a learn_skipped row (the path finished)', () => h.rows().some((r: any) => r.event === 'learn_skipped'))
  expect(h.learns().length).toBe(0)
  await ownTurn($, h, P, 't2', 1)  // the old task was skipped: this turn is the only learn
  expect(h.learns().length).toBe(1)
  expect(traces(h)[0].task).toBe('User request: ' + P)
  expect(msgs(traces(h)[0]).includes(P)).toBe(false)   // (its own unlearned prompt HUMAN travels on, as before)
  expect(times(h, P)).toBe(1)
})
both('KEEP: a text delivered mid-turn (a call STARTED after the typing ended) stays with the running task and never becomes a new task\'s text', async ($, on) => {
  const h = mk(on)
  await mainTask($, h)
  await pass(h); await typed($, P); await pass(h)
  await $.tool.call({ tool: 'Bash', command: 'cat x' } as any)   // step 3, started after the typing
  await complete($, 't1'); await answerNow()
  await submit($, Q); await $.turn.start({ text: Q, turnId: 't2' } as any)
  await $.tool.call(EDIT as any); await $.tool.call({ tool: 'Bash', command: 'pytest -q' } as any)
  await complete($, 't2'); await answerNow(); await settleExact(h, 2)
  expect(h.learns().length).toBe(2)
  expect(traces(h)[0].user_messages.map((m: any) => [m.text, m.after_step])).toEqual([[P, 3]])
  expect(traces(h)[1].task).toBe('User request: ' + Q)
  expect(times(h, P)).toBe(1)
})

// ---------- LOST ----------
// a person task Q learned afterwards: the text typed into the machine turn must have reached a learned trace by then, once
async function nextPersonTask($: any, h: any, n: number) {
  await submit($, Q); await $.turn.start({ text: Q, turnId: 't9' } as any)
  await $.tool.call(EDIT as any); await $.tool.call({ tool: 'Bash', command: 'pytest -q' } as any)
  await complete($, 't9'); await answerNow(); await settleExact(h, n)
}
const checkRows = (h: any) => h.rows().filter((r: any) => r.event === 'user_message_check').map((r: any) => r.reason)
// [name, opener, the check row's reason for the typed text]. A notification with no task state opens a machine stretch (the text is stored with it): a guard.
const openers: [string, ($: any) => Promise<any>, string | null][] = [
  ['a notification turn (machine stretch)', async ($: any) => { await submit($); await $.turn.start({ text: HUMAN, turnId: 't0' } as any); await complete($, 't0', 'ok')
    await $.prompt.submit({ text: NOTE, wait: false, origin: { kind: 'task-notification' }, isMeta: true } as any); await $.turn.start({ text: NOTE, turnId: 't1' } as any) }, null],
  ['a short peer message (no task)', async ($: any) => { await $.prompt.submit({ text: PEER_SHORT, wait: false, origin: { kind: 'peer' }, isMeta: true } as any); await $.turn.start({ text: PEER_SHORT, turnId: 't1' } as any) }, 'queued_as_own_text'],
]
for (const [name, open, why] of openers) {
  both(`LOST: ${name}, the text typed BEFORE a tool call (delivered into the machine turn): it reaches a learned trace once`, async ($, on) => {
    const h = mk(on)
    await open($)
    await pass(h); await typed($, P); await pass(h)
    await $.tool.call({ tool: 'Bash', command: 'git status' } as any)
    await complete($, 't1', 'machine answer'); await answerNow()
    await nextPersonTask($, h, 1)
    expect(checkRows(h)).toEqual([why])
    expect(times(h, P)).toBe(1)
  })
  both(`LOST: ${name}, the text typed AFTER the last tool call (it runs as its own turn): it reaches a learned trace once`, async ($, on) => {
    const h = mk(on)
    await open($)
    await $.tool.call({ tool: 'Bash', command: 'git status' } as any)
    await pass(h); await typed($, P); await pass(h)
    await complete($, 't1', 'machine answer'); await answerNow()
    await ownTurn($, h, P, 't2', 1)  // the machine turn is not learned
    await nextPersonTask($, h, 2)
    expect(times(h, P)).toBe(1)
  })
}
both('LOST guard: a learned peer task opened the turn: the text typed into it reaches a learned trace once', async ($, on) => {
  const h = mk(on)
  await $.prompt.submit({ text: PEER, wait: false, origin: { kind: 'peer' }, isMeta: true } as any); await $.turn.start({ text: PEER, turnId: 't1' } as any)
  await pass(h); await typed($, P); await pass(h)
  for (let i = 0; i < 3; i++) await $.tool.call({ tool: 'Bash', command: `step ${i}` } as any)
  await complete($, 't1', 'machine answer'); await answerNow()
  await nextPersonTask($, h, 2)
  expect(times(h, P)).toBe(1)
})
both('LOST guard: a notification turn of a DEFERRED person task: the text typed into it reaches a learned trace once', async ($, on) => {
  const h = mk(on, true)
  await mainTask($, h, [EDIT])
  await bg($); await complete($, 't1', 'waiting for the agent')
  await $.prompt.submit({ text: NOTE, wait: false, origin: { kind: 'task-notification' }, isMeta: true } as any); await $.turn.start({ text: NOTE, turnId: 't3' } as any)
  await pass(h); await typed($, P, 't3'); await pass(h)
  await $.tool.call({ tool: 'Bash', command: 'pytest -q' } as any)
  await complete($, 't3', 'all merged'); await answerNow(); await settleExact(h, 1)
  await nextPersonTask($, h, 2)
  expect(times(h, P)).toBe(1)
})
both('LOST: a short correction (below the prompt minimum) typed into a peer turn bound to nothing reaches a learned trace once', async ($, on) => {
  const h = mk(on)
  const SHORT = 'nein, Zwo'
  await openers[1]![1]($)
  await pass(h); await typed($, SHORT); await pass(h)
  await $.tool.call({ tool: 'Bash', command: 'git status' } as any)
  await complete($, 't1', 'machine answer'); await answerNow()
  await nextPersonTask($, h, 1)
  expect(checkRows(h)).toEqual(['queued_as_own_text'])
  expect(times(h, SHORT)).toBe(1)
})

// ---------- rework: only an EXACT own turn takes back a text marked delivered ----------
const held = async (fn: () => Promise<void>) => { defaults.selfEval = true; defaults.held.length = 0; try { await fn() } finally { defaults.selfEval = false; defaults.held.length = 0 } }
const um = (t: any) => (t?.user_messages ?? []).map((m: any) => m.text)
const startAndLearn = async ($: any, h: any, text: string, turnId: string, n: number) => {
  await submit($, text); await $.turn.start({ text, turnId } as any)
  await $.tool.call(EDIT as any); await $.tool.call({ tool: 'Bash', command: 'pytest -q' } as any)
  await complete($, turnId); await answerNow(); await settleExact(h, n)
}
test('MATCH: a delivered "continue" stays with the old task when a later prompt only CONTAINS it (the old learn in its self-eval window)', async ($, on) => {
  await held(async () => {
    const h = mk(on)
    await mainTask($, h)
    await pass(h); await typed($, 'continue'); await pass(h)
    await $.tool.call({ tool: 'Bash', command: 'cat x' } as any)   // started after the typing: delivered
    await complete($, 't1')
    expect([h.learns().length, defaults.held.length]).toEqual([0, 1])
    await submit($, 'continue with step 2 of the plan'); await $.turn.start({ text: 'continue with step 2 of the plan', turnId: 't2' } as any)
    await answerNow(); await settleExact(h, 1)
    expect(um(traces(h)[0])).toEqual(['continue'])
  })
})
both('MATCH: a skipped task\'s delivered "continue" (queued) is not taken by a later unrelated turn that contains the word', async ($, on) => {
  const h = mk(on)
  await submit($); await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await pass(h); await typed($, 'continue'); await pass(h)
  await $.tool.call({ tool: 'Read', file_path: '/proj/a.md' } as any)   // delivered; a read only: the task is skipped
  await complete($, 't1'); await answerNow()
  await until('a learn_skipped row (the path finished)', () => h.rows().some((r: any) => r.event === 'learn_skipped'))
  expect(h.learns().length).toBe(0)
  await startAndLearn($, h, 'please continue with the release notes', 't2', 1)
  expect(um(traces(h)[0]).includes('continue')).toBe(true)
})
both('SAME TASK: a short delivered text that runs as its own turn bound to the SAME (deferred) task stays in that task: sent once, not zero', async ($, on) => {
  const h = mk(on, true)
  const SHORT = 'ok, weiter'
  await mainTask($, h)
  await typedDuringRunningCall($, h, SHORT)
  await bg($); await complete($, 't1', 'waiting for the agent')
  await $.turn.start({ text: SHORT, turnId: 't2' } as any)   // no pending slot (below the minimum): bound to the deferred task
  await $.tool.call({ tool: 'Bash', command: 'pytest -q' } as any)
  await $.classic.Stop({ session_id: SID, background_tasks: [] } as any)
  await complete($, 't2', 'all merged'); await answerNow(); await settleExact(h, 1)
  await nextPersonTask($, h, 2)
  expect(times(h, SHORT)).toBe(1)
})
both('ENDED TASK: a text typed into a turn whose task state is already gone is not buffered under the old task AND queued under the new one', async ($, on) => {
  const h = mk(on)
  await mainTask($, h)
  h.files.delete(`${SDIR}/patterns-used-main.json`)   // the running turn's task has no state any more
  await pass(h); await typed($, P); await pass(h)
  await $.tool.call({ tool: 'Bash', command: 'cat x' } as any)
  await complete($, 't1'); await answerNow()
  await ownTurn($, h, P, 't2', 1)  // the old task has no state: not learned
  await nextPersonTask($, h, 2)  // the old task has no state and its own turn was learned: 1, then this one
  expect(times(h, P)).toBe(1)
})
both('ENDED TASK, own turn skipped: a text typed into an anchored turn whose state is gone is sent exactly once (never buffered AND queued)', async ($, on) => {
  const h = mk(on)
  await mainTask($, h)
  h.files.delete(`${SDIR}/patterns-used-main.json`)   // the anchored task has no state any more
  await pass(h); await typed($, P); await pass(h)
  await $.tool.call({ tool: 'Bash', command: 'cat x' } as any)   // marks it delivered under the old anchor
  await complete($, 't1'); await answerNow()
  await $.turn.start({ text: P, turnId: 't2' } as any)
  await $.tool.call({ tool: 'Read', file_path: '/proj/a.md' } as any)   // a read only: its own task is skipped
  await complete($, 't2'); await answerNow()
  await nextPersonTask($, h, 1)  // the old task has no state and its own turn was skipped: this is the only learn
  expect(times(h, P)).toBe(1)
})
