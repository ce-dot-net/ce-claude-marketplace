// Words vote only when ONE answer ended since the person's last typed prompt (io/reaction.ts answer count). The count runs from the person's last prompt
// (composer / bridge / no origin, not mid-turn, not a command, not isMeta) and counts every MAIN answer that ended after it, whoever
// opened its turn (sub-agents never). Count 2 or more: the words (judge, weak, unresolved, follow-up) vote on nothing and make no judge call, one
// text-free reaction_skipped row several_answers with the count and the opener words; the band key and /ace-down still vote on the record their row shows.
// Count 1: the person's own answer as before; a machine turn with lessons writes its own record (task_origin) and is the target; one without lessons is no
// target (no_lessons). A notification stretch of a counted task continues it: the launcher's shown ids, scope shown, the stretch's tail.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { HUMAN, PRJ, ROOT, SDIR, SID, done, host as baseHost, settle as learned, st8a, submit, voteTrace } from './helpers.ts'
import { FOLLOWUP_FILE } from './vote_scenarios.ts'
import { PRIVATE_WRITE_SH } from '../lib/sh.ts'
import { UNRESOLVED_FILE, VOTE_SCOPE_FILE, switchFileFor } from '../lib/cohort.ts'
import { flushRejections } from '../handlers/prompt.ts'
import { REJECTION_SYSTEM } from '../lib/rejection.ts'

declare const h: any
const host = (on: any, o: any = {}) => { on('ui.render', async (x: any, e: any, next: any) => { try { return await next(e) } catch (err) { if (!/no implementation for ui\.render/.test(String(err))) throw err; return h(x.ui.resolve(e).Box, null) } }); return baseHost(on, o) }
const BAND = { plugin: 'ace', component: 'AbovePrompt', surface: 'terminal', props: { hasSurvey: false, isCollapsed: false, isWorking: false, bodyRows: 10, bodyColumns: 120 } } as any
const REC = `${SDIR}/last-main-applied.json`, COUNT = `${SDIR}/answers-since-prompt.json`
const PHRASE = 'plomvar treskel the change'  // made-up words the default judge rejects (0.95)
const NEUTRAL = 'could you look at the second file again please'
const WRAPPED = '<cross-session-message from="bridge:session_x" from-name="Peer">please probe the nuc over ssh and fix the broken unit file there</cross-session-message>'
const SHORT_PEER = '<cross-session-message from="bridge:session_x">ok</cross-session-message>'  // skipped (too short): no search, no state, no lessons
const EDIT = { tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }
const SCOPE = { [`${ROOT}/${switchFileFor(VOTE_SCOPE_FILE, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }) }
const scoped = () => ({ stdout: JSON.stringify({ ...JSON.parse(S8), supports: ['vote_scope'] }) })
// the default judge: a reject at 0.95 for a text that begins with 'plomvar', neutral for any other text
function judge(r: any) { return { isAnswered: true, text: JSON.stringify(String(r.prompt).includes('<user_message>\nplomvar') ? { label: 'reject', confidence: 0.95 } : { label: 'neutral', confidence: 0.9 }) } }
const base = (o: any = {}) => ({ defaultArm: true, noDedupe: true, mockClock: true,  // noDedupe: every task injects its lessons (else a later task shows nothing new)
   search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1' }, model: judge, ...o })
const settle = async (hh: any) => { await hh.clock.advance(1); await flushRejections(); for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 1)) }
const reject = (_r: any) => ({ isAnswered: true, text: JSON.stringify({ label: 'reject', confidence: 0.95 }) })
const rec = (hh: any) => JSON.parse(hh.files.get(REC)!)
const casts = (hh: any) => hh.rows().filter((r: any) => r.event === 'vote_cast')
const skips = (hh: any) => hh.rows().filter((r: any) => r.event === 'reaction_skipped').map((r: any) => [r.reason, r.count, r.openers])
const judged = (hh: any) => hh.modelCalls.filter((c: any) => c.system === REJECTION_SYSTEM).length
const start = ($: any) => $.session.start({ cwd: '/proj', surface: null, isInteractive: true } as any)
let n = 0
const turn = () => `t${++n}`

// the person's own task with lessons (optionally launching background shells), learned; its task id
async function personTask($: any, hh: any, o: { launch?: string[]; aborted?: boolean } = {}) {
  await submit($)
  const tsid = hh.state()!.task_session_id as string, id = turn()
  await $.turn.start({ text: HUMAN, turnId: id } as any)
  for (const tu of o.launch ?? []) await $.tool.call({ tool: 'Bash', command: 'npm test', tool_use_id: tu, run_in_background: true } as any)
  await $.tool.call(EDIT as any)
  const n0 = hh.learns().length
  await $.turn.complete({ answer: 'applied ' + st8a().a, durationMs: 5, isAborted: !!o.aborted, turnId: id, reason: o.aborted ? 'aborted' : 'answer' } as any)
  if (!o.aborted) await learned(hh, n0 + 1)
  await settle(hh)
  return tsid
}
// a peer-opened machine turn: with lessons (searched, tool work, learned), or a short one that is skipped (no search, no lessons)
async function peerTurn($: any, hh: any, lessons = true) {
  const text = lessons ? WRAPPED : SHORT_PEER
  await $.prompt.submit({ text, wait: false, origin: { kind: 'peer' }, isMeta: true } as any)
  const tsid = lessons ? hh.state()!.task_session_id as string : null, id = turn()
  await $.turn.start({ text, turnId: id } as any)
  if (lessons) await $.tool.call(EDIT as any)
  await $.turn.complete({ answer: 'peer answer ' + st8a().a, durationMs: 5, isAborted: false, turnId: id, reason: 'answer' } as any)
  await settle(hh)
  return tsid
}
const note = (tu: string) => `<task-notification>\n<task-id>b-${tu}</task-id>\n<tool-use-id>${tu}</tool-use-id>\n<status>completed</status>\n<summary>Background command "npm test" completed (exit code 0)</summary>\n</task-notification>`
// a notification stretch of a background shell: opened by its notification, three calls, its own answer
async function stretch($: any, hh: any, tu: string, answer = 'the stretch found the flaky test') {
  const text = note(tu), id = turn()
  await $.prompt.submit({ text, wait: false, origin: { kind: 'task-notification' } } as any)
  await $.turn.start({ text, turnId: id } as any)
  for (let i = 0; i < 3; i++) await $.tool.call({ tool: 'Bash', command: `step ${i}` } as any)
  await $.turn.complete({ answer, durationMs: 5, isAborted: false, turnId: id, reason: 'answer' } as any)
  await settle(hh)
}
async function tasklessPrompt($: any, hh: any, kind: string) {
  const id = turn()
  await $.prompt.submit({ text: 'ok', wait: false, origin: { kind } } as any)
  await $.turn.start({ text: 'ok', turnId: id } as any)
  await $.turn.complete({ answer: 'alles klar', durationMs: 5, isAborted: false, turnId: id, reason: 'answer' } as any)
  await settle(hh)
}

test('person asks, answer, peer turn with lessons, a rejection', async ($, on) => {
  const hh = host(on, base())
  await personTask($, hh)
  const peer = await peerTurn($, hh)
  expect([rec(hh).task_session_id, rec(hh).task_origin]).toEqual([peer, 'peer'])  // the machine turn with lessons writes its own record
  await submit($, PHRASE); await settle(hh)
  expect([casts(hh).length, voteTrace(hh).feedback]).toEqual([0, undefined])
  expect(skips(hh)).toEqual([['several_answers', 2, ['person', 'peer']]])
})

test('no judge call is made at count 2 (judged text, model would reject)', async ($, on) => {
  const hh = host(on, base({ model: reject }))
  await personTask($, hh)
  await peerTurn($, hh)
  const m0 = judged(hh)
  await submit($, NEUTRAL); await settle(hh)
  expect([judged(hh) - m0, casts(hh).length, skips(hh)]).toEqual([0, 0, [['several_answers', 2, ['person', 'peer']]]])
})

test('a peer turn without lessons between', async ($, on) => {
  const hh = host(on, base())
  await personTask($, hh)
  const before = hh.files.get(REC)
  await peerTurn($, hh, false)
  expect(hh.files.get(REC)).toBe(before)  // a machine turn without lessons never moves the record
  await submit($, PHRASE); await settle(hh)
  expect([casts(hh).length, skips(hh)]).toEqual([0, [['several_answers', 2, ['person', 'peer']]]])
})

test('the key on the last answer with count 2', async ($, on) => {
  const hh = host(on, base())
  await start($)
  await personTask($, hh)
  const peer = await peerTurn($, hh)
  const ui = await $.ui.mount(BAND); await ui.press({ key: 'vote-up' }); await settle(hh); await ui.unmount()
  expect(casts(hh).map((r: any) => [r.path, r.task_session_id])).toEqual([['key', peer]])
})
test('/ace-down on the last answer with count 2', async ($, on) => {
  const hh = host(on, base())
  await personTask($, hh)
  const peer = await peerTurn($, hh)
  expect((await $.command.run({ command: 'ace-down', args: '', origin: { kind: 'composer' } } as any)).text).toMatch(/Vote noted/)
  expect(casts(hh).map((r: any) => [r.path, r.task_session_id])).toEqual([['command', peer]])
})

test('count 1, a machine turn with lessons after the person\'s aborted own turn: the vote is on the machine turn\'s ids', async ($, on) => {
  const hh = host(on, base())
  await personTask($, hh, { aborted: true })
  const peer = await peerTurn($, hh)
  await submit($, PHRASE); await settle(hh)
  expect(casts(hh).map((r: any) => r.task_session_id)).toEqual([peer])
  expect(voteTrace(hh).feedback).toEqual({ kind: 'downvote', applied_log_ids: [st8a().log], detect_source: 'model', model_conf: 0.95 })
})
test('count 1, a lesson-less machine turn after the person\'s aborted own turn: no vote, row no_lessons (the older record is no substitute)', async ($, on) => {
  const hh = host(on, base())
  await personTask($, hh, { aborted: true })
  const before = hh.files.get(REC)
  await peerTurn($, hh, false)
  expect(hh.files.get(REC)).toBe(before)
  await submit($, PHRASE); await settle(hh)
  expect([casts(hh).length, skips(hh)]).toEqual([0, [['no_lessons', 1, ['peer']]]])
})

// R1: the launcher's own record stays as it is (evidenced ids, retrieval id, state, time); only the tail follows, plus the stretch mark
for (const [what, o] of [['vote_scope off', {}], ['vote_scope on', { files: SCOPE, search: scoped }]] as const)
  test(`own task, a notification stretch, a rejection (${what}): the launcher's record keeps its evidenced ids, the tail is the stretch's; the vote is on those ids`, async ($, on) => {
    const hh = host(on, base(o))
    const launcher = await personTask($, hh, { launch: ['toolu_bg1'] })
    const before = rec(hh)
    await stretch($, hh, 'toolu_bg1')
    expect(rec(hh)).toEqual({ ...before, answer_tail: 'the stretch found the flaky test', stretch: true })
    await submit($, PHRASE); await settle(hh)
    expect(casts(hh).map((x: any) => [x.task_session_id, x.scope])).toEqual([[launcher, 'evidenced']])
    expect(voteTrace(hh).feedback).toMatchObject({ kind: 'downvote', applied_log_ids: [st8a().log], detect_source: 'model', model_conf: 0.95 })
  })
test('own task, a notification stretch: the judge reads the stretch\'s answer tail', async ($, on) => {
  const hh = host(on, base({ files: SCOPE, search: scoped, model: reject }))
  const launcher = await personTask($, hh, { launch: ['toolu_bg1'] })
  await stretch($, hh, 'toolu_bg1', 'the stretch found the flaky test')
  await submit($, NEUTRAL); await settle(hh)
  const call = hh.modelCalls.filter((c: any) => c.system === REJECTION_SYSTEM && String(c.prompt).includes(NEUTRAL))
  expect(call.length).toBe(1)
  expect(String(call[0].prompt)).toContain('the stretch found the flaky test')
  expect(casts(hh).map((x: any) => [x.path, x.task_session_id])).toEqual([['model', launcher]])
})
// no record names the launcher any more (here: removed): the record is built from its count entry (shown ids, scope shown, no retrieval id)
test('no record names the launcher: the stretch builds one from the snapshot; with vote_scope the vote is scope shown on the shown ids', async ($, on) => {
  const hh = host(on, base({ files: SCOPE, search: scoped }))
  const launcher = await personTask($, hh, { launch: ['toolu_bg1'] })
  hh.files.delete(REC)
  await stretch($, hh, 'toolu_bg1')
  const r = rec(hh)
  expect([r.task_session_id, r.applied_log_ids, r.shown_ids.length > 0, r.retrieval_id, r.stretch, r.task_origin]).toEqual([launcher, [], true, null, true, 'task-notification'])
  await submit($, PHRASE); await settle(hh)
  expect(casts(hh).map((x: any) => [x.task_session_id, x.scope])).toEqual([[launcher, 'shown']])
  expect(voteTrace(hh).feedback).toEqual({ kind: 'downvote', applied_log_ids: r.shown_ids, vote_scope: 'shown', detect_source: 'model', model_conf: 0.95 })
})
test('no record names the launcher, vote_scope not announced: no target, the row says stretch and vote_scope false', async ($, on) => {
  const hh = host(on, base())
  await personTask($, hh, { launch: ['toolu_bg1'] })
  hh.files.delete(REC)
  await stretch($, hh, 'toolu_bg1')
  await submit($, PHRASE); await settle(hh)
  const row = hh.rows().filter((x: any) => x.event === 'rejection_check').pop()
  expect([casts(hh).length, row.stretch, row.vote_scope, row.failed]).toEqual([0, true, false, 'empty_ids'])
})
// R2: a stretch writes or moves a record only for the person's task or a machine task with its own record, never over a newer counted answer's record
test('a stretch of a non-voter launcher leaves the person\'s record byte-identical', async ($, on) => {
  const hh = host(on, base())
  await personTask($, hh)
  const id = turn()
  await $.prompt.submit({ text: HUMAN + ' via the sdk', wait: false, origin: { kind: 'sdk' } } as any)
  await $.turn.start({ text: 'go', turnId: id } as any)
  await $.tool.call({ tool: 'Bash', command: 'npm test', tool_use_id: 'toolu_sdk', run_in_background: true } as any); await $.tool.call(EDIT as any)
  const n0 = hh.learns().length
  await $.turn.complete({ answer: 'applied ' + st8a().a, durationMs: 5, isAborted: false, turnId: id, reason: 'answer' } as any)
  await learned(hh, n0 + 1); await settle(hh)
  const before = hh.files.get(REC)
  await stretch($, hh, 'toolu_sdk')
  expect(hh.files.get(REC)).toBe(before)
})
test('a stretch of a lesson-less launcher leaves the person\'s record byte-identical', async ($, on) => {
  const hh = host(on, base({ search: (_a: string[], stdin?: string) => String(stdin ?? '').includes('nuc') ? { exitCode: 1, stdout: '', stderr: 'down' } : { stdout: S8 } }))
  await personTask($, hh)
  const id = turn()
  await $.prompt.submit({ text: WRAPPED, wait: false, origin: { kind: 'peer' }, isMeta: true } as any)   // its search fails: no lessons
  await $.turn.start({ text: WRAPPED, turnId: id } as any)
  await $.tool.call({ tool: 'Bash', command: 'npm test', tool_use_id: 'toolu_peer', run_in_background: true } as any); await $.tool.call(EDIT as any)
  const n0 = hh.learns().length
  await $.turn.complete({ answer: 'peer done', durationMs: 5, isAborted: false, turnId: id, reason: 'answer' } as any)
  await learned(hh, n0 + 1); await settle(hh)
  const before = hh.files.get(REC)
  await stretch($, hh, 'toolu_peer')
  expect(hh.files.get(REC)).toBe(before)
})
test('a stretch of an older launcher at count 2 leaves the newer counted answer\'s record alone', async ($, on) => {
  const hh = host(on, base())
  await personTask($, hh, { launch: ['toolu_bg1'] })
  const peer = await peerTurn($, hh)
  const before = hh.files.get(REC)
  expect(rec(hh).task_session_id).toBe(peer)
  await stretch($, hh, 'toolu_bg1')
  expect(hh.files.get(REC)).toBe(before)
})
test('the gate word no_record: one answer, a non-voter task with lessons, after the person\'s aborted own turn', async ($, on) => {
  const hh = host(on, base())
  await personTask($, hh, { aborted: true })
  const id = turn()
  await $.prompt.submit({ text: HUMAN + ' via the sdk', wait: false, origin: { kind: 'sdk' } } as any)
  await $.turn.start({ text: 'go', turnId: id } as any); await $.tool.call(EDIT as any)
  await $.turn.complete({ answer: 'applied ' + st8a().a, durationMs: 5, isAborted: false, turnId: id, reason: 'answer' } as any)
  await settle(hh)
  await submit($, PHRASE); await settle(hh)
  expect([casts(hh).length, skips(hh).filter((x: any) => x[0] !== 'origin')]).toEqual([0, [['no_record', 1, ['sdk']]]])
})
// V2: the count never fails towards more votes. A MISSING count file is count 0 (no person prompt yet); one that exists but cannot be read or has the
// wrong shape is count unknown: words vote on nothing (count_unreadable, after reaction_seen), the key and the commands are unaffected, the next person
// prompt rewrites the file, a turn end writes its answer after a marker entry (opener unknown).
const seedRec = (hh: any) => hh.put(REC, JSON.stringify({ task_session_id: 'task-1', applied_log_ids: [11], at: hh.now() / 1000 - 60, answer_tail: 'x', retrieval_id: null }))
test('a missing count file is count 0: the vote today\'s code casts', async ($, on) => {
  const hh = host(on, base())
  seedRec(hh)
  await submit($, PHRASE); await settle(hh)
  expect([casts(hh).map((x: any) => x.task_session_id), voteTrace(hh).feedback, skips(hh)]).toEqual([['task-1'], { kind: 'downvote', applied_log_ids: [11], detect_source: 'model', model_conf: 0.95 }, []])
  expect(JSON.parse(hh.files.get(COUNT)!)).toEqual({ answers: [] })
})
for (const [what, body] of [['garbage', '{"answers": [ broken'], ['a wrong-shaped but parseable file', '{"answers": {"by": "person"}}'], ['a parseable list', '[1, 2]']] as const)
  test(`${what} in the count file: count unknown, words refused (count_unreadable, after reaction_seen), the key still votes`, async ($, on) => {
    const hh = host(on, base({ model: reject }))
    await start($)
    hh.put(COUNT, body); seedRec(hh)
    const r0 = hh.rows().length
    await submit($, PHRASE); await settle(hh)
    const rows = hh.rows().slice(r0)
    expect([casts(hh).length, judged(hh), rows.filter((x: any) => x.event === 'reaction_seen').length, skips(hh)]).toEqual([0, 0, 1, [['count_unreadable', null, []]]])
    expect(JSON.parse(hh.files.get(COUNT)!)).toEqual({ answers: [] })     // the person prompt rewrote it
    hh.put(COUNT, body)                                                    // unreadable again: the key is unaffected
    const ui = await $.ui.mount(BAND); await ui.press({ key: 'vote-up' }); await settle(hh); await ui.unmount()
    expect(casts(hh).map((x: any) => [x.path, x.task_session_id])).toEqual([['key', 'task-1']])
  })
test('a turn end on an unreadable count file writes its answer after an unknown marker: the count stays at two', async ($, on) => {
  const hh = host(on, base())
  await personTask($, hh)
  hh.put(COUNT, '{"answers": [ broken')
  await peerTurn($, hh)
  expect(bys(hh)).toEqual(['unknown', 'peer'])
  await submit($, PHRASE); await settle(hh)
  expect([casts(hh).length, skips(hh)]).toEqual([0, [['several_answers', 2, ['unknown', 'peer']]]])
})
test('a refused reaction still has its reaction_seen row (target none), joined to the reaction_skipped row by reaction_id', async ($, on) => {
  const hh = host(on, base())
  await personTask($, hh)
  await peerTurn($, hh)
  const r0 = hh.rows().length
  await submit($, PHRASE); await settle(hh)
  const rows = hh.rows().slice(r0), seen = rows.filter((x: any) => x.event === 'reaction_seen'), sk = rows.filter((x: any) => x.event === 'reaction_skipped')
  expect([seen.map((x: any) => [x.path, x.target_kind, x.target_state, x.task_session_id]), sk.map((x: any) => x.reason)]).toEqual([[['typed', 'none', 'none', null]], ['several_answers']])
  expect(sk[0].reaction_id).toBe(seen[0].reaction_id)
})
// R3: a command the person typed that opens a task is the person's prompt; a vote command never resets; a non-voter's command stays a non-voter turn
const cmd = async ($: any, hh: any, kind: string) => {
  const id = turn()
  await $.prompt.submit({ text: '/review the domain shift hook for parity bugs please', wait: false, origin: { kind }, command: { name: 'review', args: 'the domain shift hook for parity bugs please' } } as any)
  const tsid = hh.state()?.task_session_id
  await $.turn.start({ text: 'review', turnId: id } as any); await $.tool.call(EDIT as any)
  const n0 = hh.learns().length
  await $.turn.complete({ answer: 'applied ' + st8a().a, durationMs: 5, isAborted: false, turnId: id, reason: 'answer' } as any)
  await learned(hh, n0 + 1); await settle(hh)
  return tsid as string
}
test('a typed command that opens a task, answer, a rejection', async ($, on) => {
  const hh = host(on, base())
  await personTask($, hh)
  await peerTurn($, hh)
  const task = await cmd($, hh, 'composer')
  expect(JSON.parse(hh.files.get(COUNT)!).answers.map((a: any) => [a.by, a.task])).toEqual([['person', task]])
  await submit($, PHRASE); await settle(hh)
  expect(casts(hh).map((x: any) => x.task_session_id)).toEqual([task])
})
test('answer, /ace-down does not reset the count', async ($, on) => {
  const hh = host(on, base())
  await personTask($, hh)
  await peerTurn($, hh)
  await $.command.run({ command: 'ace-down', args: '', origin: { kind: 'composer' } } as any)
  expect(JSON.parse(hh.files.get(COUNT)!).answers.map((a: any) => a.by)).toEqual(['person', 'peer'])
})
test('a command from a non-voter origin that opens a task stays a non-voter turn: no reset, counted as sdk, the record untouched', async ($, on) => {
  const hh = host(on, base())
  await personTask($, hh)
  const before = hh.files.get(REC)
  await cmd($, hh, 'sdk')
  expect([hh.files.get(REC) === before, JSON.parse(hh.files.get(COUNT)!).answers.map((a: any) => a.by)]).toEqual([true, ['person', 'sdk']])
})
// R4 (ruling): a text of the person typed while a turn runs that opens its OWN turn is the person's last typed prompt: the count restarts EMPTY at that turn's
// start, so its own answer is the one answer. A text delivered INTO the running turn is no reset.
test('a text typed mid-turn that opens its own turn, then a rejection = one vote on that turn\'s task', async ($, on) => {
  const hh = host(on, base())
  await submit($)
  const id = turn()
  await $.turn.start({ text: HUMAN, turnId: id } as any); await $.tool.call(EDIT as any)
  const second = HUMAN + ' and then the second hook as well'
  await $.prompt.submit({ text: second, wait: false, origin: { kind: 'composer' }, turnId: id } as any)   // typed while the turn runs: waits on disk
  await $.turn.complete({ answer: 'applied ' + st8a().a, durationMs: 5, isAborted: false, turnId: id, reason: 'answer' } as any); await settle(hh)
  const id2 = turn()
  await $.turn.start({ text: second, turnId: id2 } as any); await $.tool.call(EDIT as any)   // it opens its own turn
  const task = hh.state()!.task_session_id
  await $.turn.complete({ answer: 'applied ' + st8a().a, durationMs: 5, isAborted: false, turnId: id2, reason: 'answer' } as any); await settle(hh)
  expect(JSON.parse(hh.files.get(COUNT)!).answers.map((a: any) => [a.by, a.task])).toEqual([['person', task]])
  await submit($, PHRASE); await settle(hh)
  expect([casts(hh).map((x: any) => x.task_session_id), skips(hh)]).toEqual([[task], []])
})
test('a text delivered INTO the running turn (no own turn) is no reset: one answer, the vote is on the task', async ($, on) => {
  const hh = host(on, base())
  await submit($)
  const task = hh.state()!.task_session_id, id = turn()
  await $.turn.start({ text: HUMAN, turnId: id } as any); await $.tool.call(EDIT as any)
  await $.prompt.submit({ text: 'and please keep the old name', wait: false, origin: { kind: 'composer' }, turnId: id } as any)
  await $.turn.complete({ answer: 'applied ' + st8a().a, durationMs: 5, isAborted: false, turnId: id, reason: 'answer' } as any); await settle(hh)
  await submit($, PHRASE); await settle(hh)
  expect(casts(hh).map((x: any) => x.task_session_id)).toEqual([task])
})

test('a stretch whose launcher is not counted = a further answer', async ($, on) => {
  const hh = host(on, base({ files: SCOPE, search: scoped }))
  await personTask($, hh, { launch: ['toolu_bg1'] })
  await tasklessPrompt($, hh, 'composer')  // the person's prompt: the count starts again (its task-less answer is not counted); the launcher is no longer counted
  const before = hh.files.get(REC)
  await stretch($, hh, 'toolu_bg1')
  expect(hh.files.get(REC)).toBe(before)
  await submit($, PHRASE); await settle(hh)
  expect([casts(hh).length, skips(hh)]).toEqual([0, [['no_lessons', 1, ['task-notification']]]])
})

test('two stretches of one launcher: the first reaction votes, the second is refused as voted', async ($, on) => {
  const hh = host(on, base({ files: SCOPE, search: scoped }))
  const launcher = await personTask($, hh, { launch: ['toolu_bg1', 'toolu_bg2'] })
  await stretch($, hh, 'toolu_bg1', 'first stretch')
  // the first reaction: /ace-down (a command is no person prompt: the count stays, so the second stretch still continues the launcher)
  expect((await $.command.run({ command: 'ace-down', args: '', origin: { kind: 'composer' } } as any)).text).toMatch(/Vote noted/)
  await stretch($, hh, 'toolu_bg2', 'second stretch')
  expect([rec(hh).task_session_id, rec(hh).answer_tail]).toEqual([launcher, 'second stretch'])
  await submit($, PHRASE); await settle(hh)
  expect(casts(hh).map((x: any) => [x.path, x.task_session_id])).toEqual([['command', launcher]])
  expect(hh.rows().filter((x: any) => x.event === 'vote_refused').map((x: any) => [x.path, x.reason, x.task_session_id])).toEqual([['model', 'voted', launcher]])
})

test('F1 with the count: a non-voter prompt AFTER the answer does not reset the count, counts as an answer, and moves no record', async ($, on) => {
  const hh = host(on, base())
  await personTask($, hh)
  await peerTurn($, hh)
  const before = hh.files.get(REC)
  await tasklessPrompt($, hh, 'sdk')
  expect(hh.files.get(REC)).toBe(before)
  await submit($, PHRASE); await settle(hh)
  expect([casts(hh).length, skips(hh).filter((x: any) => x[0] !== 'origin')]).toEqual([0, [['several_answers', 3, ['person', 'peer', 'sdk']]]])
})
test('F1 with the count: a non-voter prompt and answer BEFORE the person\'s prompt is not counted (the person\'s prompt resets): the vote is on the person\'s task', async ($, on) => {
  const hh = host(on, base())
  await tasklessPrompt($, hh, 'sdk')
  const task = await personTask($, hh)
  await submit($, PHRASE); await settle(hh)
  expect(casts(hh).map((x: any) => x.task_session_id)).toEqual([task])
})

test('the reset: a new person prompt sets the count back', async ($, on) => {
  const hh = host(on, base())
  await personTask($, hh)
  await peerTurn($, hh)
  await submit($, HUMAN + ' next')                                       // a new person prompt: the count starts again
  expect(JSON.parse(hh.files.get(COUNT)!)).toEqual({ answers: [] })
  const id = turn(), task = hh.state()!.task_session_id
  await $.turn.start({ text: HUMAN, turnId: id } as any); await $.tool.call(EDIT as any)
  await $.turn.complete({ answer: 'applied ' + st8a().a, durationMs: 5, isAborted: false, turnId: id, reason: 'answer' } as any)
  await learned(hh, 3); await settle(hh)
  expect(JSON.parse(hh.files.get(COUNT)!).answers.map((a: any) => [a.by, a.task])).toEqual([['person', task]])
  await submit($, PHRASE); await settle(hh)
  expect(casts(hh).map((x: any) => x.task_session_id)).toEqual([task])
})

test('a sub-agent answer is never counted', async ($, on) => {
  const hh = host(on, base())
  await personTask($, hh)
  await $.turn.start({ text: 'sub', turnId: 'ta', agentId: 'agent-1' } as any)
  await $.turn.complete({ answer: 'sub done', durationMs: 5, isAborted: false, turnId: 'ta', reason: 'answer', agentId: 'agent-1' } as any)
  expect(JSON.parse(hh.files.get(COUNT)!).answers.map((a: any) => a.by)).toEqual(['person'])
})

// ---------- second read (S1-S6, R6) ----------
const HOUR = 3600 * 1000
// a task of the person with lessons that launches background shells; wait = its learn is awaited (false: a learn that is skipped or still in its self-evaluation)
async function launching($: any, hh: any, launch: string[], o: { text?: string; wait?: boolean } = {}) {
  const text = o.text ?? HUMAN
  await submit($, text)
  const tsid = hh.state()!.task_session_id as string, id = turn()
  await $.turn.start({ text, turnId: id } as any)
  for (const tu of launch) await $.tool.call({ tool: 'Bash', command: 'npm test', tool_use_id: tu, run_in_background: true } as any)
  await $.tool.call(EDIT as any)
  const n0 = hh.learns().length
  await $.turn.complete({ answer: 'applied ' + st8a().a, durationMs: 5, isAborted: false, turnId: id, reason: 'answer' } as any)
  if (o.wait !== false) await learned(hh, n0 + 1)
  await settle(hh)
  return tsid
}
// a notification stretch that itself launches another background shell
async function launchingStretch($: any, hh: any, tu: string, next: string) {
  const text = note(tu), id = turn()
  await $.prompt.submit({ text, wait: false, origin: { kind: 'task-notification' } } as any)
  await $.turn.start({ text, turnId: id } as any)
  await $.tool.call({ tool: 'Bash', command: 'npm run e2e', tool_use_id: next, run_in_background: true } as any)
  for (let i = 0; i < 3; i++) await $.tool.call({ tool: 'Bash', command: `step ${i}` } as any)
  const n0 = hh.learns().length
  await $.turn.complete({ answer: 'first stretch started the e2e run', durationMs: 5, isAborted: false, turnId: id, reason: 'answer' } as any)
  await learned(hh, n0 + 1); await settle(hh)
}
// the self-evaluation waits on a gate (its learn is not dispatched, so not sent, until release); the judges answer neutral
const gated = () => { let release = () => {}; const gate = new Promise<void>(r => { release = r })
  return { release: () => release(), model: (req: any) => req.system ? { isAnswered: true, text: JSON.stringify({ label: String(req.prompt).includes('<user_message>\nplomvar') ? 'reject' : 'neutral', confidence: String(req.prompt).includes('<user_message>\nplomvar') ? 0.95 : 0.9 }) } : gate.then(() => ({ isAnswered: true, text: '{"used": []}' })) } }
const bys = (hh: any) => JSON.parse(hh.files.get(COUNT)!).answers.map((a: any) => a.by)

test('a stretch of a stretch of the person\'s task is not a further answer', async ($, on) => {
  const hh = host(on, base())
  const launcher = await launching($, hh, ['toolu_bg1'])
  await launchingStretch($, hh, 'toolu_bg1', 'toolu_bg2')
  await stretch($, hh, 'toolu_bg2', 'second stretch')
  expect([bys(hh), rec(hh).task_session_id, rec(hh).answer_tail]).toEqual([['person'], launcher, 'second stretch'])
  await submit($, PHRASE); await settle(hh)
  expect(casts(hh).map((x: any) => x.task_session_id)).toEqual([launcher])
})
test('a stretch whose launcher\'s learn was skipped is not a further answer', async ($, on) => {
  const hh = host(on, base())
  const launcher = await launching($, hh, ['toolu_bg1'], { text: 'tail -n 200 logs/nightly-build.log', wait: false })  // trivial_task (a shell command): its learn is skipped, never sent
  expect(hh.rows().some((r: any) => r.event === 'learn_skipped' && r.reason === 'trivial_task')).toBe(true)
  await stretch($, hh, 'toolu_bg1')
  expect([bys(hh), rec(hh).task_session_id, rec(hh).answer_tail, rec(hh).stretch]).toEqual([['person'], launcher, 'the stretch found the flaky test', true])
})
test('a stretch whose launcher is not sent yet is not a further answer', async ($, on) => {
  const g = gated(), hh = host(on, base({ selfEval: true, model: g.model }))
  const launcher = await launching($, hh, ['toolu_bg1'], { wait: false })  // its self-evaluation still runs: not sent
  await stretch($, hh, 'toolu_bg1')
  expect([bys(hh), rec(hh).task_session_id, rec(hh).answer_tail]).toEqual([['person'], launcher, 'the stretch found the flaky test'])
  g.release(); await learned(hh, 2); await settle(hh)
})
test('a late final write of the launcher keeps the stretch\'s tail', async ($, on) => {
  const g = gated(), hh = host(on, base({ selfEval: true, model: g.model }))
  const launcher = await launching($, hh, ['toolu_bg1'], { wait: false })
  await stretch($, hh, 'toolu_bg1')
  g.release(); await learned(hh, 2); await settle(hh)  // the stretch's own learn, then the launcher's
  expect([rec(hh).task_session_id, rec(hh).state, rec(hh).answer_tail, rec(hh).stretch, rec(hh).applied_log_ids]).toEqual([launcher, 'final', 'the stretch found the flaky test', true, [st8a().log]])
})
test('a late final write of an older task does not overwrite a newer record', async ($, on) => {
  const g = gated(), hh = host(on, base({ selfEval: true, model: g.model }))
  await launching($, hh, [], { wait: false })                   // T1: provisional, its self-evaluation waits
  const t2 = await launching($, hh, [], { text: HUMAN + ' and the second hook', wait: false })  // T2: provisional over it
  g.release(); await learned(hh, 2); await settle(hh)
  expect([rec(hh).task_session_id, rec(hh).state]).toEqual([t2, 'final'])
})
const FU = { [FOLLOWUP_FILE]: JSON.stringify({ mode: 'shadow', at: 1_800_000_000, org: 'org_t', project: 'prj_t' }) }
const fuSearch = () => ({ stdout: JSON.stringify({ ...JSON.parse(S8), followup_judging: 'shadow' }) })
const TF = `${SDIR}/followup-target.json`
for (const [what, o] of [['aborted', { aborted: true }], ['deferred', { defer: true }]] as const)
  test(`a ${what} stretch leaves the follow-up target`, async ($, on) => {
    const hh = host(on, base({ files: FU, search: fuSearch }))
    await launching($, hh, ['toolu_bg1'])
    const tf = hh.files.get(TF)
    expect(tf).toBeTruthy()
    const text = note('toolu_bg1'), id = turn()
    await $.prompt.submit({ text, wait: false, origin: { kind: 'task-notification' } } as any)
    await $.turn.start({ text, turnId: id } as any)
    for (let i = 0; i < 3; i++) await $.tool.call({ tool: 'Bash', command: `step ${i}` } as any)
    if ('defer' in o) await ($ as any).classic.Stop({ session_id: SID, background_tasks: [{ type: 'subagent', status: 'running' }] })
    await $.turn.complete({ answer: 'half', durationMs: 5, isAborted: 'aborted' in o, turnId: id, reason: 'aborted' in o ? 'aborted' : 'answer' } as any)
    await settle(hh)
    expect(hh.files.get(TF)).toBe(tf)
  })
test('a snapshot record keeps the launcher\'s time: older than six hours stays stale', async ($, on) => {
  const hh = host(on, base({ files: SCOPE, search: scoped }))
  const launcher = await launching($, hh, ['toolu_bg1'])
  const entryAt = JSON.parse(hh.files.get(COUNT)!).answers.find((a: any) => a.task === launcher).at
  hh.files.delete(REC)
  await hh.clock.advance(6 * HOUR + 1000)
  await stretch($, hh, 'toolu_bg1')
  // the snapshot record carries the launcher's own answer time (not now): the clock moved 6 h + 1 s past that time above, so the record is stale by time
  const r = rec(hh)
  expect([r.task_session_id, r.stretch, r.at]).toEqual([launcher, true, entryAt])
  await submit($, PHRASE); await settle(hh)
  expect([casts(hh).length, hh.rows().filter((x: any) => x.event === 'rejection_check').pop().failed]).toEqual([0, 'prev_stale'])
})
test('the tail move does not revive a stale record', async ($, on) => {
  const hh = host(on, base())
  const launcher = await launching($, hh, ['toolu_bg1'])
  const at = rec(hh).at
  await hh.clock.advance(6 * HOUR + 1000)
  await stretch($, hh, 'toolu_bg1')
  expect([rec(hh).task_session_id, rec(hh).at]).toEqual([launcher, at])
  await submit($, PHRASE); await settle(hh)
  expect([casts(hh).length, hh.rows().filter((x: any) => x.event === 'rejection_check').pop().failed]).toEqual([0, 'prev_stale'])
})
// a turn that starts without a prompt of its own (here: none submitted for it)
async function bareTurn($: any, hh: any) { const id = turn(); await $.turn.start({ text: 'x', turnId: id } as any); await $.turn.complete({ answer: 'y', durationMs: 5, isAborted: false, turnId: id, reason: 'answer' } as any); await settle(hh) }
test('a vote command leaves no opener behind', async ($, on) => {
  const hh = host(on, base())
  await personTask($, hh)
  await $.prompt.submit({ text: '/ace-down', wait: false, origin: { kind: 'composer' }, command: { name: 'ace-down', args: '' } } as any)  // starts no turn
  await bareTurn($, hh)
  expect(bys(hh)).toEqual(['person', 'other'])
})
test('the answer to a typed command without a task counts and does not reset', async ($, on) => {
  const hh = host(on, base())
  await personTask($, hh)
  await $.prompt.submit({ text: '/compact', wait: false, origin: { kind: 'composer' }, command: { name: 'compact', args: '' } } as any)
  await bareTurn($, hh)
  expect(bys(hh)).toEqual(['person', 'other'])
})
// S6 (ruling): nothing identifies a short typed text that the host runs as its own turn (no waiting file, no prompt event): no certainty, no reset. The turn
// is counted with the word other (never a machine word).
test('a short text typed mid-turn that runs as its own turn counts and does not reset', async ($, on) => {
  const hh = host(on, base())
  await submit($)
  const id = turn()
  await $.turn.start({ text: HUMAN, turnId: id } as any); await $.tool.call(EDIT as any)
  await $.prompt.submit({ text: 'ja', wait: false, origin: { kind: 'composer' }, turnId: id } as any)   // too short for a waiting task file
  const n0 = hh.learns().length
  await $.turn.complete({ answer: 'applied ' + st8a().a, durationMs: 5, isAborted: false, turnId: id, reason: 'answer' } as any); await learned(hh, n0 + 1); await settle(hh)
  const id2 = turn()
  await $.turn.start({ text: 'ja', turnId: id2 } as any)
  await $.turn.complete({ answer: 'gut', durationMs: 5, isAborted: false, turnId: id2, reason: 'answer' } as any); await settle(hh)
  expect(bys(hh)).toEqual(['person', 'other'])
  await submit($, PHRASE); await settle(hh)
  expect([casts(hh).length, skips(hh)]).toEqual([0, [['several_answers', 2, ['person', 'other']]]])
})
test('a machine turn whose text equals a text the person typed mid-turn is not the person\'s', async ($, on) => {
  const hh = host(on, base())
  await submit($)
  const id = turn()
  await $.turn.start({ text: HUMAN, turnId: id } as any); await $.tool.call(EDIT as any)
  await $.prompt.submit({ text: WRAPPED, wait: false, origin: { kind: 'composer' }, turnId: id } as any)   // the person types the very text mid-turn
  const n0 = hh.learns().length
  await $.turn.complete({ answer: 'applied ' + st8a().a, durationMs: 5, isAborted: false, turnId: id, reason: 'answer' } as any); await learned(hh, n0 + 1); await settle(hh)
  const peer = await peerTurn($, hh)                                   // a peer turn with that same text
  expect(bys(hh)).toEqual(['person', 'peer'])
  expect(rec(hh).task_session_id).toBe(peer)
  await submit($, PHRASE); await settle(hh)
  expect([casts(hh).length, skips(hh)]).toEqual([0, [['several_answers', 2, ['person', 'peer']]]])
})
// the flaw the S6 head match had (containment, no origin): a turn no prompt event bound, whose text CONTAINS a text the person typed mid-turn
test('a turn no prompt event bound whose text contains a text the person typed mid-turn is not the person\'s: no reset, opener other', async ($, on) => {
  const hh = host(on, base())
  await submit($)
  const id = turn()
  await $.turn.start({ text: HUMAN, turnId: id } as any); await $.tool.call(EDIT as any)
  await $.prompt.submit({ text: 'ja weiter', wait: false, origin: { kind: 'composer' }, turnId: id } as any)
  const n0 = hh.learns().length
  await $.turn.complete({ answer: 'applied ' + st8a().a, durationMs: 5, isAborted: false, turnId: id, reason: 'answer' } as any); await learned(hh, n0 + 1); await settle(hh)
  const id2 = turn(), text = '<task-notification>\n<summary>ja weiter</summary>\n<status>completed</status>\n</task-notification>'
  await $.turn.start({ text, turnId: id2 } as any)
  await $.turn.complete({ answer: 'noted', durationMs: 5, isAborted: false, turnId: id2, reason: 'answer' } as any); await settle(hh)
  expect(bys(hh)).toEqual(['person', 'other'])
  await submit($, PHRASE); await settle(hh)
  expect([casts(hh).length, skips(hh)]).toEqual([0, [['several_answers', 2, ['person', 'other']]]])
})
test('an already empty count file is not rewritten', async ($, on) => {
  const hh = host(on, base())
  await submit($, PHRASE); await settle(hh)                    // the first person prompt writes the empty count
  expect(JSON.parse(hh.files.get(COUNT)!)).toEqual({ answers: [] })
  const w0 = hh.runs.filter((r: any) => r.argv[2] === PRIVATE_WRITE_SH && r.argv[4] === COUNT).length
  await submit($, PHRASE + ' wirklich'); await settle(hh)
  expect(hh.runs.filter((r: any) => r.argv[2] === PRIVATE_WRITE_SH && r.argv[4] === COUNT).length).toBe(w0)
})

// ---------- V1: a real (fractional) clock ----------
test('the answer count with a real clock: the snapshot record has a numeric at, the key votes on it, and every count entry keeps a numeric at', async ($, on) => {
  const hh = host(on, base({ files: SCOPE, search: scoped }))
  await start($)
  await hh.clock.advance(123)                                    // T0 + 0.123 s: every time from here on is fractional, as in production
  const launcher = await launching($, hh, ['toolu_bg1'])
  hh.files.delete(REC)                                           // no record names the launcher: the stretch builds the snapshot record
  await stretch($, hh, 'toolu_bg1')
  const raw = hh.files.get(REC)!
  expect([raw.includes('"v"'), typeof JSON.parse(raw).at, Number.isInteger(JSON.parse(raw).at), JSON.parse(raw).task_session_id]).toEqual([false, 'number', false, launcher])
  const ui = await $.ui.mount(BAND); await ui.press({ key: 'vote-up' }); await settle(hh); await ui.unmount()
  expect(casts(hh).map((x: any) => [x.path, x.task_session_id, x.scope])).toEqual([['key', launcher, 'shown']])
  for (let i = 0; i < 3; i++) await peerTurn($, hh)              // three more counted answers: three more writes of the count file
  const count = hh.files.get(COUNT)!
  expect([count.includes('"v"'), JSON.parse(count).answers.length, JSON.parse(count).answers.every((a: any) => typeof a.at === 'number')]).toEqual([false, 4, true])
})

// ---------- V4: a record older than six hours takes no vote by words, retrieval id or not ----------
const UNRES = { [`${ROOT}/${switchFileFor(UNRESOLVED_FILE, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }) }
const unresSearch = () => ({ stdout: JSON.stringify({ ...JSON.parse(S8), feedback_unresolved: true }) })
const S8_RID = JSON.parse(S8).retrieval_id as string
// the person's task; answer: names a lesson (evidenced ids) or not ('done': no ids, a retrieval id only)
async function plainTask($: any, hh: any, answer: string) {
  await submit($)
  const tsid = hh.state()!.task_session_id as string, id = turn()
  await $.turn.start({ text: HUMAN, turnId: id } as any); await $.tool.call(EDIT as any)
  const n0 = hh.learns().length
  await $.turn.complete({ answer, durationMs: 5, isAborted: false, turnId: id, reason: 'answer' } as any)
  await learned(hh, n0 + 1); await settle(hh)
  return tsid
}
const lastCheck = (hh: any) => hh.rows().filter((x: any) => x.event === 'rejection_check').pop()
test('a record older than six hours with a retrieval id, unresolved votes announced, count 1: a typed rejection votes nothing, no judge call, the row says prev_stale', async ($, on) => {
  const hh = host(on, base({ files: UNRES, search: unresSearch, model: reject }))
  await plainTask($, hh, 'done')
  expect(rec(hh).retrieval_id).toBe(S8_RID)
  await hh.clock.advance(6 * HOUR + 1000)
  await submit($, PHRASE); await settle(hh)
  expect([casts(hh).length, voteTrace(hh).feedback, lastCheck(hh).failed]).toEqual([0, undefined, 'prev_stale'])
  const m0 = judged(hh)
  await submit($, NEUTRAL); await settle(hh)                     // the judged path: no judge call either
  expect([judged(hh) - m0, casts(hh).length, lastCheck(hh).failed]).toEqual([0, 0, 'prev_stale'])
})
test('a fresh record without ids but with a retrieval id, unresolved votes announced: the typed rejection is the unresolved vote, as today', async ($, on) => {
  const hh = host(on, base({ files: UNRES, search: unresSearch }))
  await plainTask($, hh, 'done')
  await submit($, PHRASE); await settle(hh)
  expect(voteTrace(hh).feedback).toEqual({ kind: 'downvote', unresolved: true, target_retrieval_id: S8_RID, detect_label: 'reject', detect_source: 'model', model_conf: 0.95 })
})
test('the key and /ace-down on a record older than six hours: as today, nothing to vote on (stale_record), no band row, no vote', async ($, on) => {
  const hh = host(on, base({ files: UNRES, search: unresSearch }))
  await start($)
  const task = await plainTask($, hh, 'applied ' + st8a().a)
  await hh.clock.advance(6 * HOUR + 1000)
  const ui = await $.ui.mount(BAND)
  let drawn = true
  try { await ui.press({ key: 'vote-up' }) } catch { drawn = false }
  await ui.unmount()
  expect((await $.command.run({ command: 'ace-down', args: '', origin: { kind: 'composer' } } as any)).text).toBe('ACE: Nothing to vote on (no recent answer with patterns).')
  expect([drawn, casts(hh).length, hh.rows().filter((x: any) => x.event === 'vote_refused').map((x: any) => [x.path, x.reason, x.task_session_id])]).toEqual([false, 0, [['command', 'stale_record', task]]])
})
