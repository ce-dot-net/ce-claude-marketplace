// Engine level (claude plugin test, inline test-only mod). A throw in ANOTHER mod's tool.call hook is absorbed by the engine: the user's
// call returns, the foreign hook ran once per call, and ACE (whose hook did not fail) records nothing. A throw inside ACE's own hooks
// cannot be provoked from the kit: every `$` call in them is guarded (probed: a failing $.session.id leaves submit, turn.start,
// tool.call and agent.spawn all resolving), and the kit offers no fault injection into another mod's hook; `.catch` itself is
// therefore pinned by the unit tests in health.test.ts (caught() against the documented Caught shape).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { HUMAN, host, submit } from './helpers.ts'

const thrower = { name: 'thrower', register(on: any) { on('tool.call', async ($: any) => { await $.ui.log('thrower ran'); throw new Error('boom secret-path /x/y') }) } }

test('engine: a foreign hook that throws is skipped, the call returns, ACE logs no mod_hook_failed for it', { plugins: [thrower] as any }, async ($, on) => {
  const h = host(on)
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  expect(h.logs.filter((l: string) => l === 'thrower ran').length).toBe(2)
  expect(h.rows().some((r: any) => r.event === 'mod_hook_failed')).toBe(false)
})
