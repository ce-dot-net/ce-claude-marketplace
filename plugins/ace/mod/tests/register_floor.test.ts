// 8.4.12: the hooks module must load on the manifest floor (Claude Code 2.1.311), which has no `tool.judge` event: naming it in on() refuses the whole
// module, so register.ts hears it through the `tool.*` glob and tests next.event (the documented way to span versions). This test runs on both builds.
import { test } from './t.ts'
import { CWD, host, expect, needs, capGuard } from './helpers.ts'

// the fake core's answer to the call, built fresh for every call: the handler must forward it COMPLETE (not drop, replace or add to it), and a handler that
// changes the object it was given in place cannot hide behind comparing the object with itself
const answer = () => ({ result: { stdout: 'FLOOR-SENTINEL-OUT', stderr: 'FLOOR-SENTINEL-ERR', interrupted: false }, text: 'FLOOR-SENTINEL-TEXT' })
const call = ($: any) => $.tool.call({ tool: 'Bash', command: 'ls', tool_use_id: 'tu-floor' } as any)
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)

// register.ts hears tool.call on its own on('tool.call') (the tool.* glob keeps only tool.check and tool.judge): this proves the module loads on this host and that call path forwards the core's complete answer
test('the module loads and its tool.call handler returns the complete result the core answered', async ($, on) => {
  host(on, { toolResult: answer })
  await start($)
  expect(await call($)).toEqual(answer())
})

// the glob's judge path: the verdict the next handler gave comes back unchanged, and tool.call is still the core's complete answer afterwards
needs('judge', test)('through the tool.* glob: the tool.judge verdict returns unchanged and tool.call after it is still the complete core result', async ($, on) => {
  host(on, { toolResult: answer })
  on('tool.judge', (() => ({ decision: 'allow' })) as any)
  await start($)
  expect(await $.tool.judge({ tool: 'Bash', input: { command: 'ls' }, tool_use_id: 'tu-floor' } as any)).toEqual({ decision: 'allow' })
  expect(await call($)).toEqual(answer())
})

// the glob's check path: the verdict comes back unchanged
needs('check', test)('through the tool.* glob: the tool.check verdict returns unchanged', async ($, on) => {
  host(on, { toolResult: answer })
  on('tool.check', (() => ({ decision: 'deny', reason: 'FLOOR-SENTINEL-REASON', rule: 'Bash(ls:*)' })) as any)
  await start($)
  expect(await $.tool.check({ tool: 'Bash', input: { command: 'ls' }, tool_use_id: 'tu-floor' } as any)).toEqual({ decision: 'deny', reason: 'FLOOR-SENTINEL-REASON', rule: 'Bash(ls:*)' })
})
capGuard(test, { judge: 0, check: 0 })
