// ACE mod suite: trace.applied_evidence (log id -> declared | mentioned | self_eval | token), the "Patterns used:" parser, the used_evidence
// counts of the execution row, and the precision fix (a token already in the task's own prompt is no token evidence). Synthetic strings only.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { buildTrace, toolRec } from '../lib/trace.ts'
import { usedPatternIds } from '../lib/evidence.ts'
import { declaredIds, evidenceByLogId } from '../lib/declare.ts'
import { APPLIED_EVIDENCE_CLASSES_FILE, serverAppliedEvidenceClasses, switchFileFor } from '../lib/cohort.ts'
import { pyDumps } from '../lib/pyjson.ts'
import { PRJ, PROOT, ROOT, SDIR, SW, done, execRow, host, settle, submit } from './helpers.ts'

const ID = (k: number) => `ctx-${2000000000 + k}-q${String(k).padStart(3, '0')}`.slice(0, 20)
const LOG = (k: number) => 5000 + k
const tok = (k: number) => [`zmod${k}/zq_${k}.py`, `zq_${k}_helper`]  // two anchored (strong) tokens, unique to pattern k
const search = (n: number, caps = true, content?: (k: number) => string, oldWord = false) => {
  const d = JSON.parse(S8), base = d.similar_patterns[0]
  d.similar_patterns = Array.from({ length: n }, (_, k) => ({ ...base, id: ID(k), content: content ? content(k) : `Use \`${tok(k)[0]}\` and \`${tok(k)[1]}\` for case ${k}.`, match_factors: { ...base.match_factors, retrieval_log_id: LOG(k) } }))
  if (caps) d.supports = [...(d.supports ?? []), 'applied_evidence_classes']
  if (oldWord) d.supports = [...(d.supports ?? []), 'applied_evidence']  // the OLD word only (an 8.4.28-era answer)
  return JSON.stringify(d)
}
const review = (ids: string[]) => () => ({ isAnswered: true, text: `ACE_REVIEW: 70% | 4m saved | ok\nACE_USED: ${ids.join(', ')}`, usage: {} })
const cmd = (...ks: number[]) => ({ tool: 'Bash', command: 'run ' + ks.flatMap(tok).join(' ') })
async function flow(on: any, $: any, o: { n?: number; caps?: boolean; model?: string[]; answer?: string; tools?: any[]; prompt?: string; content?: (k: number) => string; late?: string[]; files?: Record<string, string>; oldWord?: boolean }) {
  const h = host(on, { search: () => ({ stdout: search(o.n ?? 8, o.caps ?? true, o.content, o.oldWord) }), selfEval: true, ...(o.files ? { files: o.files } : {}), ...(o.model ? { model: review(o.model) } : {}) })
  await submit($, o.prompt)
  if (o.late) {  // these lessons count as delivered after tool step 1 (state delivered_after)
    const f = `${SDIR}/patterns-used-main.json`, st = JSON.parse(h.files.get(f)!)
    st.delivered_after = Object.fromEntries(o.late.map(id => [id, 1]))
    h.files.set(f, JSON.stringify(st))
  }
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
  expect(t.applied_evidence).toEqual({ [LOG(0)]: 'declared_bare', [LOG(1)]: 'token', [LOG(2)]: 'self_eval', [LOG(3)]: 'declared_bare', [LOG(4)]: 'self_eval', [LOG(5)]: 'mentioned', [LOG(6)]: 'mentioned' })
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
// the trace keys of a one-step task with lessons, as before this feature (the byte-for-byte equality of off traces is held by the 8.4.2 golden suite, vote_scenarios.ts)
const KEYS = ['task', 'trajectory', 'result', 'playbook_used', 'agent_type', 'chain', 'session_id', 'timestamp', 'render_variant', 'render_path', 'render_control_pct', 'conversation_id', 'prompt_origin', 'human_prompt_count', 'metadata', 'retrieval_id', 'applied_log_ids', 'shown_by_retrieval', 'evidence_source', 'effort_level', 'effort_weight', 'git']
test('applied_evidence: capability off -> no key; every other key and the used ids and evidence_source are the pre-change ones', async ($, on) => {
  const { t } = await flow(on, $, { caps: false, answer: `Patterns used: ${ID(0)}` })
  expect([Object.keys(t), t.applied_log_ids, t.evidence_source]).toEqual([KEYS, [LOG(0)], 'token'])
})
test('applied_evidence: capability on -> the same keys plus applied_evidence', async ($, on) => {
  const { t } = await flow(on, $, { caps: true, answer: `Patterns used: ${ID(0)}` })
  expect([Object.keys(t), t.applied_log_ids, t.evidence_source, t.applied_evidence]).toEqual([[...KEYS, 'applied_evidence'], [LOG(0)], 'token', { [LOG(0)]: 'declared_bare' }])
})
test('capability: serverAppliedEvidenceClasses reads supports (the new word only); an engine answer without it stores off', async ($, on) => {
  expect([serverAppliedEvidenceClasses({ supports: ['applied_evidence_classes'] }), serverAppliedEvidenceClasses({ supports: ['applied_evidence'] }), serverAppliedEvidenceClasses({ supports: ['show_receipt'] }), serverAppliedEvidenceClasses({})]).toEqual([true, false, false, undefined])
  const T0S = 1_800_000_000, file = SW(APPLIED_EVIDENCE_CLASSES_FILE)
  const eng = () => ({ stdout: JSON.stringify({ ...JSON.parse(S8), supports: ['show_receipt'] }) })
  const h = host(on, { engine: eng, files: { [file]: JSON.stringify({ on: true, at: T0S, org: 'org_t', project: 'prj_t' }), [`${PROOT}/engine/search.js`]: '' } })
  await submit($)
  expect(JSON.parse(h.files.get(file)!).on).toBe(false)
})
test('capability: a stored announcement older than 7 days counts as off', async ($, on) => {
  const old = JSON.stringify({ on: true, at: 1_800_000_000 - 8 * 86400, org: 'org_t', project: 'prj_t' })
  const { t } = await flow(on, $, { caps: false, files: { [SW(APPLIED_EVIDENCE_CLASSES_FILE)]: old }, answer: `Patterns used: ${ID(0)}` })
  expect(t.applied_log_ids.length).toBe(1)
  expect('applied_evidence' in t).toBe(false)
})
test('capability: a fresh stored announcement is on even when this answer says nothing (no engine answer)', async ($, on) => {
  const fresh = JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: 'prj_t' })
  const { t } = await flow(on, $, { caps: false, files: { [SW(APPLIED_EVIDENCE_CLASSES_FILE)]: fresh }, answer: `Patterns used: ${ID(0)}` })
  expect(t.applied_evidence).toEqual({ [LOG(0)]: 'declared_bare' })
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
  expect(r.t.applied_evidence).toEqual({ [LOG(1)]: 'declared_bare' })
})
test('precision (turn): the same lesson set, a lesson whose tokens are not in the prompt is still used', async ($, on) => {
  const r = await flow(on, $, { prompt: PROMPT, tools: [cmd(0), cmd(2)] })
  expect(r.t.applied_evidence).toEqual({ [LOG(2)]: 'token' })
})

// ---- review round: M1 ReDoS, M2 touch, L1 cap, L2 CRLF, L3 same log id, L4 multi-word, L7b
test('M1: a 200,000-space line is never scanned; the valid line after it is read, fast', () => {
  const t0 = performance.now()
  const msg = ' '.repeat(200_000) + ' patterns used\n' + ' '.repeat(200_000) + `\nPatterns used: ${ID(1)}`
  expect(declaredIds(msg, SHOWN)).toEqual([ID(1)])
  expect(declaredIds(' '.repeat(200_000) + ` Patterns used: ${ID(0)}`, SHOWN)).toEqual([])  // one line over 2000 chars: ignored
  expect(performance.now() - t0).toBeLessThan(200)
})
test('M1b: 5000 lines of "-" + 1900 spaces + "patterns used" without a colon: linear, the valid line is found, none = []', () => {
  const junk = Array.from({ length: 5000 }, () => '-' + ' '.repeat(1900) + 'patterns used').join('\n'), t0 = performance.now()
  expect(declaredIds(junk + `\nPatterns used: ${ID(2)}`, SHOWN)).toEqual([ID(2)])
  expect(declaredIds(junk, SHOWN)).toEqual([])
  expect(performance.now() - t0).toBeLessThan(1000)
})
test('L2: "Patterns  used:" with a double space, a tab or an NBSP is accepted; an id with a trailing colon or bang counts', () => {
  expect(declaredIds(`Patterns  used: ${ID(0)}`, SHOWN)).toEqual([ID(0)])
  expect(declaredIds(`Patterns\tused:\t${ID(1)}`, SHOWN)).toEqual([ID(1)])
  expect(declaredIds(`Patterns\u00a0used:\u00a0${ID(2)}`, SHOWN)).toEqual([ID(2)])
  expect(declaredIds(`Patterns used: ${ID(0)}: ${ID(1)}!`, SHOWN)).toEqual([ID(0), ID(1)])
})
test('L2: CRLF line ends', () => {
  expect(declaredIds(`done\r\nPatterns used: ${ID(0)}\r\n`, SHOWN)).toEqual([ID(0)])
})
test('L3: two lessons on one log id keep the stronger label', () => {
  const rlog = { a: 7, b: 7, c: 8, d: 8 }, src: Record<string, string> = { a: 'token', b: 'declared_own', c: 'self_eval', d: 'mentioned' }
  expect(evidenceByLogId(['a', 'b', 'c', 'd'], rlog, id => src[id]!)).toEqual({ '7': 'declared_own', '8': 'self_eval' })
  expect(evidenceByLogId(['b', 'a'], rlog, id => src[id]!)).toEqual({ '7': 'declared_own' })
})
test('L4: a multi-word token is excluded when the prompt has a newline or a double space between the words', async ($, on) => {
  const content = (k: number) => k === 0 ? 'Use `zspan0/alpha_1.py gamma` here' : `Use \`${tok(k)[0]}\` and \`${tok(k)[1]}\``
  const r = await flow(on, $, { content, prompt: 'please run zspan0/alpha_1.py\n  gamma on the module now', tools: [{ tool: 'Bash', command: 'run zspan0/alpha_1.py gamma' }] })
  expect(r.t.applied_log_ids).toEqual([])
})
test('L4: the haystack is tested before the prompt (the unit option still works with a normalised prompt)', () => {
  const c = { 'ctx-a': 'Use `uniq/phrase_x.py run` now' }
  expect(usedPatternIds(['ctx-a'], c, undefined, 'uniq/phrase_x.py run', { exclude: 'uniq/phrase_x.py run' })).toEqual([])
  expect(usedPatternIds(['ctx-a'], c, undefined, 'uniq/phrase_x.py run', { exclude: 'other' })).toEqual(['ctx-a'])
})
test('M2: the weak touch test ignores the prompt: a late lesson with a self-eval claim whose only token is also in the prompt is still credited', async ($, on) => {
  const content = (k: number) => k === 0 ? 'Use `zmod0/zq_0.py` for it' : `Use \`${tok(k)[0]}\` and \`${tok(k)[1]}\``
  const r = await flow(on, $, { content, late: [ID(0)], model: [ID(0)], prompt: 'please look at zmod0/zq_0.py in the module now',
    tools: [{ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }, { tool: 'Bash', command: 'cat zmod0/zq_0.py' }] })
  expect(r.t.applied_evidence).toEqual({ [LOG(0)]: 'self_eval' })
})
test('L1: applied_evidence is part of the trace size cap; keys still equal the ids', () => {
  const ids = Array.from({ length: 10 }, (_, k) => 100 + k), ev = Object.fromEntries(ids.map(i => [String(i), 'mentioned']))
  const tools = [toolRec('Bash', { command: 'echo ' + 'x'.repeat(3000) }, { stdout: 'y'.repeat(3000), stderr: '', interrupted: false }, false, undefined, 0, 1)]
  const base = { userPrompt: 'p', answer: 'a', playbookUsed: [], agentType: 'main', appliedLogIds: ids, effort: 'normal', tools } as any
  const without = buildTrace({ ...base, hardCap: 1_000_000 }), size0 = pyDumps(without.trace).length
  const cap = size0 + 5
  expect(buildTrace({ ...base, hardCap: cap }).cap).toBeUndefined()  // fits without the field
  const r = buildTrace({ ...base, appliedEvidence: ev, hardCap: cap })
  expect(r.cap).toBeDefined()  // the field counts: something else was cut
  expect(pyDumps(r.trace).length).toBeLessThanOrEqual(cap)
  expect(Object.keys(r.trace.applied_evidence).sort()).toEqual(ids.map(String).sort())
})
test('L7b: the hard cap drops the covering shown entry: applied falls back to 20 and applied_evidence follows', () => {
  const applied = Array.from({ length: 25 }, (_, k) => k + 1), ev = Object.fromEntries(applied.map(i => [String(i), 'token']))
  const searches = [{ retrieval_id: 'old', log_ids: applied }, ...Array.from({ length: 20 }, (_, k) => ({ retrieval_id: `n${k}`, log_ids: [900 + k] }))]
  const base = { userPrompt: 'p', answer: 'a', playbookUsed: [], agentType: 'main', appliedLogIds: applied, effort: 'normal', tools: [], shownSearches: searches, appliedEvidence: ev } as any
  const size0 = pyDumps(buildTrace({ ...base, shownSearches: undefined, hardCap: 1 }).trace).length
  expect(Object.keys(buildTrace(base).trace.applied_evidence).length).toBe(25)  // covered: nothing cut
  const t = buildTrace({ ...base, hardCap: size0 + 500 }).trace
  expect(t.shown_by_retrieval_dropped).toBeGreaterThan(0)
  expect(t.applied_log_ids.length).toBe(20)
  expect(Object.keys(t.applied_evidence).sort()).toEqual(t.applied_log_ids.map(String).sort())
})

test('new word: an old applied-evidence.json saying on and answers carrying only the OLD word: no applied_evidence map on the trace', async ($, on) => {
  const { t } = await flow(on, $, { caps: false, files: { [`${ROOT}/${switchFileFor('applied-evidence.json', 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }) }, answer: `Patterns used: ${ID(0)}`, oldWord: true })
  expect('applied_evidence' in t).toBe(false)
})
