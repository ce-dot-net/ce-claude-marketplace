// ACE mod suite, 8.4.12 piece 3a: the layout (a) arm is gone (module, env, server share, state key, trace field, log label). The control arm,
// render_variant, render_control_pct and render_path stay. Old state files that carry render_layout are ignored; a search answer's
// render_layout_a_pct is simply ignored.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import GC from './fixtures/golden_compact.ts'
import * as COHORT from '../lib/cohort.ts'
import * as STATE from '../lib/state.ts'
import { mergeState } from '../lib/state.ts'
import { HUMAN, PDIR, SDIR, ROOT, done, execRow, host, settle, submit, hinted } from './helpers.ts'

test('lib/cohort exports nothing about layout (a)', () => {
  expect(Object.keys(COHORT).filter(k => /layout/i.test(k))).toEqual([])
  expect(Object.keys(STATE).filter(k => /layout/i.test(k))).toEqual([])
})
test('env ACE_RENDER_LAYOUT_A_PCT=100 + HINT=1 change nothing: same compact text, no render_layout in state, label is the plain arm', async ($, on) => {
  const h = host(on, { env: { ACE_RENDER_LAYOUT_A_PCT: '100', ACE_RENDER_LAYOUT_A_HINT: '1' }, search: () => ({ stdout: S8 }) })
  const r: any = await submit($)
  expect(r.context[0]).toBe(hinted(GC.main_8))
  expect('render_layout' in h.state()!).toBe(false)
  expect(h.rows().find((x: any) => x.event === 'search')!.render_cohort).toBe('budget')
  expect(h.envAsked.some((n: string) => n.startsWith('ACE_RENDER_LAYOUT_A'))).toBe(false)  // nothing even asks for it
})
test('domain shift and trace carry no render_layout either; the exec row label is the plain arm', async ($, on) => {
  const h = host(on, { env: { ACE_RENDER_LAYOUT_A_PCT: '100' }, files: { [`${PDIR}/domains.json`]: JSON.stringify({ 'ace-cli': 3 }) }, search: () => ({ stdout: S8 }) })
  await submit($)
  h.files.delete(`${SDIR}/full-injected.json`)
  await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
  expect('render_layout' in h.state()!).toBe(false)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($, 'finished the change')
  await settle(h)
  const t = h.trace(h.learns()[0]!)
  expect([t.render_variant, t.render_path, 'render_layout' in t]).toEqual(['budget', 'mod', false])
  expect(execRow(h).render_cohort).toBe('budget')
})
test('a search answer render_layout_a_pct is ignored: no switch file is written, nothing changes', async ($, on) => {
  const o = JSON.parse(S8); o.render_layout_a_pct = 40
  const h = host(on, { search: () => ({ stdout: JSON.stringify(o) }) })
  await submit($)
  expect([...h.files.keys()].some(k => k.includes('render-layout-a-pct'))).toBe(false)
})
test('an old state file with render_layout is ignored: mergeState drops it, the key is never written back', () => {
  expect('render_layout' in mergeState({ pattern_ids: [], render_layout: 'a' } as any, {} as any)).toBe(false)
  expect('render_layout' in mergeState({} as any, { renderLayout: 'a' } as any)).toBe(false)
})
test('the control arm and render_control_pct are untouched', async ($, on) => {
  const h = host(on, { env: { ACE_AB_CONTROL_PCT: '100' }, search: () => ({ stdout: S8 }) })
  const r: any = await submit($)
  expect(r.context === undefined || r.context.length === 0).toBe(true)
  expect(h.rows().find((x: any) => x.event === 'search')!.render_cohort).toBe('control')
  expect(h.state()!.render_variant).toBe('control')
  void ROOT
})
