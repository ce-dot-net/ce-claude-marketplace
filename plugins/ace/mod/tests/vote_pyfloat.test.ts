// A record read with readJson (fractional numbers = PyFloat): the cast-time 6 h gate (io/reaction.ts castReaction) reads its value (num), so a
// fractional `at` never reads as expired. Also: the vote paths never touch kept_past_taskless on an unflagged record.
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

test('a record with a fractional `at` (a PyFloat when read back) is voted: the cast-time 6 h gate reads its value; the trace has no timestamp', async ($, on) => {
  const hh = host(on, base()); await start($); await tick()
  const at = hh.now() / 1000 - FRAC
  hh.put(`${SDIR}/last-main-applied.json`, JSON.stringify({ task_session_id: 'task-1', applied_log_ids: [11, 12], at, answer_tail: 'x', retrieval_id: RID }))
  expect((await $.command.run({ command: 'ace-up', args: '' })).text).toMatch(/Vote noted/)
  expect(traces(hh).map((t: any) => [t.feedback.kind, t.feedback.applied_log_ids, 'retrieval_id' in t.feedback, 'timestamp' in t])).toEqual([['upvote', [11, 12], false, false]])
  expect(hh.rows().filter((r: any) => r.event === 'vote_dropped')).toEqual([])
})

test('typed reactions leave an unflagged record without kept_past_taskless', async ($, on) => {
  const hh = host(on, base())
  const { a } = st8a()
  await mainTask($, hh)
  await done($, 'applied ' + a)
  for (const t of ['plomvar treskel the change', 'the second file looks right now']) {
    await submit($, t)
    expect('kept_past_taskless' in JSON.parse(hh.files.get(`${SDIR}/last-main-applied.json`)!)).toBe(false)
  }
})
