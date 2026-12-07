// ACE mod suite, stage c: ONE fail-closed arm flag for every injection path, and the dedupe with refill. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S100 from './fixtures/search_100.ts'
import S8 from './fixtures/search_8.ts'
import { renderBudget, isValidPatternId } from '../lib/render.ts'
import { pyLoads } from '../lib/pyjson.ts'
import { HUMAN, PDIR, ROOT, SDIR, SW, bodyOf, bound, done, host, mainTask, settle, shownOf, spawn, submit, hinted } from './helpers.ts'

const ARM = `${SDIR}/render-arm.json`
const CTRL = SW('render-control-pct.json')
const fresh = (h: any, pct: number) => bound({ pct, at: Math.floor(h.now() / 1000) })
const BUDGET = { ACE_RENDER_FULL_PCT: '0' }
const DOMAINS = { [`${PDIR}/domains.json`]: JSON.stringify({ 'ace-cli': 3 }) }
const DS = (agentId?: string) => ({ tool: 'Read', file_path: '/proj/ace-cli/notes.md', ...(agentId ? { agentId } : {}) }) as any
const none = (r: any) => r === null || r === undefined || r.context === undefined || r.context.length === 0
const lastCtx = (r: any) => r.context[r.context.length - 1] as string
const idsOf = (ctx: string) => (bodyOf(ctx).similar_patterns as any[]).map(p => p.id).filter(isValidPatternId) as string[]
const dsIds = (ctx: string) => (JSON.parse(ctx.slice(ctx.indexOf('>') + 1, ctx.lastIndexOf('<'))).similar_patterns as any[]).map(p => p.id).filter(isValidPatternId) as string[]
const withPats = (pats: any[]) => JSON.stringify({ ...JSON.parse(S100), similar_patterns: pats })
const VALID8 = JSON.parse(S8).similar_patterns.filter((p: any) => isValidPatternId(p.id))  // 6 tracked ids, nothing untracked

// ---------- (a) the arm flag ----------
test('stage c (a): the arm is decided once per conversation and stored; a later server share change does not move it', async ($, on) => {
  const h = host(on, { env: BUDGET })
  const r1: any = await submit($)
  expect(JSON.parse(h.files.get(ARM)!).arm).toBe('budget')
  h.files.set(CTRL, fresh(h, 100))  // the server now says 100 % control
  const r2: any = await submit($, HUMAN + ' second')
  expect(shownOf(r1.context[0]) > 0 && shownOf(r2.context[0]) > 0).toBe(true)
  expect(h.state()!.render_variant).toBe('budget')
  expect(JSON.parse(h.files.get(ARM)!).arm).toBe('budget')
})

test('stage c (a): control arm: the domain shift searches but injects NOTHING and credits nothing', async ($, on) => {
  const h = host(on, { env: { ACE_AB_CONTROL_PCT: '100' }, files: DOMAINS })
  const r: any = await $.tool.call(DS())
  expect(h.searches().filter(s => s.argv.includes('--top-k')).length).toBe(1)
  expect(none(r)).toBe(true)
  expect(h.state()?.pattern_ids ?? []).toEqual([])
  const row = h.rows().find((x: any) => x.event === 'domain_shift')!
  expect(row.search_succeeded).toBe(true)
  expect(row.patterns_injected).toBe(0)
})

test('stage c (a): control arm: main, subagent and domain shift all inject nothing; search + anchor still run', async ($, on) => {
  const h = host(on, { env: { ACE_AB_CONTROL_PCT: '100' } })
  const r1: any = await submit($)
  expect(none(r1)).toBe(true)
  expect(h.state()!.retrieval_id).toBeTruthy()
  const sp: any = await spawn($, 'review the domain shift python port for parity bugs')
  expect(String(sp.seenPrompt ?? '')).not.toContain('<ace-patterns')
  const r3: any = await $.tool.call(DS())
  expect(none(r3)).toBe(true)
})

for (const [label, text] of [['unreadable', 'not json {'], ['an unknown arm', '{"arm": "bogus", "control_pct": 0}'], ['a non-object', '[1]']] as const) {
  test(`stage c (a): fail closed: ${label} arm flag -> main, subagent and domain shift inject nothing, the search still runs`, async ($, on) => {
    const h = host(on, { env: BUDGET, files: { [ARM]: text } })
    const r1: any = await submit($)
    expect(h.searches().length).toBe(1)
    expect(none(r1)).toBe(true)
    expect(h.state()!.pattern_ids).toEqual([])
    const sp: any = await spawn($, 'review the domain shift python port for parity bugs')
    expect(String(sp.seenPrompt ?? '')).not.toContain('<ace-patterns')
    const r3: any = await $.tool.call(DS())
    expect(none(r3)).toBe(true)
    expect(h.files.get(ARM)).toBe(text)  // never overwritten: the conversation stays closed
  })
}

test('stage c (a): fail closed: after a compaction prompt.compose adds no pattern section when the flag is unreadable', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await done($)
  h.files.set(ARM, 'garbage')
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as any)
  const after: any = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as any)
  expect((after.sections ?? []).some((x: any) => x.id === 'ace:patterns')).toBe(false)
})

// ---------- (b) dedupe with refill ----------
test('stage c (b): budget arm: the second prompt skips the ids already injected and REFILLS from the next ones in bandit_rank order', async ($, on) => {
  const h = host(on, { env: BUDGET })
  const r1: any = await submit($)
  const a = idsOf(r1.context[0])
  expect(a.length >= 7).toBe(true)
  const r2: any = await submit($, HUMAN + ' second')
  const b = idsOf(r2.context[0])
  expect(b.some(id => a.includes(id))).toBe(false)
  const seen = new Set(a)
  const S100Y = pyLoads(S100)  // Python floats kept (1.0 stays 1.0), as the hook reads the answer
  const want = renderBudget({ ...S100Y, similar_patterns: S100Y.similar_patterns.filter((p: any) => !seen.has(p.id)) }, 'ace-patterns', 'agent-type="main"')
  expect(r2.context[0]).toBe(hinted(want.context))  // the refill: the next fresh candidates, packed like any budget render
  expect(b.length >= 7).toBe(true)
  expect(h.state()!.pattern_ids).toEqual(b)  // F-080: only the ids actually rendered this task
  expect(JSON.parse(h.files.get(`${SDIR}/full-injected.json`)!).sort()).toEqual([...a, ...b].sort())
})

test('stage c (b): budget arm: fewer fresh candidates -> fewer rows; none fresh -> NO block at all, search and anchor still run', async ($, on) => {
  let out = withPats(VALID8.slice(0, 4))
  const h = host(on, { env: BUDGET, search: () => ({ stdout: out }) })
  const r1: any = await submit($)
  expect(shownOf(r1.context[0])).toBe(4)
  out = withPats(VALID8.slice(2, 6))  // two seen, two fresh
  const r2: any = await submit($, HUMAN + ' second')
  expect(idsOf(r2.context[0]).sort()).toEqual(VALID8.slice(4, 6).map((p: any) => p.id).sort())
  expect(shownOf(r2.context[0])).toBe(2)
  const r3: any = await submit($, HUMAN + ' third')  // all four already seen
  expect(none(r3)).toBe(true)
  expect(h.searches().length).toBe(3)
  expect(h.state()!.pattern_ids).toEqual([])
  expect(h.state()!.retrieval_id).toBeTruthy()
})

test('stage c (b): compact arm dedupes too', async ($, on) => {
  const h = host(on, { env: { ACE_AB_COMPACT_PCT: '100' }, search: () => ({ stdout: withPats(VALID8) }) })
  const r1: any = await submit($)
  expect(r1.context[0]).toContain('mode="compact"')
  const r2: any = await submit($, HUMAN + ' second')
  expect(none(r2)).toBe(true)
})

test('stage c (b): a compaction resets the visible set: the same ids are injected again', async ($, on) => {
  const h = host(on, { env: BUDGET, search: () => ({ stdout: withPats(VALID8) }) })
  const r1: any = await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await done($)
  expect(none(await submit($, HUMAN + ' second'))).toBe(true)
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as any)
  const r3: any = await submit($, HUMAN + ' after compact')
  expect(r3.context[0]).toBe(r1.context[0])
})

test('stage c (b): main domain shift skips ids the main prompt injected, and its own ids join the visible set', async ($, on) => {
  const s8 = JSON.parse(S8).similar_patterns
  const h = host(on, { env: BUDGET, search: (argv) => ({ stdout: argv.includes('--top-k') ? S8 : withPats(VALID8.slice(0, 2)) }) })
  const r1: any = await submit($)
  const a = idsOf(r1.context[0])
  expect(a.length).toBe(2)
  const r2: any = await $.tool.call(DS())
  const d = dsIds(lastCtx(r2))
  expect(d.some(id => a.includes(id))).toBe(false)
  expect(d.length).toBe(s8.filter((p: any) => isValidPatternId(p.id)).length - 2)
  const seen = JSON.parse(h.files.get(`${SDIR}/full-injected.json`)!)
  for (const id of d) expect(seen).toContain(id)
})

test('stage c (b): a subagent starts with its own context: no dedupe against main; its domain shift dedupes against what IT was given', async ($, on) => {
  const h = host(on, { env: BUDGET, search: (argv) => ({ stdout: argv.includes('--top-k') ? S8 : withPats(VALID8.slice(0, 3)) }) })
  const r1: any = await submit($)
  const a = idsOf(r1.context[0])
  const sp: any = await spawn($, 'review the domain shift python port for parity bugs')
  const block = sp.seenPrompt.slice(sp.seenPrompt.indexOf('<ace-patterns-subagent'))
  expect(idsOf(block)).toEqual(a)  // the main prompt's ids are not visible to the subagent: injected again
  const r2: any = await $.tool.call(DS('agent-1'))
  const d = dsIds(lastCtx(r2))
  expect(d.some(id => a.includes(id))).toBe(false)
  expect(d.length).toBe(VALID8.length - 3)
})

// ---------- review fixes ----------
test('stage c review: a lost arm file in an established control conversation stays closed (adopts the stored variant, not the new share)', async ($, on) => {
  const h = host(on, { env: BUDGET, files: { [CTRL]: bound({ pct: 100, at: 1_800_000_000 }) } })
  expect(none(await submit($))).toBe(true)
  h.files.set(CTRL, fresh(h, 0))   // the server now says 0 % control ...
  h.files.delete(ARM)              // ... and the flag is lost
  expect(none(await submit($, HUMAN + ' second'))).toBe(true)
  expect(JSON.parse(h.files.get(ARM)!).arm).toBe('control')
})

test('stage c review: a lost arm file with no stored variant but injections on record -> fail closed', async ($, on) => {
  host(on, { env: BUDGET, files: { [`${SDIR}/full-injected.json`]: '[]' } })
  expect(none(await submit($))).toBe(true)
})

test('stage c review: after a compaction the re-inject copy counts as visible until the next prompt', async ($, on) => {
  host(on, { env: BUDGET, files: DOMAINS, search: (argv) => ({ stdout: argv.includes('--top-k') ? S8 : withPats(VALID8.slice(0, 3)) }) })
  const r1: any = await submit($)
  const a = idsOf(r1.context[0])
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await done($)
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as any)
  const c: any = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as any)
  expect(c.sections.some((x: any) => x.id === 'ace:patterns')).toBe(true)
  const r2: any = await $.tool.call(DS())
  expect(dsIds(lastCtx(r2)).some(id => a.includes(id))).toBe(false)
  const r3: any = await submit($, HUMAN + ' next')  // the section is gone with this prompt: the ids may come again
  expect(idsOf(r3.context[0])).toEqual(a)
})

test('stage c review: two parallel domain shifts in the main context never inject the same id twice', async ($, on) => {
  const h = host(on, { env: BUDGET, files: { [`${PDIR}/domains.json`]: JSON.stringify({ 'ace-cli': 3, 'system-validation-and-testing': 2 }) }, search: () => ({ stdout: S8 }) })
  const [x, y]: any[] = await Promise.all([
    $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/a.md' } as any),
    $.tool.call({ tool: 'Read', file_path: '/proj/system-validation/b.md' } as any),
  ])
  const all = [...(none(x) ? [] : dsIds(lastCtx(x))), ...(none(y) ? [] : dsIds(lastCtx(y)))]
  expect(h.searches().length).toBe(2)
  expect(all.length).toBe(new Set(all).size)
  expect(all.length).toBe(VALID8.length)
})

// ---------- the trace label: ONE arm path (conversationArm) ----------
// a skipped spawn ('zebra' < 12 chars) searches nothing: its trace has no stored render_variant, so the label comes from the arm path
const skippedRun = async ($: any, h: any) => {
  await spawn($, 'zebra')
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'finished', 'agent-1')
  await settle(h)
  return h.trace(h.learns()[0]!)
}
test('trace label: a stored render_variant wins (the arm file is not consulted)', async ($, on) => {
  const h = host(on, { env: BUDGET, files: { [ARM]: JSON.stringify({ arm: 'budget', control_pct: 9 }) } })
  await mainTask($, h)
  h.files.set(ARM, JSON.stringify({ arm: 'control', control_pct: 50 }))
  await done($)
  await settle(h)
  const t = h.trace(h.learns()[0]!)
  expect([t.render_variant, t.render_control_pct]).toEqual(['budget', 9])
})
test('trace label: no stored label, arm file present -> the stored arm and its share', async ($, on) => {
  const h = host(on, { env: BUDGET, files: { [ARM]: JSON.stringify({ arm: 'full', control_pct: 7 }) } })  // a legacy full arm file reads as budget
  const t = await skippedRun($, h)
  expect([t.render_variant, t.render_control_pct]).toEqual(['budget', 7])
})
test('trace label: no stored label, arm file unreadable -> no label (fail closed, nothing recomputed)', async ($, on) => {
  const h = host(on, { env: BUDGET, files: { [ARM]: 'junk' } })
  const t = await skippedRun($, h)
  expect(['render_variant' in t, 'render_control_pct' in t]).toEqual([false, false])
  expect(h.files.get(ARM)).toBe('junk')
})
test('trace label: nothing stored -> the conversation\'s arm, drawn ONCE through the stage c path and kept for later injections', async ($, on) => {
  const h = host(on, { env: BUDGET })
  const t = await skippedRun($, h)
  expect([t.render_variant, t.render_control_pct]).toEqual(['budget', 0])
  expect(JSON.parse(h.files.get(ARM)!)).toEqual({ arm: 'budget', control_pct: 0 })
})
