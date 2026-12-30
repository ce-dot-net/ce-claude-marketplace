// The fate of every returned lesson, on the search row (prompt, sub-agent start, late search) and on the action_trigger row: `fate` = id lists by
// closed reason (shown, held_seen, held_gate, held_budget, held_control_arm, held_arm_unset, held_task_ended, held_other), held_no_id / held_dup as
// numbers. Every valid returned id is in exactly one list. At most 60 ids per list; fate_n gives the true sizes when one is cut. LOCAL LOG ONLY:
// never in the trace, never in any argv / stdin handed to the engine, the learn launcher or the CLI.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { CWD, HUMAN, PRJ, PROOT, REL, ROOT, done, host, settle, spawn, submit } from './helpers.ts'
import { lessonFate, renderBudget, withoutIds, gateRaw, sortedRows, isValidPatternId } from '../lib/render.ts'
import { APPEND_SH } from '../lib/sh.ts'
import { switchFileFor } from '../lib/cohort.ts'

const id = (i: number) => `ctx-${1000000000 + i}-aaaa`
const pat = (i: number, o: any = {}) => ({ id: id(i), content: `lesson ${i}`, section: 's', confidence: 0.5,
  match_factors: { bandit_rank: i, semantic_score: 0.9, rerank_score: 0.8, retrieval_log_id: 100 + i }, ...o })
const gated = (i: number) => ({ ...pat(i), match_factors: { bandit_rank: i, semantic_score: 0.9, retrieval_log_id: 100 + i } })  // no rerank_score: the gate holds it back
const resp = (pats: any[], rid = 'a0b1c2d3-e4f5-4a6b-8c7d-0e1f2a3b4c5d') => JSON.stringify({ retrieval_id: rid, count: pats.length, similar_patterns: pats })
const searchRows = (h: any) => h.rows().filter((r: any) => r.event === 'search')
const SECOND_PROMPT = 'and now please refactor the row writer in the relevance module'
const listed = (f: any) => Object.entries(f).filter(([k, v]) => Array.isArray(v)).flatMap(([, v]) => v as string[])
// nothing of a fate leaves the machine. Excluded from the plain scan is exactly the relevance log's own append (argv[0] /bin/sh, argv[2] APPEND_SH,
// argv[4] the log path); its rows are scanned too, without their own fate / fate_n. Every other run (engine, CLI, the learn launcher, which names
// the log path too, receipt, queue) is scanned in argv, stdin and env, and so is every file the host holds ($.fs.write and the private writes)
const FATE_RX = /fate|held_seen|held_gate|held_budget|held_control_arm|held_arm_unset|held_task_ended|held_other|held_no_id|held_dup/
const isAppend = (r: any) => r.argv[0] === '/bin/sh' && r.argv[2] === APPEND_SH && r.argv[4] === REL
const leaks = (h: any) => {
  const out: string[] = []
  h.runs.forEach((r: any, i: number) => {
    if (isAppend(r)) {
      for (const l of String(r.stdin ?? '').split('\n').filter(Boolean)) { const o = JSON.parse(l); delete o.fate; delete o.fate_n; if (FATE_RX.test(JSON.stringify(o))) out.push(`run${i}.row`) }
      return
    }
    if (FATE_RX.test(JSON.stringify([r.argv, r.stdin ?? '']))) out.push(`run${i}`)
    if (FATE_RX.test(JSON.stringify(r.env ?? {}))) out.push(`run${i}.env`)
  })
  for (const [p, v] of [...h.files.entries(), ...h.wrote.entries()]) if (FATE_RX.test(String(v))) out.push(`file:${p}`)
  return out
}

// ---------- pure ----------
test('lessonFate: seen, gate, shown partition the returned ids; numbers for invalid ids and repeats', () => {
  const pool = JSON.parse(resp([pat(1), pat(2), gated(3), pat(4), pat(5), pat(6, { id: 'not an id' }), pat(7, { id: id(4) })]))
  const f: any = lessonFate(pool, { shown: [id(4), id(5)], seen: new Set([id(1), id(2)]) })
  expect(f.fate).toEqual({ shown: [id(4), id(5)], held_seen: [id(1), id(2)], held_gate: [id(3)], held_no_id: 1, held_dup: 1 })
  expect('fate_n' in f).toBe(false)
  expect(listed(f.fate).length + f.fate.held_no_id + f.fate.held_dup).toBe(pool.similar_patterns.length)
})
test('lessonFate: nothing returned -> no field; a whole answer of one reason -> that list, shown and held_seen always present', () => {
  expect(lessonFate({ similar_patterns: [] }, { shown: [] })).toEqual({})
  expect(lessonFate(JSON.parse(resp([pat(1), pat(2)])), { all: 'held_control_arm' })).toEqual({ fate: { shown: [], held_seen: [], held_control_arm: [id(1), id(2)] } })
})
test('lessonFate: the walk broke at the ceiling -> held_budget for the admitted rows after it', () => {
  const f: any = lessonFate(JSON.parse(resp([pat(1), pat(2), gated(3), pat(4)])), { shown: [id(1)] })
  expect(f.fate).toEqual({ shown: [id(1)], held_seen: [], held_gate: [id(3)], held_budget: [id(2), id(4)] })
})
test('lessonFate: more than 60 ids in a list -> cut at 60, fate_n gives the true size of every list', () => {
  const pats = Array.from({ length: 70 }, (_, k) => pat(k + 1))
  const f: any = lessonFate(JSON.parse(resp(pats)), { shown: [id(1)], seen: new Set(pats.slice(1, 66).map(p => p.id)) })
  expect([f.fate.shown.length, f.fate.held_seen.length, f.fate.held_budget.length]).toEqual([1, 60, 4])
  expect(f.fate.held_seen).toEqual(pats.slice(1, 61).map(p => p.id))
  expect(f.fate_n).toEqual({ shown: 1, held_seen: 65, held_budget: 4 })
})
test('lessonFate: a reduced (cached) answer counts every row by id; rows not stored are held_gate (no more) or held_other (more)', () => {
  const pool = { similar_patterns: [pat(1), pat(2)], _cache: { v: 3, n: 4, ids: [id(1), id(2), id(3), null], admitted: 2, missing: 0, fallback: false, mode: 'rerank', more: false, rlog: {}, validN: 3, ref: 0.9, prof: [] } }
  expect((lessonFate(pool, { shown: [id(1)] }) as any).fate).toEqual({ shown: [id(1)], held_seen: [], held_gate: [id(3)], held_budget: [id(2)], held_no_id: 1 })
  expect((lessonFate({ ...pool, _cache: { ...pool._cache, more: true } }, { shown: [id(1)] }) as any).fate).toEqual({ shown: [id(1)], held_seen: [], held_other: [id(3)], held_budget: [id(2)], held_no_id: 1 })
})

// ---------- prompt ----------
test('prompt: 5 returned, 2 already visible, 1 held by the gate, 2 shown -> each id under its reason; nothing of it leaves the machine', async ($, on) => {
  let n = 0
  const h = host(on, { search: () => ({ stdout: ++n === 1 ? resp([pat(1), pat(2)]) : resp([pat(1), pat(2), gated(3), pat(4), pat(5)]) }) })
  await submit($)
  await submit($, SECOND_PROMPT)
  const r = searchRows(h)[1]
  expect(r.fate).toEqual({ shown: [id(4), id(5)], held_seen: [id(1), id(2)], held_gate: [id(3)] })
  expect(r.shown_ids).toEqual([id(4), id(5)])
  expect(listed(r.fate).length).toBe(r.patterns_returned)
  await $.turn.start({ text: SECOND_PROMPT, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($)
  await settle(h)
  const t = JSON.stringify(h.trace(h.learns()[0]!))
  expect(t.match(/.{0,40}(fate|held_).{0,40}/)?.[0]).toBe(undefined)
  expect(leaks(h)).toEqual([])
})
test('prompt: everything held back because it was shown before -> held_seen lists all ids, shown is empty', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: resp([pat(1), pat(2), pat(3)]) }) })
  await submit($)
  await submit($, SECOND_PROMPT)
  const [a, b] = searchRows(h)
  expect(a.fate).toEqual({ shown: [id(1), id(2), id(3)], held_seen: [] })
  expect(b.fate).toEqual({ shown: [], held_seen: [id(1), id(2), id(3)] })
  expect('shown_ids' in b).toBe(false)
})
test('prompt: the ceiling cuts the block -> the rest is held_budget', async ($, on) => {
  const big = (i: number) => pat(i, { content: 'x'.repeat(60000) })
  const h = host(on, { search: () => ({ stdout: resp([big(1), big(2), pat(3)]) }) })
  await submit($)
  expect(searchRows(h)[0].fate).toEqual({ shown: [id(1)], held_seen: [], held_budget: [id(2), id(3)] })
})
test('prompt: the control arm -> every id held_control_arm, nothing shown', async ($, on) => {
  const h = host(on, { env: { ACE_AB_CONTROL_PCT: '100' }, search: () => ({ stdout: resp([pat(1), pat(2)]) }) })
  await submit($)
  expect(searchRows(h)[0].fate).toEqual({ shown: [], held_seen: [], held_control_arm: [id(1), id(2)] })
})
test('prompt: an empty answer -> no fate field', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: resp([]) }) })
  await submit($)
  expect('fate' in searchRows(h)[0]).toBe(false)
})

// ---------- sub-agent start, cache hit, late ----------
test('sub-agent start: the gate held one back; a second spawn served from the reuse cache logs the same fate', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: resp([pat(1), pat(2), gated(3)]) }) })
  await spawn($, 'review the domain shift python port for parity bugs')
  await spawn($, 'review the domain shift python port for parity bugs')
  const [a, b] = searchRows(h)
  expect(a.fate).toEqual({ shown: [id(1), id(2)], held_seen: [], held_gate: [id(3)] })
  expect([b.cache_hit, b.fate]).toEqual([true, a.fate])
  expect(leaks(h)).toEqual([])
})
test('late search of a resumed run: the row carries its fate', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: resp([pat(1), gated(2)]) }) })
  await spawn($, 'review the domain shift python port for parity bugs')
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'first', 'agent-1')
  await spawn($, 'continue with the second half of the parity review please', { resume: { agentId: 'agent-1' } })
  await $.tool.call({ tool: 'Read', file_path: '/proj/z.py', agentId: 'agent-1' } as any)
  const late = searchRows(h).find((r: any) => r.late === true)
  expect(late.fate).toEqual({ shown: [id(1)], held_seen: [], held_gate: [id(2)] })
})

// ---------- the action search ----------
const SW = `${ROOT}/${switchFileFor('action-trigger-async.json', 'org_t', PRJ)}`
const ON = { [SW]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }), [`${PROOT}/engine/search.js`]: '' }
const cap = (s: string) => ({ stdout: JSON.stringify({ ...JSON.parse(s), supports: ['action_trigger_async'] }) })
const actHost = (on: any, action: string, env: Record<string, string> = {}) => host(on, { env, files: ON,
  engine: (stdin?: string) => cap(JSON.parse(stdin ?? '{}').origin === 'action' ? action : resp([pat(1), pat(2)])) })
const actRow = (h: any) => h.rows().find((r: any) => r.event === 'action_trigger')
test('action search: 2 already visible, 1 held by the gate, 1 shown; nothing of it leaves the machine', async ($, on) => {
  const h = actHost(on, resp([pat(1), pat(2), gated(3), pat(4)]))
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Read', file_path: `${CWD}/src/foo.py` } as any)
  expect(actRow(h).fate).toEqual({ shown: [id(4)], held_seen: [id(1), id(2)], held_gate: [id(3)] })
  expect(leaks(h)).toEqual([])
})
test('action search: the control arm -> every id held_control_arm', async ($, on) => {
  const h = actHost(on, resp([pat(5), pat(6)]), { ACE_AB_CONTROL_PCT: '100' })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Read', file_path: `${CWD}/src/foo.py` } as any)
  expect(actRow(h).fate).toEqual({ shown: [], held_seen: [], held_control_arm: [id(5), id(6)] })
})

// ---------- a broken row never costs the row (reader finding 1) ----------
test('a null among the returned rows: the control-arm search row is still written, with the null counted as held_no_id', async ($, on) => {
  const h = host(on, { env: { ACE_AB_CONTROL_PCT: '100' }, search: () => ({ stdout: resp([pat(1), null, pat(2)]) }) })
  await submit($)
  const r = searchRows(h)
  expect(r.length).toBe(1)
  expect(r[0].fate).toEqual({ shown: [], held_seen: [], held_control_arm: [id(1), id(2)], held_no_id: 1 })
})
test('a null among the rows of an action answer: the control row is still written', async ($, on) => {
  const h = actHost(on, resp([pat(5), null, pat(6)]), { ACE_AB_CONTROL_PCT: '100' })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Read', file_path: `${CWD}/src/foo.py` } as any)
  const r = actRow(h)
  expect([r.ok, r.shown, r.fate]).toEqual([true, false, { shown: [], held_seen: [], held_control_arm: [id(5), id(6)], held_no_id: 1 }])
})
// what the code did before this branch with such an answer on the treatment arm (the render dereferences every row): the prompt hook's own error row,
// no search row, no task state; the fate changes none of it (shown by one run of this test with the handlers of 700d2191)
test('a null among the rows of a main prompt search: the same outcome as before the fate existed', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: resp([pat(1), null, pat(2)]) }) })
  await submit($)
  expect(searchRows(h).length).toBe(0)
  expect(h.rows().filter((r: any) => r.event === 'error').map((r: any) => r.location)).toEqual(['mod.prompt.submit'])
  expect(h.state()).toBe(undefined)
})
test('lessonFate never throws: non-object rows are held_no_id, a broken pool yields no field', () => {
  expect((lessonFate({ similar_patterns: [null, 7, 'x', pat(1)] }, { shown: [id(1)] }) as any).fate).toEqual({ shown: [id(1)], held_seen: [], held_no_id: 3 })
  expect(lessonFate({ similar_patterns: 'nope' } as any, {})).toEqual({})
  expect(lessonFate(null, {})).toEqual({})
})

// ---------- held_budget is the residual reason (reader finding 7) ----------
// Today's renderer drops a returned row for exactly these reasons: an invalid id, a repeat of an id, still visible (withoutIds), not admitted by the gate,
// and the ceiling. held_budget is what is left. This pins it: for every made-up answer the admitted, unseen, first-occurrence rows in rank order must be
// exactly the shown ids followed by the held_budget ids. A new drop reason inside the walk would take a row out of the middle: the shown ids would no
// longer be a prefix, and this test fails instead of the row silently landing under held_budget.
const residual = (pats: any[], seen: Set<string>) => {
  const pool = JSON.parse(resp(pats))
  const r = renderBudget(withoutIds(pool, seen), 'ace-patterns', 'agent-type="main"', '', undefined, pool)
  const f: any = lessonFate(pool, { shown: r.ids, seen }).fate
  const adm = gateRaw(sortedRows(pool)).rows, met = new Set<string>(), order: string[] = []
  for (const p of sortedRows(pool)) if (isValidPatternId(p.id) && !met.has(p.id)) { met.add(p.id); if (adm.has(p) && !seen.has(p.id)) order.push(p.id) }
  expect(order).toEqual([...f.shown, ...(f.held_budget ?? [])])
  return f
}
test('the renderer drop reasons, one made-up answer each, and held_budget as the residual', () => {
  expect(residual([pat(1), pat(2, { id: 'bad id' })], new Set())).toEqual({ shown: [id(1)], held_seen: [], held_no_id: 1 })
  expect(residual([pat(1), pat(2, { id: id(1) })], new Set())).toEqual({ shown: [id(1)], held_seen: [], held_dup: 1 })
  expect(residual([pat(1), pat(2)], new Set([id(1)]))).toEqual({ shown: [id(2)], held_seen: [id(1)] })
  expect(residual([pat(1), gated(2)], new Set())).toEqual({ shown: [id(1)], held_seen: [], held_gate: [id(2)] })
  expect(residual([pat(1, { content: 'x'.repeat(60000) }), pat(2, { content: 'y'.repeat(60000) }), pat(3)], new Set())).toEqual({ shown: [id(1)], held_seen: [], held_budget: [id(2), id(3)] })
  residual([pat(1), gated(2), pat(3, { id: id(1) }), pat(4, { content: 'x'.repeat(94000) }), pat(5), pat(6, { id: 'no' }), pat(7)], new Set([id(5)]))
})
