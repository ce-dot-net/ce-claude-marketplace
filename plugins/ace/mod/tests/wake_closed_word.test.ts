// A woken task's text (a sub-agent continuation, a main machine stretch from a notification or a hand-back) keeps the original brief and a CLOSED
// word for what woke it (a notification, a hand-back, a system reminder; the notification's status word when it is one of the final ones), never the
// notification's own text: no output-file path, no summary, no command argument. Synthetic paths and names only.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { done, host, spawn } from './helpers.ts'
import { continuationText, jobText, reportText } from '../io/continuation.ts'

const BRIEF = 'review the domain shift python port for parity bugs'
const R5 = '<task-notification>\n<task-id>b7x2k9q1</task-id>\n<tool-use-id>toolu_r5</tool-use-id>\n<output-file>/private/tmp/OUTSIDE_1.output</output-file>\n'
  + '<status>failed</status>\n<summary>Background command "deploy --target PRODHOST_1" failed with exit code 2</summary>\n</task-notification>'
const CANARIES = ['/private/tmp/OUTSIDE_1.output', 'OUTSIDE_1', 'PRODHOST_1', 'deploy']
const leaks = (s: unknown) => CANARIES.filter(c => String(s).includes(c))
const HANDBACK = '<agent-message from="agent-1">Ran deploy --target PRODHOST_1, log in /private/tmp/OUTSIDE_1.output\nmore</agent-message>'

test('R5 continuationText: the brief and a closed word, nothing of the notification', () => {
  const t = continuationText(BRIEF, R5, 'notification')
  expect(leaks(t)).toEqual([])
  expect(t).toBe(`Continuation of: ${BRIEF}\n\nWoken by: a notification (failed)`)
  expect(continuationText(BRIEF, '<system-reminder>the user opened /private/tmp/OUTSIDE_1.output</system-reminder>', 'reminder')).toBe(`Continuation of: ${BRIEF}\n\nWoken by: a system reminder`)
})

test('R5 jobText and reportText: a closed word (and the final status word), never the summary, path or report line', () => {
  expect([leaks(jobText(R5)), jobText(R5)]).toEqual([[], 'Woken by: a notification (failed)'])
  expect(jobText('<task-notification><status>weird PRODHOST_1</status><summary>x</summary></task-notification>')).toBe('Woken by: a notification')
  expect([leaks(reportText(HANDBACK, 'general-purpose')), reportText(HANDBACK, 'general-purpose')]).toEqual([[], 'Woken by: a hand-back from general-purpose'])
})

test('R5 a sub-agent woken by that notification: the built trace task holds the brief and the closed word only', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, BRIEF)
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'first', 'agent-1')
  await $.turn.start({ text: R5, turnId: 'w1', agentId: 'agent-1' } as any)
  for (let i = 0; i < 3; i++) await $.tool.call({ tool: 'Bash', command: `s step ${i}`, agentId: 'agent-1' } as any)
  await done($, 'second', 'agent-1')
  const t = h.trace(h.learns().at(-1)!)
  expect(leaks(t.task)).toEqual([])
  expect(t.task).toBe(`User request: Continuation of: ${BRIEF}\n\nWoken by: a notification (failed)`)
})

test('R5 a main turn opened by that notification: the stretch task holds the closed word only', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await $.prompt.submit({ text: R5, wait: false, origin: { kind: 'task-notification' } } as any)
  expect(leaks(h.state()!.user_prompt)).toEqual([])
  await $.turn.start({ text: R5, turnId: 'n1' } as any)
  for (let i = 0; i < 3; i++) await $.tool.call({ tool: 'Bash', command: `s step ${i}` } as any)
  await $.turn.complete({ answer: 'checked', durationMs: 5, isAborted: false, turnId: 'n1', reason: 'answer' } as any)
  const t = h.trace(h.learns().at(-1)!)
  expect([leaks(t.task), t.task]).toEqual([[], 'User request: Woken by: a notification (failed)'])
})
