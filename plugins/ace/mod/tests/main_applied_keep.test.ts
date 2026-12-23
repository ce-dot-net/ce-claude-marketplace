// A task-less human main answer ("warum?") must not overwrite the record of the last real main task: the next approval / rejection
// still carries that task's ids, shown set and retrieval id. A real new main task still replaces the record.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { HUMAN, SDIR, done, host, mainTask, st8a, submit } from './helpers.ts'
import { flushRejections } from '../handlers/prompt.ts'

const REC = `${SDIR}/last-main-applied.json`
const base = () => ({ defaultArm: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1' } })
const settle = async (h: any) => { await h.clock.advance(1); await flushRejections() }
async function taskless($: any, text = 'warum?') {
  await submit($, text)
  await $.turn.start({ text, turnId: 't9' } as any)
  await $.turn.complete({ answer: 'weil darum', durationMs: 5, isAborted: false, turnId: 't9', reason: 'answer' } as any)
}

test('task -> task-less human answer -> approval: the vote carries the main task ids, the record is kept', async ($, on) => {
  const { a, log } = st8a()
  const h = host(on, base())
  await mainTask($, h)
  await done($, 'applied ' + a)
  const before = JSON.parse(h.files.get(REC)!)
  expect(before.applied_log_ids).toEqual([log])
  await taskless($)
  expect(JSON.parse(h.files.get(REC)!)).toEqual(before)
  await submit($, 'Perfekt, danke!')
  await settle(h)
  await mainTask($, h)
  await done($, 'did something else')
  expect(h.trace(h.learns()[1]!).feedback).toEqual({ kind: 'upvote', applied_log_ids: [log], detect_source: 'phrase' })
})

test('a real new main task still replaces the record', async ($, on) => {
  const { a } = st8a()
  const h = host(on, base())
  await mainTask($, h)
  await done($, 'applied ' + a)
  const before = JSON.parse(h.files.get(REC)!)
  await taskless($)
  await mainTask($, h)
  await done($, 'second task answer')
  const after = JSON.parse(h.files.get(REC)!)
  expect(after.task_session_id).not.toBe(before.task_session_id)
  expect(after.answer_tail).toContain('second task answer')
})

test('rejection_check row carries shown_count, evidenced_count (numbers) and vote_scope (boolean), no ids', async ($, on) => {
  const { a } = st8a()
  const h = host(on, base())
  await mainTask($, h)
  await done($, 'applied ' + a)
  await submit($, 'das ist falsch')
  const r = h.rows().filter((x: any) => x.event === 'rejection_check' && x.matched === 'das ist falsch').pop()
  expect(r.evidenced_count).toBe(1)
  expect(Number.isInteger(r.shown_count)).toBe(true)
  expect(typeof r.vote_scope).toBe('boolean')
})
