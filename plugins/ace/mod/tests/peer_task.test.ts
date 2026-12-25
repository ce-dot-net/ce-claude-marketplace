// ACE mod suite, P1 / P3: a message from another session that OPENS a turn is a learned machine task WITH a search, whatever isMeta says (the host sets
// isMeta on every prompt the person does not see as typed); a mid-turn one changes nothing. Its work gate stays today's machine gate. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, HUMAN, PRJ, ROOT, SDIR, SID, UUID4, done, dsSearches, host, settle, spawn, submit } from './helpers.ts'
import { PARTIAL_TRACES_FILE, USER_MESSAGES_FILE, switchFileFor } from '../lib/cohort.ts'
import { agentFrom, jobText, notificationIds } from '../io/continuation.ts'
import { expectLinear } from './timing.ts'

const LAUNCH = `${SDIR}/launches.json`
const launches = (h: any) => JSON.parse(h.files.get(LAUNCH) ?? '{}')
const note = (o: { tu?: string; task?: string; agent?: string; status?: string; summary?: string } = {}) => '<task-notification>\n'
  + `<task-id>${o.task ?? 'b7x2k9q1'}</task-id>\n` + (o.tu ? `<tool-use-id>${o.tu}</tool-use-id>\n` : '') + (o.agent ? `<agent-id>${o.agent}</agent-id>\n` : '')
  + '<output-file>/tmp/b7x2k9q1.output</output-file>\n' + `<status>${o.status ?? 'completed'}</status>\n`
  + `<summary>${o.summary ?? 'Background command "npm test" completed (exit code 0)'}</summary>\n</task-notification>`
const JOB = 'Background command "npm test" completed (exit code 0) (completed)'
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
// today: a machine task's open or deferred state is no person's task, so a learned-kind machine prompt replaces it (task_replaced, a new searched task)
test('R2-3c a peer message while the OPEN state is itself a machine task: it replaces it (task_replaced), a new searched peer task', async ($, on) => {
  const h = mk(on)
  await meta($, PEER, 'peer'); const first = h.state()!.task_session_id
  await $.turn.start({ text: PEER, turnId: 't0' } as any)  // never completed
  const n = h.searches().length
  await meta($, PEER.replace('probe the nuc', 'restart the nuc'), 'peer')
  expect([h.state()!.task_session_id === first, h.state()!.task_origin, h.searches().length]).toEqual([false, 'peer', n + 1])
  expect(rowsOf(h, 'task_replaced').map((r: any) => [r.by, r.task_session_id])).toEqual([['human_prompt', first]])
})
test('R2-3c a peer message while a DEFERRED machine task waits: it replaces it, the deferral is dropped (the old task is not learned)', async ($, on) => {
  const h = mk(on)
  await meta($, PEER, 'peer'); const first = h.state()!.task_session_id
  await $.turn.start({ text: PEER, turnId: 't0' } as any)
  await bash($, 'ssh nuc systemctl status x')
  await ($ as any).classic.Stop({ session_id: SID, background_tasks: [{ type: 'subagent', status: 'running' }] })
  await complete($, 't0')
  expect(h.files.has(`${SDIR}/learn-deferred`)).toBe(true)
  await meta($, PEER.replace('probe the nuc', 'restart the nuc'), 'peer')
  expect([h.state()!.task_session_id === first, h.files.has(`${SDIR}/learn-deferred`)]).toEqual([false, false])
  expect(rowsOf(h, 'task_replaced').map((r: any) => r.task_session_id)).toEqual([first])
  expect(h.learns().length).toBe(0)
})
