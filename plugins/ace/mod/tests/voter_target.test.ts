// A prompt that may not vote (lib/text.ts voterOrigin: sdk, channel, slack-ping; the plugin still treats it as a person's prompt) never moves, empties or
// replaces the vote target record (last-main-applied.json) or the follow-up target (followup-target.json): its task-less Stop, its own task's provisional /
// final record, its aborted and deferred turns leave both byte-identical. The person's next reaction finds the record exactly as it was before (ids, answer
// tail, time, state). A composer prompt in the same place behaves as before (control). Machine-origin turns are untouched by this rule (machine_turns.test.ts).
// With the answer count (vote_target_count.test.ts) the non-voter's answer is a second answer since the person's prompt: the person's WORDS then vote on
// nothing (several_answers); /ace-down still votes on the record its row shows, which is the first task's, byte-identical.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { HUMAN, SDIR, SID, done, host, mainTask, st8a, submit, voteTrace } from './helpers.ts'
import { FOLLOWUP_FILE } from './vote_scenarios.ts'
import { flushRejections } from '../handlers/prompt.ts'
import { REJECTION_SYSTEM } from '../lib/rejection.ts'

const REC = `${SDIR}/last-main-applied.json`, TF = `${SDIR}/followup-target.json`, PF = `${SDIR}/pending-followup.json`
const RID = '00000000-0000-4000-8000-000000000001'
const NON_VOTERS = ['sdk', 'channel', 'slack-ping']
const originOf = (kind: string): any => kind === 'channel' ? { kind, server: 'chat' } : { kind }
const NEUTRAL = 'could you look at the second file again please'
const EDIT = { tool: 'Edit', file_path: '/proj/y.py', old_string: 'c', new_string: 'd' }, BASH = { tool: 'Bash', command: 'pytest -q tests' }
const reject = () => ({ isAnswered: true, text: JSON.stringify({ label: 'reject', confidence: 0.95 }) })
const resp = (mode?: string) => () => { const o = JSON.parse(S8); o.retrieval_id = RID; if (mode) o.followup_judging = mode === 'live' ? true : 'shadow'; return { stdout: JSON.stringify(o) } }
const base = (o: any = {}) => ({ defaultArm: true, mockClock: true, search: resp(o.mode), env: { ACE_FEEDBACK_DOWNVOTE: '1' }, ...(o.model ? { model: o.model } : {}),
  files: o.mode ? { [FOLLOWUP_FILE]: JSON.stringify({ mode: o.mode, at: 1_800_000_000, org: 'org_t', project: 'prj_t' }) } : {} })
const settle = async (h: any) => { await h.clock.advance(1); await flushRejections(); for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 1)) }
const casts = (h: any) => h.rows().filter((r: any) => r.event === 'vote_cast')
const rec = (h: any) => JSON.parse(h.files.get(REC)!)
const skips = (h: any) => h.rows().filter((r: any) => r.event === 'reaction_skipped' && r.reason !== 'origin').map((r: any) => [r.reason, r.count, r.openers])  // the count rows (not the non-voter's own origin row)
const down = async ($: any) => (await $.command.run({ command: 'ace-down', args: '', origin: { kind: 'composer' } } as any)).text as string

// the person's task with lessons, learned: its final record names the lesson it applied
async function personTask($: any, h: any) {
  await mainTask($, h)
  await done($, 'applied ' + st8a().a)
  await settle(h)
  return { rec: h.files.get(REC), tf: h.files.get(TF), tsid: rec(h).task_session_id as string }
}
const prompt = ($: any, text: string, kind: string) => $.prompt.submit({ text, wait: false, origin: originOf(kind) } as any)
// a task-less turn of a prompt ("ok": too short to be a task)
async function taskless($: any, kind: string, turnId = 't9') {
  await prompt($, 'ok', kind)
  await $.turn.start({ text: 'ok', turnId } as any)
  await $.turn.complete({ answer: 'alles klar', durationMs: 5, isAborted: false, turnId, reason: 'answer' } as any)
}
// a real task of a prompt: tool work, the answer names the lesson (it has lessons: the same search), ends normally
async function realTask($: any, h: any, kind: string, turnId = 't2', o: { aborted?: boolean; defer?: boolean } = {}) {
  await prompt($, HUMAN + ' and also the second hook', kind)
  await $.turn.start({ text: 'go', turnId } as any)
  await $.tool.call(EDIT as any); await $.tool.call(BASH as any)
  if (o.defer) await ($ as any).classic.Stop({ session_id: SID, background_tasks: [{ type: 'shell', status: 'running' }] })
  await $.turn.complete({ answer: 'applied ' + st8a().a, durationMs: 5, isAborted: !!o.aborted, turnId, reason: o.aborted ? 'aborted' : 'answer' } as any)
  await settle(h)
}

// ---------- (1) + (2) a task-less non-voter turn ----------
for (const kind of NON_VOTERS) {
  test(`${kind} "ok" (task-less) between the task and the person's reaction: record byte-identical; /ace-down votes on the first task's ids`, async ($, on) => {
    const h = host(on, base())
    const first = await personTask($, h)
    await taskless($, kind)
    expect(h.files.get(REC)).toBe(first.rec)
    expect(await down($)).toMatch(/Vote noted/)
    expect(voteTrace(h).feedback).toMatchObject({ kind: 'downvote', applied_log_ids: [st8a().log] })
    expect(casts(h).map((r: any) => [r.task_session_id, r.target_state])).toEqual([[first.tsid, 'final']])
  })
  for (const text of [NEUTRAL])
    test(`${kind} "ok" (task-less) is a second answer: the person's typed text votes nothing, no judge call, one several_answers row [person, ${kind}]`, async ($, on) => {
      const h = host(on, base({ model: reject }))
      await personTask($, h)
      await taskless($, kind)
      await submit($, text); await settle(h)
      expect([casts(h).length, h.modelCalls.filter((c: any) => c.system === REJECTION_SYSTEM).length]).toEqual([0, 0])
      expect(skips(h)).toEqual([['several_answers', 2, ['person', kind]]])
    })
}

// ---------- (3) a non-voter prompt that opens a real task ----------
for (const kind of NON_VOTERS) {
  test(`${kind} prompt with a real task (tools, lessons, normal end): learned, but the record stays byte-identical; /ace-down votes on the first task`, async ($, on) => {
    const h = host(on, base())
    const first = await personTask($, h)
    await realTask($, h, kind)
    expect(h.learns().length).toBe(2)  // its task is still learned (only the target is left alone)
    expect(h.files.get(REC)).toBe(first.rec)
    expect(await down($)).toMatch(/Vote noted/)
    expect(casts(h).map((r: any) => r.task_session_id)).toEqual([first.tsid])
  })
}
test('sdk prompt whose turn is aborted: no aborted record over the person\'s record', async ($, on) => {
  const h = host(on, base())
  const first = await personTask($, h)
  await realTask($, h, 'sdk', 't2', { aborted: true })
  expect(h.files.get(REC)).toBe(first.rec)
})
test('sdk prompt whose task is deferred (background work), then its notification: no deferred, provisional or final record over the person\'s', async ($, on) => {
  const h = host(on, base())
  const first = await personTask($, h)
  await realTask($, h, 'sdk', 't2', { defer: true })
  expect(h.files.get(REC)).toBe(first.rec)
  const note = '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command "npm test" completed (exit code 0)</summary>\n</task-notification>'
  await $.prompt.submit({ text: note, wait: false, origin: { kind: 'task-notification' } } as any)
  await $.turn.start({ text: note, turnId: 'n1' } as any)
  await $.turn.complete({ answer: 'applied ' + st8a().a, durationMs: 5, isAborted: false, turnId: 'n1', reason: 'answer' } as any)
  await settle(h)
  expect(h.files.get(REC)).toBe(first.rec)
})

// ---------- (4) the follow-up target ----------
for (const mode of ['shadow', 'live'])
  for (const kind of ['sdk', 'channel']) {
    test(`follow-up ${mode}: a ${kind} task-less turn and a ${kind} task leave followup-target.json untouched; the person's reply then queues no follow-up (several_answers)`, async ($, on) => {
      const h = host(on, base({ mode }))
      const first = await personTask($, h)
      expect(first.tf).toBeTruthy()
      await taskless($, kind)
      expect(h.files.get(TF)).toBe(first.tf)
      await realTask($, h, kind)
      expect([h.files.get(TF), h.files.get(REC)]).toEqual([first.tf, first.rec])
      await submit($, 'no, please use the other config file for this'); await settle(h)
      expect([h.files.has(PF), skips(h)[0]?.[0]]).toEqual([false, 'several_answers'])
    })
  }

// ---------- (5) control: a composer prompt in the same place behaves as before ----------
test('control: composer "ok" (task-less) keeps the record of the task (ids, at), moves the tail, flags it kept; removes the follow-up target', async ($, on) => {
  const h = host(on, base({ mode: 'shadow' }))
  const first = await personTask($, h)
  await taskless($, 'composer')
  const before = JSON.parse(first.rec!)
  expect(rec(h)).toEqual({ ...before, answer_tail: 'alles klar', kept_past_taskless: true, state: 'kept' })
  expect(h.files.has(TF)).toBe(false)
  expect(await down($)).toMatch(/Vote noted/)  // a kept record is not judged by words; the hand vote takes it
  expect(casts(h).map((r: any) => [r.task_session_id, r.target_state, 'kept_past_taskless' in r])).toEqual([[first.tsid, 'kept', false]])  // the flag is on the record (above) and in target_state; a hand vote_cast has no kept_past_taskless field
})
test('control: a composer task replaces the record with its own', async ($, on) => {
  const h = host(on, base())
  const first = await personTask($, h)
  await realTask($, h, 'composer')
  expect(rec(h).task_session_id).not.toBe(first.tsid)
  expect(rec(h).state).toBe('final')
})
test('control: a bridge task-less turn keeps-and-moves the record as a composer one does', async ($, on) => {
  const h = host(on, base())
  await personTask($, h)
  await taskless($, 'bridge')
  expect([rec(h).state, rec(h).answer_tail]).toEqual(['kept', 'alles klar'])
})
