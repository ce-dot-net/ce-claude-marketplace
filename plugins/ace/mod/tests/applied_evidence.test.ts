// ACE mod suite: the per-lesson evidence (declared | mentioned | self_eval | token) is LOCAL only: the used_evidence counts of the execution row and the
// vote record's declared_ids; the trace carries no applied_evidence. The "Patterns used:" parser and the precision fix (a token already in the task's
// own prompt is no token evidence). Synthetic strings only.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { usedPatternIds } from '../lib/evidence.ts'
import { declaredIds, evidenceByLogId } from '../lib/declare.ts'
import { switchFileFor } from '../lib/cohort.ts'
import { PRJ, ROOT, SDIR, done, execRow, host, settle, submit } from './helpers.ts'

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
test('evidence (local): declared / token / self_eval / mentioned and the precedences; the trace has no applied_evidence', async ($, on) => {
  const answer = `I also looked at ${ID(5)} and ${ID(6)} earlier.\nPatterns used: ${ID(0)}, ${ID(3)}`
  const { h, t } = await flow(on, $, { model: [ID(2), ID(4)], answer, tools: [cmd(1, 3, 4, 6)] })
  expect([t.applied_log_ids.length, 'applied_evidence' in t]).toEqual([7, false])
  expect(execRow(h).used_evidence).toEqual({ declared: 2, mentioned: 2, self_eval: 2, token: 1 })
  expect(JSON.parse(h.files.get(`${SDIR}/last-main-applied.json`)!).declared_ids.sort()).toEqual([LOG(0), LOG(3)])
})
test('evidence (local): self_eval beats mentioned', async ($, on) => {
  const { h } = await flow(on, $, { model: [ID(5)], answer: `saw ${ID(5)} once` })
  expect(execRow(h).used_evidence).toEqual({ declared: 0, mentioned: 0, self_eval: 1, token: 0 })
})

// ---- the gate, the control arm, the empty list
// the trace keys of a one-step task with lessons, as before this feature (the byte-for-byte equality of off traces is held by the 8.4.2 golden suite, vote_scenarios.ts)
const KEYS = ['task', 'trajectory', 'result', 'playbook_used', 'agent_type', 'chain', 'session_id', 'render_variant', 'render_control_pct', 'conversation_id', 'prompt_origin', 'human_prompt_count', 'metadata', 'retrieval_id', 'applied_log_ids', 'shown_by_retrieval', 'evidence_source', 'git']
for (const caps of [false, true]) test(`trace keys: an answer ${caps ? 'naming' : 'without'} applied_evidence_classes -> the same keys (no applied_evidence, no timestamp)`, async ($, on) => {
  const { t } = await flow(on, $, { caps, answer: `Patterns used: ${ID(0)}` })
  expect([Object.keys(t), t.applied_log_ids, t.evidence_source]).toEqual([KEYS, [LOG(0)], 'token'])
})

test('applied_evidence: nothing used -> key absent', async ($, on) => {
  const { t } = await flow(on, $, {})
  expect([t.applied_log_ids, 'applied_evidence' in t]).toEqual([[], false])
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
  expect([r.t.applied_log_ids, execRow(r.h).used_evidence]).toEqual([[LOG(1)], { declared: 1, mentioned: 0, self_eval: 0, token: 0 }])
})
test('precision (turn): the same lesson set, a lesson whose tokens are not in the prompt is still used', async ($, on) => {
  const r = await flow(on, $, { prompt: PROMPT, tools: [cmd(0), cmd(2)] })
  expect([r.t.applied_log_ids, execRow(r.h).used_evidence]).toEqual([[LOG(2)], { declared: 0, mentioned: 0, self_eval: 0, token: 1 }])
})

// ---- review round: M1 ReDoS, M2 touch, L1 cap, L2 CRLF, L3 same log id, L4 multi-word, L7b
test('M1: a 200,000-space line is never scanned; the valid line after it is read', () => {
  const msg = ' '.repeat(200_000) + ' patterns used\n' + ' '.repeat(200_000) + `\nPatterns used: ${ID(1)}`
  expect(declaredIds(msg, SHOWN)).toEqual([ID(1)])
  expect(declaredIds(' '.repeat(200_000) + ` Patterns used: ${ID(0)}`, SHOWN)).toEqual([])  // one line over 2000 chars: ignored
})
test('M1b: 5000 lines of "-" + 1900 spaces + "patterns used" without a colon: linear, the valid line is found, none = []', () => {
  const mkJunk = (n: number) => Array.from({ length: n }, () => '-' + ' '.repeat(1900) + 'patterns used').join('\n'), junk = mkJunk(5000)
  expect(declaredIds(junk + `\nPatterns used: ${ID(2)}`, SHOWN)).toEqual([ID(2)])
  expect(declaredIds(junk, SHOWN)).toEqual([])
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
  expect([r.t.applied_log_ids, execRow(r.h).used_evidence.self_eval]).toEqual([[LOG(0)], 1])
})

test('new word: an old applied-evidence.json saying on and answers carrying only the OLD word: no applied_evidence map on the trace', async ($, on) => {
  const { t } = await flow(on, $, { caps: false, files: { [`${ROOT}/${switchFileFor('applied-evidence.json', 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }) }, answer: `Patterns used: ${ID(0)}`, oldWord: true })
  expect('applied_evidence' in t).toBe(false)
})
test('execution row: used_kinds keyed by exactly used_ids (declared > self_eval > mentioned > token), self_eval_used_ids, counts = the tally', async ($, on) => {
  const { h } = await flow(on, $, { caps: false, model: [ID(2)], answer: `see ${ID(5)}\nPatterns used: ${ID(0)}`, tools: [cmd(1)] })
  const row = execRow(h)
  expect(row.used_kinds).toEqual({ [ID(0)]: 'declared', [ID(1)]: 'token', [ID(2)]: 'self_eval', [ID(5)]: 'mentioned' })
  expect([Object.keys(row.used_kinds).sort(), row.self_eval_used_ids, row.self_eval_ids]).toEqual([[...row.used_ids].sort(), [ID(2)], 1])
  const tally: Record<string, number> = { declared: 0, mentioned: 0, self_eval: 0, token: 0 }
  for (const k of Object.values(row.used_kinds) as string[]) tally[k]++
  expect(tally).toEqual(row.used_evidence)
})
test('execution row: an id only inside a none declaration line is not in used_ids / used_kinds', async ($, on) => {
  const r1 = execRow((await flow(on, $, { caps: false, answer: `done\nPatterns used: None. ${ID(2)} wasn't relevant`, tools: [cmd(1)] })).h)
  expect([r1.used_ids, r1.used_kinds]).toEqual([[ID(1)], { [ID(1)]: 'token' }])
})
test('execution row: a none declaration line, the id also named in the body: mentioned', async ($, on) => {
  const r2 = execRow((await flow(on, $, { caps: false, answer: `I applied ${ID(2)} to the config.\nPatterns used: keine – ${ID(2)} passte nicht`, tools: [cmd(1)] })).h)
  expect(r2.used_kinds).toEqual({ [ID(1)]: 'token', [ID(2)]: 'mentioned' })
})
test('execution row: nothing used -> no used_kinds, no self_eval_used_ids', async ($, on) => {
  const { h } = await flow(on, $, {})
  const row = execRow(h)
  expect(['used_ids' in row, 'used_kinds' in row, 'self_eval_used_ids' in row]).toEqual([false, false, false])
})
