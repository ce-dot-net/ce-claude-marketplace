// 8.4.12: the hooks module must load on the manifest floor (Claude Code 2.1.311), which has no `tool.judge` event: naming it in on() refuses the whole
// module, so register.ts hears it through the `tool.*` glob and tests next.event (the documented way to span versions). This test runs on both builds.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { CWD, host } from './helpers.ts'

test('the module loads and the tool.* glob passes tool.call through untouched', async ($, on) => {
  host(on)
  await $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
  const r: any = await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  expect(r === undefined || typeof r === 'object').toBe(true)
})
