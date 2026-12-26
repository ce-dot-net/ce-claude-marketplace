// A vote read with readJson (fractional numbers = PyFloat) and re-written by io/vote.ts must keep its numbers: JSON.stringify would turn
// a fractional `at` / `model_conf` into {"v":..}, num(at) is then undefined and takeVote drops the vote as expired. Also: the vote paths
// never touch kept_past_taskless on an unflagged record.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { num, pyLoads } from '../lib/pyjson.ts'
import { CWD, SDIR, SID, done, host, mainTask, st8a, submit } from './helpers.ts'

const PDIR = '/home/u/.claude/plugins/data/ace-inline/projects/prj_t'
const RID = '11111111-2222-4333-8444-555555555555'
const base = (o: any = {}) => ({ defaultArm: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1' }, ...o })
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
const tick = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 2)) }
const end = ($: any) => $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)
const DEAD = `${PDIR}/sessions/dead-session`
const traces = (hh: any) => hh.enqueued.map((q: any) => JSON.parse(q.body))
const FRAC = 1800.5, CONF = 0.87

test('orphan sweep: the recovered vote keeps a fractional at / model_conf and is re-sent (not dropped as expired), no retrieval id added', async ($, on) => {
  const hh = host(on, base()); await start($); await tick()
  const at = hh.now() / 1000 - FRAC
  hh.put(`${DEAD}/last-main-applied.json`, JSON.stringify({ task_session_id: 'task-dead', applied_log_ids: [7, 8], at, retrieval_id: RID }))
  hh.put(`${DEAD}/pending-upvote.json.claim-${hh.now() - 20 * 60_000}-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee`,
    JSON.stringify({ applied_log_ids: [7, 8], at, task_session_id: 'task-dead', detect_source: 'model', model_conf: CONF }))
  await end($)
  expect([...hh.files.values()].some((t: string) => t.includes('"v"'))).toBe(false)
  expect(traces(hh).map((t: any) => [t.feedback.kind, t.feedback.applied_log_ids, 'retrieval_id' in t.feedback, 'timestamp' in t])).toEqual([['upvote', [7, 8], false, false]])  // no trace timestamp
})

test('flushVote fail(): the parked vote keeps a fractional at / model_conf (moved as it is: no retrieval id added)', async ($, on) => {
  const hh = host(on, base({ queueExit: 1 })); await start($); await tick()
  const at = hh.now() / 1000 - FRAC
  hh.put(`${SDIR}/last-main-applied.json`, JSON.stringify({ task_session_id: 'task-1', applied_log_ids: [11, 12], at, answer_tail: 'x', retrieval_id: RID }))
  hh.put(`${SDIR}/pending-upvote.json`, JSON.stringify({ applied_log_ids: [11, 12], at, task_session_id: 'task-1', detect_source: 'model', model_conf: CONF }))
  await end($)
  const f = `${PDIR}/unsent-vote-upvote.json`
  const text = hh.files.get(f)!
  expect(text).toBeDefined()
  expect(text).not.toContain('"v"')
  const v = pyLoads(text)
  expect([num(v.at), num(v.model_conf), v.retrieval_id, v.applied_log_ids]).toEqual([at, CONF, undefined, [11, 12]])
})

test('rejection and upvote paths leave an unflagged record without kept_past_taskless', async ($, on) => {
  const hh = host(on, base())
  const { a } = st8a()
  await mainTask($, hh)
  await done($, 'applied ' + a)
  for (const t of ['das ist falsch', 'Perfekt, danke!']) {
    await submit($, t)
    expect('kept_past_taskless' in JSON.parse(hh.files.get(`${SDIR}/last-main-applied.json`)!)).toBe(false)
  }
})
