// A prompt whose text opens with an opener the project DECLARED (ACE_MACHINE_PROMPT_PREFIXES) is a relay message: automation typed it into the
// terminal, so the host says origin composer and isMeta false. A turn-start relay prompt is a learned machine task (task_origin relay, searched_origin
// relay), never a person's: no human count, no reaction judging, no vote target, no self-eval. The built-in machine prefixes keep their behaviour.
// Invented openers only. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, HUMAN, PRJ, ROOT, SDIR, SID, done, host, settle, spawn, submit } from './helpers.ts'
import { USER_MESSAGES_FILE, switchFileFor } from '../lib/cohort.ts'

const OPENER = 'relay note:'
const RELAY = 'relay note: please rebuild the docs index and run the link checker'
const REC = `${SDIR}/last-main-applied.json`, ORIGIN = `${SDIR}/prompt-origin.json`
const ENV = { ACE_MACHINE_PROMPT_PREFIXES: OPENER, ACE_FEEDBACK_DOWNVOTE: '1', ACE_FEEDBACK_UPVOTE: '1' }
const mk = (on: any, env: Record<string, string> = ENV) => host(on, { search: () => ({ stdout: S8 }), env, selfEval: true })
const rowsOf = (h: any, ...ev: string[]) => h.rows().filter((r: any) => ev.includes(r.event))
const humans = (h: any) => JSON.parse(h.files.get(ORIGIN) ?? '{}').humanPrompts
const typed = ($: any, text: string) => $.prompt.submit({ text, wait: false, origin: { kind: 'composer' }, isMeta: false } as any)
const execOf = (h: any, i: number) => JSON.parse(h.learns()[i]!.argv.find((x: string) => x.includes('"event": "execution"') && x.includes('"learning_sent": true')))
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
async function work($: any, turnId: string, text: string, answer = 'done') {
  await $.turn.start({ text, turnId } as any)
  await $.tool.call({ tool: 'Bash', command: 'make docs' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await $.turn.complete({ answer, durationMs: 5, isAborted: false, turnId, reason: 'answer' } as any)
}
// a learned typed task first: its record is what a reaction would judge and vote on
async function personTask($: any, h: any, n = 1) {
  await typed($, HUMAN); await work($, `p${n}`, HUMAN); await settle(h, n)
}

// the vote target count (vote_target_count.test.ts): the relay task has lessons (it is searched), so it writes its own record (task_origin relay)
test('a turn-start relay prompt (origin composer, isMeta false): a machine task with task_origin relay, no human count, no rejection check, its own record (task_origin relay), no self-eval', async ($, on) => {
  const h = mk(on)
  await start($)
  await personTask($, h)
  const rec0 = h.files.get(REC), checks0 = rowsOf(h, 'rejection_check', 'reaction_seen').length
  expect([typeof rec0, humans(h)]).toEqual(['string', 1])
  await typed($, RELAY)
  expect([h.state()!.task_origin, h.state()!.user_prompt]).toEqual(['relay', RELAY])
  const relayId = h.state()!.task_session_id
  const sr = rowsOf(h, 'search').at(-1)
  expect([sr.searched_origin, sr.declared_machine]).toEqual(['relay', true])
  expect([humans(h), rowsOf(h, 'rejection_check', 'reaction_seen').length]).toEqual([1, checks0])
  await work($, 'r1', RELAY); await settle(h, 2)
  const t = h.trace(h.learns()[1]!)
  expect([t.task_origin, t.human_prompt_count, 'user_messages' in t, 'feedback' in t, 'followup' in t]).toEqual(['relay', 1, false, false, false])
  expect(execOf(h, 1).self_eval).toBe('not_run_machine')
  expect([JSON.parse(h.files.get(REC)!).task_session_id, JSON.parse(h.files.get(REC)!).task_origin, relayId !== JSON.parse(rec0!).task_session_id]).toEqual([relayId, 'relay', true])  // its own record now
  const ends = rowsOf(h, 'turn_end').filter((r: any) => r.agent_id === null)
  expect(ends.map((r: any) => 'declared_machine' in r ? r.declared_machine : null)).toEqual([null, true])
  expect(([...h.files.keys()].some((k: string) => k.startsWith(`${SDIR}/vote-claim-`)) || h.rows().some((r: any) => r.event === 'vote_queued' || r.event === 'vote_dropped'))).toBe(false)
})
test('the same text WITHOUT the setting: today\'s typed task (counted, no task_origin, no declared_machine)', async ($, on) => {
  const h = mk(on, { ACE_FEEDBACK_DOWNVOTE: '1' })
  await start($)
  await typed($, RELAY)
  const sr = rowsOf(h, 'search').at(-1)
  expect(['task_origin' in h.state()!, humans(h), sr.searched_origin, 'declared_machine' in sr]).toEqual([false, 1, 'composer', false])
})
for (const [name, text] of [['upper case', 'RELAY NOTE: please rebuild the docs index now'], ['leading whitespace', '   \n Relay Note: please rebuild the docs index now'],
  ['after a leading reminder', '<system-reminder>a reminder</system-reminder>\nrelay note: please rebuild the docs index now']] as const)
  test(`an opener in ${name} is a relay message`, async ($, on) => {
    const h = mk(on)
    await start($)
    await typed($, text)
    expect([h.state()!.task_origin, humans(h)]).toEqual(['relay', 0])
  })
test('an opener only in the middle of the text is no relay message: a typed task', async ($, on) => {
  const h = mk(on)
  await start($)
  await typed($, 'please read the relay note: and fix the docs index')
  expect(['task_origin' in h.state()!, humans(h)]).toEqual([false, 1])
})
test('a relay prompt that is too short or opens with an ace command after the opener is skipped (machine_prompt, declared_machine), never searched', async ($, on) => {
  const h = mk(on)
  await start($)
  const searched = h.searches().length
  await typed($, 'relay note:')  // the opener alone: the remaining skip rules run on the text with the opener in place
  expect(h.searches().length).toBe(searched)
  const sk = rowsOf(h, 'search_skipped').at(-1)
  expect([sk.reason, sk.declared_machine, humans(h)]).toEqual(['machine_prompt', true, 0])
})
test('the built-in machine prefixes keep today\'s behaviour (skipped machine_prompt, counted when composer, no declared_machine)', async ($, on) => {
  const h = mk(on)
  await start($)
  await typed($, '<local-command-stdout>ran the docs build</local-command-stdout>')
  const sk = rowsOf(h, 'search_skipped').at(-1)
  expect([sk.reason, 'declared_machine' in sk, humans(h), !!h.state()]).toEqual(['machine_prompt', false, 1, false])
})
// the vote target count (vote_target_count.test.ts): the person's task and the relay task are two answers since the person's last prompt, so the typed
// prompt's reaction check ends in one several_answers row (no rejection_check)
test('a typed prompt right after a relay prompt is a normal typed task: counted, its reaction check sees two answers (several_answers), no task_origin', async ($, on) => {
  const h = mk(on)
  await start($)
  await personTask($, h)
  await typed($, RELAY); await work($, 'r1', RELAY); await settle(h, 2)
  const checks0 = rowsOf(h, 'rejection_check').length
  await typed($, 'now please also update the changelog wording for the docs')
  expect(['task_origin' in h.state()!, humans(h), rowsOf(h, 'rejection_check').length - checks0]).toEqual([false, 2, 0])
  expect(rowsOf(h, 'reaction_skipped').map((r: any) => [r.reason, r.count, r.openers])).toEqual([['several_answers', 2, ['person', 'relay']]])
  expect('declared_machine' in rowsOf(h, 'search').at(-1)).toBe(false)
})
test('human_prompt_count across a mix (person, relay, person) is 2; the origin word stays the first seen', async ($, on) => {
  const h = mk(on)
  await start($)
  await typed($, HUMAN); await typed($, RELAY); await typed($, 'and one more typed request about the docs index')
  expect(JSON.parse(h.files.get(ORIGIN)!)).toEqual({ origin: 'composer', humanPrompts: 2 })
})
test('a relay prompt while a typed task is deferred does not replace the deferred task', async ($, on) => {
  const h = mk(on)
  await start($)
  await typed($, HUMAN)
  const id = h.state()!.task_session_id
  await $.turn.start({ text: HUMAN, turnId: 'p1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await ($ as any).classic.Stop({ session_id: SID, background_tasks: [{ type: 'subagent', status: 'running' }] })
  await done($, 'waiting')
  await typed($, RELAY)
  const sk = rowsOf(h, 'search_skipped').at(-1)
  expect([h.state()!.task_session_id, 'task_origin' in h.state()!, sk.reason, sk.declared_machine]).toEqual([id, false, 'deferred_task_pending', true])
})
// nothing mid-turn is judged today; this fails if mid-turn judging is ever added without the relay guard
test('a mid-turn relay message (even one that reads like a rejection) stays out of user_messages, is never judged and moves no vote target', async ($, on) => {
  const h = mk(on)
  await start($)
  await personTask($, h)
  const rec0 = h.files.get(REC)
  await typed($, HUMAN + ' second'); await $.turn.start({ text: HUMAN + ' second', turnId: 'p2' } as any)
  const checks0 = rowsOf(h, 'rejection_check', 'reaction_seen').length
  await $.prompt.submit({ text: 'relay note: that is wrong, undo it', wait: false, origin: { kind: 'composer' }, isMeta: false, turnId: 'p2' } as any)
  expect(rowsOf(h, 'rejection_check', 'reaction_seen').length).toBe(checks0)
  expect(rowsOf(h, 'user_message_check').at(-1).reason).toBe('machine_text')
  expect(([...h.files.keys()].some((k: string) => k.startsWith(`${SDIR}/vote-claim-`)) || h.rows().some((r: any) => r.event === 'vote_queued' || r.event === 'vote_dropped'))).toBe(false)
  expect(h.files.get(REC)).toBe(rec0)
  expect(humans(h)).toBe(2)  // the two typed prompts; the relay message is not counted
})

// the host-set origin stays authoritative: the opener reclassifies only a prompt that would otherwise go the typed path (no origin, or an origin that is no
// machine origin: composer, bridge ...); a machine origin keeps exactly today's handling whatever the text starts with
for (const kind of ['projects-relay', 'observer', 'observer-activity'])
  test(`a declared opener with the never-learned origin ${kind}: skipped machine_prompt, no search, no task, no declared_machine`, async ($, on) => {
    const h = mk(on)
    await start($)
    const searched = h.searches().length
    await $.prompt.submit({ text: RELAY, wait: false, origin: { kind }, isMeta: false } as any)
    const sk = rowsOf(h, 'search_skipped').at(-1)
    expect([h.searches().length - searched, !!h.state(), sk.reason, 'declared_machine' in sk]).toEqual([0, false, 'machine_prompt', false])
  })
test('a declared opener with origin peer keeps today\'s peer handling (the peer path skips a body the declared list matches): never relay, no declared_machine', async ($, on) => {
  const h = mk(on)
  await start($)
  await $.prompt.submit({ text: RELAY, wait: false, origin: { kind: 'peer' }, isMeta: true } as any)
  const sk = rowsOf(h, 'search_skipped').at(-1)
  expect([!!h.state(), sk.reason, sk.machine_kind, 'declared_machine' in sk]).toEqual([false, 'machine_prompt', 'peer', false])
})
test('a peer message without the opener is still a peer task (task_origin peer)', async ($, on) => {
  const h = mk(on)
  await start($)
  await $.prompt.submit({ text: 'please rebuild the docs index and run the link checker', wait: false, origin: { kind: 'peer' }, isMeta: true } as any)
  expect([h.state()?.task_origin, 'declared_machine' in rowsOf(h, 'search').at(-1)]).toEqual(['peer', false])
})
for (const [name, origin] of [['composer', { kind: 'composer' }], ['bridge', { kind: 'bridge' }], ['no origin object', undefined]] as const)
  test(`a declared opener with ${name}: a relay task`, async ($, on) => {
    const h = mk(on)
    await start($)
    await $.prompt.submit({ text: RELAY, wait: false, ...(origin ? { origin } : {}), isMeta: false } as any)
    expect([h.state()?.task_origin, rowsOf(h, 'search').at(-1).declared_machine]).toEqual(['relay', true])
  })

// the opener reclassifies only composer, bridge and origin-less prompts; every other kind keeps the pre-branch handling (skipped through the declared list)
for (const kind of ['sdk', 'channel', 'slack-ping'])
  test(`a declared opener with origin ${kind}: skipped machine_prompt as before, no search, no task, no declared_machine`, async ($, on) => {
    const h = mk(on)
    await start($)
    const searched = h.searches().length
    await $.prompt.submit({ text: RELAY, wait: false, origin: { kind }, isMeta: false } as any)
    const sk = rowsOf(h, 'search_skipped').at(-1)
    expect([h.searches().length - searched, !!h.state(), sk.reason, 'declared_machine' in sk]).toEqual([0, false, 'machine_prompt', false])
  })
// a relay message needs isMeta false (injected keystrokes); a prompt the host marks as not typed keeps the earlier handling whatever it starts with
for (const [name, origin, text, opener] of [['composer and the opener', { kind: 'composer' }, RELAY, OPENER], ['no origin and the opener', undefined, RELAY, OPENER],
  ['composer and a near miss', { kind: 'composer' }, 'relayout the css grid of the docs page', 'relay']] as const)
  test(`isMeta true with ${name}: skipped machine_prompt as before, no task, no declared_machine, counted as before`, async ($, on) => {
    const h = mk(on, { ...ENV, ACE_MACHINE_PROMPT_PREFIXES: opener })
    await start($)
    const searched = h.searches().length
    await $.prompt.submit({ text, wait: false, ...(origin ? { origin } : {}), isMeta: true } as any)
    const sk = rowsOf(h, 'search_skipped').at(-1)
    expect([h.searches().length - searched, !!h.state(), sk.reason, 'declared_machine' in sk, humans(h)]).toEqual([0, false, 'machine_prompt', false, origin ? 1 : 0])
  })
test('a command whose args start with the opener is no relay message (the command handling as before, no declared_machine)', async ($, on) => {
  const h = mk(on)
  await start($)
  await $.prompt.submit({ text: '/review ' + RELAY, command: { name: 'review', args: RELAY }, wait: false, origin: { kind: 'composer' }, isMeta: false } as any)
  const sk = rowsOf(h, 'search_skipped').at(-1)
  expect([h.state()?.task_origin, sk.reason, sk.has_command, 'declared_machine' in sk, humans(h)]).toEqual([undefined, 'machine_prompt', true, false, 1])
})
// word boundary: an opener that ends in a letter or digit must be followed by the end of the text or a character that is neither
const WORD = { ...ENV, ACE_MACHINE_PROMPT_PREFIXES: 'relay' }
for (const [opener, text, isRelay] of [['relay', 'relayout the css grid of the docs page', false], ['relay', 'relay: rebuild the docs index now', true],
  ['relay', 'relay rebuild the docs index now', true], ['relay', 'relay', true], ['relay note:', 'relay note:rebuild the docs index now', true]] as const)
  test(`opener "${opener}" and "${text}": ${isRelay ? 'a relay message' : 'a typed task'}`, async ($, on) => {
    const h = mk(on, { ...WORD, ACE_MACHINE_PROMPT_PREFIXES: opener })
    await start($)
    await typed($, text)
    const row = rowsOf(h, 'search', 'search_skipped').at(-1)
    expect([!!row.declared_machine, humans(h), isRelay || h.state()?.task_origin === undefined]).toEqual([isRelay, isRelay ? 0 : 1, true])
    if (!isRelay) expect([row.event, !!h.state()]).toEqual(['search', true])  // searched as a person's task
  })

// a REAL relay message mid-turn is skipped (never searched, no pending task); a near miss ("relayout" for the opener "relay") is the person's text everywhere
const UM_ON = { [`${ROOT}/${switchFileFor(USER_MESSAGES_FILE, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }), '/home/u/.config/ace/config.json': JSON.stringify({ userMessages: true }) }
const PENDING = `${SDIR}/mod-pending-main.v2.json`
const NEAR = 'relayout the css grid of the docs page'
async function midTurn($: any, h: any, text: string) {
  await typed($, HUMAN); await $.turn.start({ text: HUMAN, turnId: 'p1' } as any)
  const searched = h.searches().length, rows = rowsOf(h, 'search').length
  await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' }, isMeta: false, turnId: 'p1' } as any)
  return { searched: h.searches().length - searched, rows: rowsOf(h, 'search').length - rows }
}
test('a mid-turn relay message is skipped: no search, no search row, no pending task; search_skipped machine_prompt with declared_machine; machine_text', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), env: ENV, files: UM_ON })
  await start($)
  const d = await midTurn($, h, RELAY)
  const sk = rowsOf(h, 'search_skipped').at(-1)
  expect([d.searched, d.rows, h.files.has(PENDING), sk.reason, sk.declared_machine, rowsOf(h, 'user_message_check').at(-1).reason]).toEqual([0, 0, false, 'machine_prompt', true, 'machine_text'])
})
test('a mid-turn near miss ("relayout" for the opener "relay") behaves like any mid-turn typed text: searched, kept in user_messages', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), env: { ...ENV, ACE_MACHINE_PROMPT_PREFIXES: 'relay' }, files: UM_ON })
  await start($)
  const d = await midTurn($, h, NEAR)
  const um = rowsOf(h, 'user_message_check').at(-1)
  expect([d.searched, d.rows, um.kept, um.reason, 'declared_machine' in rowsOf(h, 'search').at(-1)]).toEqual([1, 1, true, null, false])
})
test('a near miss typed at turn start with real work is learned as the person\'s task (not trivial_task)', async ($, on) => {
  const h = mk(on, { ...ENV, ACE_MACHINE_PROMPT_PREFIXES: 'relay' })
  await start($)
  await typed($, NEAR); await work($, 'n1', NEAR); await settle(h)
  expect(h.learns().length).toBe(1)
  const t = h.trace(h.learns()[0]!)
  expect([t.task, 'task_origin' in t]).toEqual(['User request: ' + NEAR, false])
})

// sub-agents are outside the relay scope: a brief that opens with a declared opener (or a near miss of it) is skipped at search and trivial at learn
for (const brief of ['relayout the css grid of the docs page and report back', 'relay: rebuild the docs index and report back'])
  test(`a sub-agent brief "${brief.slice(0, 12)}...": search skipped and trivial at learn (plain prefix rule)`, async ($, on) => {
    const h = mk(on, { ...ENV, ACE_MACHINE_PROMPT_PREFIXES: 'relay' })
    await start($)
    const searched = h.searches().length
    await spawn($, brief)
    await $.tool.call({ tool: 'Bash', command: 'make docs', agentId: 'agent-1' } as any)
    await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b', agentId: 'agent-1' } as any)
    await done($, 'report', 'agent-1')
    for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 5))
    expect([h.searches().length - searched, h.learns().length, rowsOf(h, 'learn_skipped').map((r: any) => r.reason)]).toEqual([0, 0, ['trivial_task']])
  })
test('a command turn after a relay turn whose turn end never ran: its turn_end row has no declared_machine', async ($, on) => {
  const h = mk(on)
  await start($)
  await typed($, RELAY)  // a relay turn start; its turn.complete never comes
  await $.prompt.submit({ text: '/review the docs index', command: { name: 'review', args: 'the docs index please' }, wait: false, origin: { kind: 'composer' }, isMeta: false } as any)
  await $.turn.start({ text: '/review the docs index', turnId: 'c1' } as any)
  await $.turn.complete({ answer: 'reviewed', durationMs: 5, isAborted: false, turnId: 'c1', reason: 'answer' } as any)
  const te = rowsOf(h, 'turn_end').filter((r: any) => r.agent_id === null).at(-1)
  expect('declared_machine' in te).toBe(false)
})
// pins: the earlier handling
for (const kind of ['sdk', 'peer'])
  test(`a near miss with origin ${kind}: skipped as before (plain prefix with the declared list)`, async ($, on) => {
    const h = mk(on, { ...ENV, ACE_MACHINE_PROMPT_PREFIXES: 'relay' })
    await start($)
    await $.prompt.submit({ text: 'relayout the css grid of the docs page', wait: false, origin: { kind }, isMeta: kind === 'peer' } as any)
    const sk = rowsOf(h, 'search_skipped').at(-1)
    expect([!!h.state(), sk.reason, 'declared_machine' in sk]).toEqual([false, 'machine_prompt', false])
  })
test('a command whose args start with a near miss: skipped machine_prompt as before', async ($, on) => {
  const h = mk(on, { ...ENV, ACE_MACHINE_PROMPT_PREFIXES: 'relay' })
  await start($)
  await $.prompt.submit({ text: '/review relayout the css grid', command: { name: 'review', args: 'relayout the css grid of the docs page' }, wait: false, origin: { kind: 'composer' }, isMeta: false } as any)
  const sk = rowsOf(h, 'search_skipped').at(-1)
  expect([!!h.state(), sk.reason, sk.has_command, 'declared_machine' in sk]).toEqual([false, 'machine_prompt', true, false])
})
for (const [name, origin] of [['bridge', { kind: 'bridge' }], ['no origin', undefined]] as const)
  test(`a mid-turn real opener with ${name}: skipped with declared_machine`, async ($, on) => {
    const h = mk(on)
    await start($)
    await typed($, HUMAN); await $.turn.start({ text: HUMAN, turnId: 'p1' } as any)
    const searched = h.searches().length
    await $.prompt.submit({ text: RELAY, wait: false, ...(origin ? { origin } : {}), isMeta: false, turnId: 'p1' } as any)
    const sk = rowsOf(h, 'search_skipped').at(-1)
    expect([h.searches().length - searched, sk.reason, sk.declared_machine]).toEqual([0, 'machine_prompt', true])
  })
