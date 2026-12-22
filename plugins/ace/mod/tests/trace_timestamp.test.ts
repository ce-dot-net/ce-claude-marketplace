// 8.4.22: trace.timestamp = when the task's prompt was submitted (ISO 8601 with zone), never the send time. The server (5.15.183)
// orders the person's task statement by it; no zone / not a string / over 64 characters = absent there.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { HUMAN, PRJ, ROOT, SDIR, SID, done, host, mainTask, spawn, submit } from './helpers.ts'
import { PARTIAL_TRACES_FILE, switchFileFor } from '../lib/cohort.ts'
import { buildTrace } from '../lib/trace.ts'
import { sha256Hex } from '../lib/cohort.ts'

const CFG = '/home/u/.config/ace/config.json'
const T0 = 1_800_000_000_000, AT = new Date(T0).toISOString(), HOUR = 3_600_000
const mk = (o: any = {}) => ({ search: () => ({ stdout: S8 }), ...o,
  files: { [`${ROOT}/${switchFileFor(PARTIAL_TRACES_FILE, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: T0 / 1000, org: 'org_t', project: PRJ }), ...(o.files ?? {}) } })
const sent = (h: any, i = 0) => h.trace(h.learns()[i]!)
const bg = ($: any) => $.classic.Stop({ session_id: SID, background_tasks: [{ type: 'subagent', status: 'running' }] })

test('a normal trace carries the submit time of its prompt, not the send time', async ($, on) => {
  const h = host(on, mk())
  await mainTask($, h)
  h.advance(HOUR)
  await done($)
  expect(sent(h).timestamp).toBe(AT)
})

test('a partial trace keeps the original time; the prompt that dropped it has its own', async ($, on) => {
  const h = host(on, mk())
  await mainTask($, h); await bg($); await done($, 'waiting')
  h.advance(HOUR)
  await submit($, HUMAN + ' and now something else')
  expect([sent(h).partial_deferred, sent(h).timestamp]).toEqual([true, AT])
  await $.turn.start({ text: HUMAN + ' and now something else', turnId: 't2' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/z.py', old_string: 'a', new_string: 'b' } as any)
  h.advance(HOUR)
  await $.turn.complete({ answer: 'done', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any)
  await new Promise(r => setTimeout(r, 50))
  expect(sent(h, 1).timestamp).toBe(new Date(T0 + HOUR).toISOString())
})

test('a deferred task stored at session end and sent at the next start keeps the original time', async ($, on) => {
  let fail = false, sid = SID
  const h = host(on, mk({ sid: () => sid, beforeWrite: async (p: string) => { if (fail && p.includes('/tmp/ace-trace-')) throw new Error('disk full') } }))
  await mainTask($, h); await bg($); await done($, 'waiting')
  h.advance(HOUR); fail = true
  await $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)
  fail = false; sid = 'sess-2'; h.advance(HOUR)
  await $.session.start({ cwd: '/proj', surface: null, isInteractive: true } as any)
  expect(sent(h).timestamp).toBe(AT)
})

test('a parked trace (held token: queued, replayed later) carries the original time', async ($, on) => {
  const h = host(on, mk({ files: { [CFG]: '{}', [`${ROOT}/auth-rejected`]: sha256Hex('{}') } }))
  await mainTask($, h)
  h.advance(60_000)
  await done($)
  expect(h.enqueued.map((q: any) => JSON.parse(q.body).timestamp)).toEqual([AT])
})

test('a queued mid-turn prompt that runs later keeps the time it was submitted', async ($, on) => {
  const h = host(on, mk())
  await mainTask($, h)
  h.advance(60_000)
  const next = HUMAN + ' queued, about the band'
  await $.prompt.submit({ text: next, wait: false, origin: { kind: 'composer' }, turnId: 't1' } as any)
  h.advance(HOUR)
  await done($)
  await $.turn.start({ text: next, turnId: 't2' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/z.py', old_string: 'a', new_string: 'b' } as any)
  h.advance(HOUR)
  await $.turn.complete({ answer: 'done', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any)
  await new Promise(r => setTimeout(r, 50))
  expect([sent(h, 0).timestamp, sent(h, 1).timestamp]).toEqual([AT, new Date(T0 + 60_000).toISOString()])
})

test('a subagent trace carries the time its own prompt was given (the spawn)', async ($, on) => {
  const h = host(on, mk())
  await mainTask($, h)
  h.advance(60_000)
  await spawn($, 'audit the learn trace builder for missing fields')
  h.advance(HOUR)
  await $.turn.start({ text: 'audit the learn trace builder for missing fields', turnId: 'ta', agentId: 'agent-1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/z.py', old_string: 'a', new_string: 'b', agentId: 'agent-1' } as any)
  await done($, 'done', 'agent-1')
  await new Promise(r => setTimeout(r, 50))
  expect(sent(h).timestamp).toBe(new Date(T0 + 60_000).toISOString())
})

test('a classifier denial during a task carries that task\'s prompt time', async ($, on) => {
  if (typeof ($ as any).tool?.judge !== 'function') return  // Claude Code 2.1.311 (floor) has no tool.judge; naming it in on() would refuse the module
  const h = host(on, mk())
  on('tool.judge', () => ({ decision: 'deny', reason: '[Rule] blocked' }) as any)
  await mainTask($, h)
  h.advance(HOUR)
  await ($ as any).tool.judge({ tool: 'Bash', input: { command: 'rm x' }, tool_use_id: 'tu-1' })
  await new Promise(r => setTimeout(r, 50))
  expect([sent(h).agent_type, sent(h).timestamp]).toEqual(['permission_gate', AT])
})

test('a vote flushed at session end carries the time the person voted', async ($, on) => {
  const h = host(on, mk({ mockClock: true }))
  await $.session.start({ cwd: '/proj', surface: null, isInteractive: true } as any)
  for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 2))
  h.put(`${SDIR}/pending-upvote.json`, JSON.stringify({ applied_log_ids: [1], at: T0 / 1000, task_session_id: 'task-0', detect_source: 'ui' }))
  await h.clock.advance(HOUR)
  await $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)
  expect(h.enqueued.map((q: any) => JSON.parse(q.body).timestamp)).toEqual([AT])
})

test('only an ISO 8601 string with a zone, at most 64 characters, is sent', () => {
  const of = (promptAt: unknown) => buildTrace({ userPrompt: 'x', tools: [], answer: '', playbookUsed: [], agentType: 'main', appliedLogIds: [], effort: 'normal', promptAt: promptAt as any }).trace
  expect(of('2026-12-21T17:05:00.000Z').timestamp).toBe('2026-12-21T17:05:00.000Z')
  expect(of('2026-12-21T19:05:00+02:00').timestamp).toBe('2026-12-21T19:05:00+02:00')
  for (const bad of [undefined, '', 1_800_000_000, '2026-12-21T17:05:00', `2026-12-21T17:05:00.${'0'.repeat(60)}Z`]) expect([bad, 'timestamp' in of(bad)]).toEqual([bad, false])
})
