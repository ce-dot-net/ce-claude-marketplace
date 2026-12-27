// The judge input limit: the rejection judge reads at most REJECTION_PROMPT_MAX code points of the typed text (the whole text, one line or several).
// A longer text is not judged at all (it would read a cut as the whole message): rejection_check too_long_for_judge. No phrase list, no praise by words.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { done, host, mainTask, st8a, submit, voteTrace } from './helpers.ts'
import { NEUTRAL, ans } from './vote_scenarios.ts'
import { flushRejections } from '../handlers/prompt.ts'
import { REJECTION_PROMPT_MAX, REJECTION_SYSTEM } from '../lib/rejection.ts'

const settle = async (h: any) => { await h.clock.advance(1); await flushRejections(); for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 1)) }
const base = (o: any = {}) => ({ defaultArm: true, noDedupe: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1', ...(o.env ?? {}) }, ...(o.model ? { model: o.model } : {}) })
async function flow($: any, h: any, reply: string) {
  await mainTask($, h); await done($, 'applied ' + st8a().a)
  await submit($, reply); await settle(h)
  const v = voteTrace(h)  // the reply's vote, sent at once on its own trace (taken now: the next task's prompt is a reaction chance too)
  await mainTask($, h); await done($, 'did something else'); await settle(h)
  expect(h.trace(h.learns()[1]!).feedback).toBeUndefined()  // no learn trace carries a vote
  return v
}
const checks = (h: any, text: string) => h.rows().filter((x: any) => x.event === 'rejection_check' && x.chars === [...text].length).map((x: any) => x.failed)
const judgedWith = (h: any, text: string) => h.modelCalls.filter((c: any) => c.system === REJECTION_SYSTEM && String(c.prompt).includes('<user_message>\n' + text + '\n</user_message>')).length

// made-up words, no line longer than the limit, the whole text longer
const LONG_LINES = 'plomvar treskel unbarid fesk\n'.repeat(12)
test('a text of several lines longer than the judge input: no model call, too_long_for_judge, no vote', async ($, on) => {
  const h = host(on, base({ model: ans('reject', 1) }))
  expect([...LONG_LINES.trim()].length).toBeGreaterThan(REJECTION_PROMPT_MAX)
  expect((await flow($, h, LONG_LINES)).feedback).toBeUndefined()
  expect([checks(h, LONG_LINES), judgedWith(h, LONG_LINES)]).toEqual([['too_long_for_judge'], 0])
})
// the limit is the whole trimmed text: several lines of exactly REJECTION_PROMPT_MAX code points are judged, one more is not
const AT = 'plomvar '.repeat(18).trim() + '\n\n' + 'treskel '.repeat(19) + 'abc', OVER = AT + 'd'  // 143 + 2 + 155 = 300
test('several lines of exactly REJECTION_PROMPT_MAX code points: judged', async ($, on) => {
  expect([[...AT].length, [...OVER].length]).toEqual([REJECTION_PROMPT_MAX, REJECTION_PROMPT_MAX + 1])
  const h = host(on, base({ model: ans('neutral', 0.9) }))
  await flow($, h, AT)
  expect([judgedWith(h, AT), checks(h, AT)]).toEqual([1, ['model_no']])
})
test('several lines of REJECTION_PROMPT_MAX + 1 code points: not judged, too_long_for_judge', async ($, on) => {
  const h = host(on, base({ model: ans('neutral', 0.9) }))
  await flow($, h, OVER)
  expect([judgedWith(h, OVER), checks(h, OVER)]).toEqual([0, ['too_long_for_judge']])
})
const LONG_LINE = 'the second file and the third one and the helper module are all fine to me '.repeat(8)  // one line, > 300 code points
test('a one-line text longer than the judge input: no model call, rejection_check too_long_for_judge', async ($, on) => {
  const h = host(on, base({ model: ans('reject', 1) }))
  await mainTask($, h); await done($, 'applied ' + st8a().a)
  await submit($, LONG_LINE); await settle(h)
  expect(h.modelCalls.filter((c: any) => String(c.prompt).includes(LONG_LINE.slice(0, 40))).length).toBe(0)
  expect(checks(h, LONG_LINE)).toEqual(['too_long_for_judge'])
})

test('no praise by typed words: a text the judge calls neutral votes nothing, one judge call, no upvote_check row', async ($, on) => {
  const h = host(on, base({ model: ans('neutral', 0.99) }))
  expect((await flow($, h, NEUTRAL)).feedback).toBeUndefined()
  expect([h.modelCalls.filter((c: any) => c.system !== REJECTION_SYSTEM && String(c.prompt).includes(NEUTRAL)).length, judgedWith(h, NEUTRAL), h.rows().some((x: any) => x.event === 'upvote_check')]).toEqual([0, 1, false])
})
test('the guards: ACE_REJECTION_MODEL=0 calls nothing, rejection_check judge_off', async ($, on) => {
  const h = host(on, base({ model: ans('reject', 1), env: { ACE_REJECTION_MODEL: '0' } }))
  expect([(await flow($, h, NEUTRAL)).feedback, h.modelCalls.length, checks(h, NEUTRAL)]).toEqual([undefined, 0, ['judge_off']])
})
test('a reject verdict: a model downvote, logged by vote_cast with its detect_source and scope', async ($, on) => {
  const h = host(on, base({ model: ans('reject', 0.9) }))
  expect((await flow($, h, NEUTRAL)).feedback).toEqual({ kind: 'downvote', applied_log_ids: [st8a().log], detect_source: 'model', model_conf: 0.9 })
  expect(h.rows().filter((x: any) => x.event === 'vote_cast').map((x: any) => [x.kind, x.detect_source, x.scope])).toEqual([['downvote', 'model', 'evidenced']])
})
// the voter rule (lib/text.ts voterOrigin): only composer and bridge text is read as a reaction (tests/voter_origin.test.ts)
test('a text from a channel origin: no judge call, no vote, one reaction_skipped row', async ($, on) => {
  const h = host(on, base({ model: ans('reject', 1) }))
  await mainTask($, h); await done($, 'applied ' + st8a().a)
  await submit($, NEUTRAL, 'channel'); await settle(h)
  expect([voteTrace(h).feedback?.kind, judgedWith(h, NEUTRAL), h.rows().filter((r: any) => r.event === 'reaction_skipped').map((r: any) => r.origin_kind)]).toEqual([undefined, 0, ['channel']])
})
