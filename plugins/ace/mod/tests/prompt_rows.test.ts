// ACE mod suite, R1: the prompt-time rows say what kind of prompt a skip or a search was, text-free (closed values and booleans only), so skips and
// searches can be counted by shape. search_skipped: mid_turn, is_meta, has_command, machine_kind, body_reason, wrapper; search: searched_origin. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { HUMAN, cmd, host, submit } from './helpers.ts'

const NOTE = '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command "npm test" completed</summary>\n</task-notification>'
const skipped = (h: any) => h.rows().filter((r: any) => r.event === 'search_skipped' && r.hook === 'UserPromptSubmit')
const FIELDS = ['mid_turn', 'is_meta', 'has_command', 'machine_kind', 'body_reason', 'wrapper']
const pick = (r: any) => FIELDS.map(k => r[k])

test('R1: search_skipped carries mid_turn / is_meta / has_command / machine_kind / body_reason / wrapper', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($, NOTE, 'task-notification')
  await submit($, 'ok')
  await submit($, '<cross-session-message from="x">ok</cross-session-message>', 'peer')
  await $.prompt.submit({ text: '<system-reminder>r</system-reminder>', wait: false, origin: { kind: 'unclassified' }, isMeta: true } as any)
  await submit($, '<agent-message from="lead">please continue with the port now</agent-message>', 'unclassified')
  await $.prompt.submit({ text: 'yes', wait: false, origin: { kind: 'composer' }, turnId: 'tx' } as any)
  await submit($, '[SYSTEM NOTIFICATION from bg] job 7 finished, see the log', 'unclassified')
  await cmd($, 'ace-status', '')
  const rows = skipped(h)
  expect(rows.map(pick)).toEqual([
    [false, false, false, null, null, 'notification'],
    [false, false, false, null, 'prompt_too_short', 'none'],
    [false, false, false, 'peer', 'prompt_too_short', 'cross_session'],
    [false, true, false, null, 'machine_prompt', 'none'],
    [false, false, false, null, null, 'agent_message'],
    [true, false, false, null, 'prompt_too_short', 'none'],
    [false, false, false, null, null, 'notification'],
    [false, false, true, null, 'prompt_too_short', 'none'],
  ])
  for (const r of rows) for (const k of FIELDS) expect(r[k] === null || typeof r[k] === 'boolean' || /^[a-z_]+$/.test(r[k])).toBe(true)
  expect(JSON.stringify(rows)).not.toContain('continue with the port')
})

test('R1: a prompt-time search row carries searched_origin (the origin kind, composer when none)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($)
  await submit($, HUMAN + ' via the bridge', 'bridge')
  await $.prompt.submit({ text: HUMAN + ' without an origin', wait: false } as any)
  const rows = h.rows().filter((r: any) => r.event === 'search' && r.hook === 'UserPromptSubmit')
  expect(rows.map((r: any) => r.searched_origin)).toEqual(['composer', 'bridge', 'composer'])
})
