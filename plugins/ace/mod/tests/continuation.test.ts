// ACE mod suite, wake continuation (io/continuation.ts): the pure parts (wake kind, the continuation's task text, the state marker) and the
// last-task record written where a task ends (reap). Handler-level behaviour: ./wake_continuation.test.ts. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { continuationOf, continuationText, wakeKind } from '../io/continuation.ts'
import { SDIR, done, host, spawn, submit } from './helpers.ts'

const BRIEF = 'review the domain shift python port for parity bugs'
const NOTE = '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command "npm test" completed (exit code 0)</summary>\n</task-notification>'
const REC = (key: string) => `${SDIR}/last-task-${key}.json`
const rec = (h: any, key = 'agent-1') => { const t = h.files.get(REC(key)); return t === undefined ? undefined : JSON.parse(t) }

// ---------- wakeKind ----------
test('wakeKind: a task notification by text (after leading whitespace, case-insensitive) or by the host origin', () => {
  expect(wakeKind(NOTE)).toBe('notification')
  expect(wakeKind('  \n<TASK-NOTIFICATION>x</TASK-NOTIFICATION>')).toBe('notification')
  expect(wakeKind('[SYSTEM NOTIFICATION from bg] job done')).toBe('notification')
  expect(wakeKind('[system notification] job done')).toBe('notification')
  expect(wakeKind('the job is done', 'task-notification')).toBe('notification')
})

test('wakeKind: with a host origin only the task-notification kind is a notification', () => {
  expect(wakeKind(NOTE, 'composer')).toBe('none')
  expect(wakeKind(NOTE, 'peer')).toBe('none')
})

test('wakeKind: a text of nothing but system-reminder blocks is a reminder; text after them is not', () => {
  expect(wakeKind('<system-reminder>a</system-reminder>')).toBe('reminder')
  expect(wakeKind(' <system-reminder>a</system-reminder>\n<system-reminder>b\nc</system-reminder>\n')).toBe('reminder')
  expect(wakeKind('<system-reminder>a</system-reminder> now fix the parser')).toBe('none')
})

test('wakeKind: orchestrator messages, plain text and the empty text are no wake (isMachinePrompt is not used)', () => {
  for (const t of ['<agent-message from="lead">look at X next</agent-message>', '<cross-session-message from="x">go on</cross-session-message>',
    'scout, please look at the learn trace builder next', '', '<local-command-stdout>x</local-command-stdout>']) expect(wakeKind(t)).toBe('none')
})

// ---------- continuationText ----------
test('continuationText: the original (as stored) and the waking text without wrapper and leading reminders', () => {
  const t = continuationText(BRIEF, '<system-reminder>r</system-reminder>' + NOTE, 'notification')
  expect(t.startsWith(`Continuation of: ${BRIEF}\n\nWoken by: `)).toBe(true)
  const woken = t.slice(t.indexOf('Woken by: ') + 10)
  expect(woken.startsWith('<task-id>b1</task-id>')).toBe(true)
  expect(woken).toContain('Background command "npm test" completed (exit code 0)')
  expect(/task-notification|system-reminder/.test(t)).toBe(false)
  expect(continuationText(BRIEF, '[SYSTEM NOTIFICATION from bg] job 7 done', 'notification')).toBe(`Continuation of: ${BRIEF}\n\nWoken by: job 7 done`)
})

test('continuationText: a reminder-only wake reads "a system reminder"', () => {
  expect(continuationText(BRIEF, '<system-reminder>secret-ish words</system-reminder>', 'reminder')).toBe(`Continuation of: ${BRIEF}\n\nWoken by: a system reminder`)
})

test('continuationText: the original is cut to 2,000 code points, the waking part to 600 (code points, not UTF-16 units)', () => {
  const orig = '\u{1F600}'.repeat(2500), wake = '\u{1F680}'.repeat(900)
  const t = continuationText(orig, wake, 'notification')
  const [a, b] = t.split('\n\nWoken by: ')
  expect([...a!.slice('Continuation of: '.length)].length).toBe(2000)
  expect([...b!].length).toBe(600)
})

test('continuationText: the waking part is redacted', () => {
  const SECRET = 'sk-ant-api03-SECRETSECRET1234567890abcdef'
  const t = continuationText(BRIEF, `<task-notification>job failed: key ${SECRET} rejected</task-notification>`, 'notification')
  expect(t.includes(SECRET)).toBe(false)
  expect(t).toContain('job failed: key')
})

// ---------- continuationOf ----------
test('continuationOf: the marker of a continuation state, else undefined', () => {
  expect(continuationOf({ task_session_id: 'a', continuation_of: 'a', continuation_seq: 2 })).toEqual({ task_session_id: 'a', seq: 2 })
  for (const s of [undefined, null, {}, { continuation_of: 'a' }, { continuation_of: '', continuation_seq: 1 }, { continuation_of: 'a', continuation_seq: 0 }, { continuation_of: 'a', continuation_seq: 1.5 }])
    expect(continuationOf(s)).toBe(undefined)
})

// ---------- the last-task record (written in reap) ----------
test('record: a learned sub-agent task leaves its record (task id, stored text, parent, type, origin, arm, end time, seq 0)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, BRIEF)
  const st = h.state('agent-1')!
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'first', 'agent-1')
  expect(h.learns().length).toBe(1)
  const r = rec(h)
  expect(r.task_session_id).toBe(st.task_session_id)
  expect(r.user_prompt).toBe(st.user_prompt)
  expect(r.agent_type).toBe('general-purpose')
  expect(r.render_variant).toBe(st.render_variant)
  expect(r.seq).toBe(0)
  expect(typeof r.ended_at).toBe('string')
  for (const k of ['pattern_ids', 'retrieval_id', 'shown_searches', 'rendered_context', 'pattern_contents']) expect(k in r).toBe(false)
})

test('record: a skipped task ends with a record too; a later task end of the same key replaces it', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, BRIEF)
  await done($, 'nothing done', 'agent-1')  // no tool: no_substantial_work
  expect(h.rows().some((x: any) => x.event === 'learn_skipped' && x.reason === 'no_substantial_work')).toBe(true)
  const first = rec(h)
  expect(first.user_prompt).toBe(BRIEF)
  await spawn($, 'now port the trace builder to TypeScript', { resume: { agentId: 'agent-1' } })
  const second = h.state('agent-1')!.task_session_id
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'ok', 'agent-1')
  expect(rec(h).task_session_id).toBe(second)
  expect(rec(h).user_prompt).toBe('now port the trace builder to TypeScript')
})

test('record: an aborted task ends with a record; a main task has its own key', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, BRIEF)
  await $.turn.complete({ answer: '', durationMs: 5, isAborted: true, turnId: 'ta', reason: 'aborted', agentId: 'agent-1' } as any)
  expect(rec(h).user_prompt).toBe(BRIEF)
  expect(rec(h, 'main')).toBe(undefined)
})

test('record: the end of a continuation keeps the ORIGINAL id and text and only raises seq', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, BRIEF)
  const first = h.state('agent-1')!.task_session_id
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'first', 'agent-1')
  await $.turn.start({ text: NOTE, turnId: 'w1', agentId: 'agent-1' } as any)
  await $.tool.call({ tool: 'Bash', command: 'npm test', agentId: 'agent-1' } as any)
  await done($, 'second', 'agent-1')
  expect([rec(h).task_session_id, rec(h).user_prompt, rec(h).seq]).toEqual([first, BRIEF, 1])
})

test('F5a a main task end writes no last-task record (nobody reads it); a sub-agent\'s does', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($)
  await $.turn.start({ text: 'x', turnId: 't1' } as any)
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z' } as any)
  await $.turn.complete({ answer: 'done', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' } as any)
  expect(h.learns().length).toBe(1)
  expect(rec(h, 'main')).toBe(undefined)
})
