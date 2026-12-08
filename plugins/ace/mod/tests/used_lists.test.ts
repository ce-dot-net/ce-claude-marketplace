// ACE mod suite, 8.4.5: the trace no longer carries used_ids_model, used_ids_tokens, used_ids_model_list and
// used_ids_tokens_list (the server never read them); applied_log_ids (Haiku ids first, injected order, cap 20) and
// evidence_source are unchanged. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import S100 from './fixtures/search_100.ts'
import G from './fixtures/golden.ts'
import { buildTrace } from '../lib/trace.ts'
import { done, host, mainTask, settle, submit } from './helpers.ts'

const GONE = ['used_ids_model', 'used_ids_tokens', 'used_ids_model_list', 'used_ids_tokens_list']
const noUsedFields = (t: any) => expect(GONE.filter(k => k in t)).toEqual([])

test('8.4.5: Haiku and token ids -> no per-source fields; applied_log_ids in injected order, evidence_source both', async ($, on) => {
  const st8 = JSON.parse(G.state_main_8), [a, b] = Object.keys(st8.retrieval_log_ids)
  const h = host(on, { search: () => ({ stdout: S8 }), selfEval: true,
    model: () => ({ isAnswered: true, text: `ACE_REVIEW: 70% | 4m saved | ok\nACE_USED: ${b}, ${a}, ctx-9999999999-zzzz`, usage: {} }) })
  await mainTask($, h)
  await done($, 'applied ' + a)  // a by its id in the answer: token source too
  await settle(h)
  const t = h.trace(h.learns()[0]!), order = st8.pattern_ids.filter((id: string) => id === a || id === b)
  noUsedFields(t)
  expect(t.applied_log_ids).toEqual(order.map((id: string) => st8.retrieval_log_ids[id]))
  expect(t.evidence_source).toBe('both')
})

test('8.4.5: nothing used -> no per-source fields, applied_log_ids []', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), selfEval: true })  // default fake: api-error
  await mainTask($, h)
  await done($)
  await settle(h)
  const t = h.trace(h.learns()[0]!)
  noUsedFields(t)
  expect(t.applied_log_ids).toEqual([])
})

test('8.4.5: many used ids -> no per-source fields; applied_log_ids still 20, Haiku ids first', async ($, on) => {
  let model: string[] = []
  const h = host(on, { search: () => ({ stdout: S100 }), selfEval: true,
    model: () => ({ isAnswered: true, text: `ACE_REVIEW: 70% | 4m saved | ok\nACE_USED: ${model.join(', ')}`, usage: {} }) })
  await submit($)
  const st = h.state()!, ids: string[] = st.pattern_ids
  model = [...ids.slice(0, 70)].reverse()
  await $.turn.start({ text: 'go', turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($, 'used ' + ids.slice(10, 70).join(' '))
  await settle(h)
  const t = h.trace(h.learns()[0]!)
  noUsedFields(t)
  const rlog = st.retrieval_log_ids
  expect(t.applied_log_ids).toEqual(ids.slice(0, 70).filter(id => id in rlog).slice(0, 20).map(id => rlog[id]))
})

test('8.4.5 buildTrace: no per-source fields', () => {
  const t = buildTrace({ userPrompt: 'x', tools: [], answer: '', playbookUsed: [], agentType: 'main', appliedLogIds: [], nowIso: 't', effort: 'normal' }).trace
  noUsedFields(t)
})
