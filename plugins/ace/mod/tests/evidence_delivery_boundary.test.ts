// ACE mod suite: the evidence ('used' / applied credit) looks only at tool steps AFTER a lesson's delivery. A lesson delivered with the result of
// step k (8.4.30: the ACTION search's first relevant step; the file-name search that used to deliver here is removed) gets no credit from steps <= k,
// whatever their text matches; a lesson of the task start (before any tool) keeps all steps. A sub-agent's late inject keeps its own boundary.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { mergeState } from '../lib/state.ts'
import { pyDumps, pyLoads } from '../lib/pyjson.ts'
import { selfEvalPrompt } from '../lib/evidence.ts'
import S8 from './fixtures/search_8.ts'
import { HUMAN, PLACEHOLDER, PRJ, PROOT, REAL, ROOT, SDIR, done, host, settle, spawn, submit } from './helpers.ts'
import S100 from './fixtures/search_100.ts'
import { switchFileFor } from '../lib/cohort.ts'

const START = '83acfb7e-b596-41d2-9b5c-56d34e3d4d0f'  // a lesson of the prompt search (S100, log id 1073)
const LATE = 'f30b94fa-8252-4e86-beac-7eb7dc38f519'   // a lesson only the action search (S8, log id 1002) delivers
// the action search (handlers/action_trigger.ts): engine only, on with the stored action_trigger_async; it answers S8, the prompt search S100. The switch
// word is spliced into the RAW answer (a JSON round trip would turn the fixtures' 5.0 floats into integer log ids).
const ACTION_ON = { [`${PROOT}/engine/search.js`]: '', [`${ROOT}/${switchFileFor('action-trigger-async.json', 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }) }
const withCap = (stdout: string) => ({ stdout: stdout.replace(/\}\s*$/, ', "supports": ["action_trigger_async"]}') })
const engine = (stdin?: string) => withCap(JSON.parse(stdin ?? '{}').origin === 'action' ? S8 : S100)
const run = async ($: any, on: any, steps: any[], seed?: (h: any) => void, o: any = {}) => {
  const h = host(on, { engine, ...o, files: { ...ACTION_ON, ...(o.files ?? {}) } })
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  for (const t of steps) await $.tool.call(t as any)
  seed?.(h)
  const st = h.state()!  // the state of the task, before its Stop clears it
  await done($, o.answer)
  await settle(h)
  return { h, st, t: h.trace(h.learns()[0]!) }
}
const read = (...names: string[]) => ({ tool: 'Read', file_path: `/proj/ace-cli/${names.join('-')}.md` })  // a task's first relevant step: the action search delivers the S8 lessons with THIS result
const quiet = { tool: 'mcp__fake__write', note: 'x' }  // state-changing work that starts no action search (not a file tool, no Bash): the delivery stays at the later Read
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
  const { t } = await run($, on, [quiet, read(LATE)], undefined, { selfEval: true, model })
  expect(t.applied_log_ids).toEqual([])
})

test('(f2) ... a later step that touches the lesson lets its ACE_USED through', async ($, on) => {
  const { t } = await run($, on, [read(LATE), bash(LATE), edit], undefined, { selfEval: true, model })
  expect(t.applied_log_ids).toEqual([1002])
})

test('(f3) a later step exists but does not touch the late lesson: the model credit is dropped (advisory prompt, hard filter)', async ($, on) => {
  const { t } = await run($, on, [read(LATE), edit], undefined, { selfEval: true, model })
  expect(t.applied_log_ids).toEqual([])
})

test('(h) "Patterns used: <id>" in the final answer: a late lesson delivered at the LAST step is not credited, with a later step it is (the report case)', async ($, on) => {
  const said = `done. Patterns used: ${LATE}`
  const last = await run($, on, [quiet, read(LATE)], undefined, { answer: said })
  expect(last.t.applied_log_ids).toEqual([])
})

test('(h2) ... with a later step the same answer credits it', async ($, on) => {
  const { t } = await run($, on, [read(LATE), edit], undefined, { answer: `done. Patterns used: ${LATE}` })
  expect(t.applied_log_ids).toEqual([1002])
})

test('(h3) a start-of-task lesson named in the answer is credited as before', async ($, on) => {
  const { t } = await run($, on, [edit], undefined, { answer: `done. Patterns used: ${START}` })
  expect(t.applied_log_ids).toEqual([1073])
})

test('(i) first delivery wins; an id of the start set re-delivered later gets no boundary; no steps recorded (after 0 / absent) = no boundary', () => {
  const p0 = { pattern_ids: [START], retrieval_id: null, retrieval_log_ids: {}, task_session_id: 't' }
  const one = mergeState(p0, { ids: [LATE], after: 1 })
  expect(one.delivered_after).toEqual({ [LATE]: 1 })
  expect(mergeState(one, { ids: [LATE], after: 3 }).delivered_after).toEqual({ [LATE]: 1 })  // the same id again at step 3: the first stays
  expect('delivered_after' in mergeState(p0, { ids: [START], after: 2 })).toBe(false)         // already known at the start
  expect('delivered_after' in mergeState(p0, { ids: [LATE], after: 0 })).toBe(false)          // recordTool failed: old behaviour
  expect('delivered_after' in mergeState(p0, { ids: [LATE] })).toBe(false)
})

const agentRun = async ($: any, on: any, second: any[]) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, PLACEHOLDER, { workflow: { runId: 'wf_x', agentIndex: 2 } })
  await $.turn.start({ text: REAL, turnId: 'w1', agentId: 'agent-1' } as any)
  await $.tool.call({ tool: 'Write', file_path: `/proj/y-${LATE}.py`, content: 'z', agentId: 'agent-1' } as any)  // the late search delivers with this result
  for (const t of second) await $.tool.call({ ...t, agentId: 'agent-1' } as any)
  const st = h.state('agent-1')!
  await done($, 'sub done', 'agent-1')
  await settle(h)
  return { st, t: h.trace(h.learns()[0]!) }
}
test('(j) a sub-agent keeps its own boundary: its delivery step earns nothing, a later step does', async ($, on) => {
  const one = await agentRun($, on, [])
  expect(one.st.delivered_after[LATE]).toBe(1)
  expect(one.t.applied_log_ids).toEqual([])
})

test('(j2) ... the sub-agent\'s later step credits it', async ($, on) => {
  const { t } = await agentRun($, on, [bash(LATE)])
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
