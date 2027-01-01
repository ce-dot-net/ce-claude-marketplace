// ACE mod suite, 8.4.39: the local learn_dispatched row carries applied_log_ids = the integer log ids the trace actually sent (trace.applied_log_ids),
// at most APPLIED_LOG_IDS_CAP, ids only, beside applied_log_ids_count (the full sent count, unchanged). No applied ids: [] (never omitted), so a reader
// of the local log can tell "none used" from a row of an older version.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { APPLIED_LOG_IDS_CAP } from '../lib/evidence.ts'
import { PARTIAL_TRACES_FILE, switchFileFor } from '../lib/cohort.ts'
import { PRJ, ROOT, TINY, done, host, mainTask, settle, spawn, until } from './helpers.ts'

const dispatched = (h: any, agentId: string | null = null) => h.rows().filter((r: any) => r.event === 'learn_dispatched' && (r.agent_id ?? null) === agentId)
const rowOf = async (h: any, agentId: string | null = null) => {
  await until('learn_dispatched row', () => dispatched(h, agentId).length > 0)
  return dispatched(h, agentId)[0]
}
const ints = (v: unknown) => Array.isArray(v) && v.every(x => Number.isInteger(x))

test('evidenced applied ids: the row lists the trace\'s ids, the count beside it', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: TINY(3) }) })
  await mainTask($, h, [])
  const ids = Object.keys(h.state()!.retrieval_log_ids)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($, 'applied ' + ids.join(' '))
  await settle(h)
  const t = h.trace(h.learns()[0]!), d = await rowOf(h)
  expect(t.applied_log_ids.length > 0).toBe(true)
  expect([d.applied_log_ids, d.applied_log_ids_count, ints(d.applied_log_ids)]).toEqual([t.applied_log_ids, t.applied_log_ids.length, true])
})

test('more than 20 sent: the row lists the first 20, the count says the full sent count', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: TINY(25) }) })
  await mainTask($, h, [])
  const ids = Object.keys(h.state()!.retrieval_log_ids)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($, 'applied ' + ids.join(' '))
  await settle(h)
  const t = h.trace(h.learns()[0]!), d = await rowOf(h)
  expect(t.applied_log_ids.length).toBe(25)  // all shown, so the trace carries all (8.4.12)
  expect([d.applied_log_ids, d.applied_log_ids_count]).toEqual([t.applied_log_ids.slice(0, APPLIED_LOG_IDS_CAP), 25])
})

test('no applied ids: the row has applied_log_ids [] and count 0', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await mainTask($, h)
  await done($)
  await settle(h)
  const t = h.trace(h.learns()[0]!), d = await rowOf(h)
  expect(t.applied_log_ids).toEqual([])
  expect([d.applied_log_ids, d.applied_log_ids_count]).toEqual([[], 0])
})

test('an aborted sub-agent partial trace: the row has applied_log_ids [] and count 0', async ($, on) => {
  const A = 'agent-1', BRIEF = 'review the domain shift python port for parity bugs'
  const ann = { [`${ROOT}/${switchFileFor(PARTIAL_TRACES_FILE, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }) }
  const h = host(on, { search: () => ({ stdout: S8 }), files: ann })
  await spawn($, BRIEF)
  await $.turn.start({ text: BRIEF, turnId: 'a1', agentId: A } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b', agentId: A } as any)
  await $.tool.call({ tool: 'Bash', command: 'pytest -q', agentId: A } as any)
  await $.turn.complete({ answer: 'half way', durationMs: 5, isAborted: true, turnId: 'a1', reason: 'aborted', agentId: A } as any)
  await settle(h)
  const t = h.trace(h.learns()[0]!), d = await rowOf(h, A)
  expect([t.partial_deferred, t.applied_log_ids]).toEqual([true, []])
  expect([d.applied_log_ids, d.applied_log_ids_count]).toEqual([[], 0])
})
