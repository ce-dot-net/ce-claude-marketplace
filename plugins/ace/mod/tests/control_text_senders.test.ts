// Control characters and terminal escape sequences cannot hide a secret at any sender: search texts (no search with that text),
// the trace (task, summary, steps, typed messages, answer end, follow-up), the local haystack and the model prompts. Synthetic secrets only.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, HOME, PLACEHOLDER, host, spawn, submit } from './helpers.ts'
import { buildTrace, toolRec } from '../lib/trace.ts'
import { pyDumps } from '../lib/pyjson.ts'
import { actionQuery } from '../handlers/action_trigger.ts'
import { shapeText } from '../lib/paste.ts'
import { lastParagraphs } from '../io/usermsg.ts'
import { humanPart } from '../lib/humanpart.ts'
import { selfEvalPrompt, toolHaystack } from '../lib/evidence.ts'
import { answerTail, rejectionPrompt } from '../lib/rejection.ts'

const KA = 'Zq9xT4mW8pL2vK7n', KB = 'R3sB6yH1cF5jD0gA'   // one high-entropy key in two halves
const HALVES = [KA, KB, 'hunter2secret', 'AKIAQ7ZK', '3M5XW2RT9PLB']
const split = (c: string) => `please check the deploy, the key is ${KA}${c}${KB} thanks`
const SPLIT = split('\x00')
const none = (s: unknown) => HALVES.filter(x => String(s).includes(x) || String(s).toLowerCase().includes(x.toLowerCase()))


// ---- search texts: no search with that text ----
test('start search: a control-split secret in the typed prompt is not searched', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($, SPLIT)
  expect(none(h.searches().map((x: any) => x.stdin).join('\n'))).toEqual([])
})
test('sub-agent search: a control-split secret in the brief is not searched', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, SPLIT)
  expect(none(h.searches().map((x: any) => x.stdin).join('\n'))).toEqual([])
})
test('late search: a control-split secret in the run text is not searched', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, PLACEHOLDER, { workflow: { runId: 'wf_x', agentIndex: 2 } })
  await $.turn.start({ text: SPLIT, turnId: 'w1', agentId: 'agent-1' } as any)
  await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'agent-1' } as any)
  expect(none(h.searches().map((x: any) => x.stdin).join('\n'))).toEqual([])
})
test('action search: a control-split secret in the task excerpt gives no query', () => {
  expect(none(actionQuery({ tool: 'Read', file_path: `${CWD}/src/a.py` }, CWD, SPLIT, HOME) ?? '')).toEqual([])
  expect(actionQuery({ tool: 'Read', file_path: `${CWD}/src/a.py` }, CWD, 'fix the build', HOME)).toContain('read src/a.py')  // the path is in play: only the task's control text stops the query
  expect(actionQuery({ tool: 'Bash', command: 'make\x1b[0m' }, CWD, 'fix the build')).not.toContain('\x1b')
})

// ---- the trace ----
test('trace: task, summary, step label and step output with a control-split secret', () => {
  for (const fullSteps of [true, false]) {
    const r = toolRec('Bash', { command: `deploy --key ${KA}\x1b[0m${KB}` }, { stdout: SPLIT, stderr: '', interrupted: false }, false, undefined, 0, 1)
    const e = toolRec('Bash', { command: 'make' }, null, true, undefined, 1, 2, `Exit code 1\n${SPLIT}`)
    const t = buildTrace({ userPrompt: SPLIT, answer: SPLIT, playbookUsed: [], agentType: 'main', appliedLogIds: [], effort: 'normal', tools: [r, e], fullSteps } as any).trace
    expect([fullSteps, none(pyDumps(t))]).toEqual([fullSteps, []])
  }
})
test('typed messages, answer end, follow-up text: a control-split secret', () => {
  expect(none(shapeText(SPLIT, 8000).text)).toEqual([])
  expect(none(lastParagraphs('first paragraph\n\n' + SPLIT) ?? '')).toEqual([])
  expect(none(humanPart(SPLIT))).toEqual([])
})
test('local haystack: a control-split secret', () => expect(none(toolHaystack([{ command: SPLIT }]))).toEqual([]))

// ---- model prompts (they go to the model, not to the ACE server) ----
test('self-evaluation and rejection prompts: a control-split secret', () => {
  expect(none(selfEvalPrompt({ task: SPLIT, answer: SPLIT, ids: [], contents: {}, tools: [] }))).toEqual([])
  expect(none(rejectionPrompt(SPLIT, answerTail(SPLIT)))).toEqual([])  // the tail is stored through answerTail
})
