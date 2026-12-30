// The host's hiddenRunFailure (Claude Code's Bash result object: "tests" | "other", set when the printed output of a test run, a build, a type check or
// a linter reports a failure while the exit code may be another program's, as after a pipe) passed on EXACTLY as an additive step mark hidden_failure:
// only on an ok Bash step, only the host's two values, only while the server announces the capability word hidden_failure. It never changes a status,
// a count or the outcome. The local log's task end rows (execution, learn_skipped, trace_sinked) carry hidden: { tests, other } counts, word or not.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { HUMAN, REL, done, host, settle, spawn, submit } from './helpers.ts'

const WORD = (on: boolean) => JSON.stringify({ ...JSON.parse(S8), supports: on ? ['hidden_failure'] : [] })
const OK = (hf?: unknown, extra: any = {}) => ({ result: { stdout: 'ok', stderr: '', interrupted: false, ...(hf === undefined ? {} : { hiddenRunFailure: hf }), ...extra } })
const PROMPTS = [HUMAN, 'now port the same domain shift hook fix to the python chain and keep both in step']
// one host (a test may make only one); answers[n] = the core's answer for the Bash call of task n
function setup(on: any, word: boolean, answers: any[], env?: any) {
  return host(on, { search: () => ({ stdout: WORD(word) }), env, toolResult: (e: any) => /^b\d$/.test(e.tool_use_id) ? answers[Number(e.tool_use_id.slice(1))] : undefined })
}
// task n: a Bash step and an Edit, then the end; returns the learned trace (undefined when none was learned) and the task's end rows
async function task(h: any, $: any, n: number, o: { tool?: string; agent?: boolean } = {}) {
  const agentId = o.agent ? `agent-${n + 1}` : undefined, before = h.learns().length, rowsBefore = h.rows().length
  const call = o.tool === 'Read' ? { tool: 'Read', file_path: '/proj/a.py' } : { tool: 'Bash', command: 'bun test 2>&1 | tail -5' }
  if (o.agent) {
    await spawn($, 'review the domain shift python port for parity bugs')
    await $.turn.start({ text: 'review the domain shift python port for parity bugs', turnId: 'ta', agentId } as any)
  } else { await submit($, PROMPTS[n]); await $.turn.start({ text: PROMPTS[n], turnId: `t${n + 1}` } as any) }
  await $.tool.call({ ...call, tool_use_id: `b${n}`, ...(agentId ? { agentId } : {}) } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b', tool_use_id: `e${n}`, ...(agentId ? { agentId } : {}) } as any)
  await $.turn.complete({ answer: 'done', durationMs: 5, isAborted: false, turnId: agentId ? 'ta' : `t${n + 1}`, reason: 'answer', ...(agentId ? { agentId } : {}) } as any)
  await settle(h, before + 1)
  const L = h.learns()[before]
  return { t: L ? h.trace(L) : undefined, L, exec: L ? JSON.parse(L.argv[7]) : undefined, fail: L ? JSON.parse(L.argv[8]) : undefined, rows: h.rows().slice(rowsBefore) }
}
const VOLATILE = new Set(['start_ms', 'end_ms', 'duration_ms'])
const steps = (t: any) => JSON.parse(JSON.stringify(t.trajectory, (k, v) => VOLATILE.has(k) ? undefined : v))
// whole step objects (timings aside) and the whole result
const same = (a: any, b: any) => { expect(steps(a)).toEqual(steps(b)); expect(a.result).toEqual(b.result) }

for (const v of ['tests', 'other'] as const) {
  test(`word on: an ok Bash step with hiddenRunFailure '${v}' -> hidden_failure '${v}', status ok, counts and success unchanged`, async ($, on) => {
    const h = setup(on, true, [OK(v), OK()])
    const { t } = await task(h, $, 0), { t: base } = await task(h, $, 1)
    expect([t.trajectory[0].hidden_failure, t.trajectory[0].status, t.result.failed_steps, t.result.success]).toEqual([v, 'ok', 0, true])
    const { hidden_failure, ...rest } = t.trajectory[0]
    same({ ...t, trajectory: [rest, ...t.trajectory.slice(1)] }, base)  // the mark is the ONLY difference
    expect(JSON.stringify(t).includes('hiddenRunFailure')).toBe(false)  // the host's own key is never copied into tool_response
  })
  test(`word off: '${v}' -> the trace equals the trace of the same step without the host field`, async ($, on) => {
    const h = setup(on, false, [OK(v), OK()])
    const { t } = await task(h, $, 0), { t: base } = await task(h, $, 1)
    expect('hidden_failure' in t.trajectory[0]).toBe(false)
    same(t, base)
  })
}
for (const [name, v] of [['true', true], ["'x'", 'x'], ['1', 1], ['null', null], ['an object', { kind: 'tests' }], ["'TESTS'", 'TESTS']] as const)
  test(`word on: hiddenRunFailure ${name} -> no mark; the trace equals the one without the field`, async ($, on) => {
    const h = setup(on, true, [OK(v), OK()])
    const { t } = await task(h, $, 0), { t: base } = await task(h, $, 1)
    expect('hidden_failure' in t.trajectory[0]).toBe(false)
    same(t, base)
  })
test('word on: a failed Bash step (non-zero exit) carrying the field -> no mark, failed as today', async ($, on) => {
  const h = setup(on, true, [{ ...OK('tests'), isError: true, text: 'Exit code 2\nboom' }, { ...OK(), isError: true, text: 'Exit code 2\nboom' }])
  const { t } = await task(h, $, 0), { t: base } = await task(h, $, 1)
  expect([t.trajectory[0].status, 'hidden_failure' in t.trajectory[0], t.result.failed_steps]).toEqual(['failed', false, 1])
  same(t, base)
})
test('word on (and refused_by): a step a permission rule refused, carrying the field -> no mark, denied', async ($, on) => {
  const ERR = 'Permission denied. blocked by policy'
  const h = host(on, { search: () => ({ stdout: JSON.stringify({ ...JSON.parse(S8), supports: ['hidden_failure', 'refused_by'] }) }),
    toolResult: (e: any) => e.tool_use_id === 'b0' ? { ...OK('tests'), isError: true, text: ERR } : undefined })
  on('tool.check', (_$: any, e: any) => e.tool_use_id === 'b0' ? { decision: 'deny', reason: 'blocked by policy', rule: 'Bash(bun:*)' } : { decision: 'allow' })
  on('classic.PostToolUseFailure', () => ({}) as any)
  expect(typeof ($ as any).tool?.check).toBe('function')  // the kit runs the check: never a silent no-op
  const { t, exec } = await task(h, $, 0)
  expect([t.trajectory[0].status, t.trajectory[0].refused_by, 'hidden_failure' in t.trajectory[0], 'hidden' in exec]).toEqual(['denied', 'rule', false, false])
})
test('word on: an interrupted step carrying the field -> no mark, no count', async ($, on) => {
  const h = setup(on, true, [OK('tests', { interrupted: true })])
  const { t, rows } = await task(h, $, 0)
  expect((t?.trajectory ?? []).some((s: any) => 'hidden_failure' in s)).toBe(false)
  expect(rows.some((r: any) => 'hidden' in r)).toBe(false)
})
test('word on: a non-Bash tool carrying a field of that name -> no mark', async ($, on) => {
  const h = setup(on, true, [{ result: { type: 'text', file: { content: 'a', filePath: '/proj/a.py' }, hiddenRunFailure: 'tests' } }])
  const { t, exec } = await task(h, $, 0, { tool: 'Read' })
  expect([t.trajectory[0].tool, t.trajectory[0].status, 'hidden_failure' in t.trajectory[0], 'hidden' in exec]).toEqual(['Read', 'ok', false, false])
})
test('word on: a sub-agent\'s ok Bash step -> the mark, same rules; its execution row counts it', async ($, on) => {
  const h = setup(on, true, [OK('other')])
  const { t, exec } = await task(h, $, 0, { agent: true })
  expect([t.agent_type, t.trajectory[0].hidden_failure, t.trajectory[0].status, exec.hidden]).toEqual(['general-purpose', 'other', 'ok', { tests: 0, other: 1 }])
})

// ---------- the local log ----------
for (const word of [true, false]) {
  test(`the execution row (and the launcher's failure row): hidden counts, word ${word ? 'on' : 'off'}; absent when none`, async ($, on) => {
    const h = setup(on, word, [OK('tests'), OK()])
    const a = await task(h, $, 0), b = await task(h, $, 1)
    expect([a.exec.event, a.exec.hidden, a.fail.hidden]).toEqual(['execution', { tests: 1, other: 0 }, { tests: 1, other: 0 }])
    expect(['hidden' in b.exec, 'hidden' in b.fail]).toEqual([false, false])
  })
  test(`the learn_skipped row: hidden counts, word ${word ? 'on' : 'off'}`, async ($, on) => {
    const h = setup(on, word, [OK('other')])
    const p = 'about the parser branch and the tokenizer '.repeat(20) + 'then git diff'  // a trivial task (lib/trace.ts isTrivialTask): skipped, not learned
    await submit($, p); await $.turn.start({ text: p, turnId: 't1' } as any)
    await $.tool.call({ tool: 'Bash', command: 'bun test 2>&1 | tail -5', tool_use_id: 'b0' } as any)
    await done($)
    const r = h.rows().find((x: any) => x.event === 'learn_skipped')
    expect([r?.reason, r?.hidden]).toEqual(['trivial_task', { tests: 0, other: 1 }])
  })
  test(`the trace_sinked row: hidden counts, word ${word ? 'on' : 'off'}; the sinked trace has the mark only with the word`, async ($, on) => {
    const h = setup(on, word, [OK('tests')], { ACE_TRACE_SINK: 'file:/tmp/sink' })
    await submit($); await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
    await $.tool.call({ tool: 'Bash', command: 'bun test 2>&1 | tail -5', tool_use_id: 'b0' } as any)
    await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
    await done($)
    const r = h.rows().find((x: any) => x.event === 'trace_sinked')
    expect(r?.hidden).toEqual({ tests: 1, other: 0 })
    const sink = [...h.files.entries()].filter(([p]: any) => p.startsWith('/tmp/sink/')).map(([, v]: any) => String(v))
    expect([sink.length, sink[0]?.includes('"hidden_failure"')]).toEqual([1, word])
  })
}

// ---------- full steps off ----------
for (const word of [true, false])
  test(`full steps off, word ${word ? 'on' : 'off'}: the mark ${word ? 'is present' : 'is absent'}; the result stays the fixed word`, async ($, on) => {
    const h = setup(on, word, [OK('tests'), OK()], { ACE_TRACE_FULL_STEPS: '0' })
    const { t } = await task(h, $, 0), { t: base } = await task(h, $, 1)
    const s = t.trajectory[0], b = base.trajectory[0]
    expect([s.hidden_failure, s.status, s.result, s.action, b.result]).toEqual([word ? 'tests' : undefined, 'ok', b.result, b.action, 'ok'])
    expect(['tool_input', 'tool_response'].some(k => k in s)).toBe(false)
    const { hidden_failure, ...rest } = s
    same({ ...t, trajectory: [rest, ...t.trajectory.slice(1)] }, base)
  })

// ---------- nowhere else ----------
test('no leak: the mark is in the trace step, the local step record and the local rows only; never in a search, a receipt, a vote or any other outgoing call', async ($, on) => {
  const h = setup(on, true, [OK('tests')])
  const { L } = await task(h, $, 0)
  const tracePath = h.flag(h.learnArgv(L), '--transcript')
  const hit = (x: unknown) => typeof x === 'string' && /hidden_failure|hiddenRunFailure|"hidden"/.test(x)
  const where = (p: unknown) => p === tracePath ? 'trace' : /\/mod-tools-[^/]*\.jsonl$/.test(String(p)) ? 'record' : `file:${p}`
  const out = new Set<string>()
  h.runs.forEach((r: any, i: number) => {
    if (r === L) { r.argv.forEach((a: string, j: number) => { if (hit(a)) out.add(`learn.argv[${j}]`) }); return }
    if (r.argv.includes(REL) && typeof r.stdin === 'string') return  // the relevance log's own append: its rows carry `hidden` (checked above)
    if (r.argv.some(hit) || hit(JSON.stringify(r.env ?? {}))) out.add(`run${i}.argv:${r.argv.slice(0, 2).join(' ')}`)
    if (hit(r.stdin)) out.add(r.argv[0] === '/bin/sh' ? where(r.argv[r.argv.length - 1]) : `run${i}.stdin`)  // a private write / append: by its target path
  })
  for (const q of h.enqueued) if (hit(q.body) || q.argv.some(hit)) out.add('queue')
  for (const c of h.modelCalls) if (hit(JSON.stringify(c))) out.add('model')
  for (const [p, v] of [...h.files.entries(), ...h.wrote.entries()]) if (hit(String(v))) out.add(where(p))
  // the learn launcher's rowOk / rowFail (argv[7] / argv[8]) are the rows its child appends to the local log
  expect([...out].sort()).toEqual(['learn.argv[7]', 'learn.argv[8]', 'record', 'trace'])
})
