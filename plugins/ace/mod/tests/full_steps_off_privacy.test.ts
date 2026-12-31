// Full steps OFF (env ACE_TRACE_FULL_STEPS=0/false/off/no or the server's stored full_steps:false): a step carries only the tool name,
// a closed operation word, the status and, for file tools, the base name. No command text, pattern, brief or output head leaves.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import OFF_CASES from './fixtures/off_form_cases.ts'
import { host, mainTask, done } from './helpers.ts'
import { NO_TEXT_RESULT, buildTrace, offStep, toolRec } from '../lib/trace.ts'
import { pyDumps } from '../lib/pyjson.ts'

const T = (tools: any[], fullSteps?: boolean) => buildTrace({ userPrompt: 'fix it', answer: 'a', playbookUsed: [], agentType: 'main', appliedLogIds: [], effort: 'normal', tools, fullSteps } as any).trace
const ok = { stderr: '', interrupted: false }
// [tool, input, result, isError, text]
const CALLS: [string, any, any, boolean, string?][] = [
  ['Bash', { command: 'cat /Users/alice/private/notes.txt --flag ARGVALUE123' }, { stdout: 'LINE_ONE_OF_OUTPUT\nmore', ...ok }, false],
  ['Bash', { command: 'make build' }, { stdout: '', stderr: 'STDERR_TEXT_42', interrupted: false }, false],
  ['Bash', { command: 'make test' }, null, true, 'Exit code 2\nERRTEXT_77'],
  ['mcp__srv__query', { sql: 'select 1' }, { rows: 'ROWDATA_55' }, false],
  ['NotebookEdit', { notebook_path: '/p/n.ipynb', new_source: 'x' }, { new_source: 'CELLSRC_66' }, false],
  ['Grep', { pattern: 'PATTERNARG_9' }, { filenames: ['a', 'b'] }, false],
  ['Agent', { description: 'DESCARG_8 do it', prompt: 'DESCARG_8 do it' }, 'agent answer', false],
  ['Read', { file_path: '/proj/notes.txt' }, { file: { content: 'l1\nl2' } }, false],
]
const CANARIES = ['ARGVALUE123', '/Users/alice/private', 'LINE_ONE_OF_OUTPUT', 'STDERR_TEXT_42', 'ERRTEXT_77', 'ROWDATA_55', 'CELLSRC_66', 'PATTERNARG_9', 'DESCARG_8']
const recs = (full: boolean) => CALLS.map(([tool, i, r, e, text], k) => toolRec(tool, i, r, e, undefined, k, k + 1, text, full))

for (const full of [true, false])
  test(`R1-R4: full steps off, records built with full=${full}: no command, path, pattern, brief or output text in the body`, () => {
    const body = pyDumps(T(recs(full), false))
    expect(CANARIES.filter(c => body.includes(c))).toEqual([])
  })

for (const full of [true, false])
  test(`off form: closed labels from the tool, the status and the counts only (records full=${full})`, () => {
    const t = T(recs(full), false)
    expect(t.trajectory.map((s: any) => [s.action, s.result])).toEqual([
      ['Ran cat', 'ok'], ['Ran make', 'ok'], ['Ran make', 'exit 2'], ['Called mcp__srv__query', 'ok'],  // closed words: make has no subcommand table (was 'Ran make build' / 'Ran make test')
      ['NotebookEdit', 'ok'], ['Searched', '2 files'], ['Spawned task', 'ok'], ['Read notes.txt', '2 lines']])
    expect(t.trajectory.some((s: any) => 'tool_input' in s || 'tool_response' in s)).toBe(false)
  })

test('off form: a denied call says denied, an interrupted one interrupted; Glob and TodoWrite their closed words', () => {
  const t = T([toolRec('Bash', { command: 'rm -rf DENYARG_1' }, null, false, 'blocked DENYARG_1', 0, 1),
    toolRec('Bash', { command: 'sleep 9' }, { stdout: 'x', stderr: '', interrupted: true }, false, undefined, 1, 2),
    toolRec('Glob', { pattern: 'GLOBARG_2/**' }, { filenames: ['a'] }, false, undefined, 2, 3),
    toolRec('TodoWrite', { todos: [] }, {}, false, undefined, 3, 4)], false)
  expect(t.trajectory.map((s: any) => [s.action, s.result])).toEqual([['Denied Bash', 'denied'], ['Ran sleep', 'interrupted'], ['Listed files', '1 files'], ['Updated todo list', 'ok']])
  expect(pyDumps(t).includes('ARG_')).toBe(false)
})

test('full steps ON: the full form is unchanged (labels, tool_input, tool_response; the home folder as <HOME>)', () => {
  const t = T(recs(true))
  expect(t.trajectory.map((s: any) => s.action).slice(0, 3)).toEqual(['cat :: cat <HOME>/private/notes.txt --flag ARGVALUE123', 'make build :: make build', 'make test :: make test'])
  expect(t.trajectory.map((s: any) => s.result).slice(0, 3)).toEqual(['LINE_ONE_OF_OUTPUT', 'Stderr: STDERR_TEXT_42', 'Error: Exit code 2\nERRTEXT_77'])
  expect([t.trajectory[0].tool_input.command, t.trajectory[3].tool_response]).toEqual(['cat <HOME>/private/notes.txt --flag ARGVALUE123', NO_TEXT_RESULT])  // 8.4.38: the home folder as <HOME>  // a connected tool's object without text: the fixed word (lib/trace.ts RESULT_FIELDS; was its whole object)
})

test('off form mapping: the shared cases (the Python replay strip reads the same file)', () => {
  for (const c of OFF_CASES as any[]) expect([c.in, offStep(c.in.tool, c.in.status, c.in.action, c.in.result)]).toEqual([c.in, [c.out.action, c.out.result]])
})

test('host, env ACE_TRACE_FULL_STEPS=0: the trace and the stored records hold no command text', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), env: { ACE_TRACE_FULL_STEPS: '0' } })
  await mainTask($, h, [{ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }, { tool: 'Bash', command: 'git push origin SECRETBRANCH_3' }])
  await done($)
  const t = h.trace(h.learns()[0]!)
  expect(t.trajectory.map((s: any) => [s.action, s.result])).toEqual([['Edited x.py', 'ok'], ['Ran git push', 'ok']])  // the program and a subcommand from its closed table (was the family 'git push origin')
  expect([...h.files.values()].some(v => v.includes('SECRETBRANCH_3') && v.includes('"action"'))).toBe(false)
})
