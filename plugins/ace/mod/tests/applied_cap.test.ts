// Parity of the applied_log_ids cap rule with engine/learn.js: the SAME cases (tests-fixtures/applied-cap) run through the mod's appliedLogIds / buildTrace;
// tests/test_engine_contract.py runs them through learn.js and the real core's HTTP body.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { CAP_JSON } from './fixtures/applied_cap_cases.ts'
import { pyLoads } from '../lib/pyjson.ts'
import { appliedLogIds, shownByRetrieval, shownUnion } from '../lib/evidence.ts'
import { buildTrace } from '../lib/trace.ts'

const CAP_CASES: { name: string; applied: number[]; shown: { retrieval_id?: string; shown_log_ids: unknown }[] | null; expect: number[] }[] = pyLoads(CAP_JSON)  // 102.0 stays a PyFloat
for (const c of CAP_CASES)
  test(`applied cap parity: ${c.name}`, () => {
    const rlog: Record<string, number> = {}, used = c.applied.map((n, i) => { rlog['id' + i] = n; return 'id' + i })
    const searches = (c.shown ?? []).map(e => ({ retrieval_id: e.retrieval_id, log_ids: e.shown_log_ids }))  // the state's shown_searches shape; the mod's own filter judges them
    expect(appliedLogIds(used, rlog, c.shown === null ? undefined : shownUnion(shownByRetrieval(searches))).ids).toEqual(c.expect)
    const t = buildTrace({ userPrompt: 'p', answer: 'a', playbookUsed: [], agentType: 'main', appliedLogIds: c.applied, effort: 'normal', tools: [],
      shownSearches: searches } as any).trace
    expect(t.applied_log_ids).toEqual(c.expect)
  })
