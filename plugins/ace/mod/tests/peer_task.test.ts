// ACE mod suite, P1 / P3: a message from another session that OPENS a turn is a learned machine task WITH a search, whatever isMeta says (the host sets
// isMeta on every prompt the person does not see as typed); a mid-turn one changes nothing. Its work gate stays today's machine gate. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, HUMAN, PRJ, ROOT, SDIR, SID, UUID4, done, dsSearches, host, settle, spawn, submit, until } from './helpers.ts'
import { sha256Hex } from '../lib/cohort.ts'
import { PARTIAL_TRACES_FILE, USER_MESSAGES_FILE, switchFileFor } from '../lib/cohort.ts'
import { agentFrom, jobText, notificationIds } from '../io/continuation.ts'
import { expectLinear } from './timing.ts'

const LAUNCH = `${SDIR}/launches.json`
const launches = (h: any) => JSON.parse(h.files.get(LAUNCH) ?? '{}')
const note = (o: { tu?: string; task?: string; agent?: string; status?: string; summary?: string } = {}) => '<task-notification>\n'
  + `<task-id>${o.task ?? 'b7x2k9q1'}</task-id>\n` + (o.tu ? `<tool-use-id>${o.tu}</tool-use-id>\n` : '') + (o.agent ? `<agent-id>${o.agent}</agent-id>\n` : '')
  + '<output-file>/tmp/b7x2k9q1.output</output-file>\n' + `<status>${o.status ?? 'completed'}</status>\n`
  + `<summary>${o.summary ?? 'Background command "npm test" completed (exit code 0)'}</summary>\n</task-notification>`
const JOB = 'Woken by: a notification (completed)'  // a closed word, never the summary (was the summary + status)
const INNER = 'please probe the nuc over ssh and fix the broken unit file there'
const PEER = `<cross-session-message from="bridge:session_x" from-name="Peer">${INNER}</cross-session-message>`
const REPORT = (from = 'agent-1') => `<agent-message from="${from}">Done: ported the matcher to TypeScript.\nDetails follow on the next lines.</agent-message>`
const CORR = 'no, use the other file instead please'
const UM_ON = { [`${ROOT}/${switchFileFor(USER_MESSAGES_FILE, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }), '/home/u/.config/ace/config.json': JSON.stringify({ userMessages: true }) }
const rowsOf = (h: any, ...ev: string[]) => h.rows().filter((r: any) => ev.includes(r.event))
const turnEnds = (h: any) => rowsOf(h, 'turn_end').filter((r: any) => r.agent_id === null)
const traces = (h: any) => h.learns().map((l: any) => h.trace(l))
const mk = (on: any, o: any = {}) => host(on, { search: () => ({ stdout: S8 }), ...o })
const meta = ($: any, text: string, kind: string, extra: any = {}) => $.prompt.submit({ text, wait: false, origin: { kind }, isMeta: true, ...extra } as any)
const bash = ($: any, command: string, extra: any = {}) => $.tool.call({ tool: 'Bash', command, ...extra } as any)
const read = ($: any, file = '/proj/README.md') => $.tool.call({ tool: 'Read', file_path: file } as any)
const work = async ($: any, tag = 's') => { for (let i = 0; i < 3; i++) await bash($, `${tag} step ${i}`) }
const complete = ($: any, turnId: string, o: any = {}) => $.turn.complete({ answer: 'checked', durationMs: 5, isAborted: false, turnId, reason: 'answer', ...o } as any)
// a typed main task that launches a background Bash (tool_use_id toolu_bg1) and is learned
async function launched($: any, h: any, tu = 'toolu_bg1') {
  await submit($)
  const id = h.state()!.task_session_id
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await bash($, 'npm test &', { tool_use_id: tu })
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($)
  await settle(h)
  return id
}
// a second background job of the SAME (already learned) task: its launch entry as a call of that task would have written it
function launchAgain(h: any, first: string, tu: string) {
  const d = launches(h)
  d.tools[tu] = { task_session_id: first, key: 'main', tool: 'Bash' }
  h.put(LAUNCH, JSON.stringify(d))
}
// a notification turn: opened, worked, completed
async function stretch($: any, text: string, turnId: string, w: ($: any) => Promise<unknown> = work, kind = 'task-notification') {
  await $.prompt.submit({ text, wait: false, origin: { kind } } as any)
  await $.turn.start({ text, turnId } as any)
  await w($)
  await complete($, turnId)
}

// ---------- P1 ----------
test('P1 a message from another session that opens a turn (isMeta true): a learned machine task WITH a search, its own stripped body as the task, no person messages', async ($, on) => {
  const h = mk(on, { files: UM_ON })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await submit($); await $.turn.start({ text: HUMAN, turnId: 't0' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  h.advance(100); await $.prompt.submit({ text: CORR, wait: false, origin: { kind: 'composer' }, turnId: 't0' } as any)  // typed, never delivered: queued
  await done($); await settle(h)
  const searched = h.searches().length
  await meta($, PEER, 'peer')
  expect(h.searches().length).toBe(searched + 1)
  expect(h.searches().at(-1)!.stdin).toBe(INNER)
  const st = h.state()!
  expect([st.task_origin, st.user_prompt, 'continuation_of' in st]).toEqual(['peer', INNER, false])
  await $.turn.start({ text: PEER, turnId: 't1' } as any)
  await bash($, 'ssh nuc systemctl status x')  // today's machine gate: one Bash is enough
  await complete($, 't1'); await settle(h, 2)
  const t = traces(h)[1]
  expect([t.task, t.task_origin, 'user_messages' in t, 'continuation_of' in t]).toEqual(['User request: ' + INNER, 'peer', false, false])
  expect(h.files.get(`${SDIR}/user-messages-queue.json`) ?? '').toContain(CORR)  // still queued for the person's next task
  expect(turnEnds(h).at(-1)).toMatchObject({ attached: 'own', task_session_id: st.task_session_id })
})

// ---------- P3 ----------
test('P3 a mid-turn peer message changes nothing: still counted, binds nothing', async ($, on) => {
  const h = mk(on)
  await submit($); const st = h.files.get(`${SDIR}/patterns-used-main.json`)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  const n = h.searches().length
  await meta($, PEER, 'peer', { turnId: 't1' })
  expect([h.searches().length, h.files.get(`${SDIR}/patterns-used-main.json`) === st]).toEqual([n, true])
  expect(rowsOf(h, 'user_message_check').length).toBe(1)
})


// ---------- F2: a learned-kind machine prompt never replaces a person's task ----------
const PT_ON = { [`${ROOT}/${switchFileFor(PARTIAL_TRACES_FILE, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }), '/home/u/.config/ace/config.json': JSON.stringify({ partialTraces: true }) }
for (const [gate, files] of [['open', PT_ON], ['closed', {}]] as const)
  test(`F2 a peer message (isMeta) while a typed task is deferred, partial-trace gate ${gate}: the typed task's state is untouched and is the one learned`, async ($, on) => {
    const h = mk(on, { files })
    await submit($); const typed = h.state()!.task_session_id
    await $.turn.start({ text: HUMAN, turnId: 't0' } as any)
    await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
    await ($ as any).classic.Stop({ session_id: SID, background_tasks: [{ type: 'subagent', status: 'running' }] })
    await complete($, 't0')
    const before = h.files.get(`${SDIR}/patterns-used-main.json`)
    const searched = h.searches().length
    await meta($, PEER, 'peer')
    expect([h.files.get(`${SDIR}/patterns-used-main.json`) === before, h.searches().length]).toEqual([true, searched])
    expect(rowsOf(h, 'search_skipped').at(-1)).toMatchObject({ reason: 'deferred_task_pending', origin: 'peer' })
    await $.turn.start({ text: PEER, turnId: 't1' } as any)
    await bash($, 'ssh nuc systemctl status x')
    await complete($, 't1'); await settle(h)
    expect(h.learns().length).toBe(1)
    const t = traces(h)[0]
    expect([t.session_id, t.task, 'task_origin' in t]).toEqual([typed, 'User request: ' + HUMAN, false])
  })
test('F2 a peer message while a typed task\'s state is open (its turn never ended): not overwritten, skipped human_task_open', async ($, on) => {
  const h = mk(on)
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't0' } as any)  // its turn.complete never comes (a reload, a crash)
  const before = h.files.get(`${SDIR}/patterns-used-main.json`)
  await meta($, PEER, 'peer')
  expect(h.files.get(`${SDIR}/patterns-used-main.json`)).toBe(before)
  expect(rowsOf(h, 'search_skipped').at(-1)).toMatchObject({ reason: 'human_task_open', origin: 'peer' })
})

// ---------- review round 2 (accepted limits, pinned) ----------
test('R2-3b a peer message while a typed task\'s state is left open: skipped human_task_open; its turn\'s tool calls stay with the typed task (open_state)', async ($, on) => {
  const h = mk(on)
  await submit($); const typed = h.state()!.task_session_id
  await $.turn.start({ text: HUMAN, turnId: 't0' } as any)  // never completed
  await meta($, PEER, 'peer')
  await $.turn.start({ text: PEER, turnId: 't1' } as any)
  await bash($, 'ssh nuc systemctl status x')
  await complete($, 't1')
  expect(h.state()!.task_session_id).toBe(typed)
  expect(h.files.get(`${SDIR}/mod-tools-main.jsonl`) ?? '').toContain('ssh nuc systemctl status x')
  expect(rowsOf(h, 'turn_end').at(-1)).toMatchObject({ attached: 'open_state', task_session_id: typed })
})
// ---------- review round 3: a machine task closed by a peer message is learned as it stands (a partial trace), then the new peer task starts ----------
let ridN = 0
const distinct = () => ({ stdout: JSON.stringify({ ...JSON.parse(S8), retrieval_id: `aaaaaaaa-0000-4000-8000-${String(++ridN).padStart(12, '0')}` }) })
const PEER2 = PEER.replace('probe the nuc', 'restart the nuc')
const closedRows = (h: any) => rowsOf(h, 'machine_task_closed_by_peer')
test('R3 two peer messages in succession, the first deferred with its sub-agent still running: two traces, the first partial with its own steps and search; its sub-agent later names it', async ($, on) => {
  const h = mk(on, { files: PT_ON, search: distinct })
  await meta($, PEER, 'peer'); const first = h.state()!.task_session_id, rid1 = h.state()!.retrieval_id
  await $.turn.start({ text: PEER, turnId: 't0' } as any)
  await spawn($, 'review the domain shift python port for parity bugs')   // agent-1, launched by the first peer task
  await bash($, 'ssh nuc probe the unit')
  await ($ as any).classic.Stop({ session_id: SID, background_tasks: [{ type: 'subagent', status: 'running' }] })
  await complete($, 't0')
  expect(h.files.has(`${SDIR}/learn-deferred`)).toBe(true)
  const n = h.searches().length
  await meta($, PEER2, 'peer')
  await settle(h)
  const second = h.state()!.task_session_id, rid2 = h.state()!.retrieval_id
  expect([second === first, h.state()!.task_origin, h.searches().length, rid2 === rid1]).toEqual([false, 'peer', n + 1, false])
  expect(h.learns().length).toBe(1)
  const a = traces(h)[0]
  expect([a.session_id, a.partial_deferred, a.retrieval_id, a.task, a.task_origin, a.playbook_used.length > 0]).toEqual([first, true, rid1, 'User request: ' + INNER, 'peer', true])
  expect('success' in a.result).toBe(false)
  expect(closedRows(h).map((r: any) => [r.was, r.task_session_id, r.tools, r.sent, r.why])).toEqual([['deferred', first, 1, true, undefined]])
  expect(rowsOf(h, 'task_replaced').length).toBe(0)
  await $.turn.start({ text: PEER2, turnId: 't1' } as any)
  await bash($, 'ssh nuc restart the unit')
  await complete($, 't1'); await settle(h, 2)
  const b = traces(h)[1]
  expect([b.session_id, b.retrieval_id, 'partial_deferred' in b, b.task]).toEqual([second, rid2, false, 'User request: ' + INNER.replace('probe the nuc', 'restart the nuc')])
  expect([JSON.stringify(a.trajectory).includes('restart'), JSON.stringify(b.trajectory).includes('probe the unit')]).toEqual([false, false])
  // the first task was sent: its sub-agent's later notification names it
  await stretch($, note({ task: 'agent-1', summary: 'Agent "review" finished' }), 'n1')
  await settle(h, 3)
  expect(traces(h).at(-1).continuation_of).toEqual({ task_session_id: first, seq: 1 })
  expect(closedRows(h).length).toBe(1)
})
test('R3 the same for an OPEN machine task state (its turn never ended): learned as a partial trace, was open', async ($, on) => {
  const h = mk(on, { files: PT_ON, search: distinct })
  await meta($, PEER, 'peer'); const first = h.state()!.task_session_id
  await $.turn.start({ text: PEER, turnId: 't0' } as any)
  await bash($, 'ssh nuc probe the unit')  // its turn.complete never comes
  await meta($, PEER2, 'peer')
  await settle(h)
  expect([h.learns().length, traces(h)[0].session_id, traces(h)[0].partial_deferred]).toEqual([1, first, true])
  expect(closedRows(h).map((r: any) => [r.was, r.task_session_id, r.tools, r.sent, r.why])).toEqual([['open', first, 1, true, undefined]])
  expect(h.state()!.task_session_id === first).toBe(false)
  expect('success' in traces(h)[0].result).toBe(false)  // absent, not null or false: the server reads "outcome unknown" from the missing boolean
})
// partial-trace capability off: the existing code has no other shape for an unfinished task (a normal trace would claim an outcome), so it is replaced as before; the row still counts it
test('R3 with the partial-trace capability off: the machine task is replaced as before (nothing sent), the row counts it', async ($, on) => {
  const h = mk(on)
  await meta($, PEER, 'peer'); const first = h.state()!.task_session_id
  await $.turn.start({ text: PEER, turnId: 't0' } as any)
  await bash($, 'ssh nuc systemctl status x')
  await ($ as any).classic.Stop({ session_id: SID, background_tasks: [{ type: 'subagent', status: 'running' }] })
  await complete($, 't0')
  await meta($, PEER2, 'peer')
  expect([h.state()!.task_session_id === first, h.files.has(`${SDIR}/learn-deferred`), h.learns().length]).toEqual([false, false, 0])
  expect(rowsOf(h, 'task_replaced').map((r: any) => r.task_session_id)).toEqual([first])
  expect(closedRows(h).map((r: any) => [r.was, r.task_session_id, r.sent, r.why])).toEqual([['deferred', first, false, 'not_announced']])  // the gate's own word: the server did not announce partial_traces
})

// ---------- review round 6: closeMachineTask cases ----------
test('R6-3a an OPEN machine task with 0 tool calls: not sent to the partial learn, row sent false why no_work, no skip noise', async ($, on) => {
  const h = mk(on, { files: PT_ON, search: distinct })
  await meta($, PEER, 'peer'); const first = h.state()!.task_session_id
  await $.turn.start({ text: PEER, turnId: 't0' } as any)  // nothing done yet
  await meta($, PEER2, 'peer')
  await until('the closed-by-peer row (no learn follows)', () => closedRows(h).length > 0)
  expect(h.learns().length).toBe(0)
  expect(closedRows(h).map((r: any) => [r.was, r.task_session_id, r.tools, r.sent, r.why])).toEqual([['open', first, 0, false, 'no_work']])
  expect(rowsOf(h, 'partial_trace_skipped', 'learn_skipped').length).toBe(0)
  expect(h.state()!.task_origin).toBe('peer')
})
test('R6-3b the partial learn throws: the row is still written (sent false, why error) and the new task starts', async ($, on) => {
  const h = mk(on, { files: PT_ON, search: distinct, beforeWrite: async (p: string) => { if (p.includes('/tmp/ace-trace-')) throw new Error('disk full') } })
  await meta($, PEER, 'peer'); const first = h.state()!.task_session_id
  await $.turn.start({ text: PEER, turnId: 't0' } as any)
  await bash($, 'ssh nuc probe the unit')
  await meta($, PEER2, 'peer')
  expect(closedRows(h).map((r: any) => [r.was, r.task_session_id, r.sent, r.why])).toEqual([['open', first, false, 'error']])
  expect([h.state()!.task_session_id === first, h.state()!.task_origin, h.state()!.user_prompt]).toEqual([false, 'peer', INNER.replace('probe the nuc', 'restart the nuc')])
})
test('R6-3c a partial learn that is PARKED (held token) is queued: row sent true why parked, and it is marked sent for the launch record', async ($, on) => {
  const cfg = JSON.stringify({ partialTraces: true })
  const h = mk(on, { search: distinct, files: { ...PT_ON, '/home/u/.config/ace/config.json': cfg, [`${ROOT}/auth-rejected`]: sha256Hex(cfg) } })
  await meta($, PEER, 'peer'); const first = h.state()!.task_session_id
  await $.turn.start({ text: PEER, turnId: 't0' } as any)
  await bash($, 'ssh nuc probe the unit')
  await meta($, PEER2, 'peer')
  expect(rowsOf(h, 'learn_parked').length).toBe(1)
  expect(closedRows(h).map((r: any) => [r.task_session_id, r.sent, r.why])).toEqual([[first, true, 'parked']])
  expect(JSON.parse(h.files.get(`${SDIR}/launches.json`) ?? '{}').sent?.[first]).toBe(1)
})
test('R6-3c a partial learn that is SKIPPED (no substantial work): row sent false why skipped', async ($, on) => {
  const h = mk(on, { files: PT_ON, search: distinct })
  await meta($, PEER, 'peer'); const first = h.state()!.task_session_id
  await $.turn.start({ text: PEER, turnId: 't0' } as any)
  await $.tool.call({ tool: 'Read', file_path: '/proj/README.md' } as any)
  await meta($, PEER2, 'peer')
  expect(closedRows(h).map((r: any) => [r.task_session_id, r.tools, r.sent, r.why])).toEqual([[first, 1, false, 'skipped']])
})
test('R6-3d a deferral on disk that names ANOTHER task: no stored answer of that task goes with the learn; row why anchor_mismatch', async ($, on) => {
  const h = mk(on, { files: PT_ON, search: distinct })
  await meta($, PEER, 'peer'); const first = h.state()!.task_session_id
  await $.turn.start({ text: PEER, turnId: 't0' } as any)
  await bash($, 'ssh nuc probe the unit')
  h.put(`${SDIR}/learn-deferred`, 'aaaaaaaa-0000-4000-8000-0000000000ff')
  h.put(`${SDIR}/learn-deferred-answer.json`, JSON.stringify({ task_session_id: 'aaaaaaaa-0000-4000-8000-0000000000ff', answer: 'STORED_ANSWER_OF_B', at: 1 }))
  await meta($, PEER2, 'peer'); await settle(h)
  expect(closedRows(h).map((r: any) => [r.was, r.task_session_id, r.sent, r.why, r.anchor_mismatch])).toEqual([['open', first, true, undefined, true]])  // why = the learn's real outcome
  expect(JSON.stringify(traces(h)[0])).not.toContain('STORED_ANSWER_OF_B')
  // closeMachineTask leaves that other deferral; the new prompt's path then clears every deferral (handlers/prompt.ts clearDeferred), as before
  expect([h.files.has(`${SDIR}/learn-deferred`), h.files.has(`${SDIR}/learn-deferred-answer.json`)]).toEqual([false, false])
})

// ---------- review round 6: missing tests (expected to pass) ----------
test('R6-4 a person\'s pending vote, queued typed text and last-main-applied.json are byte-identical after a machine task was closed by a peer', async ($, on) => {
  const h = mk(on, { search: distinct, files: { ...PT_ON, ...UM_ON, '/home/u/.config/ace/config.json': JSON.stringify({ partialTraces: true, userMessages: true }) } })
  await submit($); await $.turn.start({ text: HUMAN, turnId: 'tp' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  h.advance(100); await $.prompt.submit({ text: 'no, use the other file instead please', wait: false, origin: { kind: 'composer' }, turnId: 'tp' } as any)
  await complete($, 'tp'); await settle(h)
  h.put(`${SDIR}/pending-downvote.json`, '{"applied_log_ids": [7], "at": 1800000000}')
  const files = [`${SDIR}/pending-downvote.json`, `${SDIR}/user-messages-queue.json`, `${SDIR}/last-main-applied.json`]
  const before = files.map(f => h.files.get(f))
  expect(before.every(Boolean)).toBe(true)
  await meta($, PEER, 'peer'); await $.turn.start({ text: PEER, turnId: 't0' } as any); await bash($, 'ssh nuc probe the unit')
  await meta($, PEER2, 'peer'); await settle(h, 2)
  expect(closedRows(h).length).toBe(1)
  expect(files.map(f => h.files.get(f))).toEqual(before)
})
test('R6-4 a mid-turn peer message closes nothing', async ($, on) => {
  const h = mk(on, { files: PT_ON, search: distinct })
  await meta($, PEER, 'peer'); const st = h.files.get(`${SDIR}/patterns-used-main.json`)
  await $.turn.start({ text: PEER, turnId: 't0' } as any); await bash($, 'ssh nuc probe the unit')
  await meta($, PEER2, 'peer', { turnId: 't0' })
  expect([closedRows(h).length, h.learns().length, h.files.get(`${SDIR}/patterns-used-main.json`) === st]).toEqual([0, 0, true])
})
// today: a machine STRETCH (M1 / P2) is a machine task like any other: closed by a peer, it is learned as it stands (partial, its own gate) with the
// capability on; with it off it is replaced unlearned (pinned and reported, not changed without a ruling)
for (const [what, defer] of [['open', false], ['deferred', true]] as const)
  test(`R6-4 a machine STRETCH state that is ${what} when a peer message opens a turn: learned as a partial trace (capability on)`, async ($, on) => {
    const h = mk(on, { files: PT_ON, search: distinct })
    await $.prompt.submit({ text: note(), wait: false, origin: { kind: 'task-notification' } } as any)
    const stretchId = h.state()!.task_session_id
    await $.turn.start({ text: note(), turnId: 'n1' } as any)
    await work($)
    if (defer) { await ($ as any).classic.Stop({ session_id: SID, background_tasks: [{ type: 'subagent', status: 'running' }] }); await complete($, 'n1') }
    await meta($, PEER2, 'peer'); await settle(h)
    const t = traces(h)[0]
    expect([t?.session_id, t?.task_origin, t?.partial_deferred, 'success' in (t?.result ?? {})]).toEqual([stretchId, 'task-notification', true, false])
    expect(closedRows(h).map((r: any) => [r.was, r.sent])).toEqual([[what, true]])
  })
test('R6-4 a machine STRETCH closed by a peer with the capability OFF: replaced unlearned (pinned; reported)', async ($, on) => {
  const h = mk(on, { search: distinct })
  await $.prompt.submit({ text: note(), wait: false, origin: { kind: 'task-notification' } } as any)
  const stretchId = h.state()!.task_session_id
  await $.turn.start({ text: note(), turnId: 'n1' } as any)
  await work($)
  await meta($, PEER2, 'peer')
  expect([h.learns().length, h.state()!.task_session_id === stretchId]).toEqual([0, false])
  expect(closedRows(h).map((r: any) => [r.task_session_id, r.sent, r.why])).toEqual([[stretchId, false, 'not_announced']])
})

// ---------- review round 7 ----------
test('R7-1 a one-call machine STRETCH closed by a peer message: no trace, row sent false why below_gate', async ($, on) => {
  const h = mk(on, { files: PT_ON, search: distinct })
  await $.prompt.submit({ text: note(), wait: false, origin: { kind: 'task-notification' } } as any)
  const stretchId = h.state()!.task_session_id
  await $.turn.start({ text: note(), turnId: 'n1' } as any)
  await bash($, 'one call')
  await meta($, PEER2, 'peer'); await until('the closed-by-peer row (no trace follows)', () => closedRows(h).length > 0)
  expect(h.learns().length).toBe(0)
  expect(closedRows(h).map((r: any) => [r.task_session_id, r.sent, r.why])).toEqual([[stretchId, false, 'below_gate']])
})
test('R7-1 a stretch with 3 calls incl. one Bash closed by a peer message: a partial trace, sent true', async ($, on) => {
  const h = mk(on, { files: PT_ON, search: distinct })
  await $.prompt.submit({ text: note(), wait: false, origin: { kind: 'task-notification' } } as any)
  await $.turn.start({ text: note(), turnId: 'n1' } as any)
  await $.tool.call({ tool: 'Read', file_path: '/proj/a' } as any); await $.tool.call({ tool: 'Read', file_path: '/proj/b' } as any); await bash($, 'fix it')
  await meta($, PEER2, 'peer'); await settle(h)
  expect([h.learns().length, traces(h)[0].partial_deferred]).toEqual([1, true])
  expect(closedRows(h).map((r: any) => [r.sent, r.why])).toEqual([[true, undefined]])
})
const HELD_FILES = () => { const cfg = JSON.stringify({ partialTraces: true }); return { ...PT_ON, '/home/u/.config/ace/config.json': cfg, [`${ROOT}/auth-rejected`]: sha256Hex(cfg) } }
test('R7-2 auth held and the queue writes NO entry (exit 0): not marked sent, row why not_sent', async ($, on) => {
  const h = mk(on, { search: distinct, files: HELD_FILES(), queueDrop: true })
  await meta($, PEER, 'peer'); const first = h.state()!.task_session_id
  await $.turn.start({ text: PEER, turnId: 't0' } as any); await bash($, 'ssh nuc probe the unit')
  await meta($, PEER2, 'peer')
  expect(closedRows(h).map((r: any) => [r.task_session_id, r.sent, r.why])).toEqual([[first, false, 'not_sent']])
  expect(JSON.parse(h.files.get(`${SDIR}/launches.json`) ?? '{}').sent?.[first]).toBe(undefined)
})
test('R7-7 no Python for the launcher: row sent false why no_python', async ($, on) => {
  const h = mk(on, { files: PT_ON, search: distinct, noPython: true })
  await meta($, PEER, 'peer'); const first = h.state()!.task_session_id
  await $.turn.start({ text: PEER, turnId: 't0' } as any); await bash($, 'ssh nuc probe the unit')
  await meta($, PEER2, 'peer')
  expect(closedRows(h).map((r: any) => [r.task_session_id, r.sent, r.why])).toEqual([[first, false, 'no_python']])
})

// ---------- review round 8: the closed-by-peer row names the learn's real skip reason ----------
test('R8 a stretch with 3 calls incl. a Bash but an EMPTY task text closed by a peer message: why is the real reason (trivial_task), not below_gate', async ($, on) => {
  const h = mk(on, { files: PT_ON, search: distinct })
  const EMPTY = '<task-notification></task-notification>'  // no summary, no status, nothing left after the wrapper: the stretch has no task text
  await $.prompt.submit({ text: EMPTY, wait: false, origin: { kind: 'task-notification' } } as any)
  const stretchId = h.state()!.task_session_id
  expect(h.state()!.user_prompt ?? '').toBe('')
  await $.turn.start({ text: EMPTY, turnId: 'n1' } as any)
  await work($)
  await meta($, PEER2, 'peer'); await until('the closed-by-peer row (no trace follows)', () => closedRows(h).length > 0)
  expect(h.learns().length).toBe(0)
  expect(closedRows(h).map((r: any) => [r.task_session_id, r.sent, r.why])).toEqual([[stretchId, false, 'trivial_task']])
})
test('R8 a non-stretch machine task skipped at its gate: why skipped plus skip_reason', async ($, on) => {
  const h = mk(on, { files: PT_ON, search: distinct })
  await meta($, PEER, 'peer'); const first = h.state()!.task_session_id
  await $.turn.start({ text: PEER, turnId: 't0' } as any)
  await $.tool.call({ tool: 'Read', file_path: '/proj/README.md' } as any)
  await meta($, PEER2, 'peer')
  expect(closedRows(h).map((r: any) => [r.task_session_id, r.sent, r.why, r.skip_reason])).toEqual([[first, false, 'skipped', 'no_substantial_work']])
})
