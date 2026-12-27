// ACE mod suite, 8.4.7: machine-origin turns with real work are searched and learned, marked non-human (task_origin). Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { HUMAN, SDIR, done, host, settle, submit } from './helpers.ts'

const INNER = 'please probe the nuc over ssh and fix the broken unit file there'
const WRAPPED = `<cross-session-message from="bridge:session_x" from-name="Peer">${INNER}</cross-session-message>`
const EDIT = { tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }
const BASH = { tool: 'Bash', command: 'ssh nuc systemctl status x' }

// P1: the host sets isMeta on a message from another session ("a prompt the person does not see as typed"): every machine case carries it
const msubmit = ($: any, text: string, kind: string) => $.prompt.submit({ text, wait: false, origin: { kind }, isMeta: true } as any)
async function machineTurn($: any, tools: any[], text = WRAPPED, kind = 'peer') {
  await msubmit($, text, kind)
  await $.turn.start({ text, turnId: 't1' } as any)
  for (const t of tools) await $.tool.call(t as any)
  return done($, 'finished')
}

test('8.4.7: peer origin + Bash -> searched, learned, trace carries task_origin; interactive untouched', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await $.session.start({ cwd: '/proj', surface: null, isInteractive: true } as any)
  await machineTurn($, [BASH])
  await settle(h)
  expect(h.searches().length).toBe(1)
  expect(h.learns().length).toBe(1)
  const t = h.trace(h.learns()[0]!)
  expect([t.task_origin, t.interactive, t.human_prompt_count]).toEqual(['peer', true, 0])
})

test('8.4.7: peer origin + one Read -> skipped (no substantial work)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await machineTurn($, [{ tool: 'Read', file_path: '/proj/x.py' }])
  expect(h.learns().length).toBe(0)
})

test('8.4.7: peer origin + Edit -> no feedback in the trace, no human prompt counted, no self-eval', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), selfEval: true,
    model: () => { throw new Error('self-eval must not run for a machine turn') } })
  await submit($, HUMAN, 'composer')  // one human prompt first
  await $.turn.start({ text: HUMAN, turnId: 't0' } as any)
  await $.turn.complete({ answer: 'ok', durationMs: 5, isAborted: false, turnId: 't0', reason: 'answer' } as any)
  await machineTurn($, [EDIT])
  await settle(h)
  const t = h.trace(h.learns()[0]!)
  expect([t.task_origin, t.human_prompt_count, 'feedback' in t]).toEqual(['peer', 1, false])
})

test('8.4.7: a human prompt is unchanged (no task_origin)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call(EDIT as any)
  await done($, 'done')
  await settle(h)
  expect('task_origin' in h.trace(h.learns()[0]!)).toBe(false)
})

test('8.4.7: the wrapper never reaches the query, the state or the trace task', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await msubmit($, WRAPPED, 'peer')
  const st = JSON.parse(h.files.get(`${SDIR}/patterns-used-main.json`) ?? '{}')  // read while the task runs (the Stop reaps it)
  expect([st.user_prompt, st.task_origin]).toEqual([INNER, 'peer'])
  await $.turn.start({ text: WRAPPED, turnId: 't1' } as any)
  await $.tool.call(EDIT as any)
  await done($, 'finished')
  await settle(h)
  const q = h.searches()[0]!.stdin as string
  const t = h.trace(h.learns()[0]!)
  for (const x of [q, t.task, st.user_prompt]) expect(/<\/?cross-session-message|from-name/.test(String(x))).toBe(false)
  expect(q).toBe(INNER)
  expect(t.task).toBe('User request: ' + INNER)
})

test('8.4.7: a [SYSTEM NOTIFICATION] marker is stripped', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await machineTurn($, [EDIT], `[SYSTEM NOTIFICATION from x] ${INNER}`, 'coordinator')
  expect(h.searches()[0]!.stdin).toBe(INNER)
})

test('8.4.7 / P2: an <agent-message> (a sub-agent hand-back) is not searched; its stretch text is a closed word, never the report', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await msubmit($, `<agent-message id="1">${INNER}</agent-message>`, 'scheduled-trigger')
  expect(h.searches().length).toBe(0)
  expect(/<\/?agent-message/.test(h.state()!.user_prompt)).toBe(false)
  expect(h.state()!.user_prompt).toBe('Woken by: a hand-back from an agent')  // was: the report text (INNER) without the wrapper; then 'from agent'
})

test('8.4.7: task-notification, unclassified, a short ACK and an empty wrapper stay skipped', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($, `<task-notification>${INNER}</task-notification>`, 'task-notification')
  await submit($, INNER, 'unclassified')
  await msubmit($, '<cross-session-message from="x">ok</cross-session-message>', 'peer')
  await msubmit($, '<cross-session-message from="x"></cross-session-message>', 'peer')
  expect(h.searches().length).toBe(0)
})

for (const kind of ['projects-relay', 'observer', 'observer-activity']) {
  test(`8.4.7: a ${kind} turn with Bash work stays skipped: no search, no state, no trace`, async ($, on) => {
    const h = host(on, { search: () => ({ stdout: S8 }) })
    await machineTurn($, [BASH], WRAPPED, kind)
    expect(h.searches().length).toBe(0)
    expect(h.files.has(`${SDIR}/patterns-used-main.json`)).toBe(false)
    expect(h.learns().length).toBe(0)
  })
}

// the vote target count (vote_target_count.test.ts): a machine task WITH lessons writes its own record (task_origin); one without lessons leaves it as it was
test('a machine task with lessons writes its own last-main-applied record (task_origin peer); a machine turn without lessons leaves it exactly as it was', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const rec = `${SDIR}/last-main-applied.json`
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't0' } as any)
  await $.tool.call(EDIT as any)
  await done($, 'human done')
  await settle(h)
  const before = h.files.get(rec)
  expect(before).toBeTruthy()
  await machineTurn($, [EDIT])  // learned machine task (searched: it has lessons)
  const peer = JSON.parse(h.files.get(rec)!)
  expect([peer.task_origin, peer.task_session_id !== JSON.parse(before!).task_session_id, peer.state]).toEqual(['peer', true, 'final'])
  const after = h.files.get(rec)
  const short = '<cross-session-message from="x">ok</cross-session-message>'  // skipped (too short): no search, no lessons
  await msubmit($, short, 'peer')
  await $.turn.start({ text: short, turnId: 't2' } as any)
  await $.turn.complete({ answer: 'x', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any)
  expect(h.files.get(rec)).toBe(after)
})

// ---- pending votes and follow-up: a machine task neither takes, claims nor consumes them ----
const PD = `${SDIR}/pending-downvote.json`, PU = `${SDIR}/pending-upvote.json`, PF = `${SDIR}/pending-followup.json`
const SEEDS = { [PD]: '{"applied_log_ids": [7], "at": 1800000000}', [PU]: '{"applied_log_ids": [8], "at": 1800000000}',
  [PF]: '{"ts": "2026-12-09T00:00:00Z", "target_at": 1800000000, "target_retrieval_id": "00000000-0000-4000-8000-000000000001"}' }
const pendingKeys = (h: any) => [...h.files.keys()].filter((k: string) => /pending-|claim/.test(k.slice(SDIR.length))).sort()

test('8.4.7: a machine task leaves a pending downvote, upvote and follow-up exactly as they were (not claimed, not consumed, not in the trace)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), selfEval: true, files: { ...SEEDS } })
  await machineTurn($, [EDIT])
  await settle(h)
  expect(pendingKeys(h)).toEqual([PD, PF, PU].sort())
  for (const [k, v] of Object.entries(SEEDS)) expect(h.files.get(k)).toBe(v)
  const t = h.trace(h.learns()[0]!)
  expect(['feedback' in t, 'followup' in t]).toEqual([false, false])
})

test('8.4.7 control: the follow-up seed IS consumed by a human task (so the machine test above proves something); no learn takes a vote any more', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), selfEval: true, files: { ...SEEDS } })
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call(EDIT as any)
  await done($, 'human done')
  await settle(h)
  expect(h.files.has(PF)).toBe(false)  // the human Stop consumes the follow-up
  expect([h.files.get(PD), h.files.get(PU)]).toEqual([SEEDS[PD], SEEDS[PU]])  // leftovers of an older version: never read, never taken (a vote goes straight into the queue)
  expect('feedback' in h.trace(h.learns()[0]!)).toBe(false)
})
