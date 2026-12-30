// A result OBJECT with no text for the model: the step carries only the named fields of it per tool (lib/trace.ts RESULT_FIELDS), never the whole
// object the host handed over (its paths of output files, ids of background work, diffs, internal flags). Connected and unknown tools: a fixed word.
// Strings, arrays, null and results with text: as before.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { done, host, mainTask } from './helpers.ts'
import { BENIGN_EXIT1, NO_TEXT_RESULT, RESULT_FIELDS, buildTrace, commandFamily, effortWeight, hiddenFailure, offStep, recStatus, summarizeAction, summarizeResult, toolRec } from '../lib/trace.ts'
import { deepRedact, redactSafe } from '../lib/redact.ts'
import { cpSlice } from '../lib/text.ts'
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
    const v = tool === 'Bash' && k === 'stdout' ? `out ${SECRET} end` : f === 'matches' || f === 'results' ? [`VAL_${tool}_${f}`] : `VAL_${tool}_${f}`  // lists where the host type has lists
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

test('strings and null: as before; an array without text: the fixed word for every tool', () => {
  for (const [tool, res] of [['Agent', 'agent answer'], ['mcp__s__q', null], ['SomeNewTool', 'plain']] as const) {
    const rec = toolRec(tool, {}, res, false, undefined, 0, 1)
    expect([rec.result, rec.output]).toEqual([summarizeResult(tool, res), res === null ? null : redactSafe(res)])
  }
  for (const tool of ['mcp__s__q', 'Bash', 'Read']) {
    const rec = toolRec(tool, {}, [{ type: 'text', text: 'x' }], false, undefined, 0, 1)
    expect([rec.result, rec.output]).toEqual([NO_TEXT_RESULT, NO_TEXT_RESULT])  // was the array written out / the array itself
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
test('ToolSearch with text: an ok step\'s line is the beginning of the text (its released line was the object written out)', () => {
  const rec = toolRec('ToolSearch', {}, { persistedOutputPath: '/Users/someone/.claude/x/PATHMARK_91', query: 'q', matches: ['a'], total_deferred_tools: 9 }, false, undefined, 0, 1, 'text')
  expect([rec.result, leaks(JSON.stringify(rec))]).toEqual(['text', []])  // was '{"query":"q","matches":["a"]}' (80219d6e)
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

// ======================= the result line against the RELEASED computation =======================
// oldSummarize: summarizeResult and its helpers exactly as released (git show 683106c5:plugins/ace/mod/lib/trace.ts), frozen here.
const oCpHead = (s: string, n: number) => s.length > n ? cpSlice(s.slice(0, 2 * n), n) : s
const oCut = (s: string, n: number) => { const h = oCpHead(s, n); return h.length < s.length ? h + '...' : s }
const O_EXIT = /^Exit code (\d+)/
function oExit(res: any, text?: string): number | null {
  if (typeof text === 'string') { const m = O_EXIT.exec(text); if (m) return Number(m[1]) }
  if (typeof res === 'string') { const m = O_EXIT.exec(res); return m ? Number(m[1]) : null }
  if (!res || typeof res !== 'object' || Array.isArray(res)) return null
  if (res.returnCodeInterpretation) return 0
  for (const k of ['exit_code', 'exitCode']) if (res[k] !== undefined && res[k] !== null) { const c = Number(res[k]); if (Number.isFinite(c)) return Math.trunc(c) }
  for (const k of ['error', 'content']) if (typeof res[k] === 'string') { const m = O_EXIT.exec(res[k]); if (m) return Number(m[1]) }
  return null
}
function oldSummarize(tool: string, res: any, isError = false, denied?: string, text?: string): string {
  if (denied) return 'Error: denied'
  if (typeof res === 'string') res = redactSafe(res)
  else if (res && typeof res === 'object' && !Array.isArray(res)) res = deepRedact(res)
  else if (Array.isArray(res)) res = redactSafe(JSON.stringify(deepRedact(res)))
  if (isError) return `Error: ${oCpHead(String(typeof text === 'string' ? redactSafe(text) : typeof res === 'string' ? res : JSON.stringify(res)), 100)}`
  if (res === null || res === undefined || typeof res !== 'object' || Array.isArray(res))
    return oCut(typeof res === 'string' ? res : JSON.stringify(res ?? ''), 100)
  if (res.error) return `Error: ${oCpHead(String(res.error), 100)}`
  if (res.stderr) return `Stderr: ${oCpHead(String(res.stderr), 100)}`
  if (tool === 'Edit' || tool === 'Write') return 'Success'
  if (tool === 'Read') { const c = res.file?.content ?? res.content ?? ''; return `Read ${c ? c.split('\n').length : 0} lines` }
  if (tool === 'Bash' && oExit(res)) return `Exit code ${oExit(res)}`
  if (tool === 'Bash') { const first = String(res.stdout || '').split('\n')[0]!; return res.stdout ? (oCut(first, 60) || 'Success') : 'Success' }
  if (tool === 'Grep' || tool === 'Glob') { const f = res.filenames ?? res.files; return Array.isArray(f) ? `Found ${f.length} files` : oCut(JSON.stringify(res), 100) }
  if (tool === 'Task' || tool === 'Agent') return 'Task completed'
  return oCut(JSON.stringify(res), 100)
}
// oldStatus: stepStatus as released (683106c5), frozen; commandFamily / BENIGN_EXIT1 come from lib/trace.ts, unchanged since 683106c5 (git diff)
const oInTable = (fam: string, table: string[]) => table.some(e => fam === e || fam.startsWith(e + ' '))
function oldStatus(tool: string, input: any, res: any, isError: boolean, text?: string): 'ok' | 'failed' | 'interrupted' {
  if (res && typeof res === 'object' && res.interrupted === true) return 'interrupted'
  if (tool === 'Bash') {
    const c = oExit(res, isError ? text : undefined)
    if (c !== null) return c === 0 || (c === 1 && oInTable(commandFamily(input?.command), BENIGN_EXIT1)) ? 'ok' : 'failed'
  }
  return isError || (res && typeof res === 'object' && !Array.isArray(res) && res.error) ? 'failed' : 'ok'
}
// the views the spec names, derived here from the ORIGINAL object's own keys in their order (a filter), independently of the code:
// tool_response view = the table's fields (scalars, lists of scalars; Agent / Task content as its text blocks' texts, WebSearch hits as title /
// url, ToolSearch matches as strings); line view = the same plus, for every tool, the status-bearing fields the released line read
const sc = (v: any) => ['string', 'number', 'boolean'].includes(typeof v)
const hasOwn = (o: any, k: string) => Object.prototype.hasOwnProperty.call(o, k)
function expTV(tool: string, res: any): any {
  const out: any = {}, table: string[] = hasOwn(RESULT_FIELDS, tool) ? [...(RESULT_FIELDS as any)[tool]] : []
  for (const k of Object.keys(res)) {
    const subs = table.filter(f => f.startsWith(k + '.')).map(f => f.slice(k.length + 1))
    if (!table.includes(k) && !subs.length) continue
    const v = res[k]
    if (subs.length) { if (v && typeof v === 'object' && !Array.isArray(v)) { const n: any = {}; for (const s of Object.keys(v)) if (subs.includes(s) && sc(v[s])) n[s] = v[s]; if (Object.keys(n).length) out[k] = n }; continue }
    if ((tool === 'Agent' || tool === 'Task') && k === 'content' && Array.isArray(v)) out[k] = v.filter((b: any) => b?.type === 'text' && typeof b.text === 'string').map((b: any) => b.text)
    else if (tool === 'WebSearch' && k === 'results' && Array.isArray(v)) out[k] = v.flatMap((r: any) => typeof r === 'string' ? [r] : Array.isArray(r?.content) ? [{ content: r.content.filter((h: any) => h && typeof h === 'object' && ('title' in h || 'url' in h)).map((h: any) => Object.fromEntries(['title', 'url'].filter(x => typeof h[x] === 'string').map(x => [x, h[x]]))) }] : [])
    else if (tool === 'ToolSearch' && k === 'matches') { if (Array.isArray(v)) out[k] = v.filter((m: any) => typeof m === 'string') }
    else if (sc(v)) out[k] = v
    else if (Array.isArray(v) && (k === 'filenames' || k === 'files')) out[k] = v.filter(sc)  // only the host's list fields keep a list
  }
  return out
}
const DROP = Symbol('drop')
function expStatusValue(k: string, v: any): any {
  if (v === null || typeof v === 'string') return v
  if (k === 'error' || k === 'stderr') return typeof v === 'number' || typeof v === 'boolean' ? v : Array.isArray(v) ? NO_TEXT_RESULT : typeof v === 'object' ? '[object Object]' : DROP
  if (['stdout', 'exit_code', 'exitCode', 'interrupted'].includes(k) && (typeof v === 'number' || typeof v === 'boolean')) return v
  return DROP
}
const STATUS_KEYS = ['error', 'stderr', 'stdout', 'content', 'exit_code', 'exitCode', 'returnCodeInterpretation', 'interrupted']
function expLV(tool: string, res: any): any {
  const tv = expTV(tool, res), out: any = {}
  for (const k of Object.keys(res)) {
    if (STATUS_KEYS.includes(k)) { const v = expStatusValue(k, res[k]); if (v !== DROP) { out[k] = v; continue } }
    if (hasOwn(tv, k)) out[k] = tv[k]
  }
  return out
}
const XTRA = () => ({ persistedOutputPath: '/Users/someone/.claude/x/PATHMARK_91', backgroundTaskId: 'IDMARK_92', bashEditDiff: { file: '/Users/someone/DIFFMARK_93' }, unknownKey: 'UNKMARK_94' })
// status-bearing strings with their own markers (for connected / unknown tools: never in tool_response; in the line only on a not-ok step)
const XSTAT = () => ({ stdout: 'STDOUTMARK_81 printed', content: 'CONTENTMARK_82 body', stderr: 'STDERRMARK_83 warned' })
const XERR = () => ({ error: 'ERRMARK_84 failed' })
const TYPICAL: Record<string, any> = {
  Bash: { stdout: 'hi\nthere', stderr: '', interrupted: false }, Read: { type: 'text', file: { filePath: '/p/a', content: 'a\nb', numLines: 2 } },
  Edit: { filePath: '/p/a', oldString: 'a', newString: 'b', userModified: false, replaceAll: false }, Write: { type: 'create', filePath: '/p/a', content: 'x' },
  NotebookEdit: { notebook_path: '/p/n', cell_id: 'c', new_source: 's', edit_mode: 'replace', cell_type: 'code' }, Grep: { mode: 'files_with_matches', filenames: ['a', 'b'], numFiles: 2 },
  Glob: { filenames: ['a'], numFiles: 1, truncated: false }, WebFetch: { url: 'https://u.test/', code: 200, codeText: 'OK', result: 'page', bytes: 3 },
  WebSearch: { query: 'q', results: [{ tool_use_id: 't', content: [{ title: 'T', url: 'https://u.test/' }] }, 'commentary'], durationSeconds: 1 },
  ToolSearch: { query: 'q', matches: ['A'], total_deferred_tools: 3 }, Agent: { status: 'completed', content: [{ type: 'text', text: 'report' }], totalTokens: 5 },
  Task: { status: 'completed', content: [{ type: 'text', text: 'report' }] }, TodoWrite: { oldTodos: [], newTodos: [] }, mcp__s__q: { rows: 'R' }, SomeNewTool: { x: 1 },
}
const M_TOOLS = Object.keys(TYPICAL)
const OBJ_MARK = { p: '/Users/someone/OBJMARK_85' }, LIST_MARK = ['/Users/someone/LISTMARK_86']
const SHAPES = (tool: string): [string, any][] => [['{}', {}], ['stdout', { stdout: 'printed' }], ['stderr', { stderr: 'warned' }], ['error boom', { error: 'boom' }],
  ['error exit', { error: 'Exit code 3' }], ['content exit', { content: 'Exit code 4' }], ['interrupted', { interrupted: true }], ['interrupted+stdout', { interrupted: true, stdout: 'a' }],
  ['exit_code', { exit_code: 2 }], ['rci', { returnCodeInterpretation: 'no matches' }], ['typical', TYPICAL[tool]],
  ['error 5', { error: 5 }], ['error true', { error: true }], ['error obj', { error: OBJ_MARK }], ['error list', { error: LIST_MARK }],
  ['stderr 5', { stderr: 5 }], ['stderr true', { stderr: true }], ['stderr obj', { stderr: OBJ_MARK }], ['stderr list', { stderr: LIST_MARK }],
  ['string', 'plain result'], ['Error string', 'Error: already'],
  ['array', [{ type: 'text', text: 'blk' }, { type: 'resource', uri: 'file:///Users/someone/PATHMARK_91' }]], ['null', null]]
const VARIANTS: [string, (s: any) => any][] = [['', s => s], ['+extra first', s => ({ ...XTRA(), ...s })], ['+extra last', s => ({ ...s, ...XTRA() })],
  ['+status marks', s => ({ ...XSTAT(), ...s })], ['+error mark', s => ({ ...XERR(), ...s })]]
const LONG300 = 'long text the model read '.repeat(12).slice(0, 300)
const TEXTS = [undefined, '', 'short', LONG300, 'Error: prefixed', "The user doesn't want to proceed with this tool use. The tool use was rejected."]
const M_MARKS = ['PATHMARK_91', 'IDMARK_92', 'DIFFMARK_93', 'UNKMARK_94', 'OBJMARK_85', 'LISTMARK_86', 'persistedOutputPath', 'backgroundTaskId', 'bashEditDiff', 'unknownKey']
const S_MARKS = ['STDOUTMARK_81', 'CONTENTMARK_82', 'STDERRMARK_83', 'ERRMARK_84']
const isObj = (r: any) => !!r && typeof r === 'object' && !Array.isArray(r)
const lvJ = (tool: string, r: any) => Object.keys(expLV(tool, r)).length ? expLV(tool, r) : NO_TEXT_RESULT
// the named sets where the line differs from the released one on purpose; every other cell equals it byte for byte
function expected(tool: string, res: any, isError: boolean, text: string | undefined, ok: boolean): [string, string] {
  const old = oldSummarize(tool, res, isError, undefined, text), has = typeof text === 'string' && !!text, inTable = hasOwn(RESULT_FIELDS, tool)
  const r = ((): [string, string] => {
    if (isError) return typeof text !== 'string' && (isObj(res) || Array.isArray(res)) ? ['iv', oldSummarize(tool, Array.isArray(res) ? NO_TEXT_RESULT : lvJ(tool, res), true)] : ['same', old]
    if (Array.isArray(res)) return has ? ['i', oldSummarize(tool, text)] : ['iii', NO_TEXT_RESULT]
    if (!isObj(res)) return ['same', old]
    if (!ok) return ['v', oldSummarize(tool, expLV(tool, res))]  // a failed / interrupted step: the released branches on the line view
    const lv = expLV(tool, res), viaView = oldSummarize(tool, lv)
    if (viaView !== oCut(JSON.stringify(deepRedact(lv)), 100)) return ['same', viaView]  // an own branch on the line view (Stderr, Success, Read N lines, Found N files, …), every tool
    return has ? ['i', oldSummarize(tool, text)] : ['ii', inTable ? viaView : NO_TEXT_RESULT]  // the written-out fallback: the text, else the view written out / the fixed word
  })()
  // (vi): an error / stderr that is a list gives the fixed word in its place (a list written out could carry paths)
  if (r[1] !== old && isObj(res) && (Array.isArray(res.error) || Array.isArray(res.stderr)) && (r[0] === 'same' || r[0] === 'v')) return ['vi', r[1]]
  return r
}
test('matrix: status as released in every cell; every result line equals the released one, except the named sets (each asserted to its new value); no marker anywhere', () => {
  const sets: Record<string, number> = {}, differ: Record<string, number> = {}, bad: string[] = []
  let cells = 0, outside = 0, f1 = 0
  const input = { file_path: '/p/a', command: 'make test' }
  for (const tool of M_TOOLS) for (const [sname, shape] of SHAPES(tool)) for (const [vname, vf] of isObj(shape) ? VARIANTS : VARIANTS.slice(0, 1))
    for (const isError of [false, true]) for (const text of TEXTS) {
      const res = vf(shape)
      const rec = toolRec(tool, input, res, isError, undefined, 0, 1, text)
      const plain = toolRec(tool, input, shape, isError, undefined, 0, 1, text)
      cells++
      const cell = `${tool} ${sname}${vname} err=${isError} text=${JSON.stringify(text)?.slice(0, 20)}`
      const st = oldStatus(tool, input, res, isError, text)
      if (recStatus(rec) !== st || rec.failed !== (st !== 'ok') || !!rec.intr !== (st === 'interrupted') || !!rec.denied) bad.push(`status: ${cell}: got ${recStatus(rec)} released ${st}`)
      if (JSON.stringify([rec.key, rec.dec, rec.hay]) !== JSON.stringify([plain.key, plain.dec, plain.hay])) bad.push(`key/dec/hay: ${cell}`)
      const [set, want] = expected(tool, res, isError, text, st === 'ok')
      const old = oldSummarize(tool, res, isError, undefined, text)
      sets[set] = (sets[set] ?? 0) + 1
      if (want !== old) differ[set] = (differ[set] ?? 0) + 1
      if (set === 'same' && rec.result !== old) outside++
      if (!isError && st !== 'ok' && (typeof text === 'string' || typeof res === 'string') && rec.result !== old && !(vname && want !== old) && set !== 'vi') f1++
      if (rec.result !== want) bad.push(`line [${set}] ${cell}: got ${JSON.stringify(rec.result)} want ${JSON.stringify(want)} old ${JSON.stringify(old)}`)
      const out = JSON.stringify(rec.output ?? null)
      const wantOut = typeof text === 'string' && text ? redactSafe(text) : typeof res === 'string' ? redactSafe(res) : res === null ? null
        : Array.isArray(res) || !hasOwn(RESULT_FIELDS, tool) ? NO_TEXT_RESULT : deepRedact(expTV(tool, res))
      if (JSON.stringify(rec.output) !== JSON.stringify(wantOut)) bad.push(`tool_response ${cell}: got ${out.slice(0, 120)} want ${JSON.stringify(wantOut).slice(0, 120)}`)
      const seen = M_MARKS.filter(m => String(rec.result).includes(m) || out.includes(m))
      if (seen.length) bad.push(`marker ${seen} ${cell}`)
      if (tool.startsWith('mcp__') || tool === 'SomeNewTool') {
        const inOut = S_MARKS.filter(m => out.includes(m) && !(typeof text === 'string' && text.includes(m)))
        const inLine = S_MARKS.filter(m => String(rec.result).includes(m))
        if (inOut.length) bad.push(`status mark in tool_response ${inOut} ${cell}`)
        // an ok step: only its released Stderr line may carry the stderr text
        if (inLine.length && ((st === 'ok' && !(rec.result === old && rec.result.startsWith('Stderr: ') && inLine.every(m => m === 'STDERRMARK_83'))) || String(rec.result).length > 'Stderr: '.length + 100)) bad.push(`status mark in an ok line or past 100 ${inLine} ${cell}`)
      }
    }
  console.log(`matrix cells ${cells}; per set ${JSON.stringify(sets)}; differing from released per set ${JSON.stringify(differ)}; failures ${bad.length}; outside the named sets differing from released ${outside}; F1 cells (not ok, text or string result, line not released) ${f1}`)
  const kinds: Record<string, number> = {}; for (const b of bad) { const c = b.split(/[:\[]| [A-Z_]+MARK/)[0]!.trim(); kinds[c] = (kinds[c] ?? 0) + 1 }
  console.log(`failures by kind ${JSON.stringify(kinds)}`)
  expect([differ.same ?? 0, outside, f1, bad.slice(0, 40)]).toEqual([0, 0, 0, []])
})

// every allowed scalar field of the table, with a value of its host type, survives into tool_response (dropping one fails)
const TYPED: Record<string, any> = { numLines: 2, startLine: 1, totalLines: 9, numFiles: 3, code: 200, interrupted: false, exit_code: 0, exitCode: 0, replaceAll: false,
  userModified: true, staged: false, truncated: false, matches: ['a'], results: ['r'], filenames: ['f'], files: ['g'] }
for (const tool of Object.keys(RESULT_FIELDS))
  test(`${tool}: every allowed field, typed as the host types it, reaches tool_response`, () => {
    const res: any = {}, want: any = {}
    for (const f of RESULT_FIELDS[tool]!) {
      const [k, sub] = f.split('.') as [string, string?], key = sub ?? k
      const v = hasOwn(TYPED, key) ? TYPED[key] : `V_${f}`
      if (sub) { (res[k] ??= {})[sub] = v; (want[k] ??= {})[sub] = v } else { res[k] = v; want[k] = v }
    }
    expect(toolRec(tool, {}, res, false, undefined, 0, 1).output).toEqual(want)
  })

// F5: structured values of allowed fields are reduced; nothing beside them shows
test('allowed fields: an object where a scalar belongs is dropped; Agent content = its text blocks\' texts; WebSearch hits = title and url', () => {
  const b = toolRec('Bash', { command: 'make' }, { stdout: 'o', stderr: '', interrupted: false, error: { path: '/Users/someone/PATHMARK_91' } }, false, undefined, 0, 1)
  expect(b.output).toEqual({ stdout: 'o', stderr: '', interrupted: false })
  const a = toolRec('Agent', {}, { status: 'completed', content: [{ type: 'text', text: 'report' }, { type: 'image', source: { data: 'IMGMARK_98' } }, { type: 'text', text: 'two', path: '/Users/someone/PATHMARK_91' }] }, false, undefined, 0, 1)
  expect(a.output).toEqual({ status: 'completed', content: ['report', 'two'] })
  const w = toolRec('WebSearch', {}, { query: 'q', results: [{ tool_use_id: 'IDMARK_92', content: [{ title: 'T', url: 'https://u.test/', snippet: 'S', extra: '/Users/someone/PATHMARK_91' }] }, 'words'] }, false, undefined, 0, 1)
  expect(w.output).toEqual({ query: 'q', results: [{ content: [{ title: 'T', url: 'https://u.test/' }] }, 'words'] })
  const s = toolRec('ToolSearch', {}, { query: 'q', matches: ['A', { path: '/Users/someone/PATHMARK_91' }, 3] }, false, undefined, 0, 1)
  expect(s.output).toEqual({ query: 'q', matches: ['A'] })
  for (const r of [b, a, w, s]) expect(['PATHMARK', 'IDMARK', 'IMGMARK'].filter(m => JSON.stringify(r).includes(m))).toEqual([])
})

// the table as a literal: widening or narrowing RESULT_FIELDS fails here
const TABLE_LITERAL = {
  Bash: ['stdout', 'stderr', 'interrupted', 'returnCodeInterpretation', 'exit_code', 'exitCode', 'error'],
  ToolSearch: ['query', 'matches'],
  Read: ['type', 'file.filePath', 'file.content', 'file.numLines', 'file.startLine', 'file.totalLines'],
  Edit: ['filePath', 'replaceAll', 'userModified', 'staged', 'message'],
  Write: ['type', 'filePath', 'userModified', 'staged'],
  NotebookEdit: ['notebook_path', 'cell_id', 'cell_type', 'edit_mode', 'error'],
  Grep: ['mode', 'filenames', 'files', 'numFiles', 'content', 'numLines'],
  Glob: ['filenames', 'files', 'numFiles', 'truncated'],
  WebFetch: ['url', 'code', 'codeText', 'result'],
  WebSearch: ['query', 'results'],
  Agent: ['status', 'content'],
  Task: ['status', 'content'],
}
test('RESULT_FIELDS is exactly the literal list', () => { expect(JSON.parse(JSON.stringify(RESULT_FIELDS))).toEqual(TABLE_LITERAL) })
test('keys that must not appear are dropped, per tool', () => {
  const P = '/Users/someone/.claude/x/PATHMARK_91'
  const cases: [string, any][] = [
    ['ToolSearch', { query: 'q', matches: ['a'], total_deferred_tools: 7 }],
    ['Agent', { status: 'completed', content: 'r', prompt: 'PROMPTMARK_99', outputFile: P }],
    ['Edit', { filePath: '/p/a', oldString: 'OLDMARK_97', originalFile: 'ORIGMARK_96', structuredPatch: [{ lines: ['PATCHMARK_95'] }] }],
    ['Write', { type: 'create', filePath: '/p/a', content: 'WRITEMARK_94' }],
    ['WebFetch', { url: 'https://u.test/', code: 200, result: 'r', bytes: 12345 }],
    ['Read', { type: 'parts', file: { filePath: '/p/a', outputDir: P, content: 'c' } }],
    ['Bash', { stdout: 'o', stderr: '', interrupted: false, rawOutputPath: P, backgroundOutputPath: P, persistedOutputPath: P, backgroundCwdHint: P, bashEditDiff: { files: [P] }, viewedImagePaths: [P] }],
  ]
  for (const [tool, res] of cases) {
    const out = JSON.stringify(toolRec(tool, {}, res, false, undefined, 0, 1).output)
    expect([tool, ['total_deferred_tools', 'prompt', 'outputFile', 'oldString', 'originalFile', 'structuredPatch', 'bytes', 'outputDir', 'rawOutputPath', 'backgroundOutputPath', 'persistedOutputPath', 'backgroundCwdHint', 'viewedImagePaths', 'bashEditDiff', 'MARK'].filter(k => out.includes(k))]).toEqual([tool, []])
  }
  // Write's content is the input again: absent; Grep's content (a string field) is kept
  expect(toolRec('Write', {}, { type: 'create', filePath: '/p/a', content: 'x' }, false, undefined, 0, 1).output).toEqual({ type: 'create', filePath: '/p/a' })
})
test('a list in a field that is no list is dropped; an inherited key is not taken; a getter on an allowed field is read once like any own value', () => {
  expect(toolRec('Grep', {}, { mode: 'content', content: ['/Users/someone/PATHMARK_91'], numLines: 3 }, false, undefined, 0, 1).output).toEqual({ mode: 'content', numLines: 3 })
  expect(toolRec('Read', {}, { type: 'text', file: { filePath: '/p/a', content: 'c', numLines: [1, 2] } }, false, undefined, 0, 1).output).toEqual({ type: 'text', file: { filePath: '/p/a', content: 'c' } })
  const inherited = Object.assign(Object.create({ stdout: 'INHERITMARK_93' }), { stderr: '', interrupted: false })
  const ri = toolRec('Bash', {}, inherited, false, undefined, 0, 1)
  expect([ri.output, ri.result]).toEqual([{ stderr: '', interrupted: false }, 'Success'])
  const getter = Object.defineProperty({ stderr: '', interrupted: false }, 'stdout', { get: () => 'from a getter', enumerable: true })
  expect(toolRec('Bash', {}, getter, false, undefined, 0, 1).output).toEqual({ stderr: '', interrupted: false, stdout: 'from a getter' })  // JSON.stringify reads it the same way
})
