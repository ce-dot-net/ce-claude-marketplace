// Times and closed words on the local relevance log rows (never sent, never text):
//  * prompt search row: start_ms (this hook's clock as the search starts, epoch ms), budget_ms (the waiting budget, SEARCH_MS). NOT built: load1 (the
//    host API has no load reading: $.session.machine() names uname and tools only, and a shell per prompt is not allowed) and server_ms (no search answer
//    field the mod reads carries the server's own duration);
//  * prompt search error row (timeout, failure): task_session_id;
//  * action_trigger rows: start_ms, arrived_ms, delivered_ms (the tool end that took the answer), subject_tool / subject (closed: the tool name; 'file'
//    for a file tool, the program word of the fixed list or 'other' for Bash), shown_ids (as the prompt search row's);
//  * a sub-agent's late search row and its error row: start_ms, arrived_ms;
//  * failed_keys / refused_keys entries: t = the end time (epoch ms) of the key's latest such step.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import S100 from './fixtures/search_100.ts'
import { CWD, HUMAN, PRJ, PROOT, ROOT, UUID4, done, execRow, host, spawn, submit } from './helpers.ts'
import { switchFileFor } from '../lib/cohort.ts'
import { SEARCH_MS } from '../io/spawn.ts'
import { keyFields } from '../lib/refused.ts'

const T0S = 1_800_000_000, T0 = T0S * 1000
const NUM = (x: unknown) => typeof x === 'number' && Number.isFinite(x)
const ACT = { [`${ROOT}/${switchFileFor('action-trigger-async.json', 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: T0S, org: 'org_t', project: PRJ }), [`${PROOT}/engine/search.js`]: '' }
// the engine: the action search (origin action) answers `act`, every other search S100 (the prompt's lessons), always announcing the action search
const eng = (act = S8, other = S100) => (stdin?: string) => { const b = JSON.parse(stdin ?? '{}'); return { stdout: JSON.stringify({ ...JSON.parse(b.origin === 'action' ? act : other), supports: ['action_trigger_async'] }) } }
const rowsOf = (h: any, ev: string) => h.rows().filter((r: any) => r.event === ev)
async function actionRow($: any, on: any, call: any, o: any = {}) {
  const h = host(on, { engine: eng(o.act), files: ACT, ...(o.env ? { env: o.env } : {}) })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await submit($, o.prompt ?? HUMAN)
  await $.turn.start({ text: o.prompt ?? HUMAN, turnId: 't1' } as any)
  await $.tool.call(call)
  return { h, row: rowsOf(h, 'action_trigger')[0] }
}

test('prompt search row: start_ms is a number at the search start, budget_ms the waiting budget; no load1, no server_ms', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($)
  const r = rowsOf(h, 'search')[0]
  expect([r.start_ms, r.budget_ms, SEARCH_MS]).toEqual([T0, 25000, 25000])  // the test host's clock stands at T0
  expect(['load1' in r, 'server_ms' in r]).toEqual([false, false])
})
test('prompt search error row (a timeout): task_session_id of the task the prompt opened', async ($, on) => {
  const h = host(on, { search: () => ({ killed: true }) })
  await submit($)
  const e = h.rows().find((r: any) => r.event === 'error' && r.hook === 'UserPromptSubmit' && r.location === 'mod.search')
  expect(e.error).toBe('timeout')
  expect(UUID4.test(e.task_session_id)).toBe(true)
  expect(e.task_session_id).toBe(h.state()!.task_session_id)
})
test('action_trigger row of a Read that showed lessons: times, subject file, shown_ids', async ($, on) => {
  const { row } = await actionRow($, on, { tool: 'Read', file_path: `${CWD}/src/deep/foo.py` })
  expect([row.ok, row.shown]).toEqual([true, true])
  expect([NUM(row.start_ms), NUM(row.arrived_ms), NUM(row.delivered_ms)]).toEqual([true, true, true])
  expect(row.start_ms <= row.arrived_ms && row.arrived_ms <= row.delivered_ms).toBe(true)
  expect([row.subject_tool, row.subject]).toEqual(['Read', 'file'])
  expect(row.shown_ids.length).toBe(row.patterns_injected)
  expect(row.shown_ids.every((x: unknown) => typeof x === 'string')).toBe(true)
})
for (const [cmd, word] of [['git status --short', 'git'], ['/usr/bin/make all', 'make'], ['./run_my_secret_script.sh --x', 'other'], ['FOO=1 npm test', 'other']] as const)
  test(`action_trigger subject of Bash \`${cmd}\`: ${word}`, async ($, on) => {
    const { row } = await actionRow($, on, { tool: 'Bash', command: cmd })
    expect([row.subject_tool, row.subject]).toEqual(['Bash', word])
  })
test('action_trigger row of the control arm: delivered_ms present, no shown_ids (nothing shown)', async ($, on) => {
  const { row } = await actionRow($, on, { tool: 'Read', file_path: `${CWD}/src/deep/foo.py` }, { env: { ACE_AB_CONTROL_PCT: '100' } })
  expect([row.ok, row.shown, NUM(row.start_ms), NUM(row.arrived_ms), NUM(row.delivered_ms), 'shown_ids' in row]).toEqual([true, false, true, true, true, false])
})
test('action_trigger row of a failed tool: start_ms and subject, no arrived_ms / delivered_ms', async ($, on) => {
  const h = host(on, { engine: eng(), files: ACT, toolResult: (e: any) => e.tool === 'Read' ? { result: { type: 'text', file: { content: '', filePath: e.file_path } }, isError: true, text: 'EACCES' } : undefined })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await submit($); await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Read', file_path: `${CWD}/src/deep/foo.py` } as any)
  const row = rowsOf(h, 'action_trigger')[0]
  expect([row.tool_failed, NUM(row.start_ms), row.subject, 'arrived_ms' in row, 'delivered_ms' in row]).toEqual([true, true, 'file', false, false])
})
test('late search of a resumed run: its search row carries start_ms and arrived_ms; a first spawn search does not', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, 'review the domain shift python port for parity bugs')
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'first', 'agent-1')
  await spawn($, 'continue with the second half of the parity review please', { resume: { agentId: 'agent-1' } })
  await $.tool.call({ tool: 'Read', file_path: '/proj/z.py', agentId: 'agent-1' } as any)
  const rows = rowsOf(h, 'search'), late = rows.find((r: any) => r.late === true), first = rows.find((r: any) => r.late !== true)
  expect([NUM(late.start_ms), NUM(late.arrived_ms), late.start_ms <= late.arrived_ms]).toEqual([true, true, true])
  expect(['start_ms' in first, 'arrived_ms' in first]).toEqual([false, false])
})
test('late search that fails: its error row carries start_ms and arrived_ms', async ($, on) => {
  let n = 0
  const h = host(on, { search: () => (++n === 1 ? { stdout: S8 } : { killed: true }) })
  await spawn($, 'review the domain shift python port for parity bugs')
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'first', 'agent-1')
  await spawn($, 'continue with the second half of the parity review please', { resume: { agentId: 'agent-1' } })
  await $.tool.call({ tool: 'Read', file_path: '/proj/z.py', agentId: 'agent-1' } as any)
  const e = h.rows().find((r: any) => r.event === 'error' && r.hook === 'SubagentStart')
  expect([e.late, NUM(e.start_ms), NUM(e.arrived_ms)]).toEqual([true, true, true])
})
test('failed_keys / refused_keys entries: t = the end time of the key\'s latest such step; none without a time', () => {
  const rec = (key: string, end_ms: number | undefined, o: any = {}) => ({ tool: 'Bash', key, seen: true, failed: true, ...(end_ms === undefined ? {} : { end_ms }), ...o })
  const r = keyFields([rec('Bash:make', 1_000), rec('Bash:make', 2_000), rec('Bash:curl', 3_000, { failed: false, denied: true, rcls: 'rule' }), rec('Bash:git', undefined)], 'a'.repeat(64))
  expect(r.failed_keys!.map(x => x.t)).toEqual([2_000, undefined])
  expect('t' in r.failed_keys![1]!).toBe(false)
  expect(r.refused_keys![0]!.t).toBe(3_000)
})
test('failed_keys: the latest matching step has no end time -> no t (never an earlier step\'s time)', () => {
  const rec = (end_ms?: number) => ({ tool: 'Bash', key: 'Bash:make', seen: true, failed: true, ...(end_ms === undefined ? {} : { end_ms }) })
  const r = keyFields([rec(1_000), rec(undefined)], 'a'.repeat(64))
  expect([r.failed_keys![0]!.n, 't' in r.failed_keys![0]!]).toEqual([2, false])
})

// MARKER: every text the handlers see carries a marker; none of the new fields holds any of it
const MK = { prompt: 'QQPROMPTMARK', cmd: 'QQCMDMARK', path: 'QQPATHMARK', err: 'QQERRMARK', lesson: 'QQLESSONMARK' }
const NEW = ['start_ms', 'budget_ms', 'arrived_ms', 'delivered_ms', 'subject_tool', 'subject', 'shown_ids', 'task_session_id']
test('marker strings in prompt, command, path, error and lesson text: none appears in a new field', async ($, on) => {
  const lessons = (t: string) => { const o = JSON.parse(t); o.similar_patterns.forEach((p: any) => { p.content = `${MK.lesson} ${p.content}`; p.name = MK.lesson }); return JSON.stringify(o) }
  const FAIL = { result: { stdout: '', stderr: MK.err, interrupted: false }, isError: true, text: `Exit code 2\n${MK.err}` }
  const h = host(on, { engine: eng(lessons(S8), lessons(S100)), files: { ...ACT, [`${ROOT}/local-salt`]: 'a'.repeat(64) + '\n' }, toolResult: (e: any) => e.tool === 'Bash' ? FAIL : undefined })
  const prompt = `${HUMAN} ${MK.prompt}`
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await submit($, prompt)
  await $.turn.start({ text: prompt, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Bash', command: `git status ${MK.cmd} ${CWD}/${MK.path}`, tool_use_id: 'b1' } as any)
  await $.tool.call({ tool: 'Read', file_path: `${CWD}/src/${MK.path}.py`, tool_use_id: 'r1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: `${CWD}/src/${MK.path}.py`, old_string: MK.cmd, new_string: 'b', tool_use_id: 'e1' } as any)
  await done($)
  expect(h.learns().length).toBe(1)  // the task end row (execution) rides in the learn launcher's argv; its child appends it to the log
  const rows = [...h.rows(), execRow(h)]
  const seen = rows.flatMap((r: any) => [...NEW.filter(k => k in r).map(k => JSON.stringify(r[k])),
    ...[...(r.failed_keys ?? []), ...(r.refused_keys ?? [])].map((x: any) => JSON.stringify(x.t))])
  expect(rows.some((r: any) => r.event === 'action_trigger' && 'subject' in r)).toBe(true)
  expect(rows.some((r: any) => (r.failed_keys ?? []).some((x: any) => NUM(x.t)))).toBe(true)
  expect(seen.filter(t => Object.values(MK).some(m => t.includes(m)))).toEqual([])
})

// the key sets of each row kind (printed for the change record; the new names asserted above)
test('key sets per row kind', async ($, on) => {
  const h = host(on, { engine: eng(), files: { ...ACT, [`${ROOT}/local-salt`]: 'a'.repeat(64) + '\n' }, toolResult: (e: any) => e.tool === 'Bash' ? { result: { stdout: '', stderr: 'x', interrupted: false }, isError: true, text: 'Exit code 1\nx' } : undefined })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await submit($); await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Read', file_path: `${CWD}/src/deep/foo.py` } as any)
  await $.tool.call({ tool: 'Bash', command: 'make all' } as any)
  await $.tool.call({ tool: 'Edit', file_path: `${CWD}/x.py`, old_string: 'a', new_string: 'b' } as any)
  await done($)
  const kinds: Record<string, string[]> = {}
  expect(h.learns().length).toBe(1)
  for (const r of [...h.rows(), execRow(h)]) { const k = `${r.event}:${r.hook ?? ''}`; if (!kinds[k] && ['search', 'action_trigger', 'execution'].includes(r.event)) kinds[k] = Object.keys(r).sort() }
  for (const [k, v] of Object.entries(kinds)) console.log(`keys ${k}: ${v.join(',')}`)
  const fk = execRow(h).failed_keys?.[0]
  console.log(`keys failed_keys[]: ${Object.keys(fk ?? {}).sort().join(',')}`)
  expect(Object.keys(kinds).length).toBeGreaterThanOrEqual(3)
})
