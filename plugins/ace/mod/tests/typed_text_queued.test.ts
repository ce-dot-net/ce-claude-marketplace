// The host proves each delivery: a `prompt.attachment` of type `queued_command` per text it injects into the running turn (typed_text_delivery.test.ts).
// This session is a NEW host (a machine text's event arrived in the first turn); a text without its own event is not delivered, whatever tool ended.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { PRJ, ROOT, host, mainTask, quiet, settle, until } from './helpers.ts'
import { USER_MESSAGES_FILE, switchFileFor } from '../lib/cohort.ts'

const ANN = { [`${ROOT}/${switchFileFor(USER_MESSAGES_FILE, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }) }
const TEXTS = ['first queued text, about the parser', 'second queued text, about the band', 'third queued text, about the docs']
const complete = ($: any, turnId: string, answer = 'done') => $.turn.complete({ answer, durationMs: 5, isAborted: false, turnId, reason: 'answer' } as any)
const traces = (h: any) => h.learns().map((l: any) => h.trace(l))

test('QUEUED: three texts typed behind one running call: only the last opens a learned task (its text is the task text), the first two ride on that trace as user_messages, none travels with the old task, each text exactly once across all learned traces', async ($, on) => {
  const slow = { release: () => {} }
  let started = false
  const h = host(on, { search: () => ({ stdout: S8 }), files: { ...ANN, '/home/u/.config/ace/config.json': JSON.stringify({ userMessages: true }) },
    toolResult: (e: any) => e.command === 'slow' ? new Promise(r => { started = true; slow.release = () => r({ result: { stdout: 'ok', stderr: '', interrupted: false } }) }) as any : undefined })
  await mainTask($, h)
  await $.prompt.attachment({ type: 'queued_command', text: '<task-notification><task-id>b1</task-id></task-notification>', origin: { kind: 'engine' } } as any)
  const p = $.tool.call({ tool: 'Bash', command: 'slow' } as any)
  await until('the slow call is running', () => started)
  for (const t of TEXTS) { h.advance(100); await $.prompt.submit({ text: t, wait: false, origin: { kind: 'composer' }, turnId: 't1' } as any) }
  h.advance(100); slow.release(); await p
  await complete($, 't1'); await settle(h, 1)
  for (const [i, t] of TEXTS.entries()) {
    await $.turn.start({ text: t, turnId: `q${i}` } as any)
    await $.tool.call({ tool: 'Edit', file_path: `/proj/q${i}.py`, old_string: 'a', new_string: 'b' } as any)
    await complete($, `q${i}`)
  }
  await settle(h, 2)
  await quiet(h)
  expect(h.learns().length).toBe(2)  // the old task and the last own turn: q0 and q1 start without a prompt.submit, so no task of their own (one pending slot)
  const [old, last] = traces(h)
  expect(old.user_messages).toBe(undefined)
  expect([last.task, (last.user_messages ?? []).map((m: any) => m.text)]).toEqual(['User request: ' + TEXTS[2], [TEXTS[0], TEXTS[1]]])
  for (const t of TEXTS) expect([t, traces(h).reduce((n: number, x: any) => n + JSON.stringify(x).split(t).length - 1, 0)]).toEqual([t, 1])
})
