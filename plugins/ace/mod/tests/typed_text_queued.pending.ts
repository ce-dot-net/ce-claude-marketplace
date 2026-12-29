// EXPECTED TO FAIL, not picked up by the runner (the name does not end .test.ts). Rename to *.test.ts to run it.
// Several texts typed behind ONE running tool call, queued by the host: the first runs as its own turn (closing the old task), the others later, each as its own
// turn. At the old task's learn the mod sees for each of them only "a main call ended after the typing" (marked delivered), and the pinned rule
// (user_messages.test.ts 'the delivering tool may have started before the typing (it ended after it): that is proof') counts that as delivery. Which of them
// the model really received with that tool result is not in any event the mod uses. Candidate host signals, not used and not probed: the `prompt.attachment`
// event with type `queued_command` (the engine injecting a queued text for the model) and `session.append` with door `queue` (the transcript's queue-operation
// records); see the report. Not built on an assumption.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { PRJ, ROOT, host, mainTask, settle } from './helpers.ts'
import { USER_MESSAGES_FILE, switchFileFor } from '../lib/cohort.ts'

const ANN = { [`${ROOT}/${switchFileFor(USER_MESSAGES_FILE, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }) }
const TEXTS = ['first queued text, about the parser', 'second queued text, about the band', 'third queued text, about the docs']
const complete = ($: any, turnId: string, answer = 'done') => $.turn.complete({ answer, durationMs: 5, isAborted: false, turnId, reason: 'answer' } as any)
const traces = (h: any) => h.learns().map((l: any) => h.trace(l))

test('QUEUED: three texts typed behind one running call each run as their own turn: none travels with the old task, each once as its own task text', async ($, on) => {
  const slow = { release: () => {} }
  const h = host(on, { search: () => ({ stdout: S8 }), files: { ...ANN, '/home/u/.config/ace/config.json': JSON.stringify({ userMessages: true }) },
    toolResult: (e: any) => e.command === 'slow' ? new Promise(r => { slow.release = () => r({ result: { stdout: 'ok', stderr: '', interrupted: false } }) }) as any : undefined })
  await mainTask($, h)
  const p = $.tool.call({ tool: 'Bash', command: 'slow' } as any)
  await new Promise(r => setTimeout(r, 5))
  for (const t of TEXTS) { h.advance(100); await $.prompt.submit({ text: t, wait: false, origin: { kind: 'composer' }, turnId: 't1' } as any) }
  h.advance(100); slow.release(); await p
  await complete($, 't1'); await settle(h, 1)
  for (const [i, t] of TEXTS.entries()) {
    await $.turn.start({ text: t, turnId: `q${i}` } as any)
    await $.tool.call({ tool: 'Edit', file_path: `/proj/q${i}.py`, old_string: 'a', new_string: 'b' } as any)
    await complete($, `q${i}`); await settle(h, i + 2)
  }
  expect(traces(h)[0].user_messages).toBe(undefined)   // FAILS today: all three, counted delivered at step 3
  for (const t of TEXTS) expect(traces(h).reduce((n: number, x: any) => n + JSON.stringify(x).split(t).length - 1, 0)).toBe(1)
})
