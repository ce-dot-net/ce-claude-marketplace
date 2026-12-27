// A typed text of several lines reaches the rejection judge like a one-line text: no line-break gate. The words are made up.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { done, host, mainTask, st8a, submit, voteTrace } from './helpers.ts'
import { ans } from './vote_scenarios.ts'
import { flushRejections } from '../handlers/prompt.ts'
import { REJECTION_SYSTEM } from '../lib/rejection.ts'

const LINE1 = 'blorvex quintak marrel dovish plenter suvak trindle o'  // 53 characters
const TEXT = LINE1 + '\n\nzuvanek'  // 53 + an empty line + 7 = 62 characters
const settle = async (h: any) => { await h.clock.advance(1); await flushRejections(); for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 1)) }

test('a 3-line text of 62 characters goes to the judge; reject at 0.8 votes as for a one-line text', async ($, on) => {
  expect([[...LINE1].length, [...TEXT].length]).toEqual([53, 62])
  const h = host(on, { defaultArm: true, noDedupe: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1' }, model: ans('reject', 0.8) })
  await mainTask($, h); await done($, 'applied ' + st8a().a)
  await submit($, TEXT); await settle(h)
  const judged = h.modelCalls.filter((c: any) => c.system === REJECTION_SYSTEM)
  expect(judged.map((c: any) => String(c.prompt).includes('<user_message>\n' + TEXT + '\n</user_message>'))).toEqual([true])
  const row = h.rows().filter((x: any) => x.event === 'rejection_check' && x.chars === 62).pop()
  expect([row?.failed, row?.detect_source, row?.model_conf]).toEqual([null, 'model', 0.8])
  expect(voteTrace(h).feedback).toEqual({ kind: 'downvote', applied_log_ids: [st8a().log], detect_source: 'model', model_conf: 0.8 })
})
