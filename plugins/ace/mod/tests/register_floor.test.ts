// 8.4.12: the hooks module must load on the manifest floor (Claude Code 2.1.311), which has no `tool.judge` event: naming it in on() refuses the whole
// module, so register.ts hears it through the `tool.*` glob and tests next.event (the documented way to span versions). This test runs on both builds.
import { test } from './t.ts'
import { CWD, host, expect, needs, capGuard } from './helpers.ts'

// the fake core's answer to the call: the handler must forward it COMPLETE (not drop it, not replace it, not add to it)
const ANSWER = { result: { stdout: 'FLOOR-SENTINEL-OUT', stderr: 'FLOOR-SENTINEL-ERR', interrupted: false }, text: 'FLOOR-SENTINEL-TEXT' }
const call = ($: any) => $.tool.call({ tool: 'Bash', command: 'ls', tool_use_id: 'tu-floor' } as any)

test('the module loads and the tool.* glob passes tool.call through untouched: the complete result the core answered comes back', async ($, on) => {
  host(on, { toolResult: () => ANSWER })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
  expect(await call($)).toEqual(ANSWER)
})

// the same on a host that has tool.judge (the glob also hears that event there): the result of the call is still the core's, complete
needs('judge', test)('with tool.judge present (a verdict raised first) tool.call still returns the complete core result', async ($, on) => {
  host(on, { toolResult: () => ANSWER })
  on('tool.judge', (() => ({ decision: 'allow' })) as any)
  await $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
  await $.tool.judge({ tool: 'Bash', input: { command: 'ls' }, tool_use_id: 'tu-floor' } as any)
  expect(await call($)).toEqual(ANSWER)
})
capGuard(test, { judge: 0 })
