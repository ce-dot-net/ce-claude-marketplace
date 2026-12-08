// ACE mod suite, 8.4.5: the FULL render arm is gone. A conversation draws control | compact | budget only; ACE_RENDER_FULL_PCT
// and a stored render-full-pct.json have no effect; no path renders more than the budget block (<= 9,500 + the framing / hint
// lines); a legacy state or arm file saying 'full' keeps working (renders budget; its trace label is omitted). Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S100 from './fixtures/search_100.ts'
import { renderCohort } from '../lib/cohort.ts'
import { cpLen } from '../lib/text.ts'
import { FRAMING_LINE, HINT_LINE } from '../lib/evidence.ts'
import { HUMAN, PDIR, SDIR, SW, bound, done, host, mainTask, settle, spawn, submit } from './helpers.ts'

const DOMAINS = { [`${PDIR}/domains.json`]: JSON.stringify({ 'ace-cli': 3 }) }

const CAP = 9500 + 2 + FRAMING_LINE.length + HINT_LINE.length
const convs = Array.from({ length: 400 }, (_, i) => `conv-${i}`)

test('no bucket draws full: with no env every conversation is control | compact | budget (default share: budget)', () => {
  expect(convs.map(c => renderCohort(c, {})).filter(a => a !== 'budget')).toEqual([])
})
test('ACE_RENDER_FULL_PCT=100 has no effect', () => {
  expect(convs.every(c => renderCohort(c, { ACE_RENDER_FULL_PCT: '100' }) === 'budget')).toBe(true)
})
test('a stored render-full-pct.json (100 %) has no effect: the conversation renders budget', async ($, on) => {
  const h = host(on, { defaultArm: true, files: { [SW('render-full-pct.json')]: bound({ pct: 100, at: 1_800_000_000 }) }, search: () => ({ stdout: S100 }) })
  const r: any = await submit($)
  expect([h.state()!.render_variant, r.context[0].length <= CAP]).toEqual(['budget', true])
})
// the caps in the renderer's own unit, code points: main / subagent / re-inject <= 9,500 + the lines (default layout and
// layout a); a domain shift block (both layouts, its framing line included) <= 10,000 (DOMAIN_CAP, the hook limit, by design)
const ASTRAL = (() => { const o = JSON.parse(S100); o.similar_patterns.forEach((p: any, i: number) => { p.content = '😀🧪 ' + 'ü'.repeat(300) + ' #' + i }); return JSON.stringify(o) })()
for (const [name, env] of [['default layout', {}], ['layout a', { ACE_RENDER_LAYOUT_A_PCT: '100' }]] as const)
  for (const [kind, stdout] of [['ascii', S100], ['astral', ASTRAL]] as const)
    test(`no path renders more than its cap (${name}, ${kind}): main, subagent, re-inject <= 9,500 + lines; domain shift <= 10,000`, async ($, on) => {
      host(on, { defaultArm: true, env: { ...env, ACE_RENDER_FULL_PCT: '100' }, files: DOMAINS, search: () => ({ stdout }) })
      const sizes: number[] = []
      const r: any = await submit($)
      sizes.push(cpLen(r.context[0]))
      const p = 'review the domain shift python port for parity bugs'
      sizes.push(cpLen(String((await spawn($, p) as any).seenPrompt)) - cpLen(p + '\n\n'))
      await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
      await done($)
      await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as any)
      const c: any = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as any)
      sizes.push(cpLen(c.sections.find((x: any) => x.id === 'ace:patterns').text))
      expect(Math.max(...sizes) <= CAP).toBe(true)
      const ds: any = await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
      const block: string = ds.context.find((x: string) => x.startsWith('<ace-patterns-domain-shift'))
      expect(cpLen(block) <= 10000 && block.endsWith(FRAMING_LINE)).toBe(true)
    })
test('a legacy arm file saying full renders budget and never crashes', async ($, on) => {
  const h = host(on, { defaultArm: true, files: { [`${SDIR}/render-arm.json`]: JSON.stringify({ arm: 'full', control_pct: 0 }) }, search: () => ({ stdout: S100 }) })
  const r: any = await submit($)
  expect([h.state()!.render_variant, r.context[0].length <= CAP]).toEqual(['budget', true])
})
test('a legacy task state labelled full keeps its historical label: render_variant full + render_path mod (a fresh task never gets full)', async ($, on) => {
  const h = host(on, { defaultArm: true, search: () => ({ stdout: S100 }) })
  await mainTask($, h)
  const st = h.state()!
  h.files.set(`${SDIR}/patterns-used-main.json`, JSON.stringify({ ...st, render_variant: 'full' }))
  await done($)
  await settle(h)
  const t = h.trace(h.learns()[0]!)
  expect([t.render_variant, t.render_path, t.render_control_pct]).toEqual(['full', 'mod', 0])
  await submit($, HUMAN + ' fresh')
  expect(h.state()!.render_variant).toBe('budget')
})

// ---------- 8.4.5: the compact arm is gone too ----------
test('compact removed: ACE_AB_COMPACT_PCT=100 has no effect; every conversation renders budget', async ($, on) => {
  expect(convs.every(c => renderCohort(c, { ACE_AB_COMPACT_PCT: '100' }) === 'budget')).toBe(true)
  const h = host(on, { env: { ACE_AB_COMPACT_PCT: '100' }, search: () => ({ stdout: S100 }) })
  const r: any = await submit($)
  expect([h.state()!.render_variant, r.context[0].includes('mode="compact"')]).toEqual(['budget', false])
})
test('compact removed: a legacy arm file saying compact renders the budget block', async ($, on) => {
  const h = host(on, { files: { [`${SDIR}/render-arm.json`]: JSON.stringify({ arm: 'compact', control_pct: 0 }) }, search: () => ({ stdout: S100 }) })
  const r: any = await submit($)
  expect([h.state()!.render_variant, r.context[0].includes('mode="compact"')]).toEqual(['budget', false])
})
test('compact removed: the control share alone decides control (a compact share no longer zeroes it)', () => {
  const ids = Array.from({ length: 300 }, (_, i) => 'cc-' + i)
  expect(new Set(ids.map(i => renderCohort(i, { ACE_AB_CONTROL_PCT: '70', ACE_AB_COMPACT_PCT: '40' })))).toEqual(new Set(['control', 'budget']))
})

// final review: a task rendered compact before the upgrade omits the label (never measured as budget); later renders are budget
for (const sink of [false, true])
  test(`a legacy task state labelled compact: the ${sink ? 'sink' : 'sent'} trace has no render_variant; the next render is budget`, async ($, on) => {
    const h = host(on, { defaultArm: true, search: () => ({ stdout: S100 }), env: sink ? { ACE_TRACE_SINK: 'file:/tmp/ace-sink' } : {} })
    await mainTask($, h)
    h.files.set(`${SDIR}/patterns-used-main.json`, JSON.stringify({ ...h.state()!, render_variant: 'compact' }))
    await done($)
    await settle(h)
    const t = sink ? JSON.parse([...h.files.entries()].find(([k]) => k.startsWith('/tmp/ace-sink/ace-trace-'))![1]) : h.trace(h.learns()[0]!)
    expect(['render_variant' in t, 'render_control_pct' in t]).toEqual([false, false])
    await submit($, HUMAN + ' fresh')
    expect(h.state()!.render_variant).toBe('budget')
  })
