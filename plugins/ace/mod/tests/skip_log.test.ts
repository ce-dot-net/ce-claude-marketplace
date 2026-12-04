// ACE mod suite, P6: one text-free `search_skipped` row per prompt / spawn the mod did not search for, with the finer
// `skip` reason, `headless` and a per-conversation counter `skip_n`. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { PLACEHOLDER, SDIR, cmd, done, host, spawn, submit } from './helpers.ts'

const skips = (h: any) => h.rows().filter((x: any) => x.event === 'search_skipped')
const start = ($: any, isInteractive?: boolean) => $.session.start({ cwd: '/proj', surface: null, ...(isInteractive === undefined ? {} : { isInteractive }) } as any)
const SECRET = 'zebra-secret-text'
const noText = (row: any) => expect(JSON.stringify(row)).not.toContain(SECRET)

for (const [skip, reason, send] of [
  ['too_short', 'prompt_too_short', ($: any) => submit($, 'zebra')],
  ['machine_prefix', 'machine_prompt', ($: any) => submit($, `<task-notification>${SECRET} done</task-notification>`)],
  ['machine_prefix', 'machine_prompt', ($: any) => submit($, `<system-reminder>${SECRET}</system-reminder>`)],
  ['machine_prefix', 'ace_command', ($: any) => submit($, `/ace-status ${SECRET} please`)],
  ['machine_origin', 'machine_prompt', ($: any) => submit($, `a long enough ${SECRET} text from a peer`, 'peer')],
  ['isMeta', 'machine_prompt', ($: any) => $.prompt.submit({ text: `a long enough ${SECRET} meta text`, wait: false, origin: { kind: 'composer' }, isMeta: true } as any)],
  ['no_task_command', 'ace_command', ($: any) => cmd($, 'compact', `keep ${SECRET} and the rest`)],
] as const) {
  test(`P6 main: ${skip} (${reason}) -> one text-free search_skipped row, no search`, async ($, on) => {
    const h = host(on)
    await send($)
    expect(h.searches().length).toBe(0)
    const rows = skips(h)
    expect(rows.length).toBe(1)
    expect(rows[0].hook).toBe('UserPromptSubmit')
    expect(rows[0].reason).toBe(reason)  // the old field keeps its values
    expect(rows[0].skip).toBe(skip)
    expect(rows[0].skip_n).toBe(1)
    expect(rows[0].headless).toBe(null)  // no session.start heard: unknown
    noText(rows[0])
  })
}

test('P6 main: headless is an attribute (isInteractive false -> true, true -> false); skip_n counts per reason per conversation', async ($, on) => {
  const h = host(on)
  await start($, false)
  await submit($, 'zebra')
  await submit($, 'zebu')
  await submit($, '<task-notification>x</task-notification>')
  const rows = skips(h)
  expect(rows.map((r: any) => [r.skip, r.skip_n, r.headless])).toEqual([['too_short', 1, true], ['too_short', 2, true], ['machine_prefix', 1, true]])
})

test('P6 main: an interactive session logs headless false', async ($, on) => {
  const h = host(on)
  await start($, true)
  await submit($, 'zebra')
  expect(skips(h)[0].headless).toBe(false)
})

test('P6 main: a searched prompt writes no search_skipped row', async ($, on) => {
  const h = host(on)
  await submit($)
  expect(h.searches().length).toBe(1)
  expect(skips(h).length).toBe(0)
})

test('P6 review: a resumed run whose prompt is skipped logs one row (late: true) instead of skipping silently', async ($, on) => {
  const h = host(on)
  await spawn($, 'review the domain shift python port for parity bugs')
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'first', 'agent-1')
  await spawn($, 'go on', { resume: { agentId: 'agent-1' } })
  const rows = skips(h)
  expect(rows.map((r: any) => [r.hook, r.skip, r.late])).toEqual([['SubagentStart', 'too_short', true]])
})

test('P6 subagent: too short / machine prefix / workflow placeholder / fork -> one SubagentStart row each with skip', async ($, on) => {
  const h = host(on)
  await start($, false)
  await spawn($, 'zebra')
  await spawn($, `<agent-message>${SECRET} long enough</agent-message>`)
  await spawn($, PLACEHOLDER, { workflow: { runId: 'wf_x', agentIndex: 1 } })
  await $.turn.start({ text: 'the real workflow task text that differs from the placeholder', turnId: 'tw', agentId: 'agent-3' } as any)
  await spawn($, PLACEHOLDER, { workflow: { runId: 'wf_x', agentIndex: 2 } })
  await spawn($, `fork ${SECRET} with a long enough prompt`, { fork: true })
  const rows = skips(h).filter((r: any) => r.hook === 'SubagentStart')
  expect(rows.map((r: any) => [r.skip, r.skip_n, r.headless])).toEqual([['too_short', 1, true], ['machine_prefix', 1, true], ['workflow_placeholder', 1, true], ['fork', 1, true]])
  expect(rows.map((r: any) => r.reason)).toEqual(['prompt_too_short', 'machine_prompt', 'workflow_placeholder', 'fork_inherits_context'])
  for (const r of rows) noText(r)
  const counts = JSON.parse(h.files.get(`${SDIR}/skip-counts.json`)!)
  expect(counts).toEqual({ 'SubagentStart:too_short': 1, 'SubagentStart:machine_prefix': 1, 'SubagentStart:workflow_placeholder': 1, 'SubagentStart:fork': 1 })
})
