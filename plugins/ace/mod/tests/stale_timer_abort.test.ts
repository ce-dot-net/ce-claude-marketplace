import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { SID, done, host, mainTask, submit, ACT, drain } from './helpers.ts'
const L = [{ id: 'ctx-1000000001-aaaa', content: 'Edit src/kept.py and call `keptFunc()` there.', section: 's', confidence: 0.5, match_factors: { bandit_rank: 1, semantic_score: 0.5, retrieval_log_id: 7 } }]
const SEARCH = () => ({ stdout: JSON.stringify({ retrieval_id: 'ret-s', count: 1, similar_patterns: L }) })
const answer = (a: string[]): string | number | undefined => a.includes('--get-regexp') ? 1 : a.includes('--is-shallow-repository') ? 'false\n' : a.includes('ls-tree') ? 'src/kept.py\0' : a.includes('grep') ? '' : undefined
// the fake clock.sleep gets the abort signal (third handler argument): a finished stale check leaves no real timer of its 300 ms budget that every later drain waits for
test('a finished stale check leaves no real timer behind (the drain does not wait out the budget)', async ($, on) => {
  const h = host(on, { search: SEARCH, git: answer })
  await mainTask($, h)
  await done($)
  const t0 = Date.now()
  await drain()
  expect(ACT.timers).toBe(0)
  expect(Date.now() - t0).toBeLessThan(150)
})
