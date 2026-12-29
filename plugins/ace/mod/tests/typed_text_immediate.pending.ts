// EXPECTED TO FAIL, not picked up by the runner (the name does not end .test.ts). Rename to *.test.ts to run it.
// DOUBLE, the case with no self-eval window: the old task's trace is dispatched at its turn end (here: the suite's plain configuration, the model answering at
// once), BEFORE the text's own turn starts, so nothing at that turn start can take the text back out of it. At the old turn's end the only fact is "a main
// tool call ended after the typing", which user_messages.test.ts pins as proof of delivery even for a call that started BEFORE the typing:
//   'the delivering tool may have started before the typing (it ended after it): that is proof'
// That test and this one see the same events up to the old turn's end; only the later turn start tells them apart. Green here needs either that pinned rule
// changed (count only a call that STARTED after the typing: handlers/tool.ts knows the start) or the old trace held until the next turn start. Neither is built.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { PRJ, ROOT, host, mainTask, settle } from './helpers.ts'
import { USER_MESSAGES_FILE, switchFileFor } from '../lib/cohort.ts'

const ANN = { [`${ROOT}/${switchFileFor(USER_MESSAGES_FILE, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }) }
const P = 'and also rename the helper to typedProbe please'
const complete = ($: any, turnId: string, answer = 'done') => $.turn.complete({ answer, durationMs: 5, isAborted: false, turnId, reason: 'answer' } as any)
const traces = (h: any) => h.learns().map((l: any) => h.trace(l))

test('DOUBLE immediate: the old trace went out before the text ran as its own turn: it must not carry the text', async ($, on) => {
  const slow = { release: () => {} }
  const h = host(on, { search: () => ({ stdout: S8 }), files: { ...ANN, '/home/u/.config/ace/config.json': JSON.stringify({ userMessages: true }) },
    toolResult: (e: any) => e.command === 'slow' ? new Promise(r => { slow.release = () => r({ result: { stdout: 'ok', stderr: '', interrupted: false } }) }) as any : undefined })
  await mainTask($, h)
  const p = $.tool.call({ tool: 'Bash', command: 'slow' } as any)
  await new Promise(r => setTimeout(r, 5))
  h.advance(100); await $.prompt.submit({ text: P, wait: false, origin: { kind: 'composer' }, turnId: 't1' } as any); h.advance(100)
  slow.release(); await p
  await complete($, 't1'); await settle(h, 1)
  expect(h.learns().length).toBe(1)   // dispatched before the next turn starts
  await $.turn.start({ text: P, turnId: 't2' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/z.py', old_string: 'a', new_string: 'b' } as any)
  await complete($, 't2', 'renamed'); await settle(h, 2)
  expect(traces(h)[1].task).toBe('User request: ' + P)
  expect(traces(h)[0].user_messages).toBe(undefined)   // FAILS today: [P] (counted delivered at step 3)
})
