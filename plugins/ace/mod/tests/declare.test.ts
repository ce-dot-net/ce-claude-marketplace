// ACE mod suite: lib/declare.ts, the declaration intake (pure): the parse of "Patterns used:", the class of each declared id, the
// server fixture (fixtures/declare_classes.json), the rank of two labels on one log id, the weak-rejection selection, the row fields.
// Synthetic strings only.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import FIX_TEXT from './fixtures/declare_classes.ts'  // the twin of fixtures/declare_classes.json (the runner loads code files only)
import { DECLARED_CLASSES, HINT_LINE, NO_DECLARATION, classifyDeclaration, declarationFields, evidenceByLogId, parseDeclaration, runIntake, weakRejectable } from '../lib/declare.ts'
import { FRAMING_LINE } from '../lib/evidence.ts'
import { expectLinear } from './timing.ts'

const A = 'ctx-alpha', B = 'ctx-beta', C = 'ctx-gamma', SHOWN = [A, B, C]
const P = (msg: string) => parseDeclaration(msg, SHOWN)
const W = (msg: string) => Object.fromEntries(P(msg).items.map(x => [x.id, x.words]))

// ---- the ask
test('hint: two short factual sentences, the id and what was taken per pattern, none when none; FRAMING_LINE unchanged before it', () => {
  expect(HINT_LINE.split('. ').length).toBe(2)
  expect(HINT_LINE).toContain('"Patterns used:"')
  expect(HINT_LINE).toContain('"<id>: <what you took from it, in a few words>"')
  expect(HINT_LINE).toContain('list none if you applied none')
  expect(FRAMING_LINE.startsWith('The patterns above are evidence from past tasks')).toBe(true)
})

// ---- the parse
test('parse: the old single line (ids, no words), commas / spaces / trailing period', () => {
  expect(P(`done\nPatterns used: ${A}, ${C}.`)).toEqual({ found: true, form: 'single_line', items: [{ id: A, words: '' }, { id: C, words: '' }], not_shown: 0, none: false, items_truncated: false })
  expect(W(`Patterns used: ${C} ${A}`)).toEqual({ [A]: '', [C]: '' })
})
test('parse: the per-line forms "<id>: w", "- <id>: w", "<id> - w", "<id> (w)", numbered and bold', () => {
  const msg = `Done.\nPatterns used:\n${A}: took the retry rule\n- ${B} - kept the lock order\n1. **${C}** (used the cache path)`
  expect(P(msg).form).toBe('per_line')
  expect(W(msg)).toEqual({ [A]: 'took the retry rule', [B]: 'kept the lock order', [C]: 'used the cache path' })
})
test('parse: ids with words on the header line; mixed with list items', () => {
  expect(W(`Patterns used: ${A} (the retry rule), ${B}: the lock order`)).toEqual({ [A]: 'the retry rule', [B]: 'the lock order' })
  const m = P(`Patterns used: ${A} (retry)\n* ${B}: lock order`)
  expect([m.form, m.items.map(x => x.id)]).toEqual(['mixed', [A, B]])
  expect(W(`Patterns used: ${A}: ${B}!`)).toEqual({ [A]: '', [B]: '' })  // an id with a trailing colon or bang: no words
})
test('parse: the last declaration wins; the list ends at the first other line; blank lines are passed over', () => {
  expect(W(`Patterns used: ${A}\nmore\nPatterns used:\n\n${B}: x`)).toEqual({ [B]: 'x' })
  expect(W(`Patterns used:\n${A}: one\nThat is all, see ${B} too.\n${C}: late`)).toEqual({ [A]: 'one' })
})
test('parse: unknown ids are ignored and counted; "none", nothing, no line', () => {
  expect(P(`Patterns used:\n${A}: x\nctx-ghost: y\nctx-ghost (again)\n- 0f0e0d0c-0b0a-4909-8807-060504030201`)).toEqual({ found: true, form: 'per_line', items: [{ id: A, words: 'x' }], not_shown: 2, none: false, items_truncated: false })
  expect(P('Patterns used: none')).toEqual({ found: true, form: 'single_line', items: [], not_shown: 0, none: true, items_truncated: false })
  expect(P('Patterns used:')).toEqual({ found: true, form: 'single_line', items: [], not_shown: 0, none: false, items_truncated: false })
  expect(P(`I applied ${A} here`)).toEqual({ found: false, form: 'single_line', items: [], not_shown: 0, none: false, items_truncated: false })
  expect(P(undefined as any).found).toBe(false)
})
test('parse: prefixes (bold / bullet / quote), whitespace forms, CRLF', () => {
  expect(W(`> **patterns used**: ${A}`)).toEqual({ [A]: '' })
  expect(W(`Patterns used:\t${B}`)).toEqual({ [B]: '' })
  expect(W(`ok\r\n**Patterns used:**\r\n* ${A} - took it\r\n* ${B}\r\n`)).toEqual({ [A]: 'took it', [B]: '' })
})
test('parse: caps: a line over 2000 chars is skipped, only 60 lines after the header are read, words are cut at 300 code points', () => {
  expect(P(' '.repeat(2001) + `Patterns used: ${A}`).found).toBe(false)
  expect(W(`Patterns used:\n${'x'.repeat(2001)}\n${A}: y`)).toEqual({ [A]: 'y' })
  const filler = Array.from({ length: 59 }, () => '').join('\n')
  expect(W(`Patterns used:\n${filler}\n${A}: in\n${B}: out`)).toEqual({ [A]: 'in' })
  expect([P(`Patterns used:\n${filler}\n${A}: in\n${B}: out`).items_truncated, P(`Patterns used:\n${filler}\n${A}: in`).items_truncated, P(`Patterns used:\n${filler}\n${A}: in\nThat is all.`).items_truncated]).toEqual([true, false, false])
  expect([...W(`Patterns used:\n${A}: ${'ü'.repeat(400)}`)[A]!].length).toBe(300)
})
test('parse: a 100 KB final message is linear (no catastrophic regex)', () => {
  const t0 = performance.now()
  const big = ('-' + ' '.repeat(1800) + 'patterns used: ' + A + ': ' + '('.repeat(80) + '\n').repeat(55)
  expect(P(big + 'x'.repeat(5)).items.map(x => x.id)).toEqual([A])
  expect(performance.now() - t0).toBeLessThan(1000)
  expectLinear((f: number) => (`${A}: ${'(-'.repeat(40)} words ${B}, `).repeat(Math.round(1000 * f)) + `\nPatterns used:\n` + (`- ${A}: ${'*'.repeat(500)} ${'('.repeat(500)}\n`).repeat(60),
    (msg: string) => parseDeclaration(msg, SHOWN), 'parseDeclaration')
  // a long run of an id's closing-punctuation class followed by another character (a backtracking trailing strip is quadratic on it)
  expectLinear((f: number) => { const run = 'x' + ')'.repeat(Math.round(1900 * f)) + 'y'; return `Patterns used: ${run} ${A}\n` + `- ${run}: w\n`.repeat(60) },
    (msg: string) => parseDeclaration(msg, SHOWN), 'cleanId trailing run')
})

// ---- the review probes: prose after a declaration is never read as items
test('probe a: "none" on the header (none / keine / n/a / -) means no ids and the following lines are not read', () => {
  for (const n of ['none', 'None.', '**none**', 'keine', 'n/a', '-', '`none`']) expect([n, P(`Patterns used: ${n}\n${B} was not useful`)]).toEqual([n, { found: true, form: 'single_line', items: [], not_shown: 0, none: true, items_truncated: false }])
  expect(W(`Patterns used: none\n- ${B}: listed anyway`)).toEqual({})
})
test('probe b: a blank line ends the list once the header had ids or the list started; blank lines right after an id-less header are skipped', () => {
  expect(W(`Patterns used: ${A}: did X\n\n${B} was ignored since it conflicts`)).toEqual({ [A]: 'did X' })
  expect(W(`Patterns used: ${A}: did X\n\n${B}: also`)).toEqual({ [A]: 'did X' })
  expect(W(`Patterns used:\n${A}: one\n\n${B}: two`)).toEqual({ [A]: 'one' })
  expect(W(`Patterns used:\n\n\n${A}: one\n${B}: two`)).toEqual({ [A]: 'one', [B]: 'two' })
})
test('probe c: a list item is <id> then end of line or ":", " - ", " – ", " — ", "(" (after closing punctuation of the id); an id followed by a sentence is not', () => {
  expect(W(`Patterns used:\n${A}: x\n${B} was not used`)).toEqual({ [A]: 'x' })
  expect(W(`Patterns used:\n${A}: x\n${B} is fine too: maybe`)).toEqual({ [A]: 'x' })
  expect(W(`Patterns used:\n${A}\n\`${B}\`: y\n**${C}** – z`)).toEqual({ [A]: '', [B]: 'y', [C]: 'z' })
  expect(W(`Patterns used:\n${A} — x\n${B}(y)\n${C}.`)).toEqual({ [A]: 'x', [B]: 'y', [C]: '' })
})
test('words: a leading bold or backtick closing the id ("**<id>:** w", "`<id>:` w") is not part of the words', () => {
  expect(W(`Patterns used:\n**${A}:** took the retry rule\n\`${B}:\` kept the order`)).toEqual({ [A]: 'took the retry rule', [B]: 'kept the order' })
})
test('probe d: on a list line only the first id is declared, other ids are words; the header keeps several ids', () => {
  expect(W(`Patterns used:\n- ${A}: kept it, unlike ${B}`)).toEqual({ [A]: `kept it, unlike ${B}` })
  expect(P(`Patterns used:\n- ${A}: unlike ctx-ghost`).not_shown).toBe(0)
  expect(W(`Patterns used: ${A}: one, ${B} (two)`)).toEqual({ [A]: 'one', [B]: 'two' })
})

// ---- the classes
const LESSON = { [A]: 'Run `tools/zq_check.py` before commit.', [B]: 'Call `tools/zr_index.py` to rebuild.', [C]: 'Prefer `lib/zs_cache.ts` for it.' }
const shown = SHOWN.map(id => ({ id, content: LESSON[id as keyof typeof LESSON] }))
const step = (cmd: string, k = 1) => ({ step: k, tool_input: { command: cmd } })
const cls = (o: { task?: string; steps?: any[]; msg: string; after?: Record<string, number> }) =>
  Object.fromEntries(classifyDeclaration({ task_text: o.task ?? 'fix the parser', steps: o.steps ?? [step('python3 tools/zq_check.py src')], final_message: o.msg, shown, delivered_after: o.after }).ids.map(v => [v.id, v.class]))
test('class: own (words + a token not in the task text), task (all matching tokens in the task text, words or not), bare (no words; or no evidence)', () => {
  expect(cls({ msg: `Patterns used:\n${A}: ran the check` })).toEqual({ [A]: DECLARED_CLASSES.own })
  expect(cls({ task: 'run tools/zq_check.py on src', msg: `Patterns used:\n${A}: ran the check` })).toEqual({ [A]: DECLARED_CLASSES.task })
  expect(cls({ task: 'run tools/zq_check.py on src', msg: `Patterns used: ${A}` })).toEqual({ [A]: DECLARED_CLASSES.task })
  expect(cls({ msg: `Patterns used: ${A}` })).toEqual({ [A]: DECLARED_CLASSES.bare })  // no words but own token evidence
  expect(cls({ msg: `Patterns used:\n${B}: rebuilt it` })).toEqual({ [B]: DECLARED_CLASSES.bare })  // words, no evidence
})
test('class: a lesson delivered after step N is judged on the later steps only; the id itself in a step is evidence', () => {
  const steps = [step('python3 tools/zq_check.py src', 1), step('python3 tools/zr_index.py', 2)]
  expect(cls({ steps, after: { [A]: 1, [B]: 1 }, msg: `Patterns used:\n${A}: ran it\n${B}: rebuilt it` })).toEqual({ [A]: DECLARED_CLASSES.bare, [B]: DECLARED_CLASSES.own })
  expect(cls({ steps: [step(`echo ${C}`)], msg: `Patterns used:\n${C}: noted` })).toEqual({ [C]: DECLARED_CLASSES.own })
})
test('class: no_hay per declared id when its own haystack is empty (delivered after the last step)', () => {
  const r = classifyDeclaration({ task_text: 'fix it', steps: [step('python3 tools/zq_check.py', 1)], final_message: `Patterns used:\n${A}: a\n${B}: b`, shown, delivered_after: { [B]: 1 } })
  expect(r.ids.map(v => [v.id, v.no_hay])).toEqual([[A, false], [B, true]])
  expect(declarationFields(r, SHOWN).ids.map((v: any) => 'no_hay' in v ? v.no_hay : 'absent')).toEqual(['absent', true])
})
test('class: token_any / token_own cover every shown id, declared or not; words_len counts code points, words are not returned', () => {
  const r = classifyDeclaration({ task_text: 'fix it', steps: [step('python3 tools/zq_check.py tools/zr_index.py')], final_message: `Patterns used:\n${A}: prüfen`, shown })
  expect([r.token_any, r.token_own, r.ids]).toEqual([[A, B], [A, B], [{ id: A, class: DECLARED_CLASSES.own, has_words: true, words_len: 6, token_any: true, token_own: true, no_hay: false }]])
  expect(JSON.stringify(r)).not.toContain('prüfen')
})

test('steps: {step, hay} is used as the haystack (tool_input only when hay is absent); steps_hay counts steps with a non-empty hay', () => {
  const a = classifyDeclaration({ task_text: 'fix it', steps: [{ step: 1, hay: 'python3 tools/zq_check.py' }, { step: 2, hay: '' }, { step: 3, hay: '', tool_input: { command: 'python3 tools/zr_index.py' } }], final_message: `Patterns used:\n${A}: a\n${B}: b`, shown })
  expect([a.ids.map(v => v.class), a.steps_hay]).toEqual([[DECLARED_CLASSES.own, DECLARED_CLASSES.bare], 1])
  const b = classifyDeclaration({ task_text: 'fix it', steps: [step('python3 tools/zq_check.py')], final_message: `Patterns used: ${A}`, shown })
  expect(b.steps_hay).toBe(1)
})
test('precomputed inputs (the learn\'s touch pass and hayOf) give the same result as the stand-alone computation', () => {
  const steps = [{ step: 1, hay: 'python3 tools/zq_check.py' }, { step: 2, hay: 'python3 tools/zr_index.py' }]
  const base = { task_text: 'run tools/zq_check.py', steps, final_message: `Patterns used:\n${A}: a\n${B}: b`, shown, delivered_after: { [B]: 1 } }
  const alone = classifyDeclaration(base)
  const hays: string[] = []
  const hayOf = (id: string) => { const n = id === B ? 1 : 0; hays.push(id); return steps.slice(n).map(s => s.hay).join('\n') }
  const given = classifyDeclaration({ ...base, touch_any: alone.token_any, hayOf })
  expect(given).toEqual(alone)
  expect(hays.length).toBe(SHOWN.length + 2)  // one token pass only (the exclusion pass; the touch pass came in), plus one no_hay lookup per declared id (the learn's hayOf caches)
})

// ---- the server fixture
const FIX = JSON.parse(FIX_TEXT), cases: any[] = FIX.cases
test('fixture: declare_classes.json: every case through classifyDeclaration', () => {
  expect(cases.length >= 12 && typeof FIX._doc === 'object').toBe(true)
  for (const c of cases) {
    const r = classifyDeclaration({ task_text: c.task_text, steps: c.steps, final_message: c.final_message, shown: c.shown, delivered_after: c.delivered_after })
    const got = Object.fromEntries(r.ids.map(v => [v.id, { class: v.class, has_words: v.has_words, token_any: v.token_any, token_own: v.token_own }]))
    expect([c.name, got, { found: r.found, form: r.form, not_shown: r.not_shown, none: r.none }]).toEqual([c.name, c.expect, c.expect_meta])
  }
})
test('fixture: covers each class, no words + own evidence, the old form, none, not shown, no line, German, CRLF', () => {
  const all = cases.flatMap(c => Object.values(c.expect) as any[])
  for (const k of Object.values(DECLARED_CLASSES)) expect([k, all.some(v => v.class === k)]).toEqual([k, true])
  expect(all.some(v => v.class === DECLARED_CLASSES.bare && !v.has_words && v.token_own)).toBe(true)
  expect(cases.some(c => c.expect_meta.not_shown > 0) && cases.some(c => !c.expect_meta.found) && cases.some(c => /\r\n/.test(c.final_message)) && cases.some(c => /[äöüß]/.test(c.final_message))).toBe(true)
})

// ---- what is sent: the rank on one log id; the weak rejection
test('rank: two lessons on one log id: declared_own > self_eval > mentioned > declared_bare > token > declared_task', () => {
  const order = [DECLARED_CLASSES.own, 'self_eval', 'mentioned', DECLARED_CLASSES.bare, 'token', DECLARED_CLASSES.task]
  for (let i = 0; i < order.length; i++) for (let j = i + 1; j < order.length; j++) {
    const src: Record<string, string> = { a: order[j]!, b: order[i]! }
    expect([order[i], order[j], evidenceByLogId(['a', 'b'], { a: 7, b: 7 }, id => src[id]!)]).toEqual([order[i], order[j], { '7': order[i] }])
  }
})
test('weak rejection: own and bare and an old record\'s "declared" are downvotable; task and the rest are not', () => {
  expect(['declared_own', 'declared_bare', 'declared', 'declared_task', 'self_eval', 'mentioned', 'token', undefined].map(weakRejectable)).toEqual([true, true, true, false, false, false, false, false])
})

// ---- the row fields
test('row fields: counts, ids, no words; empty; no line', () => {
  const words = 'zebra quartz fjord'
  const r = classifyDeclaration({ task_text: 'fix it', steps: [step('python3 tools/zq_check.py lib/zs_cache.ts')], final_message: `Patterns used:\n${A}: ${words}\n${B}\nctx-ghost: x`, shown })
  const f = declarationFields(r, SHOWN)
  expect(f).toEqual({ form: 'per_line', steps_hay: 1, declared: 2, own: 1, bare: 1, task: 0, with_words: 1, words_len_total: [...words].length, not_shown: 1, shown: 3, undeclared_token_any: 1, undeclared_token_own: 1,
    ids: [{ id: A, class: 'declared_own', has_words: true, words_len: 18, token_any: true, token_own: true }, { id: B, class: 'declared_bare', has_words: false, words_len: 0, token_any: false, token_own: false }] })
  for (const w of words.split(' ')) expect(JSON.stringify(f)).not.toContain(w)
  const e = declarationFields(classifyDeclaration({ task_text: '', steps: [], final_message: 'Patterns used: none', shown }), SHOWN)
  expect([e.empty, e.none, e.declared, (e as any).no_line, e.form]).toEqual([true, true, 0, undefined, 'single_line'])
  const em = declarationFields(classifyDeclaration({ task_text: '', steps: [], final_message: 'Patterns used:', shown }), SHOWN)
  expect([em.empty, 'none' in em]).toEqual([true, false])
  const n = declarationFields(classifyDeclaration({ task_text: 'tools/zq_check.py', steps: [step('python3 tools/zq_check.py lib/zs_cache.ts')], final_message: 'done', shown }), SHOWN)
  expect([n.no_line, n.declared, 'form' in n, n.undeclared_token_any, n.undeclared_token_own]).toEqual([true, 0, false, 2, 1])
})
test('row fields: ids capped at 50', () => {
  const many = Array.from({ length: 70 }, (_, k) => ({ id: `ctx-m${k}`, content: '' }))
  const r = classifyDeclaration({ task_text: '', steps: [], final_message: 'Patterns used:\n' + many.map(x => `${x.id}: w`).join('\n'), shown: many })
  const f = declarationFields(r, many.map(x => x.id))
  expect([r.ids.length, f.ids.length, f.items_truncated]).toEqual([60, 50, true])  // 60 lines read after the header
})

// ---- the guard (the learn's one call): a throw yields no declaration, no row, one error text; nothing else
test('guard: runIntake: a throw in the classifier or in the row fields -> NO_DECLARATION, no row, the error cut to 300', () => {
  const input = { task_text: 'fix it', steps: [step('python3 tools/zq_check.py')], final_message: `Patterns used:\n${A}: ran it`, shown }
  const boom = () => { throw new Error('boom '.repeat(100)) }
  const a = runIntake(input, SHOWN, { classify: boom as any, fields: declarationFields })
  const b = runIntake(input, SHOWN, { classify: classifyDeclaration, fields: boom as any })
  for (const r of [a, b]) expect([r.dc, r.row, r.error!.length, r.error!.startsWith('Error: boom')]).toEqual([NO_DECLARATION, undefined, 300, true])
  const ok = runIntake(input, SHOWN)
  expect([ok.error, ok.dc.ids.map(v => v.class), ok.row!.declared]).toEqual([undefined, [DECLARED_CLASSES.own], 1])
})
