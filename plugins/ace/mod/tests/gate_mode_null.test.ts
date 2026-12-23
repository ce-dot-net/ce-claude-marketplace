// A render that shows nothing invented the gate mode 'cosine_fallback' (the label of a response whose rows carry no rerank_score): the control arm, an unreadable arm, zero rows and
// a fully deduped response all logged it, which made 12-16% of the rows say a fallback happened. Now those renders log gate_mode null; a genuine response keeps its real mode
// (rerank when a row carries rerank_score, else cosine_fallback). The search row also names the arm: arm 'control' | 'treatment' (absent when the arm is unreadable).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { HUMAN, done, host, mainTask, spawn, submit } from './helpers.ts'

const scored = (rid = JSON.parse(S8).retrieval_id) => { const d = JSON.parse(S8); return JSON.stringify({ ...d, retrieval_id: rid, similar_patterns: d.similar_patterns.map((p: any) => ({ ...p, match_factors: { ...p.match_factors, rerank_score: 0.9 } })) }) }
const withRid = (rid: string, n = 8) => { const d = JSON.parse(S8); return JSON.stringify({ ...d, retrieval_id: rid, similar_patterns: d.similar_patterns.slice(0, n) }) }
const searchRows = (h: any, hook = 'UserPromptSubmit') => h.rows().filter((r: any) => r.event === 'search' && r.hook === hook)
const CONTROL = { ACE_AB_CONTROL_PCT: '100' }

test('control arm, fully scored response: gate_mode null, arm control', async ($, on) => {
  const h = host(on, { env: CONTROL, search: () => ({ stdout: scored() }) }); await submit($)
  const r = searchRows(h)[0]
  expect([r.gate_mode, r.arm, r.rendered_n]).toEqual([null, 'control', 0])
})
test('control arm, rows without rerank_score: gate_mode null too (no invented fallback)', async ($, on) => {
  const h = host(on, { env: CONTROL, search: () => ({ stdout: S8 }) }); await submit($)
  expect([searchRows(h)[0].gate_mode, searchRows(h)[0].arm]).toEqual([null, 'control'])
})
test('treatment: a scored response logs rerank, a response without rerank_score still logs cosine_fallback; arm treatment', async ($, on) => {
  const seq = [scored(), withRid('22222222-2222-4222-8222-222222222222')]; let i = 0
  const h = host(on, { env: { ACE_AB_CONTROL_PCT: '0' }, noDedupe: true, search: () => ({ stdout: seq[Math.min(i++, 1)]! }) })
  await submit($); await submit($, 'a second prompt with a long enough text here')
  expect(searchRows(h).map((r: any) => [r.gate_mode, r.arm])).toEqual([['rerank', 'treatment'], ['cosine_fallback', 'treatment']])
})
test('zero rows (empty_reason no_use): gate_mode null', async ($, on) => {
  const h = host(on, { env: { ACE_AB_CONTROL_PCT: '0' }, search: () => ({ stdout: JSON.stringify({ retrieval_id: '33333333-3333-4333-8333-333333333333', similar_patterns: [], empty_reason: 'no_use' }) }) })
  await submit($)
  expect([searchRows(h)[0].gate_mode, searchRows(h)[0].rendered_n, searchRows(h)[0].arm]).toEqual([null, 0, 'treatment'])
})
test('all rows already visible (dedupe): gate_mode null', async ($, on) => {
  const seq = [withRid('11111111-1111-4111-8111-111111111111', 3), withRid('22222222-2222-4222-8222-222222222222', 3)]; let i = 0
  const h = host(on, { env: { ACE_AB_CONTROL_PCT: '0' }, search: () => ({ stdout: seq[Math.min(i++, 1)]! }) })
  await submit($); await submit($, 'a second prompt with a long enough text here')
  expect(searchRows(h).map((r: any) => [r.gate_mode, r.rendered_n])).toEqual([['cosine_fallback', 3], [null, 0]])
})
test('subagent search row names the arm too', async ($, on) => {
  const h = host(on, { env: CONTROL, search: () => ({ stdout: S8 }) })
  await spawn($, 'review the domain shift python port for parity bugs')
  const r = searchRows(h, 'SubagentStart')[0]
  expect([r.gate_mode, r.arm]).toEqual([null, 'control'])
})
