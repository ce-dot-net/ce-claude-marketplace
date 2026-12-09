// ACE mod suite, P6: one text-free `search_skipped` row per prompt / spawn the mod did not search for. The `reason`
// field keeps its old values; paths that logged nothing before get their own reason; `headless` says whether the run
// was headless (session.start isInteractive false; null = not heard). Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { PLACEHOLDER, cmd, done, host, spawn, submit } from './helpers.ts'

const skips = (h: any) => h.rows().filter((x: any) => x.event === 'search_skipped')
const start = ($: any, isInteractive?: boolean) => $.session.start({ cwd: '/proj', surface: null, ...(isInteractive === undefined ? {} : { isInteractive }) } as any)
const SECRET = 'zebra-secret-text'
const noText = (row: any) => expect(JSON.stringify(row)).not.toContain(SECRET)
const noExtra = (row: any) => { expect('skip' in row).toBe(false); expect('skip_n' in row).toBe(false) }

for (const [reason, send] of [
  ['prompt_too_short', ($: any) => submit($, 'zebra')],
  ['machine_prompt', ($: any) => submit($, `<task-notification>${SECRET} done</task-notification>`)],
  ['machine_prompt', ($: any) => submit($, `<system-reminder>${SECRET}</system-reminder>`)],
  ['machine_prompt', ($: any) => submit($, `a long enough ${SECRET} text from an unclassified entry`, 'unclassified')],  // 8.4.7: a peer with real text is searched now (machine_turns.test.ts)
  ['machine_prompt', ($: any) => submit($, `<cross-session-message from="x">ok</cross-session-message>`, 'peer')],  // a short inner text stays skipped
  ['machine_prompt', ($: any) => $.prompt.submit({ text: `a long enough ${SECRET} meta text`, wait: false, origin: { kind: 'composer' }, isMeta: true } as any)],
  ['ace_command', ($: any) => submit($, `/ace-status ${SECRET} please`)],             // logged nothing before P6
  ['ace_command', ($: any) => cmd($, 'ace:ace-status', `${SECRET} please`)],         // logged nothing before P6
  ['no_task_command', ($: any) => cmd($, 'compact', `keep ${SECRET} and the rest`)],  // logged nothing before P6
] as const) {
  test(`P6 main: ${reason} -> one text-free search_skipped row, no search`, async ($, on) => {
    const h = host(on)
    await send($)
    expect(h.searches().length).toBe(0)
    const rows = skips(h)
    expect(rows.length).toBe(1)
    expect(rows[0].hook).toBe('UserPromptSubmit')
    expect(rows[0].reason).toBe(reason)
    expect(rows[0].headless).toBe(null)  // no session.start heard: unknown
    noExtra(rows[0])
    noText(rows[0])
  })
}

test('machine origin unclassified: a plain-text prompt is machine_prompt (no search, no block, one skip row)', async ($, on) => {
  const h = host(on)
  const r: any = await submit($, `a long enough ${SECRET} idle notice without any machine prefix`, 'unclassified')
  expect([h.searches().length, (r?.context ?? []).length, skips(h).map((x: any) => x.reason)]).toEqual([0, 0, ['machine_prompt']])
})
// documented gap (CC 2.1.335 d.ts: PromptSubmitInput.origin is required, "set by the engine where it was queued"; no other
// field names a sender): an event with NEITHER origin NOR isMeta and peer-shaped plain text is searched like a typed prompt
test('no origin and no isMeta: a peer-shaped plain text is searched (the mod has no other field to tell)', async ($, on) => {
  const h = host(on)
  await $.prompt.submit({ text: 'Another Claude session sent a message: please review the parser module and report back', wait: false } as any)
  expect(h.searches().length).toBe(1)
})
for (const kind of ['plugin', 'auto-continuation'])
  test(`machine origin ${kind}: a plain-text prompt (no machine prefix) is machine_prompt: no search, no block, one skip row`, async ($, on) => {
    const h = host(on)
    const r: any = await submit($, `a long enough ${SECRET} plain request from a ${kind}`, kind)
    expect([h.searches().length, (r?.context ?? []).length, skips(h).map((x: any) => x.reason)]).toEqual([0, 0, ['machine_prompt']])
  })
test('isMeta regression: a plain-text isMeta entry from a human-looking origin never searches', async ($, on) => {
  const h = host(on)
  const r: any = await $.prompt.submit({ text: 'please refactor the parser module and add tests', wait: false, origin: { kind: 'composer' }, isMeta: true } as any)
  expect([h.searches().length, (r?.context ?? []).length, skips(h).map((x: any) => x.reason)]).toEqual([0, 0, ['machine_prompt']])
})

test('P6 main: headless is an attribute (isInteractive false -> true)', async ($, on) => {
  const h = host(on)
  await start($, false)
  await submit($, 'zebra')
  await submit($, '<task-notification>x</task-notification>')
  expect(skips(h).map((r: any) => [r.reason, r.headless])).toEqual([['prompt_too_short', true], ['machine_prompt', true]])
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
  expect(rows.map((r: any) => [r.hook, r.reason, r.late])).toEqual([['SubagentStart', 'prompt_too_short', true]])
  noExtra(rows[0])
})

test('P6 subagent: too short / machine prefix / workflow placeholder / fork -> one SubagentStart row each, old reasons, headless', async ($, on) => {
  const h = host(on)
  await start($, false)
  await spawn($, 'zebra')
  await spawn($, `<agent-message>${SECRET} long enough</agent-message>`)
  await spawn($, PLACEHOLDER, { workflow: { runId: 'wf_x', agentIndex: 1 } })
  await $.turn.start({ text: 'the real workflow task text that differs from the placeholder', turnId: 'tw', agentId: 'agent-3' } as any)
  await spawn($, PLACEHOLDER, { workflow: { runId: 'wf_x', agentIndex: 2 } })
  await spawn($, `fork ${SECRET} with a long enough prompt`, { fork: true })
  const rows = skips(h).filter((r: any) => r.hook === 'SubagentStart')
  expect(rows.map((r: any) => [r.reason, r.headless])).toEqual([['prompt_too_short', true], ['machine_prompt', true], ['workflow_placeholder', true], ['fork_inherits_context', true]])
  for (const r of rows) { noText(r); noExtra(r) }
  expect([...h.files.keys()].some((k: string) => k.endsWith('/skip-counts.json'))).toBe(false)
})
