// ACE mod suite, 8.4.17: a state file that exists but reads as nothing at Stop is retried once; 'state_unreadable' vs 'no_task_state'.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { HUMAN, SDIR, done, host, settle, spawn, submit, until } from './helpers.ts'

const EDIT = { tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }
const STATE = `${SDIR}/patterns-used-main.json`
const skipped = (h: any) => h.rows().filter((l: any) => l.event === 'learn_skipped')

// wait: the end state of the path: a learn, or the learn_skipped row of a skipped one
async function turn($: any, h: any, arm: () => void, wait: 'learn' | 'skipped' = 'learn') {
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call(EDIT as any)
  arm()
  await done($, 'done')
  if (wait === 'skipped') await until('a learn_skipped row', () => skipped(h).length > 0)
  else await settle(h)
}

test('8.4.17: one transient read failure at Stop -> the learn still happens, no learn_skipped', async ($, on) => {
  let armed = false, seen = 0, failed = 0  // read 1 after arming = turn.complete's anchor read, read 2 = learn()'s: only that one fails
  const h = host(on, { search: () => ({ stdout: S8 }), failRead: p => armed && p === STATE && ++seen === 2 && ++failed > 0 })
  await turn($, h, () => { armed = true })
  expect(failed).toBe(1)
  expect(h.learns().length).toBe(1)
  expect(skipped(h).length).toBe(0)
})

test('8.4.17: a persistent read failure -> learn_skipped state_unreadable', async ($, on) => {
  let armed = false
  const h = host(on, { search: () => ({ stdout: S8 }), failRead: p => armed && p === STATE })
  await turn($, h, () => { armed = true }, 'skipped')
  expect(h.learns().length).toBe(0)
  expect(skipped(h).map((l: any) => l.reason)).toEqual(['state_unreadable'])
})

test('8.4.17: a really missing state file -> no_task_state, as before', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await turn($, h, () => { h.files.delete(STATE) }, 'skipped')
  expect(h.learns().length).toBe(0)
  expect(skipped(h).map((l: any) => l.reason)).toEqual(['no_task_state'])
})

test('8.4.17: a sub-agent whose state read fails is unchanged (no learn_skipped row)', async ($, on) => {
  let armed = false
  const h = host(on, { search: () => ({ stdout: S8 }), failRead: p => armed && p.includes('patterns-used') && p.includes('agent-1') })
  await spawn($, 'review the domain shift python port for parity bugs')
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  armed = true
  await done($, 'x', 'agent-1')
  await until('a turn_end row no_state (the sub-agent end finished; no learn follows)', () => h.rows().some((r: any) => r.event === 'turn_end' && r.reason === 'no_state'))
  expect(h.learns().length).toBe(0)
  expect(skipped(h).length).toBe(0)
})
