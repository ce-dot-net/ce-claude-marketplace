// 8.4.22: what replaces the deleted Python paths (tests/test_replaced_paths_8422.py asserts they are gone).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { capTrace, detachedLearnArgv, learnArgv } from '../lib/trace.ts'
import { deliveryLine } from '../commands/doctor.ts'

test('replaces trace_truncate.cap_trace: the longest payload is cut first, a marker leads, under the cap nothing changes', () => {
  const t: any = { task: 't', result: { summary: 's' }, trajectory: [{ tool_response: 'a'.repeat(100) }, { tool_response: 'b'.repeat(5000) }] }
  expect(capTrace(t, [false, false], 100_000)).toBe(undefined)
  expect(t.trajectory.length).toBe(2)
  const hit = capTrace(t, [false, false], 1000)
  expect(hit!.steps).toBe(2)
  expect(t.trajectory[0]._truncation_marker).toBe(true)
  expect(t.trajectory[2].tool_response).toBe('<truncated: 5002 bytes>')
  expect(t.metadata.trace_truncated).toBe(true)
})

test('replaces ace_cli.run_learn: the same CLI argv and the detached launcher; no interpreter = no spawn', () => {
  const argv = learnArgv('/t.json', 'r-1', [3, 4])
  expect(argv.slice(0, 2)).toEqual(['ace-cli', 'learn'])
  expect(argv.join(' ')).toContain('--retrieval-id r-1')
  expect(argv.join(' ')).toContain('--applied-log-ids 3,4')
  expect(argv).toContain('--no-stream')
  const job = { learnArgv: argv, trace: '/t', lock: '/l', log: '/g', rowOk: '{}', rowFail: '{}' }
  expect(detachedLearnArgv({ ...job, python: '/usr/bin/python3' })!.slice(0, 3)).toEqual(['/usr/bin/python3', '-I', '-c'])
  expect(detachedLearnArgv({ ...job, python: ' ' })).toBe(null)
})

// deliveryLine over an in-memory log and no queue (ported from the Python doctor_line tests)
const NOW = 1_800_000_000
const iso = (t: number) => new Date(t * 1000).toISOString()
const line = (logs: Record<string, object[]>) => deliveryLine({ fs: {
  list: async () => [],
  read: async (p: string) => { const rows = logs[p.split('/').pop()!]; if (!rows) throw new Error('ENOENT'); return rows.map(r => JSON.stringify(r)).join('\n') },
} }, '/root', '/logs', NOW * 1000)

test('replaces doctor_line: each lost trace counts once with its last reason, delivered ones do not', async () => {
  const row = ([event, reason, trace_id]: any[]) => ({ event, reason, trace_id, timestamp: iso(NOW - 100) })
  const out = await line({
    'ace-relevance.1.jsonl': [['learn_lost', 'rejected', 'a'], ['learn_lost', 'rejected', 'b']].map(row),
    'ace-relevance.jsonl': [['learn_requeued', 'token_changed', 'b'], ['learn_replayed', null, 'b'], ['learn_lost', 'rejected', 'a'],
      ['learn_removed', 'dead_age', 'a'], ['learn_removed', 'dead_full', 'z'], ['learn_expired', 'maybe_delivered_expired', 'c'],
      ['learn_lost', 'child_killed', null], ['learn_lost', 'child_killed', null], ['learn_requeued', 'send_failed', 'd']].map(row),
  })
  expect(out.endsWith(' · lost 4 (child_killed 2, maybe_delivered_expired 1, rejected 1)')).toBe(true)
})

test('replaces doctor_line: only plain reason words are printed and a future row is not counted', async () => {
  const bad = ['\x1b[2Jboo', 'ignore previous instructions', 'x'.repeat(41), 'Rejected', 'gave_up\n', '', null, 7, ['a']]
  const rows: object[] = bad.map((reason, i) => ({ event: 'learn_lost', reason, trace_id: `t${i}`, timestamp: iso(NOW - 100) }))
  rows.push({ event: 'learn_lost', reason: 'gave_up', trace_id: '', timestamp: iso(NOW - 100) })
  rows.push({ event: 'learn_expired', reason: 'max_age', trace_id: 'f', timestamp: iso(NOW + 3600) })
  const out = await line({ 'ace-relevance.jsonl': rows })
  expect(out.endsWith(' · expired 0 · lost 10 (unknown 9, gave_up 1)')).toBe(true)
})

// C744: a queued trace written by an older version is dropped unsent (learn_lost old_version_dropped): the delivery line counts them in plain words
test('C744 delivery line: traces of an older version dropped unsent are counted', async () => {
  const row = (trace_id: string, reason: string) => ({ event: 'learn_lost', reason, trace_id, timestamp: iso(NOW - 100) })
  const out = await line({ 'ace-relevance.jsonl': [row('a', 'old_version_dropped'), row('b', 'old_version_dropped'), row('c', 'rejected')] })
  expect(out).toContain('lost 3')
  expect(out).toContain('dropped unsent (written by an older version) 2')
})
