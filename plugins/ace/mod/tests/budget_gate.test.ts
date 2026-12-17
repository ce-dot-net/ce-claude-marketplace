// ACE mod suite, 8.4.12 piece 2: the relevance gate replaces the fixed char budgets (9,500 / 3,000 / 10,000), the compact text
// replaces the sorted-key JSON dump. Rule (8.4.12, plain filter): hide a lesson only when it HAS a score below 0.70 x (the first valid score), show the
// rest in bandit_rank order (tests/plain_filter.test.ts has the new-rule cases); nothing admitted (no / zero scores) -> the top ONE lesson; the only ceiling is 100,000 chars of the whole entry
// (tag, framing and hint lines included). All data below is invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { CEILING, GATE_RATIO_FALLBACK, renderBudget, renderDomainShift } from '../lib/render.ts'
import { FRAMING_LINE, HINT_LINE, injectedContents, usedPatternIds } from '../lib/evidence.ts'
import { HUMAN, PDIR, SDIR, TAIL, host, submit } from './helpers.ts'

const id = (i: number) => `ctx-${1000000000 + i}-aaaa`
// score: number | undefined (absent). Rank follows the index (1-based) unless `rank` is given.
const pat = (i: number, score?: number | null, o: any = {}) => ({
  id: id(i), content: o.content ?? `Lesson ${i}: run \`tool-${i} --flag\` in src/mod_${i}.ts before the commit.`, section: o.section ?? 'strategies_and_hard_rules',
  domain: o.domain ?? 'invented-domain', confidence: 0.5, helpful: 2, harmful: 1, n_hot_pos: 3, n_hot_neg: 0, cumulative_v15_reward: 0.4, isAtRisk: false,
  ...(o.root_cause !== undefined ? { root_cause: o.root_cause } : {}), ...(o.evidence ? { evidence: o.evidence } : {}), error_context: 'invented error context',
  match_factors: { bandit_rank: o.rank ?? i + 1, ...(score === undefined || score === null ? {} : { semantic_score: score }), retrieval_log_id: 100 + i } })
const resp = (pats: any[]) => ({ retrieval_id: 'ret-gate', count: pats.length, similar_patterns: pats })
const render = (pats: any[], tail = TAIL, ceiling?: number) => renderBudget(resp(pats), 'ace-patterns', 'agent-type="main"', tail, ceiling)
const shownIds = (r: any) => r.ids as string[]
const blockIds = (ctx: string) => [...ctx.matchAll(/^- (\S+) /gm)].map(m => m[1]!)

test('constants: fallback ratio 0.95, one ceiling of 95,000 chars (ADR-001: the client\'s own guard, below the 100,000 measured on prompt.submit)', () => {
  expect([GATE_RATIO_FALLBACK, CEILING]).toEqual([0.95, 95000])
})

// ---------- the gate ----------
test('gate: all scores equal -> every lesson shown, bandit_rank order, of = candidates', () => {
  const r = render([0, 1, 2, 3, 4].map(i => pat(i, 0.7)))
  expect(shownIds(r)).toEqual([0, 1, 2, 3, 4].map(id))
  expect([r.shown, r.total, r.gate.admitted, r.gate.fallback]).toEqual([5, 5, 5, false])
  expect(r.context).toContain('<ace-patterns shown="5" of="5" agent-type="main">')
})
test('gate: a steep drop hides below 0.95 x top (the boundary itself is admitted)', () => {
  const r = render([pat(0, 1.0), pat(1, 0.95), pat(2, 0.9499), pat(3, 0.2)])
  expect(shownIds(r)).toEqual([id(0), id(1)])
  expect(r.context).toContain('shown="2" of="4"')
  expect(r.gate.admitted).toBe(2)
})
test('gate: the order is the server bandit_rank; the reference is the RANK-1 row, not the best score (rank 1 at 0.7 sets the gate at 0.665)', () => {
  const r = render([pat(0, 0.7), pat(1, 0.9), pat(2, 0.88), pat(3, 0.4)])
  expect(shownIds(r)).toEqual([id(0), id(1), id(2)])  // the 0.9 row does not raise the bar; the cut is the first scored row below the gate (0.4)
  const sorted = render([pat(0, 0.9, { rank: 3 }), pat(1, 0.9, { rank: 1 }), pat(2, 0.9, { rank: 2 })])
  expect(shownIds(sorted)).toEqual([id(1), id(2), id(0)])
})
test('gate: a row below the bar is hidden; a LATER row above it is shown (plain filter, no stop at the first miss)', () => {
  expect(shownIds(render([pat(0, 0.8), pat(1, 0.5), pat(2, 0.8)]))).toEqual([id(0), id(2)])
  expect(shownIds(render([pat(0, 0.7), pat(1, 0.665)]))).toEqual([id(0), id(1)])  // 0.95 x 0.7 = 0.665 only up to rounding: the tie at the gate is admitted
})
test('gate: rows without a score are never hidden for the missing field: shown wherever they rank', () => {
  expect(shownIds(render([pat(0, 0.8), pat(1, undefined), pat(2, 0.79), pat(3, null)]))).toEqual([id(0), id(1), id(2), id(3)])  // nothing hidden
  const r = render([pat(0, 0.8), pat(1, undefined), pat(2, 0.79), pat(3, 0.3), pat(4, undefined)])
  expect(shownIds(r)).toEqual([id(0), id(1), id(2), id(4)])  // only the 0.3 row is below 0.76
  expect([r.gate.admitted, r.gate.missing, r.gate.fallback]).toEqual([4, 2, false])
  expect(shownIds(render([pat(0, 0.8), pat(1, 0.3), pat(2, undefined)]))).toEqual([id(0), id(2)])
})
test('gate: rank-1 row without a score -> the reference is the first row WITH a valid score; the rank-1 row is before the cut and shown', () => {
  const r = render([pat(0, undefined), pat(1, 0.8), pat(2, 0.79), pat(3, 0.3)])
  expect(shownIds(r)).toEqual([id(0), id(1), id(2)])  // 0.3 < 0.76 hidden
  expect([r.gate.admitted, r.gate.missing, r.gate.fallback]).toEqual([3, 1, false])
})
test('fallback: no scores at all -> the top ONE lesson (rank 1), fallback flag set, admitted 0', () => {
  const r = render([pat(0, undefined), pat(1, undefined), pat(2, undefined)])
  expect(shownIds(r)).toEqual([id(0)])
  expect([r.gate.admitted, r.gate.fallback, r.shown, r.total, r.gate.missing]).toEqual([0, true, 1, 3, 3])
  expect(r.context).toContain('shown="1" of="3"')
})
test('fallback: zero top score -> the top ONE lesson (rank order, not input order)', () => {
  const r = render([pat(0, 0, { rank: 2 }), pat(1, 0, { rank: 1 }), pat(2, 0, { rank: 3 })])
  expect(shownIds(r)).toEqual([id(1)])
  expect([r.gate.admitted, r.gate.fallback]).toEqual([0, true])
})
test('single pattern: shown whatever its score (with a score: admitted, without: fallback)', () => {
  const a = render([pat(0, 0.3)]), b = render([pat(0, undefined)])
  expect([shownIds(a), a.gate.fallback, shownIds(b), b.gate.fallback]).toEqual([[id(0)], false, [id(0)], true])
})
test('no patterns: nothing rendered (shown 0, empty context-less result)', () => {
  const r = render([])
  expect([r.shown, r.ids]).toEqual([0, []])
})

// ---------- the ceiling ----------
test('300 patterns of ~600 chars with equal scores: the entry is bounded by the 95,000 ceiling, the cut keeps a prefix, tag + lines present', () => {
  const pats = Array.from({ length: 300 }, (_, i) => pat(i, 0.8, { content: `Lesson ${i}: ` + 'x'.repeat(600), root_cause: 'r'.repeat(100) }))
  const r = render(pats)
  expect(r.context.length <= CEILING).toBe(true)
  expect(r.context.length > CEILING - 10000).toBe(true)  // the ceiling is the only limit: it is filled, not stopped at 9,500
  expect(shownIds(r)).toEqual(pats.slice(0, r.shown).map(p => p.id))  // a prefix of the admitted order
  expect(r.shown > 100 && r.shown < 300).toBe(true)
  expect(r.context).toContain(`shown="${r.shown}" of="300"`)
  expect(r.context.endsWith(TAIL)).toBe(true)
  expect(r.context).toContain('</ace-patterns>')
  expect(blockIds(r.context)).toEqual(shownIds(r))  // shown ids == rendered ids
})
test('ceiling: a single huge lesson is cut to fit the 100,000 chars with the tag, the id and both lines still present (<= CEILING)', () => {
  const r = render([pat(0, 0.9, { content: 'h'.repeat(250000), root_cause: 'r'.repeat(5000), evidence: ['e'.repeat(5000)] })])
  expect(r.context.length <= CEILING).toBe(true)
  expect(r.context.length > CEILING - 1000).toBe(true)
  expect(shownIds(r)).toEqual([id(0)])
  expect(r.context.startsWith('<ace-patterns shown="1" of="1" agent-type="main">\n- ' + id(0))).toBe(true)
  expect(r.context.endsWith('</ace-patterns>' + TAIL)).toBe(true)
  expect(r.context).toContain(FRAMING_LINE)
  expect(r.context).toContain(HINT_LINE)
})
test('ceiling counts the tail: a long tail leaves less room, the total stays <= the ceiling', () => {
  const tail = '\n' + 'T'.repeat(30000)
  const pats = Array.from({ length: 200 }, (_, i) => pat(i, 0.8, { content: 'y'.repeat(700) }))
  const r = render(pats, tail)
  expect(r.context.length <= CEILING).toBe(true)
  expect(r.context.endsWith(tail)).toBe(true)
})
test('ceiling is a parameter for the packer (small ceiling: prefix kept, never empty)', () => {
  const pats = Array.from({ length: 10 }, (_, i) => pat(i, 0.8, { content: 'z'.repeat(200) }))
  const r = render(pats, '', 1000)
  expect(r.context.length <= 1000).toBe(true)
  expect(r.shown >= 1 && r.shown < 10).toBe(true)
  expect(shownIds(r)).toEqual(pats.slice(0, r.shown).map(p => p.id))
})

// ---------- the compact format ----------
const GOLD = pat(1, 0.8, { content: 'Run `ace-cli search --stdin` before editing plugins/ace/mod/lib/render.ts.', root_cause: 'The search output is the only source of ids.',
  evidence: ['$ ace-cli search --stdin', 'second line of evidence'] })
test('compact golden: one invented lesson, with root_cause and evidence (first entry only)', () => {
  const r = render([GOLD], '')
  expect(r.context).toBe(['<ace-patterns shown="1" of="1" agent-type="main">',
    '- ctx-1000000001-aaaa [strategies_and_hard_rules] Run `ace-cli search --stdin` before editing plugins/ace/mod/lib/render.ts.',
    '  Why: The search output is the only source of ids.',
    '  Ev: $ ace-cli search --stdin',
    '</ace-patterns>'].join('\n'))
})
test('compact: Why omitted without root_cause, Ev omitted without evidence, both omitted when empty', () => {
  const noWhy = render([{ ...GOLD, root_cause: undefined }], '').context, noEv = render([{ ...GOLD, evidence: [] }], '').context
  const bare = render([pat(2, 0.5, { content: 'Plain.' })], '').context
  expect([noWhy.includes('  Why:'), noWhy.includes('  Ev:'), noEv.includes('  Why:'), noEv.includes('  Ev:')]).toEqual([false, true, true, false])
  expect(bare).toBe('<ace-patterns shown="1" of="1" agent-type="main">\n- ctx-1000000002-aaaa [strategies_and_hard_rules] Plain.\n</ace-patterns>')
})
test('compact: no JSON keys, no counters, no domain, no scores, no error_context, no null fields', () => {
  const ctx = render([GOLD, pat(2, 0.8, { root_cause: 'why', evidence: ['ev'] })]).context
  for (const bad of ['"helpful"', '"harmful"', 'n_hot', 'cumulative', 'domain', 'invented-domain', 'semantic_score', 'bandit_rank', 'confidence', 'error_context', 'invented error context', 'null', '{"', '"id"'])
    expect([bad, ctx.includes(bad)]).toEqual([bad, false])
})
test('compact: the lesson id stays in the text; the stored contents still hold the lesson text; the hint line still says ids', () => {
  const r = render([GOLD, pat(2, 0.8)])
  expect(blockIds(r.context)).toEqual([id(1), id(2)])
  const c = injectedContents(r.patterns, r.ids)
  expect(c[id(1)]).toBe(GOLD.content)
  expect(HINT_LINE).toContain('Each pattern has an id')
  expect(HINT_LINE).toContain('Patterns used: <ids>')
})
test('parsers keep working on the compact text: an id of the block named in the final message is credited, tokens of the stored content match', () => {
  const r = render([GOLD, pat(2, 0.8)]), ids = blockIds(r.context)
  const contents = injectedContents(r.patterns, r.ids)
  expect(usedPatternIds(ids, contents, `Done. Patterns used: ${ids[1]}`, '')).toEqual([id(2)])
  expect(usedPatternIds(ids, contents, 'Done.', 'ran ace-cli search --stdin then edited plugins/ace/mod/lib/render.ts')).toEqual([id(1)])
})

// ---------- Why only when it adds information ----------
// repeat test (render.ts whyAdds): root_cause tokens (lowercase letters/digits) >= 80 % found among the content tokens -> repeats, omitted
const why = (content: string, root_cause: string) => render([pat(1, 0.8, { content, root_cause })], '').context.includes('  Why:')
test('Why: a root_cause that repeats the content (identical, a clause of it, case / punctuation differences) is omitted', () => {
  const c = 'Always run the unit tests before the commit, and keep the hook output short.'
  expect([why(c, c), why(c, 'always run the unit tests before the commit'), why(c, 'KEEP the hook output SHORT!'), why(c, '')]).toEqual([false, false, false, false])
})
test('Why: a root_cause with new information is kept; the 80 % boundary is inclusive for the repeat', () => {
  expect(why('Run the migration script first.', 'The schema changed between two releases, so the old tables are gone.')).toBe(true)
  expect(why('alpha beta gamma delta epsilon', 'alpha beta gamma delta zeta')).toBe(false)   // 4 of 5 = 0.8: repeat
  expect(why('alpha beta gamma delta epsilon', 'alpha beta gamma zeta eta')).toBe(true)      // 3 of 5: new
})
test('Ev: the first evidence line stays even when it repeats the content', () => {
  const c = 'Use the flag --dry-run first.'
  const ctx = render([pat(1, 0.8, { content: c, root_cause: c, evidence: [c, 'other'] })], '').context
  expect(ctx).toContain('  Ev: ' + c + '\n')
  expect(ctx.includes('  Why:')).toBe(false)
})

// ---------- domain shift: same gate, same ceiling ----------
test('domain shift: same gate (steep drop cut), compact text, the tail inside the ceiling', () => {
  const r = renderDomainShift(resp([pat(0, 1.0), pat(1, 0.96), pat(2, 0.5)]), 'ace-cli', '\n' + FRAMING_LINE)
  expect(shownIds(r)).toEqual([id(0), id(1)])
  expect(r.context.startsWith('<ace-patterns-domain-shift domain="ace-cli">')).toBe(true)
  expect(r.context.endsWith('</ace-patterns-domain-shift>\n' + FRAMING_LINE)).toBe(true)
  expect(blockIds(r.context)).toEqual([id(0), id(1)])
  expect([r.gate.admitted, r.gate.fallback]).toEqual([2, false])
})
test('domain shift: fallback top one; 300 lessons bounded by the ceiling with a prefix kept', () => {
  const f = renderDomainShift(resp([pat(0, undefined), pat(1, undefined)]), 'd', '')
  expect([shownIds(f), f.gate.fallback]).toEqual([[id(0)], true])
  const pats = Array.from({ length: 300 }, (_, i) => pat(i, 0.8, { content: 'q'.repeat(600) }))
  const r = renderDomainShift(resp(pats), 'd', '\n' + FRAMING_LINE)
  expect(r.context.length <= CEILING).toBe(true)
  expect(shownIds(r)).toEqual(pats.slice(0, r.shown).map(p => p.id))
  expect(r.context.endsWith(FRAMING_LINE)).toBe(true)
})

// ---------- through the hooks ----------
const searchOf = (pats: any[]) => () => ({ stdout: JSON.stringify(resp(pats)) })
test('prompt: the block, state ids and shown_searches carry EXACTLY the rendered ids; stored re-inject copy equals the block', async ($, on) => {
  const pats = [pat(0, 1.0), pat(1, 0.97), pat(2, 0.3), pat(3, 0.2)]
  const h = host(on, { search: searchOf(pats) })
  const r: any = await submit($)
  const ctx: string = r.context[0]
  expect(blockIds(ctx)).toEqual([id(0), id(1)])
  expect(ctx.endsWith(TAIL)).toBe(true)
  const st = h.state()!
  expect(st.pattern_ids).toEqual([id(0), id(1)])
  expect(st.shown_searches[0].log_ids).toEqual([100, 101])
  expect(st.rendered_context).toBe(ctx)
})
test('prompt: the relevance log row carries rendered_n, rendered_chars, rendered_est_tokens (chars/3.6, integer), gate_ratio, gate_admitted, score_missing_n, fallback_top1; no lesson text', async ($, on) => {
  const pats = [pat(0, 1.0), pat(1, 0.97), pat(2, 0.3)]
  const h = host(on, { search: searchOf(pats) })
  const r: any = await submit($)
  const row = h.rows().find((x: any) => x.event === 'search' && x.hook === 'UserPromptSubmit')
  const chars = r.context[0].length
  expect([row.rendered_n, row.rendered_chars, row.rendered_est_tokens, row.gate_ratio, row.gate_admitted, row.score_missing_n, row.fallback_top1]).toEqual([2, chars, Math.floor(chars / 3.6), 0.95, 2, 0, false])
  expect(JSON.stringify([row.rendered_n, row.rendered_chars, row.rendered_est_tokens, row.gate_ratio, row.gate_admitted, row.fallback_top1]).includes('Lesson')).toBe(false)  // numbers and a flag only
})
test('prompt: a response without scores logs fallback_top1 true, gate_admitted 0, score_missing_n 2, rendered_n 1', async ($, on) => {
  const h = host(on, { search: searchOf([pat(0, undefined), pat(1, undefined)]) })
  await submit($)
  const row = h.rows().find((x: any) => x.event === 'search' && x.hook === 'UserPromptSubmit')
  expect([row.rendered_n, row.gate_admitted, row.score_missing_n, row.fallback_top1]).toEqual([1, 0, 2, true])
})
test('segment block (8.4.12 pool rule): the gate is judged over the PRE-dedupe pool; the fresh rows below it are NOT walked down into (nothing injected)', async ($, on) => {
  // 0..2 at 0.9 (gate 0.855), 3..5 at 0.5 are below it. First block 0..2; the second prompt sees only 3..5 fresh: all below the pool gate -> no block.
  // (was: the top of the FRESH rows, which walked down the score staircase; the pin changes on purpose)
  const pats = [0, 1, 2].map(i => pat(i, 0.9)).concat([3, 4, 5].map(i => pat(i, 0.5)))
  host(on, { search: searchOf(pats) })
  const r1: any = await submit($), r2: any = await submit($, HUMAN + ' second')
  expect(blockIds(r1.context[0])).toEqual([id(0), id(1), id(2)])
  expect(r2.context === undefined || r2.context.length === 0).toBe(true)
})
test('segment block: a pool cut by the ceiling is refilled by the next prompt with the next admitted rows, same gate, no overlap', async ($, on) => {
  const pats = Array.from({ length: 60 }, (_, i) => pat(i, 0.8, { content: `Lesson ${i}: ` + 'v'.repeat(5000) }))
  host(on, { search: searchOf(pats) })
  const r1: any = await submit($), r2: any = await submit($, HUMAN + ' second')
  const a = blockIds(r1.context[0]), b = blockIds(r2.context[0])
  expect(a.length > 10 && a.length < 60 && b.length > 0).toBe(true)
  expect(b.some(x => a.includes(x))).toBe(false)
  expect(b[0]).toBe(id(a.length))  // the next admitted row in bandit order
  expect(r1.context[0].length <= CEILING && r2.context[0].length <= CEILING).toBe(true)
})
test('re-inject copy and a fresh block over the same pool admit the SAME rows (the stored copy is never larger)', async ($, on) => {
  const pats = [pat(0, 0.9), pat(1, 0.89), pat(2, 0.4), pat(3, undefined)]
  const h = host(on, { search: searchOf(pats) })
  const r1: any = await submit($)
  expect(blockIds(h.state()!.rendered_context)).toEqual(blockIds(r1.context[0]))
  expect(blockIds(r1.context[0])).toEqual([id(0), id(1), id(3)])  // 0.4 < 0.63 hidden, the row without a score shown
  await submit($, HUMAN + ' second')  // nothing fresh is admitted: no block, the copy of THIS search is still the gated one
  expect(blockIds(h.state()!.rendered_context)).toEqual([id(0), id(1), id(3)])
})
test('a big search of 300 long lessons through the prompt hook: entry <= the 95,000 ceiling, stored copy the same text', async ($, on) => {
  const pats = Array.from({ length: 300 }, (_, i) => pat(i, 0.8, { content: `Lesson ${i}: ` + 'w'.repeat(600) }))
  const h = host(on, { search: searchOf(pats) })
  const r: any = await submit($)
  expect(r.context[0].length <= CEILING && r.context[0].length > CEILING - 10000).toBe(true)
  expect(h.state()!.rendered_context).toBe(r.context[0])
  expect(h.state()!.pattern_ids).toEqual(blockIds(r.context[0]))
})
test('domain shift hook: the block is gated and the row logs the same rendered_* / gate fields', async ($, on) => {
  const h = host(on, { files: { [`${PDIR}/domains.json`]: JSON.stringify({ 'ace-cli': 3 }) }, search: searchOf([pat(0, 1.0, { domain: 'ace-cli' }), pat(1, 0.1, { domain: 'ace-cli' })]) })
  await submit($)
  h.files.delete(`${SDIR}/full-injected.json`)
  const r: any = await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
  const ds: string = r.context.find((c: string) => c.startsWith('<ace-patterns-domain-shift'))
  expect(blockIds(ds)).toEqual([id(0)])
  const row = h.rows().find((x: any) => x.event === 'domain_shift')
  expect([row.rendered_n, row.rendered_chars, row.rendered_est_tokens, row.gate_ratio, row.gate_admitted, row.fallback_top1]).toEqual([1, ds.length, Math.floor(ds.length / 3.6), 0.95, 1, false])
})
