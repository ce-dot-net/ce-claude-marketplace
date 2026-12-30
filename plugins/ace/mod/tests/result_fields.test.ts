// A result OBJECT with no text for the model: the step carries only the named fields of it per tool (lib/trace.ts RESULT_FIELDS), never the whole
// object the host handed over (its paths of output files, ids of background work, diffs, internal flags). Connected and unknown tools: a fixed word.
// Strings, arrays, null and results with text: as before.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { done, host, mainTask } from './helpers.ts'
import { NO_TEXT_RESULT, RESULT_FIELDS, buildTrace, effortWeight, hiddenFailure, offStep, recStatus, summarizeAction, summarizeResult, toolRec } from '../lib/trace.ts'
import { redactSafe } from '../lib/redact.ts'
import { pyDumps } from '../lib/pyjson.ts'

const T = (tools: any[], fullSteps?: boolean) => buildTrace({ userPrompt: 'fix it', answer: 'a', playbookUsed: [], agentType: 'main', appliedLogIds: [], effort: 'normal', tools, fullSteps } as any).trace
const SECRET = 'ghp_' + 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6'
const MARKS = ['PATHMARK_91', 'IDMARK_92', 'DIFFMARK_93', 'UNKMARK_94', 'NESTMARK_95', 'hiddenRunFailure', 'persistedOutputPath', 'backgroundTaskId', 'bashEditDiff', 'unknownKey']
const EXTRA = () => ({ persistedOutputPath: '/Users/someone/.claude/x/PATHMARK_91', backgroundTaskId: 'IDMARK_92', bashEditDiff: { file: '/Users/someone/DIFFMARK_93' }, unknownKey: 'UNKMARK_94', hiddenRunFailure: 'tests' })
const INPUT: Record<string, any> = { Bash: { command: 'make test' }, Read: { file_path: '/proj/a.py' }, Edit: { file_path: '/proj/a.py', old_string: 'a', new_string: 'b' } }
// one made-up object per kind: every allowed field (a string value naming it; Bash stdout with a secret) plus the extra keys, and one inside a nested allowed object
function made(tool: string) {
  const res: any = EXTRA(), want: any = {}
  for (const f of RESULT_FIELDS[tool]!) {
    const [k, sub] = f.split('.') as [string, string?]
    const v = tool === 'Bash' && k === 'stdout' ? `out ${SECRET} end` : `VAL_${tool}_${f}`
    if (sub) { (res[k] ??= { outputDir: '/Users/someone/NESTMARK_95' })[sub] = v; (want[k] ??= {})[sub] = v } else { res[k] = v; want[k] = v }
  }
  return { res, want }
}
const leaks = (s: string) => MARKS.filter(m => s.includes(m))

for (const tool of Object.keys(RESULT_FIELDS))
  test(`${tool}: no text -> only its named fields in the step, after redaction; no marker in the record or the trace`, () => {
    const { res, want } = made(tool)
    const rec = toolRec(tool, INPUT[tool] ?? {}, res, false, undefined, 0, 1)
    const out = rec.output
    expect(Object.keys(out).sort()).toEqual(Object.keys(want).sort())
    if (tool === 'Bash') {
      expect([String(out.stdout).includes(SECRET), /^out .+ end$/.test(String(out.stdout))]).toEqual([false, true])  // the secret is hidden, the rest kept
      expect({ ...out, stdout: 0 }).toEqual({ ...want, stdout: 0 })
    } else expect(out).toEqual(want)
    expect([leaks(JSON.stringify(rec)), leaks(pyDumps(T([rec])))]).toEqual([[], []])
  })

for (const tool of ['mcp__srv__query', 'SomeNewTool', 'TodoWrite'])
  test(`${tool}: no text -> the fixed word, no key of the object`, () => {
    const res = { ...EXTRA(), rows: 'ROWDATA_55' }
    const rec = toolRec(tool, {}, res, false, undefined, 0, 1)
    expect([rec.output, rec.result]).toEqual([NO_TEXT_RESULT, NO_TEXT_RESULT])
    const body = pyDumps(T([rec]))
    expect([leaks(body), body.includes('ROWDATA_55'), body.includes('"rows"')]).toEqual([[], false, false])
  })

test('a failed call without text: the error line holds the named fields only', () => {
  const rec = toolRec('Bash', INPUT.Bash, { ...EXTRA(), stdout: '', stderr: 'boom', interrupted: false, exit_code: 2 }, true, undefined, 0, 1)
  expect([rec.failed, leaks(JSON.stringify(rec))]).toEqual([true, []])
  expect(toolRec('mcp__s__q', {}, { ...EXTRA() }, true, undefined, 0, 1).result).toBe(`Error: ${NO_TEXT_RESULT}`)
})

test('strings, arrays and null: as before', () => {
  for (const [tool, res] of [['Agent', 'agent answer'], ['mcp__s__q', [{ type: 'text', text: 'x' }]], ['mcp__s__q', null], ['SomeNewTool', 'plain']] as const) {
    const rec = toolRec(tool, {}, res, false, undefined, 0, 1)
    expect([rec.result, rec.output]).toEqual([summarizeResult(tool, res), res === null ? null : typeof res === 'string' ? redactSafe(res) : res])
  }
})

// the released behaviour of a step with text: tool_response = the redacted text, result = summarizeResult on the whole object; every other field the same
for (const tool of ['Bash', 'Read'])
  test(`${tool}: with text -> the whole step as released`, () => {
    const res = tool === 'Bash' ? { stdout: 'ok', stderr: '', interrupted: false } : { rows: 'R', query: 'q', matches: ['a'], file: { content: 'a\nb' } }
    const text = `line one ${SECRET}\nline two`
    const rec = toolRec(tool, INPUT[tool] ?? {}, res, false, undefined, 0, 1, text)
    expect(rec).toEqual({ ...rec, result: summarizeResult(tool, res, false, undefined, text), output: redactSafe(text) })
    expect(rec.output).toBe(redactSafe(text))
    const st = T([rec]).trajectory[0]
    expect([st.tool_response, st.result]).toEqual([redactSafe(text), summarizeResult(tool, res, false, undefined, text)])
  })

test('full steps off: the closed labels as released, no payload', () => {
  for (const [tool, res] of [['Bash', { stdout: 'x', stderr: '', interrupted: false, ...EXTRA() }], ['mcp__srv__query', { rows: 'R', ...EXTRA() }],
    ['Read', { file: { content: 'l1\nl2' }, ...EXTRA() }], ['Grep', { filenames: ['a', 'b'], ...EXTRA() }], ['TodoWrite', {}]] as const) {
    const input = INPUT[tool] ?? {}
    const rec = toolRec(tool, input, res, false, undefined, 0, 1, undefined, false)
    expect([rec.action, rec.result, 'input' in rec, 'output' in rec]).toEqual([...offStep(tool, 'ok', summarizeAction(tool, input), summarizeResult(tool, res)), false, false])
    expect(leaks(pyDumps(T([rec], false)))).toEqual([])
  }
})

// the host's mark: only an own data property of the Bash result object; a getter, an inherited one and one a level down give none, and none shows
test('hiddenRunFailure as a getter, inherited, or nested: no mark, not in the response', () => {
  const base = { stdout: 'ok', stderr: '', interrupted: false }
  const getter = Object.defineProperty({ ...base }, 'hiddenRunFailure', { get: () => 'tests', enumerable: true })
  const inherited = Object.assign(Object.create({ hiddenRunFailure: 'tests' }), base)
  const nested = { ...base, inner: { hiddenRunFailure: 'tests' } }
  for (const res of [getter, inherited, nested]) {
    const rec = toolRec('Bash', INPUT.Bash, res, false, undefined, 0, 1)
    expect([hiddenFailure('Bash', rec, res), recStatus(rec), JSON.stringify(rec).includes('hiddenRunFailure'), rec.output]).toEqual([undefined, 'ok', false, base])
  }
  // the plain own value still gives its mark (hidden_failure.test.ts covers the rest)
  const plain = { ...base, hiddenRunFailure: 'tests' }
  expect(hiddenFailure('Bash', toolRec('Bash', INPUT.Bash, plain, false, undefined, 0, 1), plain)).toBe('tests')
})

// through the host: nothing of the extra keys reaches the trace, the local record, a file, a run, the queue or a model call
test('no leak through the host: Bash, Read, a connected tool and an unknown tool without text', async ($, on) => {
  const ANS: Record<string, any> = {
    Bash: { result: { stdout: 'ok', stderr: '', interrupted: false, ...EXTRA() } },
    Read: { result: { type: 'text', file: { content: 'a\nb', filePath: '/proj/a.py', outputDir: '/Users/someone/NESTMARK_95' }, ...EXTRA() } },
    mcp__srv__query: { result: { rows: 'ROWDATA_55', ...EXTRA() } },
    SomeNewTool: { result: { ...EXTRA() } },
  }
  const h = host(on, { search: () => ({ stdout: S8 }), toolResult: (e: any) => ANS[e.tool] })
  await mainTask($, h, [{ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }, { tool: 'Bash', command: 'make test' },
    { tool: 'Read', file_path: '/proj/a.py' }, { tool: 'mcp__srv__query', sql: 'select 1' }, { tool: 'SomeNewTool' }])
  await done($)
  const L = h.learns()[0]!
  const t = h.trace(L)
  expect(t.trajectory.map((s: any) => s.tool_response)).toEqual([{ filePath: '/proj/x.py' }, { stdout: 'ok', stderr: '', interrupted: false },
    { type: 'text', file: { content: 'a\nb', filePath: '/proj/a.py' } }, NO_TEXT_RESULT, NO_TEXT_RESULT])
  const seen = new Set<string>()
  const add = (where: string, x: unknown) => { for (const m of leaks(typeof x === 'string' ? x : JSON.stringify(x ?? null))) seen.add(`${where}:${m}`) }
  add('trace', t)
  h.runs.forEach((r: any, i: number) => { add(`run${i}.argv`, r.argv); add(`run${i}.stdin`, r.stdin); add(`run${i}.env`, r.env) })
  for (const q of h.enqueued) add('queue', q)
  for (const c of h.modelCalls) add('model', c)
  for (const [p, v] of [...h.files.entries(), ...h.wrote.entries()]) add(`file:${p}`, String(v))
  expect([...seen]).toEqual([])
})

// a step WITH text: a tool outside the table (connected, unknown) and Grep / Glob without filenames build the result line from the text the model
// read (redacted, cut as before), never from the object; a tool in the table reads its named fields only
const LONG = `first words the model read ${SECRET} ` + 'z'.repeat(200)
for (const [tool, res] of [['mcp__srv__query', { persistedOutputPath: '/Users/someone/.claude/x/PATHMARK_91', rows: 'R' }],
  ['SomeNewTool', { persistedOutputPath: '/Users/someone/.claude/x/PATHMARK_91', unknownKey: 'UNKMARK_94' }],
  ['Grep', { persistedOutputPath: '/Users/someone/.claude/x/PATHMARK_91', content: 'c' }],
  ['Glob', { persistedOutputPath: '/Users/someone/.claude/x/PATHMARK_91' }],
  ['mcp__srv__query', [{ persistedOutputPath: '/Users/someone/.claude/x/PATHMARK_91' }]]] as const)
  test(`${tool}${Array.isArray(res) ? ' (array result)' : ''}: with text -> the result line is the beginning of the text, no key of the object`, () => {
    const rec = toolRec(tool, {}, res, false, undefined, 0, 1, LONG)
    expect(rec.result).toBe(summarizeResult(tool, LONG))  // the text path: redacted, cut at 100 code points plus "..."
    expect([rec.result.startsWith('first words the model read '), rec.result.includes(SECRET), rec.result.length === 103, leaks(JSON.stringify(rec))]).toEqual([true, false, true, []])
    expect(rec.output).toBe(redactSafe(LONG))
  })
test('ToolSearch with text: the result line reads its named fields only', () => {
  const rec = toolRec('ToolSearch', {}, { persistedOutputPath: '/Users/someone/.claude/x/PATHMARK_91', query: 'q', matches: ['a'], total_deferred_tools: 9 }, false, undefined, 0, 1, 'text')
  expect([rec.result, leaks(JSON.stringify(rec))]).toEqual(['{"query":"q","matches":["a"]}', []])
})
test('a failed connected tool with text: the error line from the text as before', () => {
  const rec = toolRec('mcp__s__q', {}, { ...EXTRA() }, true, undefined, 0, 1, 'boom happened')
  expect([rec.result, leaks(JSON.stringify(rec))]).toEqual(['Error: boom happened', []])
})

// a tool named like an inherited key of a plain object: built as an unknown tool, nothing throws
for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty'])
  test(`a tool named ${name}: the step as for an unknown tool`, () => {
    const as = (r: any, n: string) => JSON.parse(JSON.stringify(r).split(JSON.stringify(n).slice(1, -1)).join('NAME'))
    for (const [res, text] of [[{ rows: 'R', ...EXTRA() }, undefined], [{ rows: 'R' }, 'the text'], ['plain', undefined]] as const) {
      const input = { a: 1, tool: name }
      const rec = toolRec(name, input, res, false, undefined, 0, 1, text)
      const ref = toolRec('SomeNewTool', { a: 1, tool: 'SomeNewTool' }, res, false, undefined, 0, 1, text)
      expect(as(rec, name)).toEqual(as(ref, 'SomeNewTool'))
      expect(as(toolRec(name, input, res, false, undefined, 0, 1, text, false), name)).toEqual(as(toolRec('SomeNewTool', { a: 1 }, res, false, undefined, 0, 1, text, false), 'SomeNewTool'))
    }
    expect(offStep(name, 'ok', name, 'x')).toEqual([`Called ${name}`, 'ok'])
    expect(effortWeight(name)).toBe(1)
    expect(pyDumps(T([toolRec(name, { a: 1 }, { rows: 'R' }, false, undefined, 0, 1)])).includes('"tool_input": {"a": 1}')).toBe(true)
  })

// failed and refused steps: the line exactly as before (the server reads its start). A machine error of a connected tool: "Error: " + the host's text
for (const text of ['Connection refused: CONNMARK_96 at host', 'Error: already prefixed CONNMARK_96'])
  test(`a connected tool's machine error "${text.slice(0, 18)}…": the line as before, "Error: " then the host's text`, () => {
    const res = { persistedOutputPath: '/Users/someone/.claude/x/PATHMARK_91', rows: 'R' }
    const rec = toolRec('mcp__x__y', {}, res, true, undefined, 0, 1, text)
    expect(rec.result).toBe(summarizeResult('mcp__x__y', res, true, undefined, text))  // the released computation on the whole object
    expect(rec.result).toBe('Error: ' + text)
  })
const DECLINES = ["The user doesn't want to proceed with this tool use. The tool use was rejected. PERSONMARK_77",
  'Permission for this tool use was denied. The tool use was rejected. PERSONMARK_77',
  "The user doesn't want to take this action right now. Stop what you are doing. PERSONMARK_77",
  'The agent proposed a plan that was rejected by the user. PERSONMARK_77']
test('a connected tool a person declined (the four host sentences): the closed form, no text', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), toolResult: (e: any) => /^d\d$/.test(e.tool_use_id)
    ? { isError: true, text: DECLINES[Number(e.tool_use_id.slice(1))], result: { persistedOutputPath: '/Users/someone/.claude/x/PATHMARK_91' } } : undefined })
  await mainTask($, h, [{ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' },
    ...DECLINES.map((_, i) => ({ tool: 'mcp__x__y', q: 'QMARK_97', tool_use_id: `d${i}` }))])
  await done($)
  const t = h.trace(h.learns()[0]!)
  for (const s of t.trajectory.slice(1)) {
    expect([s.action, s.result, s.status, 'tool_input' in s, 'tool_response' in s]).toEqual(['Denied mcp__x__y', 'Error: denied', 'denied', false, false])
  }
  const body = JSON.stringify(t)
  expect(['PERSONMARK_77', 'QMARK_97', 'PATHMARK_91'].filter(m => body.includes(m))).toEqual([])
})
