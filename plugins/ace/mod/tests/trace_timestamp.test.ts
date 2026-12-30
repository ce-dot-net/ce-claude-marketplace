// The client sends no top-level trace `timestamp` and no per-lesson `applied_evidence` on any path (full, partial, deferred, parked, queued, sub-agent,
// permission, feedback-only; the machine stretch: ./main_stretch.test.ts). An old applied-evidence-classes.json saying on changes nothing (never read).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { HUMAN, PRJ, ROOT, SDIR, SID, done, host, mainTask, spawn, submit, settle, needs, capGuard } from './helpers.ts'
import { PARTIAL_TRACES_FILE, switchFileFor } from '../lib/cohort.ts'
import { buildTrace } from '../lib/trace.ts'
import { sha256Hex } from '../lib/cohort.ts'

const CFG = '/home/u/.config/ace/config.json'
const T0 = 1_800_000_000_000, HOUR = 3_600_000
const mk = (o: any = {}) => ({ search: () => ({ stdout: S8 }), ...o,
  files: { [`${ROOT}/${switchFileFor(PARTIAL_TRACES_FILE, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: T0 / 1000, org: 'org_t', project: PRJ }),
    [`${ROOT}/${switchFileFor('applied-evidence-classes.json', 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: T0 / 1000, org: 'org_t', project: PRJ }), ...(o.files ?? {}) } })
const sent = (h: any, i = 0) => h.trace(h.learns()[i]!)
const gone = (t: any) => ['timestamp' in t, 'applied_evidence' in t]
const NONE = [false, false]
const bg = ($: any) => $.classic.Stop({ session_id: SID, background_tasks: [{ type: 'subagent', status: 'running' }] })

test('a normal trace: no timestamp, no applied_evidence', async ($, on) => {
  const h = host(on, mk())
  await mainTask($, h)
  h.advance(HOUR)
  await done($, `done\nPatterns used: ${JSON.parse(S8).similar_patterns[0].id}`)
  expect(gone(sent(h))).toEqual(NONE)
})

test('a partial trace and the trace of the prompt that dropped it: neither carries timestamp or applied_evidence', async ($, on) => {
  const h = host(on, mk())
  await mainTask($, h); await bg($); await done($, 'waiting')
  h.advance(HOUR)
  await submit($, HUMAN + ' and now something else')
  expect([sent(h).partial_deferred, ...gone(sent(h))]).toEqual([true, ...NONE])
  await $.turn.start({ text: HUMAN + ' and now something else', turnId: 't2' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/z.py', old_string: 'a', new_string: 'b' } as any)
  h.advance(HOUR)
  await $.turn.complete({ answer: 'done', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any)
  await new Promise(r => setTimeout(r, 50))
  expect(gone(sent(h, 1))).toEqual(NONE)
})

test('a deferred task stored at session end and sent at the next start: no timestamp', async ($, on) => {
  let fail = false, sid = SID
  const h = host(on, mk({ sid: () => sid, beforeWrite: async (p: string) => { if (fail && p.includes('/tmp/ace-trace-')) throw new Error('disk full') } }))
  await mainTask($, h); await bg($); await done($, 'waiting')
  h.advance(HOUR); fail = true
  await $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)
  fail = false; sid = 'sess-2'; h.advance(HOUR)
  await $.session.start({ cwd: '/proj', surface: null, isInteractive: true } as any)
  expect(gone(sent(h))).toEqual(NONE)
})

test('a parked trace (held token: queued, replayed later): no timestamp', async ($, on) => {
  const h = host(on, mk({ files: { [CFG]: '{}', [`${ROOT}/auth-rejected`]: sha256Hex('{}') } }))
  await mainTask($, h)
  h.advance(60_000)
  await done($)
  expect(h.enqueued.map((q: any) => gone(JSON.parse(q.body)))).toEqual([NONE])
})

test('a queued mid-turn prompt that runs later: neither trace carries a timestamp', async ($, on) => {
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
  expect([gone(sent(h, 0)), gone(sent(h, 1))]).toEqual([NONE, NONE])
})

test('a subagent trace: no timestamp', async ($, on) => {
  const h = host(on, mk())
  await mainTask($, h)
  h.advance(60_000)
  await spawn($, 'audit the learn trace builder for missing fields')
  h.advance(HOUR)
  await $.turn.start({ text: 'audit the learn trace builder for missing fields', turnId: 'ta', agentId: 'agent-1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/z.py', old_string: 'a', new_string: 'b', agentId: 'agent-1' } as any)
  await done($, 'done', 'agent-1')
  await new Promise(r => setTimeout(r, 50))
  expect(gone(sent(h))).toEqual(NONE)
})

// Claude Code 2.1.311 (floor) has no tool.judge; naming it in on() would refuse the module: there a counted skip with a printed line (needs), capGuard is red when a host that has it ran none
needs('judge', test)('a classifier denial during a task: no timestamp', async ($, on) => {
  const h = host(on, mk())
  on('tool.judge', () => ({ decision: 'deny', reason: '[Rule] blocked' }) as any)
  await mainTask($, h)
  h.advance(HOUR)
  await ($ as any).tool.judge({ tool: 'Bash', input: { command: 'rm x' }, tool_use_id: 'tu-1' })
  await settle(h)
  expect([sent(h).agent_type, ...gone(sent(h))]).toEqual(['permission_gate', ...NONE])
})

test('a queued vote (feedback-only trace): no timestamp', async ($, on) => {
  const h = host(on, mk({ mockClock: true }))
  await $.session.start({ cwd: '/proj', surface: null, isInteractive: true } as any)
  for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 2))
  h.put(`${SDIR}/last-main-applied.json`, JSON.stringify({ task_session_id: 'task-0', applied_log_ids: [1], at: T0 / 1000, answer_tail: 'x', retrieval_id: null }))
  await h.clock.advance(HOUR)
  await $.command.run({ command: 'ace-up', args: '' })
  expect(h.enqueued.map((q: any) => gone(JSON.parse(q.body)))).toEqual([NONE])
})

test('buildTrace has no timestamp and no applied_evidence input: a caller passing them gets neither key', () => {
  const t = buildTrace({ userPrompt: 'x', tools: [], answer: '', playbookUsed: [], agentType: 'main', appliedLogIds: [7], effort: 'normal',
    promptAt: '2026-12-21T17:05:00.000Z', appliedEvidence: { 7: 'declared_own' } } as any).trace
  expect([t.applied_log_ids, ...gone(t)]).toEqual([[7], ...NONE])
})
capGuard(test, { judge: 0 })
