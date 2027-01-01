// The host proves each delivery: a `prompt.attachment` of type `queued_command` per text it injects into the running turn (typed_text_delivery.test.ts).
// This session is a NEW host (a machine text's event arrived in the first turn); a text without its own event is not delivered, whatever tool ended.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { PRJ, ROOT, host, mainTask, settle, until } from './helpers.ts'
import { USER_MESSAGES_FILE, switchFileFor } from '../lib/cohort.ts'

const ANN = { [`${ROOT}/${switchFileFor(USER_MESSAGES_FILE, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }) }
const P = 'and also rename the helper to typedProbe please'
const complete = ($: any, turnId: string, answer = 'done') => $.turn.complete({ answer, durationMs: 5, isAborted: false, turnId, reason: 'answer' } as any)
const traces = (h: any) => h.learns().map((l: any) => h.trace(l))

test('DOUBLE immediate: the old trace went out before the text ran as its own turn: it must not carry the text', async ($, on) => {
  const slow = { release: () => {}, started: false }
  const h = host(on, { search: () => ({ stdout: S8 }), files: { ...ANN, '/home/u/.config/ace/config.json': JSON.stringify({ userMessages: true }) },
    toolResult: (e: any) => e.command === 'slow' ? new Promise(r => { slow.started = true; slow.release = () => r({ result: { stdout: 'ok', stderr: '', interrupted: false } }) }) as any : undefined })
  await mainTask($, h)
  await $.prompt.attachment({ type: 'queued_command', text: '<task-notification><task-id>b1</task-id></task-notification>', origin: { kind: 'engine' } } as any)
  const p = $.tool.call({ tool: 'Bash', command: 'slow' } as any)
  await until('the slow tool call reached the host', () => slow.started)
  h.advance(100); await $.prompt.submit({ text: P, wait: false, origin: { kind: 'composer' }, turnId: 't1' } as any); h.advance(100)
  slow.release(); await p
  await complete($, 't1'); await settle(h, 1)
  expect(h.learns().length).toBe(1)   // dispatched before the next turn starts
  await $.turn.start({ text: P, turnId: 't2' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/z.py', old_string: 'a', new_string: 'b' } as any)
  await complete($, 't2', 'renamed'); await settle(h, 2)
  expect(traces(h)[1].task).toBe('User request: ' + P)
  expect(traces(h)[0].user_messages).toBe(undefined)
})
