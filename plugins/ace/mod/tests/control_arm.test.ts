// ACE mod suite, 8.4.5 measurement contract: a CONTROL conversation receives no pattern id and no framing / hint sentence at
// ANY injection point (main block, SubagentStart incl. an opted-in fork, a resumed run's late inject, domain shift plain and
// layout a, the post-compaction re-inject), but it still issues every search it issues today and still sends its trace
// (playbook_used [], applied_log_ids [], render_variant control, evidence_source control_arm, retrieval_id kept). Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { FRAMING_LINE, HINT_LINE } from '../lib/evidence.ts'
import { HUMAN, PDIR, done, host, mainTask, settle, spawn, submit } from './helpers.ts'

const IDS: string[] = JSON.parse(S8).similar_patterns.map((p: any) => p.id).filter(Boolean)
const RID: string = JSON.parse(S8).retrieval_id
const CONTROL = { ACE_AB_CONTROL_PCT: '100' }
const DOMAINS = { [`${PDIR}/domains.json`]: JSON.stringify({ 'ace-cli': 3 }) }
const clean = (x: unknown) => { const t = JSON.stringify(x ?? null); return !IDS.some(id => t.includes(id)) && !t.includes(FRAMING_LINE) && !t.includes(HINT_LINE) }
const dsSearches = (h: any) => h.searches().filter((s: any) => s.argv.includes('--top-k')).length

test('control main: one search, nothing injected; the trace keeps the control contract', async ($, on) => {
  const h = host(on, { env: CONTROL, search: () => ({ stdout: S8 }) })
  const r: any = await submit($)
  expect([h.searches().length, clean(r?.context)]).toEqual([1, true])
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($, 'applied ' + IDS.join(' '))
  await settle(h)
  const t = h.trace(h.learns()[0]!)
  expect([t.playbook_used, t.applied_log_ids, t.render_variant, t.evidence_source, t.retrieval_id]).toEqual([[], [], 'control', 'control_arm', RID])
})
test('control subagent: its own search runs, its prompt gets nothing', async ($, on) => {
  const h = host(on, { env: CONTROL, search: () => ({ stdout: S8 }) })
  const r: any = await spawn($, 'review the domain shift python port for parity bugs')
  expect([h.searches().length, clean(r.seenPrompt)]).toEqual([1, true])
})
test('control fork (ACE_SUBAGENT_INJECT_FORKS=1): its search runs, nothing injected', async ($, on) => {
  const h = host(on, { env: { ...CONTROL, ACE_SUBAGENT_INJECT_FORKS: '1' }, search: () => ({ stdout: S8 }) })
  const r: any = await spawn($, 'fork this context and fix the parser module now', { fork: true })
  expect([h.searches().length, clean(r.seenPrompt)]).toEqual([1, true])
})
test('control resumed run: the late search at its first tool call runs, nothing injected', async ($, on) => {
  const h = host(on, { env: CONTROL, search: () => ({ stdout: S8 }) })
  await spawn($, 'review the domain shift python port for parity bugs')
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'first', 'agent-1')
  const n = h.searches().length
  await spawn($, 'continue with the second half of the parity review please', { resume: { agentId: 'agent-1' } })
  const r: any = await $.tool.call({ tool: 'Read', file_path: '/proj/z.py', agentId: 'agent-1' } as any)
  expect([h.searches().length > n, clean(r?.context)]).toEqual([true, true])
})
for (const [name, env] of [['plain', CONTROL], ['layout a', { ...CONTROL, ACE_RENDER_LAYOUT_A_PCT: '100' }]] as const)
  test(`control domain shift (${name}): the --top-k search runs, nothing injected, the log row written`, async ($, on) => {
    const h = host(on, { env, files: DOMAINS, search: () => ({ stdout: S8 }) })
    const r: any = await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
    expect([dsSearches(h), clean(r?.context)]).toEqual([1, true])
    const row = h.rows().find((x: any) => x.event === 'domain_shift')!
    expect([row.search_succeeded, row.patterns_injected, row.render_cohort]).toEqual([true, 0, 'control'])
  })
test('control re-inject: after a compaction no ace:patterns section', async ($, on) => {
  host(on, { env: CONTROL, search: () => ({ stdout: S8 }) })
  await mainTask($, { } as any)
  await done($)
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as any)
  const c: any = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as any)
  expect([(c?.sections ?? []).some((x: any) => x.id === 'ace:patterns'), clean(c)]).toEqual([false, true])
})
test('non-control (budget) is unchanged: the same calls inject the ids', async ($, on) => {
  host(on, { env: { ACE_RENDER_FULL_PCT: '0' }, search: () => ({ stdout: S8 }) })
  expect(clean((await submit($) as any).context)).toBe(false)
})
