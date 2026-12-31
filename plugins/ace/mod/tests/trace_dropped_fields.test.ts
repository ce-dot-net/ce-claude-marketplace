// The learning trace no longer carries effort_level, effort_weight and render_path (the server reads none of them); prompt_origin stays (the insights
// analyzer reads it from the sink files). Every builder path: a main task, a sub-agent, a partial (deferred) trace, a continuation.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { HUMAN, PRJ, ROOT, SID, done, host, mainTask, settle, spawn, submit } from './helpers.ts'
import { PARTIAL_TRACES_FILE, USER_MESSAGES_FILE, switchFileFor } from '../lib/cohort.ts'

const GONE = ['effort_level', 'effort_weight', 'render_path']
const sw = (f: string) => `${ROOT}/${switchFileFor(f, 'org_t', PRJ)}`
const ANN = (f: string) => ({ [sw(f)]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }) })
const GC = '/home/u/.config/ace/config.json'
const mk = (on: any) => host(on, { search: () => ({ stdout: S8 }),
  files: { ...ANN(PARTIAL_TRACES_FILE), ...ANN(USER_MESSAGES_FILE), [GC]: JSON.stringify({ userMessages: true, partialTraces: true }) } })
const traces = (h: any) => h.learns().map((l: any) => h.trace(l))
const none = (t: any) => expect(GONE.filter(k => k in t)).toEqual([])
const NOTE = '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command "npm test" completed (exit code 0)</summary>\n</task-notification>'

test('a main task trace carries none of the three, and still its prompt_origin', async ($, on) => {
  const h = mk(on)
  await $.classic.Stop({ session_id: SID, effort: { level: 'high' } })
  await mainTask($, h); await done($); await settle(h)
  const t = traces(h)[0]
  none(t)
  expect(t.render_variant).toBe('budget')
  expect(typeof t.prompt_origin).toBe('string')
})
test('a sub-agent trace carries none of the three', async ($, on) => {
  const h = mk(on)
  await spawn($, 'review the domain shift python port for parity bugs')
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'first', 'agent-1'); await settle(h)
  none(traces(h)[0])
})
test('a partial (deferred) trace carries none of the three', async ($, on) => {
  const h = mk(on)
  await mainTask($, h)
  await $.classic.Stop({ session_id: SID, background_tasks: [{ id: 'h1', type: 'subagent', status: 'running' }] })
  await done($, 'waiting')
  await submit($, HUMAN + ' second'); await settle(h)
  const t = traces(h)[0]
  expect(t.partial_deferred).toBe(true)
  none(t)
})
test('a wake continuation trace carries none of the three', async ($, on) => {
  const h = mk(on)
  await spawn($, 'review the domain shift python port for parity bugs')
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'first', 'agent-1'); await settle(h)
  await $.turn.start({ text: NOTE, turnId: 'w1', agentId: 'agent-1' } as any)
  for (let i = 0; i < 3; i++) await $.tool.call({ tool: 'Bash', command: `s step ${i}`, agentId: 'agent-1' } as any)
  await done($, 'second', 'agent-1'); await settle(h, 2)
  expect(traces(h)[1].continuation_of).toBeDefined()
  for (const t of traces(h)) none(t)
})
