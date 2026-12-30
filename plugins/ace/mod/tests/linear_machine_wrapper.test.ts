// lib/text.ts stripMachineWrapper: the inner text of a machine message. The old tag pattern below scanned to the end from every opener without its
// '>' (1 s at 100k); the indexOf loop must give exactly the old text.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { expectLinear } from './timing.ts'
import { MISC, SPACES, differ, strings } from './slow_gen.ts'
import { stripMachineWrapper } from '../lib/text.ts'

const oldStrip = (t: string) => String(t ?? '')
  .replace(/<\/?(?:cross-session-message|agent-message|task-notification)\b[^>]*>/gi, ' ')
  .replace(/^\s*\[system notification[^\]]*\]/i, ' ').trim()
// inputs of machine_turns.test.ts and main_stretch.test.ts
const FROM_TESTS = ['<agent-message id="1">inner text</agent-message>', '<cross-session-message from="x">ok</cross-session-message>', '<cross-session-message from="x"></cross-session-message>',
  '<task-notification>\n', '<agent-message from="a0f1">Done: ported the matcher to TypeScript.\nDetails follow on the next lines.</agent-message>',
  '<task-notification>\n<task-id>a0f1e2d3c4b5a6978</task-id>\n<tool-use-id>toolu_01SYNTHAGENT</tool-use-id>\n<status>completed</status>\n<summary>Agent "synthetic review" finished</summary>\n</task-notification>',
  '<task-notification>\n<task-id>bmon0001</task-id>\n<summary>Monitor event: "synthetic watch"</summary>\n<event>synthetic line</event>\n</task-notification>',
  '[SYSTEM NOTIFICATION from x] hello', '  [system notification] <agent-message>x</agent-message>', '<agent-messages>x</agent-messages>', '<AGENT-MESSAGE a=">">x']

test('stripMachineWrapper: exactly the old text on test, generated and worst inputs', () => {
  const gen = strings(4, 600, ['<agent-message', '</agent-message', '<Cross-Session-Message', '<task-notification', '</TASK-NOTIFICATION', ' from="x"', '>', '<', 's', '_', '-',
    '[system notification', ']', 'text', ...SPACES, ...MISC])
  const all = [...FROM_TESTS, ...gen, ...[1, 10, 100, 1000].flatMap(k => ['<agent-message'.repeat(k), '<agent-message'.repeat(k) + '>', 'x' + '</task-notification '.repeat(k) + '>y'])]
  expect(differ(all, oldStrip, stripMachineWrapper)).toEqual([])
  expect(all.length).toBeGreaterThan(600)
})

test('stripMachineWrapper: linear on an opener repeated without its >', () => {
  expectLinear(f => '<agent-message'.repeat(Math.floor(15_000 * f)), stripMachineWrapper, 'opener without >')
})
