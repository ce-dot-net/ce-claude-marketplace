// ACE mod suite, prompt.submit: search, pin, render, state, cohorts, notices, mid-turn prompts, slash commands, malformed input. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S100 from './fixtures/search_100.ts'
import S8 from './fixtures/search_8.ts'
import SEDGE from './fixtures/search_edge.ts'
import G from './fixtures/golden.ts'
import GC from './fixtures/golden_compact.ts'
import USED_CASES from './fixtures/used_cases.ts'
import REJECTION_CASES from './fixtures/rejection_cases.ts'
import { pyDumps, pyLoads } from '../lib/pyjson.ts'
import { renderPatternsDict } from '../lib/render.ts'
import { renderCohort } from '../lib/cohort.ts'
import { hasSubstantialWork, toolRec } from '../lib/trace.ts'
import { rejectionProbe, evalStats, usedPatternIds, toolHaystack } from '../lib/evidence.ts'
import { PRIVATE_WRITE_SH } from '../lib/sh.ts'
import { statusLine, learnLine } from '../ui/status.ts'
import { CWD, EVAL_REQ, FULL_PCT, HOME, HUMAN, LOCAL_CLI, LOCKED, MALFORMED, MIN, PDIR, PLACEHOLDER, PRJ, PROOT, REAL, REL, ROOT, SDIR, SECOND, SID, UUID4, bodyOf, cliOf, cmd, done, dsSearches, execRow, host, floorHost, probeSessionInfo, mainTask, ranked, rejectFlow, settle, shownOf, spawn, st8a, submit, withPct, hinted, unhint, TAIL } from './helpers.ts'
import type { Opts, Run, SearchAnswer } from './helpers.ts'

// ---------- prompt.submit: search, pin, render, state ----------


test('prompt.submit: one pinned search with a fresh uuid4 task pin per human prompt, budget render golden', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const r: any = await submit($)
  expect(h.searches().length).toBe(1)
  const s = h.searches()[0]!
  expect(s.argv.slice(0, 5)).toEqual(['ace-cli', 'search', '--stdin', '--json', '--pin-session'])
  expect(UUID4.test(h.pin(s)!)).toBe(true)
  expect(h.flag(s.argv, '--session-id')).toBe(h.pin(s))
  expect(s.argv.includes('--top-k')).toBe(false)
  expect(s.stdin).toBe(HUMAN)
  expect(s.env!.ACE_PROJECT_ID).toBe(PRJ)
  expect(s.env!.ACE_ORG_ID).toBe('org_t')
  expect(s.timeoutMs! <= 25000).toBe(true)
  expect(r.context.length).toBe(1)
  expect(r.context[0]).toBe(hinted(GC.main_8))
  expect(S8).toContain('zz_extra')  // the fixture's unknown top-level field ...
  expect(r.context[0]).not.toContain('zz_extra')  // ... never reaches the model (allow-list)
  await submit($, HUMAN + ' again please')
  expect(h.pin(h.searches()[1]!)).not.toBe(h.pin(s))
  const row = h.rows().find((x: any) => x.event === 'search')!
  expect(row.hook).toBe('UserPromptSubmit')
  expect(row.session_id).toBe(SID)
  expect(row.patterns_returned).toBe(8)
  expect(row.patterns_injected).toBe(6)  // 8.4.12: the two rows without a valid id are not rendered
  expect(row.render_cohort).toBe('budget')
  expect(row.task_session_id).toBe(h.pin(s))
  expect(row.source).toBe('mod')
  expect(/Z$/.test(row.timestamp)).toBe(true)
})

test('prompt.submit renders the budget block of a 100-pattern answer (8.4.5: no full arm), and the edge-case fixture byte-exactly', async ($, on) => {
  let out = S100
  const h = host(on, { search: () => ({ stdout: out }) })
  const r: any = await submit($)
  const k = shownOf(r.context[0])
  expect(k > 0 && k < 100 && r.context[0].startsWith(`<ace-patterns shown="${k}" of="100" agent-type="main">\n- `)).toBe(true)
  expect(bodyOf(r.context[0]).similar_patterns.length).toBe(k)
  out = SEDGE
  h.files.delete(`${SDIR}/full-injected.json`)  // a new conversation for the dedupe (§31): the edge render byte-exactly
  const r2: any = await submit($, HUMAN + ' edge')
  expect(r2.context[0]).toBe(hinted(GC.main_edge))
  expect(h.searches().length).toBe(2)
})

const MOD_SHOWN = /, "shown_searches": \[\{[^\]]*\]\}\], "rendered_shown": \{[^\]]*\]\}(, "shown_scores": \{[^}]*\})?(, "rendered_credit": \{[^}]*\})?(, "rendered_contents": \{[^}]*\})?/  // 8.4.12 mod-only keys
test('state: patterns-used-main.json is byte-identical to the Python writer (shared fixture state_main_8)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($)
  const tsid = h.pin(h.searches()[0]!)!
  const text = h.files.get(`${SDIR}/patterns-used-main.json`)!
  // 8.4.3: plus ONE mod-only key, render_control_pct (the share frozen at render; the Python chain does not write it)
  expect(JSON.parse(text).render_control_pct).toBe(0)
  // 8.4.5: and the framing + hint lines at the end of rendered_context (mod only; the Python chain does not write it)
  expect(text.includes(JSON.stringify(TAIL).slice(1, -1) + '"')).toBe(true)
  // 8.4.6: and start_head (HEAD at task start; the mod prompt handler is the only writer since the Python UserPromptSubmit hook is retired; the shared fixture predates it)
  expect(JSON.parse(text).start_head).toBe('abc123')
  expect(JSON.parse(text).shown_searches.length).toBe(1)  // 8.4.12: and shown_searches + rendered_shown (mod only, last; the Python chain does not write them)
  expect(text.replace(MOD_SHOWN, '').replace(/, "render_control_pct": \d+/, '').replace(JSON.stringify(TAIL).slice(1, -1), '').replace(', "start_head": "abc123"', '').replace(/, "prompt_at": "[^"]*"/, '')  // 8.4.22: mod only
    .replace('"render_variant": "budget"', '"render_variant": "full"')  // the shared fixture predates 8.4.5 (it was the full arm)
    .replace(pyDumps(GC.main_8), pyDumps(G.full_main_8))  // 8.4.12: the mod's compact render stands in for the Python JSON render in the stored copy
    .split(tsid).join('__TSID__')).toBe(G.state_main_8)
})

test('host probe: does Claude Code have session.info (2.1.311 does not)', async ($, on) => { await probeSessionInfo($, on) })

test('8.4.6 state: the prompt handler stores Claude Code\'s prompt id (prompt_id, after search_project) for the Python Stop\'s rebind anchor (shared fixture state_main_8_prompt)', async ($, on) => {
  if (floorHost()) return  // Claude Code 2.1.311 has no session.info: no prompt id to store (see helpers.ts)
  const h = host(on, { search: () => ({ stdout: S8 }), promptId: () => 'pid-guarded-1' })
  await submit($)
  const tsid = h.pin(h.searches()[0]!)!
  const text = h.files.get(`${SDIR}/patterns-used-main.json`)!
  expect(Object.keys(JSON.parse(text)).filter(k => k !== 'shown_searches' && k !== 'rendered_shown' && k !== 'shown_scores' && k !== 'rendered_credit' && k !== 'rendered_contents' && k !== 'prompt_at').slice(-2)).toEqual(['search_project', 'prompt_id'])  // the last Python key
  expect(text.replace(MOD_SHOWN, '').replace(/, "prompt_at": "[^"]*"/, '').replace(pyDumps(GC.main_8 + TAIL), pyDumps(G.full_main_8 + TAIL)).split(tsid).join('__TSID__')).toBe(G.state_main_8_prompt)  // 8.4.12: the compact render stands in for the Python JSON render
})

test('8.4.6 R4: a lagging prompt id (the same id on two consecutive prompts) is never stored for the second task', async ($, on) => {
  if (floorHost()) return  // Claude Code 2.1.311 has no session.info: no prompt id to store (see helpers.ts)
  let pid = 'pid-1'
  const h = host(on, { search: () => ({ stdout: S8 }), promptId: () => pid })
  await submit($)
  expect(h.state()!.prompt_id).toBe('pid-1')
  await done($, 'first answer')
  await submit($, HUMAN + ' again')  // session.info still names the first prompt
  expect('prompt_id' in h.state()!).toBe(false)
  pid = 'pid-3'
  await done($, 'second answer')
  await submit($, HUMAN + ' third')
  expect(h.state()!.prompt_id).toBe('pid-3')
})

test('state: user_prompt whole (full steps; was <= 4000), rendered_context <= 100000 and a complete block, F-080 ids of the injected set', async ($, on) => {
  const h = host(on)
  const long = HUMAN + ' ' + 'x'.repeat(5000)
  await submit($, long)
  const st = h.state()!
  expect(st.user_prompt).toBe(long)  // full steps: the task state keeps the whole request (USER_PROMPT_MAX 200000)
  expect(st.hook_event_name).toBe('UserPromptSubmit')
  expect(st.retrieval_id).toBe(JSON.parse(S100).retrieval_id)
  expect(st.task_session_id).toBe(h.pin(h.searches()[0]!))
  expect(st.pattern_ids.length > 0 && st.pattern_ids.length < 98).toBe(true)  // 8.4.5: the budget block, not all 98 tracked ids
  const logged = Object.keys(st.retrieval_log_ids)
  expect(logged.length > 0 && logged.every((id: string) => st.pattern_ids.includes(id))).toBe(true)  // non-empty: the mapping exists
  expect(Object.values(st.retrieval_log_ids).every((v: any) => Number.isInteger(v))).toBe(true)
  const rc: string = st.rendered_context
  expect(rc.length <= 100000).toBe(true)
  expect(rc.startsWith('<ace-patterns shown="')).toBe(true)
  expect(unhint(rc).endsWith('\n</ace-patterns>')).toBe(true)
  expect(bodyOf(rc).similar_patterns.length).toBe(shownOf(rc))
})

test('prompt.submit writes domains.json (domains_summary) for the domain shift', async ($, on) => {
  const h = host(on)
  await submit($)
  expect(JSON.parse(h.files.get(`${PDIR}/domains.json`)!)).toEqual(JSON.parse(S100).domains_summary)
})

test('machine, short, slash-command and /ace prompts never search', async ($, on) => {
  const h = host(on)
  await submit($, '<task-notification><task-id>x</task-id> done</task-notification>')
  await submit($, 'a long enough notification text body', 'task-notification')
  await submit($, '<system-reminder>only a reminder</system-reminder>')
  await submit($, 'ok thanks')
  await submit($, '/ace-status please now')
  expect(h.searches().length).toBe(0)
})

test('disabled.flag (session or project) → no search, no context', async ($, on) => {
  const h = host(on, { files: { [`${SDIR}/disabled.flag`]: '' } })
  const r: any = await submit($)
  expect(h.searches().length).toBe(0)
  expect(r.context === undefined || r.context.length === 0).toBe(true)
  h.files.delete(`${SDIR}/disabled.flag`)
  h.put(`${PDIR}/disabled.flag`, '')
  await submit($, HUMAN + ' again')
  expect(h.searches().length).toBe(0)
})

// ---------- §13.1 gaps: 100K guard, pin-drop budget, cohorts ----------


// 8.4.5: the 100K guard went with the full arm (tests/full_removed.test.ts: no path renders more than the budget block)

test('pin-drop: "database is locked" → ONE unpinned re-run, pin_failed logged, pin-backoff touched', async ($, on) => {
  const h = host(on, { search: (argv) => argv.includes('--pin-session') ? LOCKED : { stdout: S8 } })
  const r: any = await submit($)
  expect(h.searches().length).toBe(2)
  expect(h.searches()[1]!.argv.includes('--pin-session')).toBe(false)
  expect(h.flag(h.searches()[1]!.argv, '--session-id')).toBe(h.pin(h.searches()[0]!))  // cli 4.3.1: the retry still stamps the task session
  expect(r.context[0]).toBe(hinted(GC.main_8))
  expect(h.rows().find((x: any) => x.event === 'search')!.pin_failed).toBe(true)
  expect(h.files.has(`${ROOT}/pin-backoff`)).toBe(true)
})

test('pin-backoff younger than 5 min → no pin up front (pin_skipped backoff); older → pinned again', async ($, on) => {
  const h = host(on, { files: { [`${ROOT}/pin-backoff`]: '' } })
  await submit($)
  expect(h.searches().length).toBe(1)
  expect(h.searches()[0]!.argv.includes('--pin-session')).toBe(false)
  expect(h.rows().find((x: any) => x.event === 'search')!.pin_skipped).toBe('backoff')
  expect(h.state()!.task_session_id).toBeDefined()
  expect(h.flag(h.searches()[0]!.argv, '--session-id')).toBe(h.state()!.task_session_id)  // backoff skips the pin, not the stamp
  h.advance(6 * MIN)
  await submit($, HUMAN + ' later')
  expect(h.searches()[1]!.argv.includes('--pin-session')).toBe(true)
})

test('blocking budget <= 25 s: the unpinned retry only gets the time left; none left → no retry', async ($, on) => {
  let spent = 20_000
  const h = host(on, { search: (argv) => argv.includes('--pin-session') ? { ...LOCKED, advanceMs: spent } : { stdout: S8 } })
  await submit($)
  const retry = h.searches()[1]!
  expect(retry.timeoutMs! > 0 && retry.timeoutMs! <= 5_000).toBe(true)
  spent = 25_000
  h.files.delete(`${ROOT}/pin-backoff`)  // the first submit's lock started the backoff; a backoff would skip the pin
  const r: any = await submit($, HUMAN + ' slow')
  expect(h.searches().length).toBe(3)
  expect(r.context === undefined || r.context.length === 0).toBe(true)
})

test('a pinned search stuck on the lock is killed at its share of the budget; the unpinned re-run still fits and injects', async ($, on) => {
  const h = host(on, { search: (argv) => argv.includes('--pin-session') ? { killed: true, advanceMs: 15_000 } : { stdout: S8 } })
  const r: any = await submit($)
  const [pinned, retry] = h.searches()
  expect(pinned!.timeoutMs! < 25000).toBe(true)
  expect(retry!.argv.includes('--pin-session')).toBe(false)
  expect(pinned!.timeoutMs! + retry!.timeoutMs! <= 25000).toBe(true)
  expect(r.context[0]).toBe(hinted(GC.main_8))
  expect(h.files.has(`${ROOT}/pin-backoff`)).toBe(true)
  expect(h.rows().find((x: any) => x.event === 'search')!.pin_failed).toBe(true)
})

test('a pinned search killed by a slow server (the unpinned re-run dies too) does NOT suspend pins; pinned latency is logged', async ($, on) => {
  const h = host(on, { search: () => ({ killed: true, advanceMs: 15_000 }) })
  await submit($)
  expect(h.files.has(`${ROOT}/pin-backoff`)).toBe(false)
  const h2 = h.rows().find((x: any) => x.event === 'error')!
  expect(h2.pin_failed).toBe(true)
  expect(h2.pin_ms).toBe(15_000)
})

test('render_cohort ACE_AB_CONTROL_PCT=100 → control: search + state, NO injection', async ($, on) => {
  const h = host(on, { env: { ACE_AB_CONTROL_PCT: '100' } })
  const r: any = await submit($)
  expect(h.searches().length).toBe(1)
  expect(r.context === undefined || r.context.length === 0).toBe(true)
  expect(h.state()!.task_session_id).toBe(h.pin(h.searches()[0]!))
  expect(h.rows().find((x: any) => x.event === 'search')!.render_cohort).toBe('control')
})

test('render_cohort ACE_RENDER_FULL_PCT=0 → relevance gate (S100 staircase: the top step of 10 rows)', async ($, on) => {
  const h = host(on, { env: { ACE_RENDER_FULL_PCT: '0' } })
  const r: any = await submit($)
  const ctx: string = r.context[0]
  expect(shownOf(ctx)).toBe(10)
  expect(ctx.startsWith(`<ace-patterns shown="10" of="100" agent-type="main">\n- `)).toBe(true)
  expect(h.rows().find((x: any) => x.event === 'search')!.render_cohort).toBe('budget')
})

test('item D: a self-eval request file is removed, the prompt carries only the patterns', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }),
    files: { [EVAL_REQ]: JSON.stringify({ patterns_injected: 100, avg_relevance: 0, domains: 0, tools_executed: 2, success: true }) } })
  const r: any = await submit($)
  expect(r.context).toEqual([hinted(GC.main_8)])
  expect(h.files.has(EVAL_REQ)).toBe(false)
})

// ---------- UI parity: systemMessage / sessionTitle ----------


test('notice: ONE transcript line after the prompt on success, an [ACE] error line on failure', async ($, on) => {
  let fail = false
  const h = host(on, { search: () => fail ? { exitCode: 1, stdout: '', stderr: 'boom' } : { stdout: S8 } })
  await submit($)
  expect(h.logs.some(l => /^ACE · 6 of 8 patterns · budget/.test(l))).toBe(true)
  expect(h.logs.every(l => !l.includes('\n'))).toBe(true)  // $.ui.log is one line
  fail = true
  await submit($, HUMAN + ' fail')
  expect(h.logs.some(l => /^(❌|⚠️|⏱️) \[ACE\]/.test(l))).toBe(true)
})

test('sessionTitle via classic.UserPromptSubmit, only when the session has no title yet', async ($, on) => {
  host(on)
  await submit($)
  const c: any = await ($ as any).classic.UserPromptSubmit({ prompt: HUMAN, session_id: SID })
  expect(/^ACE( low| ready)? · /.test(c.sessionTitle)).toBe(true)
  const c2: any = await ($ as any).classic.UserPromptSubmit({ prompt: HUMAN, session_id: SID, session_title: 'my title' })
  expect(c2.sessionTitle).toBe(undefined)
})

// ---------- malformed input never wedges the hooks worker ----------

test('pyLoads rejects malformed JSON, and never spins', () => {
  for (const bad of MALFORMED) {
    let threw = false
    try { pyLoads(bad) } catch { threw = true }
    expect([bad, threw]).toEqual([bad, true])
  }
  expect(pyLoads('{"a": [1, {"b": "c\\"d"}], "e": null}').a[1].b).toBe('c"d')
})

test('a project settings file with a trailing comma: ACE stays out, as Python get_context returns None', async ($, on) => {
  const h = host(on, { files: { [`${CWD}/.claude/settings.json`]: '{"projectId": "prj_t",}' } })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
  await submit($)
  expect(h.searches().length).toBe(0)
})

test('cut-off ace-cli stdout: search fails cleanly, the task stays anchored', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: '{"similar_patterns": [{"id": "abc' }) })
  const r: any = await submit($)
  expect(r.context === undefined || r.context.length === 0).toBe(true)
  expect(h.rows().find((x: any) => x.event === 'error')!.error).toBe('json_parse_failed')
  expect(h.state()!.task_session_id).toBeDefined()
})

// ---------- prompts into a running turn ----------

test('a prompt typed mid-turn leaves the running task alone: it still learns with its anchor and all its tools', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await mainTask($, h)
  const before = h.state()!
  const r: any = await $.prompt.submit({ text: SECOND, wait: false, origin: { kind: 'composer' }, turnId: 't1' } as any)
  expect(r.context === undefined || r.context.length === 0).toBe(true)  // 8.4.12: every admitted row is already visible: no new block (the prompt still goes through)
  expect(h.state()).toEqual(before)
  await $.tool.call({ tool: 'Bash', command: 'after the prompt' } as any)
  await done($)
  expect(h.learns().length).toBe(1)
  const t = h.trace(h.learns()[0]!)
  expect(t.task).toBe('User request: ' + HUMAN)
  expect(t.session_id).toBe(before.task_session_id)
  expect(t.trajectory.length).toBe(3)
})

test('a mid-turn prompt that then runs as its own turn becomes its own task, with its own pin and credit', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await mainTask($, h)
  await $.prompt.submit({ text: SECOND, wait: true, origin: { kind: 'composer' }, turnId: 't1' } as any)
  const pin2 = h.pin(h.searches()[1]!)!
  await done($)
  await $.turn.start({ text: SECOND, turnId: 't2' } as any)
  expect(h.state()!.task_session_id).toBe(pin2)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/z.py', old_string: 'a', new_string: 'b' } as any)
  await $.turn.complete({ answer: 'two', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' } as any)
  expect(h.learns().length).toBe(2)
  const t = h.trace(h.learns()[1]!)
  expect(t.session_id).toBe(pin2)
  expect(t.task).toBe('User request: ' + SECOND)
  expect(t.trajectory.map((x: any) => x.tool)).toEqual(['Edit'])
})

test('a machine prompt delivered into a running turn does not disturb the human prompt waiting for its turn', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($)
  await $.prompt.submit({ text: '<task-notification>done</task-notification>', wait: false, origin: { kind: 'task-notification' }, turnId: 't0' } as any)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($)
  expect(h.learns().length).toBe(1)
})

// ---------- slash commands ----------

test('a slash command with arguments gets search, context and learn; the arguments are the query', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const args = 'build the login page with oauth support'
  const r: any = await cmd($, 'feature-dev', args)
  expect(h.searches().length).toBe(1)
  expect(h.searches()[0]!.stdin).toBe(args)
  expect(r.context[0]).toBe(hinted(GC.main_8))
  await $.turn.start({ text: 'skill body', turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($)
  expect(h.learns().length).toBe(1)
  expect(h.trace(h.learns()[0]!).task).toBe(`User request: /feature-dev ${args}`)
})

test('ACE commands, commands without arguments and session built-ins stay out', async ($, on) => {
  const h = host(on)
  await cmd($, 'ace-learn', 'capture what we learned about the render')
  await cmd($, 'ace-status', 'for this project and that one')
  await cmd($, 'feature-dev', '')
  await cmd($, 'compact', 'focus on the mod work and the open review')
  await cmd($, 'model', 'claude-sonnet-with-a-long-argument')
  expect(h.searches().length).toBe(0)
})

test('8.1.0 audit: an engine stdout with a core log line before the JSON is still a lib search (no CLI fallback)', async ($, on) => {
  const h = host(on, { files: { [`${PROOT}/engine/search.js`]: '' }, engine: () => ({ stdout: 'ℹ Cache hit (SQLite)\n' + S8 }) })
  await submit($)
  expect(h.searches().length).toBe(0)
  expect(h.rows().find((r: any) => r.event === 'search')?.engine).toBe('lib')
})

// round 6 item 7: the prompt that waits for its turn is kept as a prefix hash (only compared at turn.start), never as text
test('a mid-turn prompt waits on disk as a prefix hash, not as text; its turn still finds it', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await mainTask($, h)
  await $.prompt.submit({ text: SECOND, wait: true, origin: { kind: 'composer' }, turnId: 't1' } as any)
  expect(h.files.has(`${SDIR}/mod-pending-main.json`)).toBe(false)  // Round 10 / L2: the hash format has its own name (8.3.0 reads only the old one)
  const pend = h.files.get(`${SDIR}/mod-pending-main.v2.json`)!
  // no raw text field; the embedded task state keeps the request (redacted on write, F14): the deferred task needs it as its task
  expect(['text' in JSON.parse(pend), typeof JSON.parse(pend).head, JSON.parse(JSON.parse(pend).state).user_prompt]).toEqual([false, 'string', SECOND])
  const pin2 = h.pin(h.searches()[1]!)!
  await done($)
  await $.turn.start({ text: 'Earlier context.\n' + SECOND, turnId: 't2' } as any)   // the prompt not at the start of the turn text
  expect(h.state()!.task_session_id).toBe(pin2)
})
