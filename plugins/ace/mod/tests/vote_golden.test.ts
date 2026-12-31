// 8.4.3 golden: the live vote decisions are byte-identical to 8.4.2 while followup_judging and feedback_unresolved are off: absent,
// stored off / stale / malformed, or a search answer carrying a value other than exactly 'shadow' / true (followup_judging) or exactly
// true (feedback_unresolved). The fixture was captured on the
// 8.4.2 code (4c8fb1b). last-main-applied.json is compared without its new retrieval_id field (8.4.3 adds it; nothing reads it without the capability).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { GOLDEN, JUDGED_GATES, SCENARIOS, SWITCHES, dropTraceFields, snapshot } from './vote_scenarios.ts'
import JG from './fixtures/vote_golden_judge_gates.ts'

for (const [name, sc] of Object.entries(SCENARIOS))
  for (const [sw, files] of Object.entries(SWITCHES))
    test(`golden 8.4.2: ${name} (switches ${sw}) -> identical vote rows, files, feedback, model calls`, async ($, on) => {
      const { snap } = await snapshot($, on, sc, files)
      if (!(name in GOLDEN)) console.log('GOLDEN ' + JSON.stringify({ [name]: snap }))
      expect(snap).toEqual((GOLDEN as any)[name])
    })
// the server answer itself carries an invalid / off value (every real answer is stored, so this is what the client then sees)
const RESP_OFF: Record<string, Record<string, unknown>> = {
  unresolved_false: { feedback_unresolved: false }, unresolved_string: { feedback_unresolved: 'true' }, unresolved_one: { feedback_unresolved: 1 },
  followup_false: { followup_judging: false }, followup_string: { followup_judging: 'true' }, both_null: { feedback_unresolved: null, followup_judging: null },
}
for (const [name, sc] of Object.entries(SCENARIOS))
  for (const [sw, extra] of Object.entries(RESP_OFF))
    test(`golden 8.4.2: ${name} (answer ${sw}) -> identical vote rows, files, feedback, model calls`, async ($, on) => {
      const { snap } = await snapshot($, on, sc, {}, {}, (o: any) => Object.assign(o, extra))
      expect(snap).toEqual((GOLDEN as any)[name])
    })

// Four gates under the same 22 states, driven by the judge (vote_scenarios.ts JUDGED_GATES). Compared with their own capture of the current code
// (fixtures/vote_golden_judge_gates.ts), plus `votes`: every feedback that left in the queue (the snapshot itself is compared without the vote's way out).
// A scenario missing from the fixture prints its capture (GOLDEN_JUDGE ...): fixtures/vote_golden_judge_gates_capture.mjs writes the fixture from that log.
// the control is captured per state (its key carries the state); a gate is one capture for all 22 states
const PER_STATE = ['judge_control']
const judged = async ($: any, on: any, name: string, state: string, files: Record<string, string>, respExtra?: (o: any) => void) => {
  const key = PER_STATE.includes(name) ? `${name}/${state}` : name
  const { h, snap } = await snapshot($, on, JUDGED_GATES[name]!, files, {}, respExtra)
  const got = { ...snap, votes: h.enqueued.map((q: any) => JSON.parse(q.body ?? '{}').feedback ?? null).filter((f: any) => f !== null) }
  if (!(key in JG)) console.log('GOLDEN_JUDGE ' + JSON.stringify({ [key]: got }))
  expect(got).toEqual(dropTraceFields((JG as any)[key]))
}
for (const name of Object.keys(JUDGED_GATES)) {
  for (const [sw, files] of Object.entries(SWITCHES))
    test(`golden judged gate: ${name} (switches ${sw}) -> identical to its capture`, async ($, on) => judged($, on, name, `switches ${sw}`, files))
  for (const [sw, extra] of Object.entries(RESP_OFF))
    test(`golden judged gate: ${name} (answer ${sw}) -> identical to its capture`, async ($, on) => judged($, on, name, `answer ${sw}`, {}, (o: any) => Object.assign(o, extra)))
}
