// ACE mod suite: the declaration intake at the learn (handlers/turn.ts): the classes declared_own / declared_bare / declared_task stay LOCAL (the
// vote record's declared_ids: the own / bare ones, the weak rejection's selection); the trace carries no applied_evidence (an answer still naming
// applied_evidence_classes changes nothing); applied_log_ids are exactly those of the code before this change (goldens taken on HEAD 91a9ca94 with
// the same inputs); one text-free `declaration` row per learn with lessons shown. Synthetic strings only.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { SDIR, done, host, settle, spawn, submit } from './helpers.ts'

const ID = (k: number) => `ctx-${2000000000 + k}-q${String(k).padStart(3, '0')}`.slice(0, 20)
const LOG = (k: number) => 5000 + k
const tok = (k: number) => [`zmod${k}/zq_${k}.py`, `zq_${k}_helper`]
const search = (n: number) => {
  const d = JSON.parse(S8), base = d.similar_patterns[0]
  d.similar_patterns = Array.from({ length: n }, (_, k) => ({ ...base, id: ID(k), content: `Use \`${tok(k)[0]}\` and \`${tok(k)[1]}\` for case ${k}.`, match_factors: { ...base.match_factors, retrieval_log_id: LOG(k) } }))
  d.supports = [...(d.supports ?? []), 'applied_evidence_classes']
  return JSON.stringify(d)
}
const review = (ids: string[]) => () => ({ isAnswered: true, text: `ACE_REVIEW: 70% | 4m saved | ok\nACE_USED: ${ids.join(', ')}`, usage: {} })
const cmd = (...ks: number[]) => ({ tool: 'Bash', command: 'run ' + ks.flatMap(tok).join(' ') })
async function flow(on: any, $: any, o: { n?: number; model?: string[]; answer?: string; tools?: any[]; prompt?: string; late?: string[]; env?: Record<string, string> }) {
  const h = host(on, { search: () => ({ stdout: search(o.n ?? 8) }), selfEval: true, ...(o.model ? { model: review(o.model) } : {}), ...(o.env ? { env: o.env } : {}) })
  await submit($, o.prompt)
  if (o.late) {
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
const REC = `${SDIR}/last-main-applied.json`
const declaredOf = (h: any) => JSON.parse(h.files.get(REC)!).declared_ids
// the record's declared_ids: the applied ids (record order, the record's 20-id cap) whose class is declared_own or declared_bare
const ownBare = (c: { applied: number[]; ev: Record<number, string> }) => c.applied.slice(0, 20).filter(i => c.ev[i] === 'declared_own' || c.ev[i] === 'declared_bare')
const rowOf = (h: any) => h.rows().filter((r: any) => r.event === 'declaration')
const PROMPT = `please change ${tok(0).join(' ')} and ${tok(1).join(' ')}`
const range = (n: number) => Array.from({ length: n }, (_, k) => k)
// golden: applied_log_ids and evidence_source as computed by the code before this change (HEAD 91a9ca94) for the same inputs
const CASES: { name: string; o: any; applied: number[]; source: string; ev: Record<number, string> }[] = [
  { name: 'old single line, self-eval, token, mentioned', o: { model: [ID(2), ID(4)], answer: `I also looked at ${ID(5)} and ${ID(6)} earlier.\nPatterns used: ${ID(0)}, ${ID(3)}`, tools: [cmd(1, 3, 4, 6)] },
    applied: [5002, 5004, 5000, 5001, 5003, 5005, 5006], source: 'both', ev: { 5000: 'declared_bare', 5001: 'token', 5002: 'self_eval', 5003: 'declared_bare', 5004: 'self_eval', 5005: 'mentioned', 5006: 'mentioned' } },
  { name: 'per-line form: own, bare, an unknown id', o: { answer: `done\nPatterns used:\n- ${ID(0)}: used the zmod0 path\n${ID(1)} (took the helper)\nctx-9999999999-zzzz - unknown`, tools: [cmd(0)] },
    applied: [5000, 5001], source: 'token', ev: { 5000: 'declared_own', 5001: 'declared_bare' } },
  { name: 'words, but the tokens are the task prompt\'s: task', o: { prompt: PROMPT, tools: [cmd(0)], answer: `Patterns used:\n${ID(0)}: took the helper\n${ID(2)}: some words` },
    applied: [5000, 5002], source: 'token', ev: { 5000: 'declared_task', 5002: 'declared_bare' } },
  { name: 'a late lesson with no later step stays unused', o: { late: [ID(0)], tools: [cmd(0)], answer: `Patterns used: ${ID(0)} (late words)` }, applied: [], source: 'none', ev: {} },
  { name: '40 per-line declarations', o: { n: 40, answer: 'Patterns used:\n' + range(40).map(k => `${ID(k)}: w${k}`).join('\n') },
    applied: range(40).map(LOG), source: 'token', ev: Object.fromEntries(range(40).map(k => [LOG(k), 'declared_bare'])) },
  { name: 'CRLF, bold header, bullets; a self-eval id that is declared takes its class', o: { model: [ID(1)], tools: [cmd(2)], answer: 'all done\r\n**Patterns used:**\r\n* ' + ID(1) + ' - took it\r\n* ' + ID(3) + '\r\n' },
    applied: [5001, 5002, 5003], source: 'both', ev: { 5001: 'declared_bare', 5002: 'token', 5003: 'declared_bare' } },
  { name: 'a declared_task id the self-eval also named is sent as self_eval; declared_own with self_eval stays declared_own', o: { prompt: PROMPT, model: [ID(0), ID(2)], tools: [cmd(0, 2)], answer: `Patterns used:\n${ID(0)}: took the helper\n${ID(2)}: ran the zq_2 path` },
    applied: [5000, 5002], source: 'both', ev: { 5000: 'self_eval', 5002: 'declared_own' } },
  { name: 'prose after "none" names an id: mentioned, never declared', o: { tools: [cmd(1)], answer: `Patterns used: none\n${ID(1)} was not useful` },
    applied: [5001], source: 'token', ev: { 5001: 'mentioned' } },
  // an id only inside a none declaration line is no message evidence; named elsewhere in the answer it still is; a normal declaration as before
  { name: 'none declaration naming an id: not used', o: { tools: [cmd(1)], answer: `done\nPatterns used: None. ${ID(2)} wasn't relevant` },
    applied: [5001], source: 'token', ev: { 5001: 'token' } },
  { name: 'German none declaration naming an id: not used', o: { tools: [cmd(1)], answer: `fertig\nPatterns used: keine – ${ID(2)} passte nicht` },
    applied: [5001], source: 'token', ev: { 5001: 'token' } },
  { name: 'none declaration, the id also named in the body: mentioned', o: { tools: [cmd(1)], answer: `I applied ${ID(2)} to the config.\nPatterns used: None. ${ID(2)} wasn't relevant` },
    applied: [5001, 5002], source: 'token', ev: { 5001: 'token', 5002: 'mentioned' } },
  { name: 'normal per-line declaration: declared as before', o: { tools: [cmd(1)], answer: `done\nPatterns used:\n${ID(2)}: took X` },
    applied: [5001, 5002], source: 'token', ev: { 5001: 'token', 5002: 'declared_bare' } },
]
for (const c of CASES) test('golden: ' + c.name, async ($, on) => {
  const { h, t } = await flow(on, $, c.o)
  expect([t.applied_log_ids, t.evidence_source]).toEqual([c.applied, c.source])
  expect(['applied_evidence' in t, 'declared_ids' in t]).toEqual([false, false])
  expect(declaredOf(h) ?? []).toEqual(ownBare(c))
  const body = JSON.stringify(t)
  expect(body.includes('"declared"') || body.includes('declared_own') || body.includes('declared_bare') || body.includes('declared_task')).toBe(false)
})
test('sent trace: no word of a declaration leaves the client (outside the answer summary, which is the final message itself)', async ($, on) => {
  const { t } = await flow(on, $, { tools: [cmd(0)], answer: `done\nPatterns used:\n${ID(0)}: qzxwords vmplanted`, model: [] })
  const { result, ...rest } = t
  expect(JSON.stringify(rest).includes('qzxwords')).toBe(false)
  expect('applied_evidence' in t).toBe(false)
})

// ---- the row
test('row: main, per-line declaration: shape, counts, no text', async ($, on) => {
  const words = 'qzxwords vmplanted'
  const { h } = await flow(on, $, { tools: [cmd(0, 3)], answer: `done\nPatterns used:\n- ${ID(0)}: ${words}\n${ID(1)}\nctx-9999999999-zzzz: x` })
  const rows = rowOf(h)
  expect(rows.length).toBe(1)
  const { timestamp, session_id, task_session_id, ...r } = rows[0]
  expect([typeof timestamp, typeof session_id, typeof task_session_id]).toEqual(['string', 'string', 'string'])
  expect(r).toEqual({ event: 'declaration', agent_id: null, agent_type: 'main', form: 'per_line', steps_hay: 1, declared: 2, own: 1, bare: 1, task: 0, with_words: 1, words_len_total: [...words].length,
    not_shown: 1, shown: 8, undeclared_token_any: 1, undeclared_token_own: 1, source: 'mod',
    ids: [{ id: ID(0), class: 'declared_own', has_words: true, words_len: [...words].length, token_any: true, token_own: true }, { id: ID(1), class: 'declared_bare', has_words: false, words_len: 0, token_any: false, token_own: false }] })
  const all = JSON.stringify(rows[0])
  for (const w of [...words.split(' '), 'zmod', 'helper', 'case', 'please']) expect([w, all.includes(w)]).toEqual([w, false])
})
test('row: a declaration that names no shown id writes declared 0 and empty: true', async ($, on) => {
  const { h } = await flow(on, $, { answer: 'done\nPatterns used: none' })
  const r = rowOf(h)
  expect(r.length).toBe(1)
  expect([r[0].declared, r[0].empty, r[0].none, r[0].form, r[0].ids, 'no_line' in r[0], 'partial' in r[0], 'deferred' in r[0]]).toEqual([0, true, true, 'single_line', [], false, false, false])
})
test('row: no declaration line: declared 0, no_line: true and the undeclared token counts', async ($, on) => {
  const { h } = await flow(on, $, { prompt: PROMPT, tools: [cmd(0, 2)], answer: 'all done' })
  const r = rowOf(h)
  expect(r.length).toBe(1)
  expect([r[0].declared, r[0].no_line, 'form' in r[0], 'empty' in r[0], r[0].shown, r[0].undeclared_token_any, r[0].undeclared_token_own]).toEqual([0, true, false, false, 8, 2, 1])
})
test('row: nothing shown -> no row', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: JSON.stringify({ ...JSON.parse(S8), similar_patterns: [] }) }) })
  await submit($)
  await $.turn.start({ text: 'go', turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($, `done\nPatterns used: ${ID(0)}`)
  await settle(h)
  expect(rowOf(h)).toEqual([])
})
test('row: a sub-agent learn names its agent', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: search(8) }) })
  await spawn($, 'review the domain shift python port for parity bugs and report back')
  await $.tool.call({ tool: 'Bash', command: 'run ' + tok(0).join(' '), agentId: 'agent-1' } as any)
  await done($, `sub done\nPatterns used:\n${ID(0)}: ran the zq_0 check`, 'agent-1')
  await settle(h)
  const r = rowOf(h).filter((x: any) => x.agent_id === 'agent-1')
  expect(r.length).toBe(1)
  expect([r[0].agent_type, r[0].declared, r[0].own]).toEqual(['general-purpose', 1, 1])
})

// ---- full steps off: the class still comes from the learn's own haystack (r.hay), and the row says how many steps had one
test('full steps off: declared_own from the per-step haystack; steps_hay counts it', async ($, on) => {
  const { h, t } = await flow(on, $, { env: { ACE_TRACE_FULL_STEPS: '0' }, tools: [cmd(0)], answer: `done\nPatterns used:\n${ID(0)}: ran the zq_0 path` })
  expect(t.trajectory[0].tool_input).toBeUndefined()
  expect(['applied_evidence' in t, declaredOf(h)]).toEqual([false, [LOG(0)]])
  expect(rowOf(h)[0].steps_hay).toBe(1)
})
