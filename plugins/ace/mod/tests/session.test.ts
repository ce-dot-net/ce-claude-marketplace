// ACE mod suite, data dir, no dual-world markers, session.end. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S100 from './fixtures/search_100.ts'
import S8 from './fixtures/search_8.ts'
import SEDGE from './fixtures/search_edge.ts'
import G from './fixtures/golden.ts'
import USED_CASES from './fixtures/used_cases.ts'
import { pyLoads } from '../lib/pyjson.ts'
import { renderPatternsDict } from '../lib/render.ts'
import { renderCohort } from '../lib/cohort.ts'
import { hasSubstantialWork, toolRec } from '../lib/trace.ts'
import { evalStats, usedPatternIds, toolHaystack } from '../lib/evidence.ts'
import { PRIVATE_WRITE_SH } from '../lib/sh.ts'
import { statusLine, learnLine } from '../ui/status.ts'
import { CWD, EVAL_REQ, FULL_PCT, HOME, HUMAN, LOCAL_CLI, LOCKED, MALFORMED, MIN, PDIR, PLACEHOLDER, PRJ, PROOT, REAL, REL, ROOT, SDIR, SECOND, SID, UUID4, bodyOf, cliOf, cmd, done, dsSearches, execRow, host, mainTask, ranked, rejectFlow, settle, shownOf, spawn, st8a, submit, withPct, drain, until } from './helpers.ts'
import type { Opts, Run, SearchAnswer } from './helpers.ts'

// ---------- data dir, no markers ----------


test('data dir derives from $.plugin.root (<name>-inline here), never from CLAUDE_PLUGIN_DATA', async ($, on) => {
  const h = host(on, { env: { CLAUDE_PLUGIN_DATA: '/elsewhere/other-plugin' } })
  await submit($)
  expect(h.state()).toBeDefined()
  expect([...h.files.keys()].some(k => k.startsWith('/elsewhere'))).toBe(false)
  expect(h.envAsked.includes('CLAUDE_PLUGIN_DATA')).toBe(false)
})

test('no dual-world marker is ever written: mod-active / mod-classic / mod-compact do not exist after start, prompt, tool, spawn and the Stop events', async ($, on) => {
  const h = host(on)
  await $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
  await submit($)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  await spawn($, 'fork please', { fork: true })
  await ($ as any).classic.UserPromptSubmit({ prompt: HUMAN, session_id: SID })
  await ($ as any).classic.Stop({ session_id: SID })
  await ($ as any).classic.SubagentStop({ session_id: SID, agent_id: 'a' })
  await $.session.compact({ trigger: 'auto' } as any)
  expect([...h.files.keys()].filter(k => /\/(mod-active|mod-classic|mod-compact|stop-claim-)/.test(k))).toEqual([])
})

// ---------- session.end ----------


test('session.end removes the session dir unless a learn lock younger than 10 min exists', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($)
  h.put(`${SDIR}/learn-inflight-agent-9.lock`, '')
  // a final end (prompt_input_exit): `other` keeps an interactive session's folder now (handlers/session.ts FINAL_END)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: SID, resume: {} } as any)
  expect(h.files.has(`${SDIR}/patterns-used-main.json`)).toBe(true)
  h.advance(11 * MIN)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: SID, resume: {} } as any)
  expect([...h.files.keys()].some(k => k.startsWith(SDIR + '/'))).toBe(false)
})

test('prompt.submit writes no mod-title file (no Python UserPromptSubmit reads it any more; the guarded-seat title is gone)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($)
  expect(h.files.has(`${SDIR}/mod-title`)).toBe(false)
})

test('§31 a subagent credits ids named in its SubagentHandback report and in its closing message', async ($, on) => {
  const h = host(on, { mockClock: true, search: () => ({ stdout: S8 }) })
  const st8 = JSON.parse(G.state_main_8), [a, b] = Object.keys(st8.retrieval_log_ids)
  await spawn($, 'review the domain shift python port for parity bugs')
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await $.tool.call({ tool: 'SubagentHandback', message: '## Findings: applied ' + a, agentId: 'agent-1' } as any)
  await done($, 'closing: also ' + b, 'agent-1')
  const t = h.trace(h.learns()[0]!)
  expect(t.applied_log_ids).toEqual([a, b].filter(id => t.playbook_used.includes(id)).map(id => st8.retrieval_log_ids[id]))
  expect(t.applied_log_ids.length).toBe(2)
})

test('status line: what the model got, arm, top domains; one line', async () => {
  expect(statusLine({ injected: 11, returned: 100, cohort: 'budget', domains: ['a-b', 'c', 'd', 'e'] })).toBe('ACE · 11 of 100 patterns · budget · a-b, c +2')
  expect(statusLine({ injected: 8, returned: 8, cohort: 'budget', domains: ['x'] })).toBe('ACE · 8 patterns · budget · x')
  expect(statusLine({ injected: 1, returned: 1, cohort: 'budget', domains: [] })).toBe('ACE · 1 pattern · budget')
  expect(statusLine({ injected: 0, returned: 8, cohort: 'control', domains: ['x'] })).toBe('ACE · 0 of 8 patterns · control · x')  // the arm as it is
  expect(statusLine({ injected: 0, returned: 0, cohort: 'budget', domains: [] })).toBe('ACE · no patterns for this prompt')
})

test('learn gate: a state-changing tool, or >= 3 tool calls of any kind (research tasks learn too)', async () => {
  const r = (tool: string) => ({ tool, action: '', result: '', failed: false, start_ms: 0, end_ms: 0 })
  expect(hasSubstantialWork([r('Read'), r('Grep')])).toBe(false)
  expect(hasSubstantialWork([r('Read'), r('Grep'), r('WebFetch')])).toBe(true)
  expect(hasSubstantialWork([r('Bash')])).toBe(true)
  expect(hasSubstantialWork([])).toBe(false)
  for (const t of ['Agent', 'Workflow', 'Task', 'Skill']) expect(hasSubstantialWork([r(t)])).toBe(true)  // fix 3: orchestrating tasks
  expect(hasSubstantialWork([r('TaskList'), r('Read')])).toBe(false)
})

// 8.4.12 (3b-1): the trace-queue start (the old SessionStart --update-check sweep + --replay rows): the queue script stays Python, the mod spawns it
test('session.start spawns the queue script once: --session-start --sweep in the session cwd (never awaited, never throws)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
  await until('the queue script spawn (--session-start)', () => h.runs.some((r: any) => r.argv.includes('--session-start')))
  await drain()  // once: a second spawn would be there by now
  const q = h.runs.filter((r: any) => r.argv.includes('--session-start'))
  expect(q.length).toBe(1)
  expect(q[0].argv.slice(1)).toEqual([`${PROOT}/shared-hooks/utils/ace_trace_queue.py`, '--session-start', '--sweep', '--cwd', CWD])
})
