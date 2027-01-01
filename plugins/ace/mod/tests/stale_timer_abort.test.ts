import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { SID, done, host, mainTask, submit, ACT, drain, fakeSleep } from './helpers.ts'
import { BUDGET_MS, BUDGET_WAITED_MS } from '../lib/stale.ts'
const L = [{ id: 'ctx-1000000001-aaaa', content: 'Edit src/kept.py and call `keptFunc()` there.', section: 's', confidence: 0.5, match_factors: { bandit_rank: 1, semantic_score: 0.5, retrieval_log_id: 7 } }]
const SEARCH = () => ({ stdout: JSON.stringify({ retrieval_id: 'ret-s', count: 1, similar_patterns: L }) })
const answer = (a: string[]): string | number | undefined => a.includes('--get-regexp') ? 1 : a.includes('--is-shallow-repository') ? 'false\n' : a.includes('ls-tree') ? 'src/kept.py\0' : a.includes('grep') ? '' : undefined
// the fake clock.sleep gets the abort signal (third handler argument): a finished stale check leaves no real timer of its 300 ms budget that every later drain waits for
test('a finished stale check leaves no real timer behind: its sleep was created and cancelled (no wall clock)', async ($, on) => {
  const h = host(on, { search: SEARCH, git: answer })
  const k0 = ACT.abortedMs.length
  await mainTask($, h)
  await done($)
  await drain()
  // the stale check's own sleep (its budget, lib/stale.ts) was cancelled, not just any timer
  expect([ACT.abortedMs.slice(k0).some(ms => ms === BUDGET_MS || ms === BUDGET_WAITED_MS), ACT.timers]).toEqual([true, 0])
})
// reading b: a sleep that already ended and is aborted afterwards is settled once (the count of running timers never goes below zero)
test('a finished sleep aborted afterwards counts once', async () => {
  const c = new AbortController(), t0 = ACT.timers
  await fakeSleep(1, c.signal)
  c.abort()
  expect(ACT.timers).toBe(t0)
})
