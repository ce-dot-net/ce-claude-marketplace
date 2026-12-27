// Behaviour a typed rejection keeps now that only the judge finds it (the 8.4.2 golden scenarios a phrase decided are gone): a Python-written record,
// the self-eval window, a sink session, a headless session, one feedback per task across a hand vote and a judged text, a held login.
// The judge is stubbed (reject at 0.8 = the strong gate); the typed words are made up.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, HOME, ROOT, SDIR, done, host, mainTask, st8a, submit } from './helpers.ts'
import { sha256Hex } from '../lib/cohort.ts'
import { flushRejections } from '../handlers/prompt.ts'
import { REJECTION_SYSTEM } from '../lib/rejection.ts'

const TEXT = 'vornek plasti drumel the ordo'
const TEXT2 = 'skelvin trapo morrish again'
const REC = `${SDIR}/last-main-applied.json`
const REJECT = { isAnswered: true, text: JSON.stringify({ label: 'reject', confidence: 0.8 }) }
const tick = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 2)) }
const settle = async (h: any) => { await h.clock.advance(1); await flushRejections(); for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 1)) }
const start = ($: any, interactive = true) => $.session.start({ cwd: CWD, surface: null, isInteractive: interactive } as any)
const base = (o: any = {}) => ({ defaultArm: true, noDedupe: true, mockClock: true, search: () => ({ stdout: S8 }), model: () => REJECT, ...o, env: { ACE_FEEDBACK_DOWNVOTE: '1', ...(o.env ?? {}) } })
const run = async ($: any, name: string) => (await $.command.run({ command: name, args: '' })).text as string
const judged = (h: any, text: string) => h.modelCalls.filter((c: any) => c.system === REJECTION_SYSTEM && String(c.prompt).includes('<user_message>\n' + text + '\n')).length
const check = (h: any, text: string) => h.rows().filter((x: any) => x.event === 'rejection_check' && x.chars === [...text].length).pop()
const queued = (h: any) => h.enqueued.map((q: any) => JSON.parse(q.body ?? 'null')).filter((t: any) => t?.feedback).map((t: any) => t.feedback)
const voteRows = (h: any) => h.rows().filter((r: any) => /^vote_/.test(r.event) && r.event !== 'vote_row_shown')
  .map((r: any) => r.event === 'vote_dropped' || r.event === 'vote_refused' ? `${r.event}:${r.reason}` : r.event)
const claims = (h: any) => [...h.files.keys()].filter((k: string) => k.startsWith(`${SDIR}/vote-claim-`))
// a record as the Python chain wrote it: no task id, no retrieval id, no state
const pyRecord = (h: any, ids: number[]) => h.put(REC, JSON.stringify({ task_session_id: null, applied_log_ids: ids, at: h.now() / 1000 - 60 }))
const seed = (h: any) => h.put(REC, JSON.stringify({ task_session_id: 'task-1', applied_log_ids: [11, 12], at: h.now() / 1000 - 60, answer_tail: 'it is fixed',
  retrieval_id: '11111111-2222-4333-8444-555555555555' }))

// ---------- a. a Python-written record (old py_record_down / py_record_empty) ----------
test('Python record with ids: a typed text judged reject at 0.8 casts ONE downvote of its ids; no task id, so the record time is the lock key and its claim dir', async ($, on) => {
  const h = host(on, base()); await start($); await tick(); pyRecord(h, [1003])
  await submit($, TEXT); await settle(h)
  expect([judged(h, TEXT), check(h, TEXT)?.failed, check(h, TEXT)?.prev_ids]).toEqual([1, null, 1])
  expect(queued(h)).toEqual([{ kind: 'downvote', applied_log_ids: [1003], detect_source: 'model', model_conf: 0.8 }])
  const q = h.rows().find((r: any) => r.event === 'vote_queued')
  const at = h.now() / 1000 - 60
  expect([q.task_session_id, q.lock_key, claims(h)]).toEqual([null, `none:${at}`, [`${SDIR}/vote-claim-none_${at}`]])
})
test('Python record with ids: a second typed text judged reject at 0.8 does not vote again', async ($, on) => {
  const h = host(on, base()); await start($); await tick(); pyRecord(h, [1003])
  await submit($, TEXT); await settle(h)
  await submit($, TEXT2); await settle(h)
  expect(queued(h).length).toBe(1)
})
// a hand vote needs a task id (ballot): on such a record it is refused, so the record still takes one feedback across hand and judged votes
test('Python record with ids: /ace-up is refused (no task id), then a typed text judged reject at 0.8 casts the one vote', async ($, on) => {
  const h = host(on, base()); await start($); await tick(); pyRecord(h, [1003])
  expect(await run($, 'ace-up')).toMatch(/Nothing to vote on/)
  await submit($, TEXT); await settle(h)
  expect(queued(h).map((f: any) => [f.kind, f.detect_source])).toEqual([['downvote', 'model']])
  expect(h.rows().filter((r: any) => r.event === 'vote_refused').map((r: any) => [r.path, r.reason])).toEqual([['command', 'no_task_id']])
})
test('Python record with ids: a typed text judged reject at 0.8 first, then /ace-down: only the judged vote stands', async ($, on) => {
  const h = host(on, base()); await start($); await tick(); pyRecord(h, [1003])
  await submit($, TEXT); await settle(h)
  expect(await run($, 'ace-down')).toMatch(/Nothing to vote on/)
  expect(queued(h).map((f: any) => [f.kind, f.detect_source])).toEqual([['downvote', 'model']])
})
test('Python record without ids: empty_ids, the judge is not called, no vote', async ($, on) => {
  const h = host(on, base()); await start($); await tick(); pyRecord(h, [])
  await submit($, TEXT); await settle(h)
  expect([check(h, TEXT)?.failed, check(h, TEXT)?.prev_ids, judged(h, TEXT), voteRows(h), h.enqueued.length]).toEqual(['empty_ids', 0, 0, [], 0])
})

// ---------- b. the self-eval window (old selfeval_window) ----------
test('self-eval window: a typed text while the task before is still in its self-eval finds no ids yet: empty_ids, no judge, no vote; after it the same kind of text votes', async ($, on) => {
  let release = () => {}
  const gate = new Promise<void>(r => { release = r })
  const h = host(on, base({ selfEval: true, model: (req: any) => req.system ? REJECT : gate.then(() => ({ isAnswered: true, text: '{"used": []}' })) }))
  await mainTask($, h); await done($, 'applied ' + st8a().a)
  await submit($, TEXT); await settle(h)  // the self-eval of the task before is still running
  const r = check(h, TEXT)
  expect([r?.failed, r?.prev_ids, r?.target_state, judged(h, TEXT), voteRows(h)]).toEqual(['empty_ids', 0, 'provisional', 0, []])
  release(); await settle(h); await settle(h)
  await submit($, TEXT2); await settle(h)
  expect([check(h, TEXT2)?.failed, judged(h, TEXT2), queued(h).length]).toEqual([null, 1, 1])
})

// ---------- c. d. where the judge may not run ----------
for (const [name, o, interactive] of [['sink (ACE_TRACE_SINK set)', base({ env: { ACE_TRACE_SINK: 'file:/home/u/sink' } }), true], ['headless', base(), false]] as [string, any, boolean][])
  test(`${name}: a typed text says judge_off, the judge is not called, no vote and no drop row`, async ($, on) => {
    const h = host(on, o); await start($, interactive); await tick(); seed(h)
    await submit($, TEXT); await settle(h)
    expect([check(h, TEXT)?.failed, check(h, TEXT)?.detect_source, h.modelCalls.filter((c: any) => c.system === REJECTION_SYSTEM).length, voteRows(h), queued(h)])
      .toEqual(['judge_off', null, 0, [], []])
  })

// ---------- e. one feedback per task across the hand vote and the judged text ----------
test('/ace-up first, then a typed text judged reject at 0.8 on the same task: only the upvote stands (the judged vote is refused voted)', async ($, on) => {
  const h = host(on, base()); await start($); await tick(); seed(h)
  expect(await run($, 'ace-up')).toMatch(/Vote noted/)
  await submit($, TEXT); await settle(h)
  expect([judged(h, TEXT), check(h, TEXT)?.failed]).toEqual([1, 'task_downvoted'])
  expect(queued(h).map((f: any) => [f.kind, f.detect_source])).toEqual([['upvote', 'ui']])
  expect(h.rows().filter((r: any) => r.event === 'vote_refused').map((r: any) => [r.path, r.reason])).toEqual([['model', 'voted']])
})
test('a typed text judged reject at 0.8 first, then /ace-up on the same task: only the downvote stands (Already voted)', async ($, on) => {
  const h = host(on, base()); await start($); await tick(); seed(h)
  await submit($, TEXT); await settle(h)
  expect(await run($, 'ace-up')).toMatch(/Already voted/)
  expect(queued(h).map((f: any) => [f.kind, f.detect_source])).toEqual([['downvote', 'model']])
  expect(h.rows().filter((r: any) => r.event === 'vote_refused').map((r: any) => [r.path, r.reason])).toEqual([['command', 'voted']])
})

// ---------- f. a held login (old held) ----------
const HELD = { [`${HOME}/.config/ace/config.json`]: '{}', [`${ROOT}/auth-rejected`]: sha256Hex('{}') }
test('held login: the task before searched nothing, so a typed text finds no ids: empty_ids, no judge, no vote; the task\'s learn is parked, not lost', async ($, on) => {
  const h = host(on, base({ python: 'python3', files: HELD }))
  await mainTask($, h); await done($, 'applied ' + st8a().a); await settle(h)
  await submit($, TEXT); await settle(h)
  expect([check(h, TEXT)?.failed, judged(h, TEXT), voteRows(h), queued(h)]).toEqual(['empty_ids', 0, [], []])
  expect(h.enqueued.filter((q: any) => JSON.parse(q.body ?? '{}').trajectory?.length).length).toBe(1)
})
test('held login with a record that has ids: a typed text judged reject at 0.8 is queued (the queue holds it while the login is held)', async ($, on) => {
  const h = host(on, base({ python: 'python3', files: HELD })); await start($); await tick(); seed(h)
  await submit($, TEXT); await settle(h)
  expect([check(h, TEXT)?.failed, queued(h), voteRows(h)]).toEqual([null, [{ kind: 'downvote', applied_log_ids: [11, 12], detect_source: 'model', model_conf: 0.8 }], ['vote_cast', 'vote_queued']])
})
