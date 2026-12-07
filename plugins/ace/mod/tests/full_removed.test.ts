// ACE mod suite, 8.4.5: the FULL render arm is gone. A conversation draws control | compact | budget only; ACE_RENDER_FULL_PCT
// and a stored render-full-pct.json have no effect; no path renders more than the budget block (<= 9,500 + the framing / hint
// lines); a legacy state or arm file saying 'full' keeps working (renders budget; its trace label is omitted). Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S100 from './fixtures/search_100.ts'
import { renderCohort } from '../lib/cohort.ts'
import { FRAMING_LINE, HINT_LINE } from '../lib/evidence.ts'
import { HUMAN, SDIR, SW, bound, done, host, mainTask, settle, spawn, submit } from './helpers.ts'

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
test('no path renders more than the budget block: main, subagent, re-inject over a 100-pattern answer', async ($, on) => {
  host(on, { defaultArm: true, env: { ACE_RENDER_FULL_PCT: '100' }, search: () => ({ stdout: S100 }) })
  const sizes: number[] = []
  const r: any = await submit($)
  sizes.push(r.context[0].length)
  sizes.push(String((await spawn($, 'review the domain shift python port for parity bugs') as any).seenPrompt).length - 'review the domain shift python port for parity bugs\n\n'.length)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await done($)
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as any)
  const c: any = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as any)
  sizes.push(c.sections.find((x: any) => x.id === 'ace:patterns').text.length)
  expect(Math.max(...sizes) <= CAP).toBe(true)
})
test('a legacy arm file saying full renders budget and never crashes', async ($, on) => {
  const h = host(on, { defaultArm: true, files: { [`${SDIR}/render-arm.json`]: JSON.stringify({ arm: 'full', control_pct: 0 }) }, search: () => ({ stdout: S100 }) })
  const r: any = await submit($)
  expect([h.state()!.render_variant, r.context[0].length <= CAP]).toEqual(['budget', true])
})
test('a legacy task state labelled full: the trace omits render_variant (never sends full)', async ($, on) => {
  const h = host(on, { defaultArm: true, search: () => ({ stdout: S100 }) })
  await mainTask($, h)
  const st = h.state()!
  h.files.set(`${SDIR}/patterns-used-main.json`, JSON.stringify({ ...st, render_variant: 'full' }))
  await done($)
  await settle(h)
  const t = h.trace(h.learns()[0]!)
  expect(['render_variant' in t, JSON.stringify(t).includes('"render_variant": "full"')]).toEqual([false, false])
})
