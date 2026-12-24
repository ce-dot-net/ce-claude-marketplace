// ACE mod suite: trace.applied_evidence (log id -> declared | mentioned | self_eval | token), the "Patterns used:" parser, the used_evidence
// counts of the execution row, and the precision fix (a token already in the task's own prompt is no token evidence). Synthetic strings only.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { buildTrace } from '../lib/trace.ts'
import { declaredIds, usedPatternIds } from '../lib/evidence.ts'
import { done, execRow, host, settle, submit } from './helpers.ts'

const ID = (k: number) => `ctx-${2000000000 + k}-q${String(k).padStart(3, '0')}`.slice(0, 20)
const LOG = (k: number) => 5000 + k
const tok = (k: number) => [`zmod${k}/zq_${k}.py`, `zq_${k}_helper`]  // two anchored (strong) tokens, unique to pattern k
const search = (n: number, caps = true) => {
  const d = JSON.parse(S8), base = d.similar_patterns[0]
  d.similar_patterns = Array.from({ length: n }, (_, k) => ({ ...base, id: ID(k), content: `Use \`${tok(k)[0]}\` and \`${tok(k)[1]}\` for case ${k}.`, match_factors: { ...base.match_factors, retrieval_log_id: LOG(k) } }))
  if (caps) d.supports = [...(d.supports ?? []), 'applied_evidence']
  return JSON.stringify(d)
}
const review = (ids: string[]) => () => ({ isAnswered: true, text: `ACE_REVIEW: 70% | 4m saved | ok\nACE_USED: ${ids.join(', ')}`, usage: {} })
const cmd = (...ks: number[]) => ({ tool: 'Bash', command: 'run ' + ks.flatMap(tok).join(' ') })
async function flow(on: any, $: any, o: { n?: number; caps?: boolean; model?: string[]; answer?: string; tools?: any[]; prompt?: string }) {
  const h = host(on, { search: () => ({ stdout: search(o.n ?? 8, o.caps ?? true) }), selfEval: true, ...(o.model ? { model: review(o.model) } : {}) })
  await submit($, o.prompt)
  await $.turn.start({ text: 'go', turnId: 't1' } as any)
  for (const t of o.tools ?? [{ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }]) await $.tool.call(t as any)
  await done($, o.answer ?? 'done')
  await settle(h)
  return { h, t: h.trace(h.learns()[0]!) }
}

// ---- the parser (pure)
const SHOWN = [ID(0), ID(1), ID(2)]
test('declaredIds: a plain line, bold/bullet/quote prefixes, a trailing period', () => {
  expect(declaredIds(`done\nPatterns used: ${ID(0)}`, SHOWN)).toEqual([ID(0)])
  expect(declaredIds(`**Patterns used:** ${ID(1)}.`, SHOWN)).toEqual([ID(1)])
  expect(declaredIds(`- Patterns used: ${ID(2)}`, SHOWN)).toEqual([ID(2)])
  expect(declaredIds(`> **patterns used**: ${ID(0)}`, SHOWN)).toEqual([ID(0)])
})
test('declaredIds: several ids by commas or spaces; none / empty -> []; an id not shown is ignored', () => {
  expect(declaredIds(`Patterns used: ${ID(0)}, ${ID(2)}`, SHOWN)).toEqual([ID(0), ID(2)])
  expect(declaredIds(`Patterns used: ${ID(2)} ${ID(1)}`, SHOWN)).toEqual([ID(1), ID(2)])
  expect(declaredIds('Patterns used: none', SHOWN)).toEqual([])
  expect(declaredIds('Patterns used:', SHOWN)).toEqual([])
  expect(declaredIds('Patterns used: ctx-9999999999-zzzz', SHOWN)).toEqual([])
})
test('declaredIds: two such lines -> the last wins; an id only in body text is not declared', () => {
  expect(declaredIds(`Patterns used: ${ID(0)}\nmore\nPatterns used: ${ID(1)}`, SHOWN)).toEqual([ID(1)])
  expect(declaredIds(`I applied ${ID(0)} here\nPatterns used: none`, SHOWN)).toEqual([])
  expect(declaredIds(undefined, SHOWN)).toEqual([])
})

// ---- per-lesson source in the trace
test('applied_evidence: declared / token / self_eval / mentioned and the precedences', async ($, on) => {
  const answer = `I also looked at ${ID(5)} and ${ID(6)} earlier.\nPatterns used: ${ID(0)}, ${ID(3)}`
  const { t } = await flow(on, $, { model: [ID(2), ID(4)], answer, tools: [cmd(1, 3, 4, 6)] })
  expect(t.applied_evidence).toEqual({ [LOG(0)]: 'declared', [LOG(1)]: 'token', [LOG(2)]: 'self_eval', [LOG(3)]: 'declared', [LOG(4)]: 'self_eval', [LOG(5)]: 'mentioned', [LOG(6)]: 'mentioned' })
  expect(Object.keys(t.applied_evidence).sort()).toEqual(t.applied_log_ids.map(String).sort())
})
test('applied_evidence: self_eval beats mentioned', async ($, on) => {
  const { t } = await flow(on, $, { model: [ID(5)], answer: `saw ${ID(5)} once` })
  expect(t.applied_evidence).toEqual({ [LOG(5)]: 'self_eval' })
})
test('applied_evidence: key set = final applied_log_ids with many used ids (turn level)', async ($, on) => {
  const ids = Array.from({ length: 40 }, (_, k) => ID(k))
  const { t } = await flow(on, $, { n: 40, answer: 'Patterns used: ' + ids.join(' ') })
  expect(t.applied_log_ids.length > 0).toBe(true)
  expect(Object.keys(t.applied_evidence).sort()).toEqual(t.applied_log_ids.map(String).sort())
})
test('applied_evidence: buildTrace re-slice (25 ids, nothing shown covers them): 20 keys = the 20 ids; covered: 25 keys', () => {
  const ids = Array.from({ length: 25 }, (_, k) => 100 + k), ev = Object.fromEntries(ids.map(i => [String(i), 'token']))
  const base = { userPrompt: 'p', answer: 'a', playbookUsed: [], agentType: 'main', appliedLogIds: ids, effort: 'normal', tools: [], appliedEvidence: ev } as any
  const cut = buildTrace(base).trace
  expect([cut.applied_log_ids.length, Object.keys(cut.applied_evidence).sort()]).toEqual([20, cut.applied_log_ids.map(String).sort()])
  const all = buildTrace({ ...base, shownSearches: [{ retrieval_id: 'r1', log_ids: ids }] }).trace
  expect([all.applied_log_ids.length, Object.keys(all.applied_evidence).length]).toEqual([25, 25])
})

// ---- the gate, the control arm, the empty list
let withCap: any  // set by the "on" test, read by the "off" test right after it (same file, run in order)
test('applied_evidence: capability on -> the key is there', async ($, on) => {
  withCap = (await flow(on, $, { caps: true, answer: `Patterns used: ${ID(0)}` })).t
  expect(withCap.applied_evidence).toEqual({ [LOG(0)]: 'declared' })
})
test('applied_evidence: capability off -> no key, and the trace is the one with it on minus that key', async ($, on) => {
  const off = (await flow(on, $, { caps: false, answer: `Patterns used: ${ID(0)}` })).t
  expect('applied_evidence' in off).toBe(false)
  const { applied_evidence, ...rest } = withCap  // (timestamps differ between two hosts: the key set and the evidence fields are compared)
  expect(Object.keys(rest)).toEqual(Object.keys(off))
  expect([rest.applied_log_ids, rest.evidence_source]).toEqual([off.applied_log_ids, off.evidence_source])
})
test('applied_evidence: nothing used -> key absent', async ($, on) => {
  const { t } = await flow(on, $, {})
  expect([t.applied_log_ids, 'applied_evidence' in t]).toEqual([[], false])
})
test('applied_evidence: buildTrace omits it for the control arm and for an empty list', () => {
  const b = { userPrompt: 'p', answer: 'a', playbookUsed: [], agentType: 'main', effort: 'normal', tools: [] } as any
  expect('applied_evidence' in buildTrace({ ...b, appliedLogIds: [], appliedEvidence: {} }).trace).toBe(false)
  expect('applied_evidence' in buildTrace({ ...b, appliedLogIds: [7], appliedEvidence: { 7: 'token' }, renderVariant: 'control' }).trace).toBe(false)
  expect(buildTrace({ ...b, appliedLogIds: [7], appliedEvidence: { 7: 'token' } }).trace.applied_evidence).toEqual({ '7': 'token' })
})

// ---- the local row
test('execution row: used_evidence counts only (also with the capability off), no ids or text', async ($, on) => {
  const { h } = await flow(on, $, { caps: false, model: [ID(2)], answer: `see ${ID(5)}\nPatterns used: ${ID(0)}`, tools: [cmd(1)] })
  const row = execRow(h)
  expect(row.used_evidence).toEqual({ declared: 1, mentioned: 1, self_eval: 1, token: 1 })
  expect(JSON.stringify(row.used_evidence)).not.toContain('ctx-')
})

// ---- precision: a token of the task's own prompt is no token evidence
const C = { 'ctx-a': 'Use `zmod/zq_one.py` and `zq_two_helper` and `zq_three/x.ts`', 'ctx-b': 'Use `other/aq_one.py` and `aq_two_helper` and `aq_three/x.ts`' }
const HAY = 'zmod/zq_one.py zq_two_helper zq_three/x.ts other/aq_one.py'
test('precision: tokens that also occur in the prompt are not token evidence; a strong one outside it still is', () => {
  const ids = ['ctx-a', 'ctx-b'], prompt = 'please touch zmod/zq_one.py and zq_two_helper and zq_three/x.ts'.toLowerCase()
  expect(usedPatternIds(ids, C, undefined, HAY)).toEqual(['ctx-a'])
  expect(usedPatternIds(ids, C, undefined, HAY, { exclude: prompt })).toEqual([])
  const part = 'please touch zq_two_helper and zq_three/x.ts'.toLowerCase()  // zmod/zq_one.py is not in the prompt: 2 hits, one strong
  expect(usedPatternIds(ids, C, undefined, HAY, { exclude: part })).toEqual([])  // 1 hit left
  expect(usedPatternIds(['ctx-a'], { 'ctx-a': C['ctx-a'] + ' `uniq/phrase_x.py run`' }, undefined, HAY + ' uniq/phrase_x.py run', { exclude: prompt })).toEqual(['ctx-a'])
})
test('precision: the id in the message or in the tool haystack is not affected by the prompt', () => {
  const prompt = 'zmod/zq_one.py zq_two_helper zq_three/x.ts'
  expect(usedPatternIds(['ctx-a'], C, 'done ctx-a', '', { exclude: prompt })).toEqual(['ctx-a'])
  expect(usedPatternIds(['ctx-a'], C, undefined, 'echo ctx-a', { exclude: prompt })).toEqual(['ctx-a'])
})
const PROMPT = `please change ${tok(0).join(' ')} and ${tok(1).join(' ')}`
test('precision (turn): a lesson whose tokens are all in the prompt is not used; a declared one still is', async ($, on) => {
  const r = await flow(on, $, { prompt: PROMPT, tools: [cmd(0)], answer: `Patterns used: ${ID(1)}` })
  expect(r.t.applied_evidence).toEqual({ [LOG(1)]: 'declared' })
})
test('precision (turn): the same lesson set, a lesson whose tokens are not in the prompt is still used', async ($, on) => {
  const r = await flow(on, $, { prompt: PROMPT, tools: [cmd(0), cmd(2)] })
  expect(r.t.applied_evidence).toEqual({ [LOG(2)]: 'token' })
})
