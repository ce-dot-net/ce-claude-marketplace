// ACE mod suite, wake continuation of a SUB-AGENT: woken after its task was learned (its own task notification, a reminder-only line) it continues its brief as a
// machine stretch: ONE fresh task id for the stretch (state, every log row, the trace's session_id), task_origin 'task-notification', top-level
// continuation_of { the first task's id, seq }, only the steps since the wake, nothing of the first search; learned only with >= 3 tool calls and one
// state-changing call. Plus the one text-free `turn_end` row per turn end. Pure parts: ./continuation.test.ts. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, HUMAN, PRJ, ROOT, SDIR, SID, UUID4, done, dsSearches, host, mainTask, settle, spawn, submit } from './helpers.ts'
import { USER_MESSAGES_FILE, switchFileFor } from '../lib/cohort.ts'

const BRIEF = 'review the domain shift python port for parity bugs'
const NOTE = '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command "npm test" completed (exit code 0)</summary>\n</task-notification>'
const REMIND = '<system-reminder>\nThe user opened the file /proj/x.py in the IDE.\n</system-reminder>'
const rowsOf = (h: any, ...ev: string[]) => h.rows().filter((r: any) => ev.includes(r.event))
const turnEnds = (h: any) => rowsOf(h, 'turn_end')
const traces = (h: any) => h.learns().map((l: any) => h.trace(l))
const mk = (on: any, o: any = {}) => host(on, { search: () => ({ stdout: S8 }), ...o })
// typed mid-turn texts reach a trace only with the server's announcement and the user's consent: both open here, so "no user_messages" is not vacuous
const UM_ON = { [`${ROOT}/${switchFileFor(USER_MESSAGES_FILE, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }), '/home/u/.config/ace/config.json': JSON.stringify({ userMessages: true }) }
const CORR = 'no, use the other file instead please'

// the sub-agent's first run: spawned with BRIEF, one Write, learned; returns the first task id
async function firstRun($: any, h: any, brief = BRIEF, agent = 'agent-1') {
  await spawn($, brief)
  const id = h.state(agent)!.task_session_id
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: agent } as any)
  await done($, 'first', agent)
  return id
}
const wake = ($: any, text: string, turnId = 'w1', agentId = 'agent-1') => $.turn.start({ text, turnId, agentId } as any)
const bash = ($: any, command = 'npm test', agentId: string | null = 'agent-1') => $.tool.call({ tool: 'Bash', command, ...(agentId ? { agentId } : {}) } as any)
const read = ($: any, file = '/proj/README.md', agentId = 'agent-1') => $.tool.call({ tool: 'Read', file_path: file, agentId } as any)
// a stretch that passes the machine-stretch gate: 3 calls, state-changing
const work = async ($: any, tag = 's', agentId = 'agent-1') => { for (let i = 0; i < 3; i++) await bash($, `${tag} step ${i}`, agentId) }

// ---------- S0: the rule for a trace without a search of its own ----------
// playbook_used [] and applied_log_ids [] (present), no shown_by_retrieval, no retrieval_id, no feedback: also when the woken agent's first task showed
// and used a lesson and the continuation names it again (an id of the first task leaking into the continuation's trace would show here)
test('S0 a sub-agent wake continuation sends an empty playbook and no applied ids, also when its first task showed and used lessons', async ($, on) => {
  const h = mk(on)
  await spawn($, BRIEF)
  const st0 = h.state('agent-1')!, used = (st0.pattern_ids as string[]).find(id => typeof st0.retrieval_log_ids?.[id] === 'number')!
  await bash($, `echo ${used}`)  // the first task uses the lesson
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'first', 'agent-1')
  await settle(h)
  const t1 = traces(h)[0]
  expect(t1.applied_log_ids).toContain(st0.retrieval_log_ids[used])  // precondition: the first task's trace credits it
  await wake($, NOTE)
  await bash($, `echo ${used}`)
  await work($)
  await done($, 'second', 'agent-1')
  await settle(h, 2)
  const t = traces(h)[1]
  expect(t.task_origin).toBe('task-notification')
  expect([t.playbook_used, t.applied_log_ids, 'applied_log_ids' in t]).toEqual([[], [], true])
  for (const k of ['shown_by_retrieval', 'retrieval_id', 'feedback']) expect([k, k in t]).toEqual([k, false])
})

// ---------- S1 ----------
test('S1 sub-agent woken by a notification (turn.start): ONE fresh id in state, rows and trace; machine task_origin; carried interactive / count / type; nothing of the first search', async ($, on) => {
  const h = mk(on, { files: UM_ON })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await mainTask($, h)  // a human prompt (the sub-agent's parent task), its turn t1 runs on
  h.advance(100)
  await $.prompt.submit({ text: CORR, wait: false, origin: { kind: 'composer' }, turnId: 't1' } as any)  // typed into the running main turn ...
  h.advance(100)
  await bash($, 'cat x', null)                                                                            // ... and delivered by its next step
  const first = await firstRun($, h)
  expect(h.learns().length).toBe(1)
  const searched = h.searches().length
  await wake($, NOTE)
  const st = h.state('agent-1')!
  const fresh = st.task_session_id
  expect(UUID4.test(fresh) && fresh !== first).toBe(true)
  expect([st.continuation_of, st.continuation_seq, st.task_origin, st.agent_type]).toEqual([first, 1, 'task-notification', 'general-purpose'])
  expect([st.pattern_ids, st.retrieval_id, st.retrieval_log_ids]).toEqual([[], null, {}])
  for (const k of ['shown_searches', 'rendered_context', 'pattern_contents', 'fork_of_retrieval_id']) expect(k in st).toBe(false)
  await work($)
  expect(h.searches().length).toBe(searched)  // no late search
  await done($, 'second', 'agent-1')
  expect(h.learns().length).toBe(2)
  const [t1, t2] = traces(h)
  expect(t2.session_id).toBe(fresh)
  expect(t2.task.startsWith('User request: Continuation of: ' + BRIEF + '\n\nWoken by: ')).toBe(true)
  expect(t2.task.endsWith('Woken by: a notification (completed)')).toBe(true)  // a closed word (was the notification's summary)
  expect([t2.continuation_of, t2.task_origin]).toEqual([{ task_session_id: first, seq: 1 }, 'task-notification'])
  expect(t2.trajectory.map((x: any) => x.tool)).toEqual(['Bash', 'Bash', 'Bash'])
  expect([t2.playbook_used, t2.applied_log_ids]).toEqual([[], []])
  expect([t2.agent_id, t2.agent_type, t2.conversation_id, t2.render_variant]).toEqual(['agent-1', 'general-purpose', SID, t1.render_variant])
  expect([t1.interactive, t1.human_prompt_count, t1.prompt_origin, typeof t1.parent_agent_id]).toEqual([true, 2, 'composer', 'string'])  // the prompt + the typed mid-turn text
  for (const k of ['conversation_id', 'interactive', 'human_prompt_count', 'prompt_origin', 'agent_type', 'parent_agent_id']) expect([k, t2[k]]).toEqual([k, t1[k]])
  // the EXACT key set against the normal trace of the same agent: the first search's keys (and the lesson-only stale check) gone; continuation_of and task_origin added
  const gone = ['retrieval_id', 'shown_by_retrieval', 'metadata']
  expect(gone.every(k => k in t1) && !('task_origin' in t1)).toBe(true)
  expect(Object.keys(t2).sort()).toEqual([...Object.keys(t1).filter(k => !gone.includes(k)), 'continuation_of', 'task_origin'].sort())
  for (const k of ['retrieval_id', 'shown_by_retrieval', 'applied_evidence', 'timestamp', 'feedback', 'followup', 'fork_of']) expect(k in t2).toBe(false)
  expect(rowsOf(h, 'learn_dispatched').map((r: any) => [r.task_session_id, r.continuation_seq])).toEqual([[first, undefined], [fresh, 1]])
  expect(turnEnds(h).filter((r: any) => r.agent_id === 'agent-1').map((r: any) => [r.attached, r.task_session_id, r.tools, r.continuation_seq])).toEqual([['own', first, 1, undefined], ['continuation', fresh, 3, 1]])
  expect(JSON.stringify(h.rows())).not.toContain(`"continuation_of"`)  // the first id travels in the trace and the record only
  // no person messages on the stretch: the typed text stays for the person's own task and goes with it
  expect('user_messages' in t2).toBe(false)
  await done($)
  await settle(h, 3)
  expect(traces(h)[2].user_messages.map((m: any) => m.text)).toEqual([CORR])
})

// ---------- S2 ----------
test('S2 the same when the wake comes through agent.spawn resume: continued as a stretch, not a new task', async ($, on) => {
  const h = mk(on)
  const first = await firstRun($, h)
  const r: any = await spawn($, NOTE, { resume: { agentId: 'agent-1' } })
  expect(r.seenPrompt).toBe(NOTE)
  const st = h.state('agent-1')!
  expect([st.task_session_id === first, st.continuation_of, st.continuation_seq]).toEqual([false, first, 1])
  await $.turn.start({ text: NOTE, turnId: 'w1', agentId: 'agent-1' } as any)  // the resumed run's turn.start: the state is there, nothing changes
  expect(h.state('agent-1')!.task_session_id).toBe(st.task_session_id)
  await work($)
  await done($, 'second', 'agent-1')
  expect(h.searches().length).toBe(1)
  const t2 = traces(h)[1]
  expect([t2.session_id, t2.continuation_of]).toEqual([st.task_session_id, { task_session_id: first, seq: 1 }])
  expect(t2.task.startsWith('User request: Continuation of: ' + BRIEF)).toBe(true)
})

// ---------- S3 after a reload ----------
let reloaded: Record<string, string> = {}
let reloadedFirst = ''
test('S3 part 1: a sub-agent learned; the module memory ends with this test', async ($, on) => {
  const h = mk(on)
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await submit($)
  await spawn($, BRIEF, { subagentType: 'Explore' })
  reloadedFirst = h.state('agent-1')!.task_session_id
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'first', 'agent-1')
  reloaded = Object.fromEntries(h.files)
  // part 1 itself shows what the reload relies on: the sub-agent's record on disk names its type and its task id
  const rec = Object.entries(reloaded).filter(([k]) => /agent-1/.test(k) && !k.endsWith('.jsonl')).map(([, v]) => v).join('\n')
  expect([rec.includes('Explore'), rec.includes(reloadedFirst)]).toEqual([true, true])
})
test('S3 part 2: after the reload (no agent type in memory) the wake is still continued; type and origin fields come from the record', async ($, on) => {
  expect(Object.keys(reloaded).length).toBeGreaterThan(0)  // part 1 did not run: this test cannot stand alone (the kit loads the module once per test)
  const h = mk(on, { files: reloaded })  // no session.start in this load: L.interactive is unknown here
  await wake($, NOTE)
  const st = h.state('agent-1')!
  expect([st.continuation_of, st.continuation_seq, st.agent_type, st.task_session_id === reloadedFirst]).toEqual([reloadedFirst, 1, 'Explore', false])
  await work($)
  await done($, 'second', 'agent-1')
  const t = traces(h)[0]
  expect([t.continuation_of, t.agent_type, t.session_id]).toEqual([{ task_session_id: reloadedFirst, seq: 1 }, 'Explore', st.task_session_id])
  expect([t.interactive, t.human_prompt_count, t.prompt_origin, t.conversation_id]).toEqual([true, 1, 'composer', SID])
})

// ---------- S4 an orchestrator's message stays its own task ----------
for (const msg of ['<agent-message from="lead">scout, look at the learn trace builder next</agent-message>', 'scout, please look at the learn trace builder next']) {
  test(`S4 woken by an orchestrator message (${msg.slice(0, 15)}...): its own task from that text, as today`, async ($, on) => {
    const h = mk(on)
    const first = await firstRun($, h)
    await wake($, msg)
    const st = h.state('agent-1')!
    expect(st.task_session_id === first).toBe(false)
    expect('continuation_of' in st || 'task_origin' in st).toBe(false)
    expect(st.user_prompt).toContain('look at the learn trace builder next')
    await bash($)
    await done($, 'second', 'agent-1')
    // today's outcome of that task stays (an <agent-message> text is gated trivial_task, a plain one is learned): never a continuation
    expect(h.rows().some((r: any) => 'continuation_seq' in r)).toBe(false)
    expect(traces(h).some((t: any) => 'continuation_of' in t)).toBe(false)
  })
}

// ---------- S5 a reminder-only line is no boundary ----------
test('S5 a reminder-only line with a task state: the running task is untouched (sub-agent and main)', async ($, on) => {
  const h = mk(on)
  await spawn($, BRIEF)
  const before = h.files.get(`${SDIR}/patterns-used-agent-1.json`)
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await wake($, REMIND)
  expect(h.files.get(`${SDIR}/patterns-used-agent-1.json`)).toBe(before)
  await submit($)
  const main = h.files.get(`${SDIR}/patterns-used-main.json`)
  await $.prompt.submit({ text: REMIND, wait: false, origin: { kind: 'unclassified' }, isMeta: true } as any)
  expect(h.files.get(`${SDIR}/patterns-used-main.json`)).toBe(main)
})

test('S5 a reminder-only wake without a state but with a record: a stretch, "Woken by: a system reminder", the same machine task_origin', async ($, on) => {
  const h = mk(on)
  const first = await firstRun($, h)
  await wake($, REMIND)
  const st = h.state('agent-1')!
  expect([st.user_prompt, st.task_origin]).toEqual([`Continuation of: ${BRIEF}\n\nWoken by: a system reminder`, 'task-notification'])
  await work($)
  await done($, 'second', 'agent-1')
  expect([traces(h)[1].continuation_of, traces(h)[1].task_origin]).toEqual([{ task_session_id: first, seq: 1 }, 'task-notification'])
  expect(traces(h)[1].task).not.toContain('IDE')
})

// ---------- S6 the machine-stretch gate ----------
test('S6 the gate: 0, 2, and 3 read-only calls are skipped no_substantial_work; 3 calls with a state-changing one are learned', async ($, on) => {
  const h = mk(on)
  await firstRun($, h)
  const runs: [string, () => Promise<unknown>][] = [
    ['w0', async () => {}],
    ['w2', async () => { await bash($, 'a'); await bash($, 'b') }],
    ['w3r', async () => { await read($); await read($); await read($) }],
    ['w3', async () => { await read($); await read($); await bash($, 'edit it') }],
  ]
  const ids: string[] = []
  for (const [id, f] of runs) { await wake($, NOTE, id); ids.push(h.state('agent-1')!.task_session_id); await f(); await done($, 'x', 'agent-1') }
  expect(rowsOf(h, 'learn_skipped').map((r: any) => [r.reason, r.task_session_id, r.continuation_seq, r.agent_id, r.tools])).toEqual([
    ['no_substantial_work', ids[0], 1, 'agent-1', 0], ['no_substantial_work', ids[1], 2, 'agent-1', 2], ['no_substantial_work', ids[2], 3, 'agent-1', 3]])
  expect(h.learns().length).toBe(2)
  expect([traces(h)[1].session_id, traces(h)[1].continuation_of.seq]).toEqual([ids[3], 4])
})

test('S6 an ordinary sub-agent task keeps today\'s gate (one Write is enough)', async ($, on) => {
  const h = mk(on)
  await firstRun($, h)
  expect(h.learns().length).toBe(1)
})

// ---------- S7 two wakes in a row ----------
test('S7 two wakes in a row: two different fresh ids, seq 1 and 2, both name the FIRST task and carry the original text', async ($, on) => {
  const h = mk(on)
  const first = await firstRun($, h)
  for (const [i, t] of [['w1', NOTE], ['w2', '[SYSTEM NOTIFICATION from bg] second job finished']] as const) {
    await wake($, t, i)
    await work($, i)
    await done($, 'again', 'agent-1')
  }
  const [, a, b] = traces(h)
  expect([a.continuation_of, b.continuation_of]).toEqual([{ task_session_id: first, seq: 1 }, { task_session_id: first, seq: 2 }])
  for (const t of [a, b]) { expect(t.task.startsWith('User request: Continuation of: ' + BRIEF + '\n\nWoken by: ')).toBe(true); expect(t.task.split('Continuation of:').length).toBe(2) }
  expect(b.task.endsWith('Woken by: a notification')).toBe(true)  // a closed word (was the notification's text)
  expect(new Set([first, a.session_id, b.session_id]).size).toBe(3)
})

// ---------- S8 redaction ----------
test('S8 the waking part is redacted: a secret in the notification reaches neither the state nor the trace', async ($, on) => {
  const SECRET = 'sk-ant-api03-SECRETSECRET1234567890abcdef'
  const h = mk(on)
  await firstRun($, h)
  await wake($, `<task-notification>job failed: key ${SECRET} rejected</task-notification>`)
  expect(h.state('agent-1')!.user_prompt.includes(SECRET)).toBe(false)
  expect(h.state('agent-1')!.user_prompt.includes('job failed')).toBe(false)  // a closed word for the wake (was: the redacted notification text)
  await work($)
  await done($, 'second', 'agent-1')
  expect(h.files.get(h.flag(h.learnArgv(h.learns()[1]!), '--transcript')!)!.includes(SECRET)).toBe(false)
})

// ---------- S9 a search during the stretch ----------

// ---------- S10 no vote, no reaction target ----------
test('S10 a stretch\'s end leaves last-main-applied.json byte-identical and a pending vote pending', async ($, on) => {
  const h = mk(on)
  await mainTask($, h)
  await done($)
  await settle(h)
  const target = `${SDIR}/last-main-applied.json`, vote = `${SDIR}/pending-downvote.json`
  const before = h.files.get(target)
  expect(before).toBeTruthy()
  h.put(vote, '{"applied_log_ids": [7], "at": 1800000000}')
  await firstRun($, h)
  await wake($, NOTE)
  await work($)
  await done($, 'second', 'agent-1')
  expect(h.learns().length).toBe(3)
  expect('feedback' in traces(h)[2]).toBe(false)
  expect(h.files.get(vote)).toBe('{"applied_log_ids": [7], "at": 1800000000}')
  expect(h.files.get(target)).toBe(before)
})

// ---------- S11 exactly one turn_end per turn end ----------
test('S11 exactly one turn_end row per turn end across the branches of turnComplete (a repeated turn key writes none)', async ($, on) => {
  const h = mk(on)
  const complete = (turnId: string, o: any = {}) => $.turn.complete({ answer: 'a', durationMs: 5, isAborted: false, turnId, reason: 'answer', ...o } as any)
  await submit($, NOTE, 'task-notification'); await $.turn.start({ text: NOTE, turnId: 'n0' } as any); await bash($, 'x', null); await complete('n0')  // stage 2: a main machine stretch (one call: skipped by its gate)
  await mainTask($, h)                                                      // t1
  await submit($, 'ok'); await $.turn.start({ text: 'ok', turnId: 't1b' } as any); await complete('t1b')  // a short "ok" with the task on disk: open_state
  await ($ as any).classic.Stop({ session_id: SID, background_tasks: [{ type: 'subagent', status: 'running' }] })
  await done($)                                                             // own (deferred now)
  await done($)                                                             // the same turn again: none
  await submit($, NOTE, 'task-notification'); await $.turn.start({ text: NOTE, turnId: 'n1' } as any); await complete('n1'); await settle(h)  // deferred
  await submit($, HUMAN + ' then the band'); await $.turn.start({ text: 'x', turnId: 't3' } as any)
  await complete('t3', { isAborted: true, reason: 'aborted' })              // cleared aborted
  await submit($, 'thanks'); await $.turn.start({ text: 'thanks', turnId: 't4' } as any); await complete('t4')  // no task, no state: cleared not_a_wake
  await firstRun($, h)                                                      // sub-agent: own
  await wake($, NOTE); await work($); await done($, 'b', 'agent-1')         // sub-agent: continuation
  await $.turn.start({ text: 'x', turnId: 'z1', agentId: 'agent-9' } as any); await complete('z1', { agentId: 'agent-9' })  // an agent no hook anchored: cleared no_state
  const te = turnEnds(h).map((r: any) => [r.agent_id, r.attached, r.reason])
  expect(te).toEqual([[null, 'machine_stretch', undefined], [null, 'open_state', undefined], [null, 'own', undefined], [null, 'deferred', undefined],
    [null, 'cleared', 'aborted'], [null, 'cleared', 'not_a_wake'], ['agent-1', 'own', undefined], ['agent-1', 'continuation', undefined], ['agent-9', 'cleared', 'no_state']])
  for (const r of turnEnds(h)) {
    expect(r.session_id).toBe(SID)
    expect(typeof r.tools).toBe('number')
    for (const k of Object.keys(r)) expect(['timestamp', 'event', 'session_id', 'agent_id', 'task_session_id', 'attached', 'tools', 'continuation_seq', 'reason', 'source', 'plugin_version', 'opener', 'bg_rule', 'foreign_running', 'last_bound_task_id'].includes(k)).toBe(true)
    if ('last_bound_task_id' in r) expect(r.reason).toBe('no_state')  // 8.4.39: only the no_state row names the session's last bound task
  }
  expect(turnEnds(h).filter((r: any) => r.reason === 'no_state').every((r: any) => 'last_bound_task_id' in r)).toBe(true)
})

// ---------- S12 the trivial gate reads the ORIGINAL brief ----------
test('S12 the trivial gate uses the original brief: a real brief + a trivial notification is learned; a trivial brief + notification is skipped trivial_task', async ($, on) => {
  const h = mk(on)
  await firstRun($, h)
  await wake($, '<task-notification>ok</task-notification>')
  await work($)
  await done($, 'second', 'agent-1')
  expect(h.learns().length).toBe(2)
  expect(rowsOf(h, 'learn_skipped').length).toBe(0)
  await firstRun($, h, 'ls -la src/parser/ and the files in it', 'agent-2')  // trivial (a shell command first) within its first 500 characters
  await wake($, NOTE, 'w2', 'agent-2')
  await work($, 'x', 'agent-2')
  await done($, 'r2', 'agent-2')
  expect(rowsOf(h, 'learn_skipped').map((r: any) => [r.agent_id, r.reason, r.continuation_seq])).toEqual([['agent-2', 'trivial_task', undefined], ['agent-2', 'trivial_task', 1]])
  expect(h.learns().length).toBe(2)
})

// ---------- review round 1 ----------
test('F5c a turnComplete that throws before its turn_end row is set still writes exactly one, attached cleared reason error', async ($, on) => {
  let arm = false
  const h = mk(on, { clockThrow: () => { if (!arm) return false; arm = false; return true } })
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await submit($, 'ok'); await $.turn.start({ text: 'ok', turnId: 't2' } as any)  // a turn not bound to the task on disk: its end writes turn_dropped first
  arm = true  // that row's clock call throws
  await $.turn.complete({ answer: 'a', durationMs: 5, isAborted: false, turnId: 't2', reason: 'refusal' } as any)
  expect(rowsOf(h, 'error').some((r: any) => r.location === 'mod.turn.complete')).toBe(true)
  expect(turnEnds(h).map((r: any) => [r.attached, r.reason, r.agent_id])).toEqual([['cleared', 'error', null]])
})
test('F5d a sub-agent whose first task was never sent (skipped): its stretch trace carries no continuation_of', async ($, on) => {
  const h = mk(on)
  await spawn($, BRIEF)
  await done($, 'nothing done', 'agent-1')  // no tool: no_substantial_work, nothing sent
  await wake($, NOTE)
  expect(h.state('agent-1')!.continuation_seq).toBe(1)
  await work($)
  await done($, 'second', 'agent-1')
  expect(h.learns().length).toBe(1)
  expect('continuation_of' in traces(h)[0]).toBe(false)
  expect(traces(h)[0].task_origin).toBe('task-notification')
})
