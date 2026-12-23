// ACE mod suite: the evidence ('used' / applied credit) looks only at tool steps AFTER a lesson's delivery. A lesson delivered with the result of
// step k (the domain shift's Read) gets no credit from steps <= k, whatever their text matches; a lesson of the task start (before any tool) keeps all steps.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { mergeState } from '../lib/state.ts'
import { pyDumps, pyLoads } from '../lib/pyjson.ts'
import { selfEvalPrompt } from '../lib/evidence.ts'
import { HUMAN, SDIR, done, host, settle, submit } from './helpers.ts'

const START = '83acfb7e-b596-41d2-9b5c-56d34e3d4d0f'  // a lesson of the prompt search (S100, log id 1073)
const LATE = 'f30b94fa-8252-4e86-beac-7eb7dc38f519'   // a lesson only the domain shift (S8, log id 1002) delivers
const run = async ($: any, on: any, steps: any[], seed?: (h: any) => void, o: any = {}) => {
  const h = host(on, o)
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  for (const t of steps) await $.tool.call(t as any)
  seed?.(h)
  const st = h.state()!  // the state of the task, before its Stop clears it
  await done($)
  await settle(h)
  return { h, st, t: h.trace(h.learns()[0]!) }
}
const read = (...names: string[]) => ({ tool: 'Read', file_path: `/proj/ace-cli/${names.join('-')}.md` })  // the domain shift (dir ace-cli) delivers the S8 lessons with THIS result
const edit = { tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }
const bash = (...ids: string[]) => ({ tool: 'Bash', command: `echo ${ids.join(' ')}` })

test('(a) delivered with the result of step 0: that step\'s own text (it names the lesson) earns no credit, nor does a quiet later step', async ($, on) => {
  const { st, t } = await run($, on, [read(LATE), edit])
  expect(st.pattern_ids).toContain(LATE)  // the shift did deliver it
  expect(t.applied_log_ids).toEqual([])
})

test('(b) credited by a later step (k+1) that names it', async ($, on) => {
  const { t } = await run($, on, [read(LATE), bash(LATE), edit])
  expect(t.applied_log_ids).toEqual([1002])
})

test('(c) a lesson of the task start: every step counts, step 0 included (golden)', async ($, on) => {
  const { t } = await run($, on, [bash(START), edit])
  expect(t.applied_log_ids).toEqual([1073])
})

test('(d) mixed: the start lesson is credited by step 0, the late one (named in the same step) is not', async ($, on) => {
  const { t } = await run($, on, [read(LATE, START), edit])
  expect(t.applied_log_ids).toEqual([1073])
})

test('(d2) mixed: a later step naming both credits both', async ($, on) => {
  const { t } = await run($, on, [read(LATE, START), bash(LATE), edit])
  expect([...t.applied_log_ids].sort()).toEqual([1002, 1073])
})

test('(e) the boundary is in the state file and survives a restart even as a float (readJson boxes 1.0): rewritten with pyDumps, fractional kept', async ($, on) => {
  const prior = pyLoads(`{"pattern_ids": ["${START}"], "delivered_after": {"${LATE}": 1.0, "x-late-2": 1.5}}`)
  const text = pyDumps(mergeState(prior, {}))
  expect(text).toContain(`"${LATE}": 1.0`)
  expect(text).toContain('"x-late-2": 1.5')
  // the whole flow: the state read back as a float boundary still holds the step-0 credit off
  const { t } = await run($, on, [read(LATE), edit], h => {
    const p = `${SDIR}/patterns-used-main.json`, s = h.files.get(p)!
    expect(s).toContain(`"${LATE}": 1`)
    h.files.set(p, s.replace(new RegExp(`("${LATE}": 1)([,}])`), '$1.0$2'))
  })
  expect(t.applied_log_ids).toEqual([])
})

const model = () => ({ isAnswered: true, text: `ACE_REVIEW: 70% | 4m saved | ok\nACE_USED: ${LATE}`, usage: {} })
test('(f) the Haiku self-eval cannot credit a late lesson when no step follows its delivery (its ACE_USED is filtered)', async ($, on) => {
  const { t } = await run($, on, [edit, read(LATE)], undefined, { selfEval: true, model })
  expect(t.applied_log_ids).toEqual([])
})

test('(f2) ... a step after the delivery lets its ACE_USED through', async ($, on) => {
  const { t } = await run($, on, [read(LATE), edit], undefined, { selfEval: true, model })
  expect(t.applied_log_ids).toEqual([1002])
})

test('(g) the self-eval prompt numbers the tool calls and says after which one a lesson was delivered; unchanged without a boundary', () => {
  const a = { task: 't', answer: 'a', ids: ['p1', 'p2'], contents: { p1: 'one', p2: 'two' }, tools: [{ tool: 'Read', action: 'r' }, { tool: 'Bash', action: 'b' }] as any }
  expect(selfEvalPrompt(a)).not.toContain('delivered')
  expect(selfEvalPrompt({ ...a, after: {} } as any)).toBe(selfEvalPrompt(a))
  const p = selfEvalPrompt({ ...a, after: { p2: 1 } } as any)
  expect(p).toContain('p2 (delivered after tool call 1')
  expect(p).toContain('2. Bash: b')
  expect(p).not.toContain('p1 (delivered')
})
