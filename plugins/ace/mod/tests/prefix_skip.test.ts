// ACE mod suite: ACE_MACHINE_PROMPT_PREFIXES keeps its released meaning (v8.4.29 handlers/prompt.ts: skipReason(text, s.minChars, s.extraPrefixes)):
// a prompt that begins with a declared prefix is SKIPPED (search_skipped machine_prompt): no search, no learn, no trace, no partial trace, no follow-up,
// no vote, whatever the origin; a sub-agent brief that begins with one is skipped too (plain prefix, as released). Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, HUMAN, SDIR, done, host, settle, spawn, st8a, submit, until } from './helpers.ts'
import { flushRejections } from '../handlers/prompt.ts'
import { REJECTION_SYSTEM } from '../lib/rejection.ts'

const TEXT = 'relay note: please rebuild the docs index and run the link checker'
const rowsOf = (h: any, ...ev: string[]) => h.rows().filter((r: any) => ev.includes(r.event))
const mk = (on: any) => host(on, { search: () => ({ stdout: S8 }), env: { ACE_MACHINE_PROMPT_PREFIXES: 'relay note:', ACE_FEEDBACK_DOWNVOTE: '1', ACE_FEEDBACK_UPVOTE: '1' } })
const turn = async ($: any, text: string) => {
  await $.turn.start({ text, turnId: 't1' } as any)
  for (let i = 0; i < 3; i++) await $.tool.call({ tool: 'Bash', command: `step ${i}` } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($, 'finished')
}
for (const [name, origin] of [['composer', { kind: 'composer' }], ['bridge', { kind: 'bridge' }], ['no origin object', undefined]] as const)
  test(`a turn-start prompt that begins with a declared machine prefix is skipped (${name}): nothing is sent`, async ($, on) => {
    const h = mk(on)
    await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
    await $.prompt.submit({ text: TEXT, wait: false, origin, isMeta: false } as any)
    await turn($, TEXT)
    // no learn_skipped row exists on this path (the turn is not a wake: handlers/turn.ts ends it before the no-state row at :107); the turn_end row is its end marker
    await until('the turn_end row of this turn (not_a_wake; no learn follows)', () => rowsOf(h, 'turn_end').some((r: any) => r.reason === 'not_a_wake'))
    expect(rowsOf(h, 'search_skipped').map((r: any) => r.reason)).toContain('machine_prompt')
    expect(h.searches().length).toBe(0)
    expect(h.learns().length).toBe(0)
    expect([...h.files.keys()].filter((k: string) => /ace-trace-|pending-followup|followup-target|vote-claim-|last-main-applied/.test(k))).toEqual([])
    expect(h.state()?.task_origin).toBeUndefined()
  })
test('a sub-agent brief that begins with a declared machine prefix is skipped (plain prefix, as released)', async ($, on) => {
  const h = mk(on)
  await spawn($, TEXT)
  expect(h.searches().length).toBe(0)
  expect(rowsOf(h, 'search_skipped').some((r: any) => r.hook === 'SubagentStart' && r.reason === 'machine_prompt')).toBe(true)
})

// ---------- votes: a prompt skipped as machine_prompt (declared prefix) is not the person ----------
// it casts no vote, makes no judge call, writes no follow-up, does not reset the answer count, and its turn's opener word is its origin kind (composer), not
// person: its answer counts as one something else opened, without lessons (after A's answer: two answers, several_answers; alone: no_lessons); the key
// still votes on the last record.
declare const h: any
const REC = `${SDIR}/last-main-applied.json`, COUNT = `${SDIR}/answers-since-prompt.json`
const BAND = { plugin: 'ace', component: 'AbovePrompt', surface: 'terminal', props: { hasSurvey: false, isCollapsed: false, isWorking: false, bodyRows: 10, bodyColumns: 120 } } as any
const vhost = (on: any) => {
  on('ui.render', async (x: any, e: any, next: any) => { try { return await next(e) } catch (err) { if (!/no implementation for ui\.render/.test(String(err))) throw err; return h(x.ui.resolve(e).Box, null) } })
  return host(on, { defaultArm: true, noDedupe: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_MACHINE_PROMPT_PREFIXES: 'relay note:', ACE_FEEDBACK_DOWNVOTE: '1', ACE_FEEDBACK_UPVOTE: '1' },
    model: () => ({ isAnswered: true, text: JSON.stringify({ label: 'reject', confidence: 0.95 }) }) })
}
// clock.advance(1) + flushRejections() drain the one deferred judge call (handlers/prompt.ts:122); no timer needed
const flush = async (hh: any) => { await hh.clock.advance(1); await flushRejections() }
const casts = (hh: any) => hh.rows().filter((r: any) => r.event === 'vote_cast')
const judged = (hh: any) => hh.modelCalls.filter((c: any) => c.system === REJECTION_SYSTEM).length
async function taskA($: any, hh: any) {
  await submit($)
  const tsid = hh.state()!.task_session_id as string
  await $.turn.start({ text: HUMAN, turnId: 'ta1' } as any); await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  const n0 = hh.learns().length
  await $.turn.complete({ answer: 'applied ' + st8a().a, durationMs: 5, isAborted: false, turnId: 'ta1', reason: 'answer' } as any)
  await settle(hh, n0 + 1); await flush(hh)
  return tsid
}
test('A learned, then a declared-prefix prompt with a rejecting text: no vote, no judge call, the count file untouched', async ($, on) => {
  const hh = vhost(on)
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await taskA($, hh)
  const count = hh.files.get(COUNT), m0 = judged(hh), r0 = hh.rows().length
  expect(count).toBeTruthy()
  await $.prompt.submit({ text: 'relay note: plomvar treskel, the change again', wait: false, origin: { kind: 'composer' }, isMeta: false } as any)
  await until('this prompt\'s own search_skipped machine_prompt row', () => hh.rows().slice(r0).some((r: any) => r.event === 'search_skipped' && r.hook === 'UserPromptSubmit' && r.reason === 'machine_prompt'))
  await flush(hh)
  const rows = hh.rows().slice(r0)  // this prompt's rows only (task A's own prompt was a reaction chance too)
  expect([casts(hh).length, judged(hh) - m0, hh.files.get(COUNT) === count, rows.filter((r: any) => ['rejection_check', 'reaction_seen', 'reaction_skipped', 'followup_check'].includes(r.event)).length]).toEqual([0, 0, true, 0])
  expect(hh.files.has(`${SDIR}/pending-followup.json`)).toBe(false)
})
test('A learned, a neutral declared-prefix prompt and its answer, then a typed rejection: reaction_skipped several_answers [person, composer] (A and the prefix turn\'s answer both count), no vote_cast; the key still votes on A\'s record', async ($, on) => {
  const hh = vhost(on)
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  const a = await taskA($, hh)
  await $.prompt.submit({ text: TEXT, wait: false, origin: { kind: 'composer' }, isMeta: false } as any)
  await $.turn.start({ text: TEXT, turnId: 'tp1' } as any)
  await $.turn.complete({ answer: 'rebuilt', durationMs: 5, isAborted: false, turnId: 'tp1', reason: 'answer' } as any); await flush(hh)
  expect(JSON.parse(hh.files.get(COUNT)!).answers.map((x: any) => [x.by, x.task, x.lessons])).toEqual([['person', a, true], ['composer', null, false]])
  await submit($, 'plomvar treskel the change'); await flush(hh)
  expect([casts(hh).length, hh.rows().filter((r: any) => r.event === 'reaction_skipped').map((r: any) => [r.reason, r.count, r.openers])]).toEqual([0, [['several_answers', 2, ['person', 'composer']]]])
  const ui = await $.ui.mount(BAND); await ui.press({ key: 'vote-up' }); await flush(hh); await ui.unmount()
  expect(casts(hh).map((r: any) => [r.path, r.task_session_id])).toEqual([['key', a]])
})
test('the person\'s own turn aborted, then a neutral declared-prefix prompt and its answer: the one counted answer has no lessons, a typed rejection is reaction_skipped no_lessons [composer]', async ($, on) => {
  const hh = vhost(on)
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 'ta1' } as any); await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await $.turn.complete({ answer: 'half', durationMs: 5, isAborted: true, turnId: 'ta1', reason: 'aborted' } as any); await flush(hh)
  await $.prompt.submit({ text: TEXT, wait: false, origin: { kind: 'composer' }, isMeta: false } as any)
  await $.turn.start({ text: TEXT, turnId: 'tp1' } as any)
  await $.turn.complete({ answer: 'rebuilt', durationMs: 5, isAborted: false, turnId: 'tp1', reason: 'answer' } as any); await flush(hh)
  await submit($, 'plomvar treskel the change'); await flush(hh)
  expect([casts(hh).length, hh.rows().filter((r: any) => r.event === 'reaction_skipped').map((r: any) => [r.reason, r.count, r.openers])]).toEqual([0, [['no_lessons', 1, ['composer']]]])
})
