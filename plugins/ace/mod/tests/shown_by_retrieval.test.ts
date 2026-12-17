// ACE mod suite, 8.4.12: trace.shown_by_retrieval = per search, the retrieval_log_ids that search showed, under ITS OWN retrieval_id.
// playbook_used (the union), retrieval_id (the first / last of the task) and applied_log_ids stay exactly as before.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import S100 from './fixtures/search_100.ts'
import { buildTrace } from '../lib/trace.ts'
import { mergeState } from '../lib/state.ts'
import { isValidPatternId } from '../lib/render.ts'
import { pyLoads } from '../lib/pyjson.ts'
import { APPLIED_LOG_IDS_CAP, appliedLogIds, shownByRetrieval } from '../lib/evidence.ts'
import { RENDER_CONTROL_PCT_FILE } from '../lib/cohort.ts'
import { HUMAN, PLACEHOLDER, REAL, TINY, SDIR, bound, done, host, mainTask, settle, shownOf, spawn, submit, SW } from './helpers.ts'

const RID100 = JSON.parse(S100).retrieval_id, RID8 = JSON.parse(S8).retrieval_id
// independent literals: the retrieval_log_ids of a fixture's rows (valid id + integer log id), in bandit_rank order (the render's order)
const rank = (x: any) => x?.match_factors?.bandit_rank ?? 1e9
const rowsOf = (fx: string): any[] => [...(pyLoads(fx) as any).similar_patterns].sort((x: any, y: any) => rank(x) - rank(y))  // pyLoads: 5.0 is a float, not a log id
const logsOfRows = (rows: any[]): number[] => {
  const seen = new Set<string>(), out: number[] = []
  for (const p of rows) {  // a repeated pattern id is shown once
    const log = p?.match_factors?.retrieval_log_id
    if (!isValidPatternId(p?.id) || seen.has(p.id)) continue
    seen.add(p.id)
    if (typeof log === 'number' && Number.isInteger(log) && !out.includes(log)) out.push(log)  // the entry is a set of log ids (the fixture repeats some)
  }
  return out
}
const fixLogs = (fx: string): number[] => logsOfRows(rowsOf(fx))
// how many of the fixture's log ids a block of `shown="N"` rows holds: the log ids of its first N rendered rows (rank order, valid ids)
const shownCountLogs = (ctx: string, fx: string): number => logsOfRows(rowsOf(fx).filter((p: any) => isValidPatternId(p?.id)).slice(0, shownOf(ctx))).length  // 8.4.12: rows whose id fails the shape are not rendered
const S8LOGS = fixLogs(S8), S100LOGS = fixLogs(S100)

test('(a) prompt search + domain-shift search: two entries, each its own ids; playbook_used the union, retrieval_id the first', async ($, on) => {
  const h = host(on)
  const r1: any = await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  const st1 = h.state()!
  await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
  const st2 = h.state()!
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($)
  await settle(h)
  const t = h.trace(h.learns()[0]!)
  expect(t.shown_by_retrieval.length).toBe(2)
  expect(t.shown_by_retrieval[0]).toEqual({ retrieval_id: RID100, shown_log_ids: S100LOGS.slice(0, shownCountLogs(r1.context[0], S100)) })  // literal: the fixture's first n rows
  expect(t.shown_by_retrieval[1].retrieval_id).toBe(RID8)
  expect(t.shown_by_retrieval[1].shown_log_ids.length).toBeGreaterThan(0)
  expect(t.shown_by_retrieval[1].shown_log_ids.every((x: number) => S8LOGS.includes(x))).toBe(true)  // only rows of THAT search
  expect(t.playbook_used).toEqual(st2.pattern_ids)  // the union, unchanged
  expect(t.playbook_used.length).toBeGreaterThan(st1.pattern_ids.length)
  expect(t.retrieval_id).toBe(RID100)               // the task's FIRST, unchanged
})

test('(b) late sub-agent search: its entry carries the late retrieval_id and its own ids', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, PLACEHOLDER, { workflow: { runId: 'wf_x', agentIndex: 2 } })
  await $.turn.start({ text: REAL, turnId: 'w1', agentId: 'agent-1' } as any)
  const r: any = await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'sub done', 'agent-1')
  await settle(h)
  const t = h.trace(h.learns()[0]!)
  expect(t.shown_by_retrieval).toEqual([{ retrieval_id: RID8, shown_log_ids: S8LOGS.slice(0, shownCountLogs(r.context[0], S8)) }])
  expect(t.retrieval_id).toBe(RID8)
})

test('(c) a search that showed nothing (zero results) adds no entry', async ($, on) => {
  const empty = JSON.stringify({ retrieval_id: 'rid-empty', count: 0, similar_patterns: [] })
  let calls = 0  // the first search (the prompt's) shows S100, the second (the domain shift) answers with zero results
  const returned: number[] = []  // the RAW row count of each answer the host handed out (rendered counts can hide returned rows: gate, dedup, invalid ids)
  const h = host(on, { search: () => { const out = calls++ === 0 ? S100 : empty; returned.push(JSON.parse(out).similar_patterns.length); return { stdout: out } } })
  await mainTask($, h, [])
  await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($)
  await settle(h)
  const t = h.trace(h.learns()[0]!)
  expect(h.searches().length).toBe(2)  // the prompt's search AND the domain-shift search both ran
  const ds = h.rows().find((x: any) => x.event === 'domain_shift')!
  expect([ds.search_succeeded, ds.patterns_injected]).toEqual([true, 0])  // the second search answered, with zero results: nothing injected
  expect(returned).toEqual([JSON.parse(S100).similar_patterns.length, 0])  // the second search RETURNED zero rows (the first: all of S100), and both answers were consumed
  expect([ds.patterns_found, ds.patterns_deduped]).toEqual([0, 0])  // and nothing was RETURNED either (dedup can hide a returned, already visible pattern: injected 0, deduped > 0)
  expect(t.shown_by_retrieval.map((e: any) => e.retrieval_id)).toEqual([RID100])
})

test('(d) old state without shown_searches: reads fine, nothing added, the trace omits the field', () => {
  const prior = { pattern_ids: [], retrieval_id: null, retrieval_log_ids: {}, task_session_id: 't' }
  expect('shown_searches' in mergeState(prior, { tsid: 't2' })).toBe(false)
  expect('shown_searches' in mergeState(prior, { ids: [], rlog: {}, retrievalId: 'r' })).toBe(false)  // a render that showed nothing
  expect('shown_by_retrieval' in buildTrace({ ...base }).trace).toBe(false)
  expect('shown_by_retrieval' in buildTrace({ ...base, shownSearches: [] }).trace).toBe(false)
})

test('mergeState: appended per render; the same retrieval_id twice merges (union, order kept); other keys untouched', () => {
  let s = mergeState(undefined, { ids: [], rlog: { a: 1, b: 2 }, retrievalId: 'r1', shown: { retrieval_id: 'r1', log_ids: [1, 2] } } as any)
  s = mergeState(s, { rlog: { c: 3 }, retrievalId: 'r2', shown: { retrieval_id: 'r2', log_ids: [3] } } as any)
  s = mergeState(s, { rlog: { d: 4 }, retrievalId: 'r1', shown: { retrieval_id: 'r1', log_ids: [2, 4] } } as any)
  expect(s.shown_searches).toEqual([{ retrieval_id: 'r1', log_ids: [1, 2, 4] }, { retrieval_id: 'r2', log_ids: [3] }])
})

const base = { userPrompt: 'x', tools: [], answer: '', playbookUsed: [], agentType: 'main', appliedLogIds: [], nowIso: 't', effort: 'normal' }
test('(e) no cap on entries (25 searches, all sent), none on ids; no capped flag; no dropped key when nothing is cut', () => {
  const ids = Array.from({ length: APPLIED_LOG_IDS_CAP + 5 }, (_, k) => k + 1)
  const searches = Array.from({ length: APPLIED_LOG_IDS_CAP + 5 }, (_, k) => ({ retrieval_id: `r${k}`, log_ids: ids }))
  const t = buildTrace({ ...base, shownSearches: searches }).trace
  expect(t.shown_by_retrieval.length).toBe(APPLIED_LOG_IDS_CAP + 5)
  expect(t.shown_by_retrieval[0]).toEqual({ retrieval_id: 'r0', shown_log_ids: ids })
  expect(['shown_by_retrieval_capped', 'shown_by_retrieval_dropped'].some(k => k in t)).toBe(false)
})

test('over the hard cap: the OLDEST entries go first, shown_by_retrieval_dropped counts them, the rest fits', () => {
  const searches = Array.from({ length: 30 }, (_, k) => ({ retrieval_id: `rid-${String(k).padStart(2, '0')}`, log_ids: [k, k + 100, k + 200] }))
  const size0 = JSON.stringify(buildTrace({ ...base, hardCap: 1 }).trace).length  // the cut trace without entries (capTrace adds its marker)
  const t = buildTrace({ ...base, shownSearches: searches, hardCap: size0 + 600 }).trace
  const kept = t.shown_by_retrieval.length
  expect(kept).toBeGreaterThan(0)
  expect(kept).toBeLessThan(30)
  expect(t.shown_by_retrieval_dropped).toBe(30 - kept)
  expect(t.shown_by_retrieval.map((e: any) => e.retrieval_id)).toEqual(searches.slice(30 - kept).map(e => e.retrieval_id))  // the newest stay
  expect(JSON.stringify(t).length).toBeLessThanOrEqual(size0 + 600 + 80)
  // everything dropped: no empty field
  const t2 = buildTrace({ ...base, shownSearches: searches, hardCap: size0 }).trace
  expect([t2.shown_by_retrieval, t2.shown_by_retrieval_dropped]).toEqual([undefined, 30])
})

test('applied cap, one function: >cap applied ids are kept ONLY when every one is in the union of the shown entries; else the cap stays', () => {
  const ids = Array.from({ length: APPLIED_LOG_IDS_CAP + 5 }, (_, k) => `ctx-${1000000000 + k}-aaaa`)
  const rlog = Object.fromEntries(ids.map((id, k) => [id, k + 1]))
  const all = new Set(Object.values(rlog))
  const off = appliedLogIds(ids, rlog), on = appliedLogIds(ids, rlog, all)
  expect([off.ids.length, off.capped]).toEqual([APPLIED_LOG_IDS_CAP, true])
  expect([on.ids.length, on.capped]).toEqual([APPLIED_LOG_IDS_CAP + 5, false])
  const missing = new Set([...all].filter(x => x !== 3))  // one applied id was never shown (or its entry was dropped)
  expect(appliedLogIds(ids, rlog, missing).ids.length).toBe(APPLIED_LOG_IDS_CAP)
  expect(appliedLogIds(ids, rlog, new Set()).ids.length).toBe(APPLIED_LOG_IDS_CAP)
  expect(shownByRetrieval(undefined)).toEqual([])
  expect(shownByRetrieval([{ retrieval_id: 'r', log_ids: [] }])).toEqual([])  // an entry without ids is no entry
})

test('applied beyond the cap, dropped entries: when the hard cap drops the entry that covers an applied id, the trace falls back to the cap', () => {
  const applied = Array.from({ length: 25 }, (_, k) => k + 1)
  const searches = [{ retrieval_id: 'old', log_ids: applied }, ...Array.from({ length: 20 }, (_, k) => ({ retrieval_id: `n${k}`, log_ids: [900 + k] }))]
  const size0 = JSON.stringify(buildTrace({ ...base, appliedLogIds: applied, hardCap: 1 }).trace).length
  expect(buildTrace({ ...base, appliedLogIds: applied, shownSearches: searches }).trace.applied_log_ids.length).toBe(25)  // covered, nothing dropped
  const t = buildTrace({ ...base, appliedLogIds: applied, shownSearches: searches, hardCap: size0 + 500 }).trace
  expect(t.shown_by_retrieval_dropped).toBeGreaterThan(0)
  expect(t.applied_log_ids).toEqual(applied.slice(0, APPLIED_LOG_IDS_CAP))
})

test('a render with log ids but no retrieval_id: nothing shown is attributable, so the applied cap stays and the field is omitted', async ($, on) => {
  const noRid = JSON.stringify({ ...JSON.parse(TINY(25)), retrieval_id: undefined })
  const h = host(on, { search: () => ({ stdout: noRid }) })
  await mainTask($, h, [])
  const ids = Object.keys(h.state()!.retrieval_log_ids)
  expect(ids.length).toBe(25)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($, 'applied ' + ids.join(' '))
  await settle(h)
  const t = h.trace(h.learns()[0]!)
  expect([t.applied_log_ids.length, 'shown_by_retrieval' in t]).toEqual([APPLIED_LOG_IDS_CAP, false])
})

test('applied >cap end to end: 25 shown and used -> the TRACE has 25 (a subset of the shown union); the vote record and the follow-up target keep the cap', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: TINY(25) }) })
  await mainTask($, h, [])
  const ids = Object.keys(h.state()!.retrieval_log_ids)
  expect(ids.length).toBe(25)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($, 'applied ' + ids.join(' '))
  await settle(h)
  const t = h.trace(h.learns()[0]!)
  const union = new Set(t.shown_by_retrieval.flatMap((e: any) => e.shown_log_ids))
  expect(t.applied_log_ids.length).toBe(25)
  expect(t.applied_log_ids.every((x: number) => union.has(x))).toBe(true)
  // the other two wire paths (next task's feedback.applied_log_ids, the follow-up target) carry no shown_by_retrieval: capped
  expect(JSON.parse(h.files.get(`${SDIR}/last-main-applied.json`)!).applied_log_ids.length).toBe(APPLIED_LOG_IDS_CAP)
  const ft = h.files.get(`${SDIR}/followup-target.json`)
  if (ft !== undefined) expect(JSON.parse(ft).applied_log_ids.length).toBe(APPLIED_LOG_IDS_CAP)
  // the CLI flag follows the trace (the trace's own list)
  const flag = h.learns()[0]!.argv[h.learns()[0]!.argv.indexOf('--applied-log-ids') + 1]
  if (flag !== undefined && h.learns()[0]!.argv.includes('--applied-log-ids')) expect(flag.split(',').length).toBe(25)
})

test('control of the cap: the same 25 used ids with NO shown field (control of the rule) stay at 20 in the trace', async ($, on) => {
  const noRid = JSON.stringify({ ...JSON.parse(TINY(25)), retrieval_id: undefined })
  const h = host(on, { search: () => ({ stdout: noRid }) })
  await mainTask($, h, [])
  const ids = Object.keys(h.state()!.retrieval_log_ids)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($, 'applied ' + ids.join(' '))
  await settle(h)
  expect(h.trace(h.learns()[0]!).applied_log_ids.length).toBe(APPLIED_LOG_IDS_CAP)
})

test('domain shift with a LARGE pool (300 patterns, no top-k): fits the budget or yields no block, never throws', async ($, on) => {
  const h = host(on, { search: argv => ({ stdout: !argv.includes('--pin-session') ? TINY(300) : S100 }) })
  await mainTask($, h)
  const r: any = await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
  const ds = h.searches().filter((x: any) => !x.argv.includes('--pin-session'))
  expect(ds.length).toBe(1)
  expect(ds[0]!.argv.includes('--top-k')).toBe(false)
  const ctx = (r?.context ?? []).filter((c: string) => c.includes('<ace-patterns-domain-shift'))
  expect(ctx.length <= 1).toBe(true)
  for (const c of ctx) expect([...c].length <= 100000).toBe(true)  // the ceiling, framing line included
  await done($)
  await settle(h)
  expect(h.learns().length).toBe(1)
})

test('(f) control arm (nothing injected): no shown_by_retrieval', async ($, on) => {
  const ctrl = { [SW(RENDER_CONTROL_PCT_FILE)]: bound({ pct: 100, at: 1_800_000_000 }) }
  const h = host(on, { files: ctrl })
  await mainTask($, h)
  await done($)
  await settle(h)
  const t = h.trace(h.learns()[0]!)
  expect([t.render_variant, 'shown_by_retrieval' in t]).toEqual(['control', false])
})

test('(g) the trace is stored as built: the sink file carries the shown_by_retrieval of the two searches, literal ids', async ($, on) => {
  const SINK = '/home/u/sink'
  const h = host(on, { env: { ACE_TRACE_SINK: 'file:' + SINK } })
  const r1: any = await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
  await done($)
  const f = [...h.files.keys()].find(k => k.startsWith(SINK + '/'))!
  const sent = JSON.parse(h.files.get(f)!)
  expect(sent.shown_by_retrieval.map((e: any) => e.retrieval_id)).toEqual([RID100, RID8])
  expect(sent.shown_by_retrieval[0].shown_log_ids).toEqual(S100LOGS.slice(0, shownCountLogs(r1.context[0], S100)))
  expect(sent.shown_by_retrieval[1].shown_log_ids.every((x: number) => S8LOGS.includes(x))).toBe(true)
})

test('budget path: its entry and its re-inject copy carry the rows of the render (every path that injects counts)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const r1: any = await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  const st = h.state()!
  expect(st.shown_searches).toEqual([{ retrieval_id: RID8, log_ids: S8LOGS.slice(0, shownCountLogs(r1.context[0], S8)) }])
  expect(st.rendered_shown).toEqual({ retrieval_id: RID8, log_ids: S8LOGS.slice(0, st.rendered_shown.log_ids.length) })  // the copy: a prefix of the fixture's rows
  expect(st.rendered_shown.log_ids.length).toBeGreaterThan(0)
  await done($)
  await settle(h)
  expect(h.trace(h.learns()[0]!).shown_by_retrieval).toEqual([{ retrieval_id: RID8, shown_log_ids: S8LOGS.slice(0, shownCountLogs(r1.context[0], S8)) }])
})

// 3 tiny patterns per response; the same ids carry different retrieval_log_ids in each search
const resp = (rid: string, rows: [number, number][]) => JSON.stringify({ retrieval_id: rid, count: rows.length, similar_patterns: rows.map(([k, log], i) => ({
  id: `ctx-${1000000000 + k}-aaaa`, content: `p${k}`, section: 's', confidence: 0.5, match_factors: { bandit_rank: i + 1, semantic_score: 0.5, retrieval_log_id: log } })) })
test('compaction replay: the copy re-shows rows of THAT search: union into its entry, no new entry, no invented id', async ($, on) => {
  const answers = [resp('rid-1', [[1, 11], [2, 12]]), resp('rid-2', [[1, 21], [2, 22], [3, 23]])]
  let n = 0
  const h = host(on, { search: () => ({ stdout: answers[Math.min(n++, 1)]! }) })
  await submit($)                                  // task 1: shows 1, 2 (rid-1)
  await $.turn.start({ text: HUMAN2, turnId: 't1' } as any)
  await done($)
  await submit($, HUMAN2 + ' again')               // task 2: 1 and 2 are still visible: the block shows only 3 (rid-2 log 23)
  await $.turn.start({ text: HUMAN2 + ' again', turnId: 't2' } as any)
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as any)
  await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as any)  // the copy: rid-2's rows 1, 2, 3
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z' } as any)
  await done($, 'ok', undefined)
  await settle(h)
  const t = h.trace(h.learns()[0]!)  // task 1 did no work: no learn
  expect(t.shown_by_retrieval).toEqual([{ retrieval_id: 'rid-2', shown_log_ids: [23, 21, 22] }])
})
const HUMAN2 = 'please fix the domain shift hook so it injects patterns when reading plugin files'

// ---------- the local search-reuse cache: the entry keeps the CACHED search's retrieval_id and says cached: true; fresh = no flag ----------
test('cache hit (domain shift of another agent): its entry has the cached retrieval_id and cached: true; the fresh one has no flag', async ($, on) => {
  const h = host(on)
  await submit($)
  await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
  const fresh = h.state()!.shown_searches.find((e: any) => e.retrieval_id === RID8)
  expect('cached' in fresh).toBe(false)
  await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md', agentId: 'agent-1' } as any)
  expect(h.searches().filter((x: any) => !x.argv.includes('--pin-session')).length).toBe(1)  // served from the cache
  const e = h.state('agent-1')!.shown_searches
  expect(e.length).toBe(1)
  expect([e[0].retrieval_id, e[0].cached]).toEqual([RID8, true])
  expect(buildTrace({ ...base, shownSearches: e }).trace.shown_by_retrieval[0].cached).toBe(true)  // the trace builder carries it
})

test('cache hit (agent.spawn): the second agent carries cached: true under the cached retrieval_id, the first no flag', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const p1 = 'review the domain shift python port for parity bugs'
  await spawn($, p1)
  await spawn($, p1)
  expect(h.searches().length).toBe(1)
  const [a1, a2] = [h.state('agent-1')!.shown_searches, h.state('agent-2')!.shown_searches]
  expect(a1.map((e: any) => [e.retrieval_id, 'cached' in e])).toEqual([[RID8, false]])
  expect(a2.map((e: any) => [e.retrieval_id, e.cached])).toEqual([[RID8, true]])
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-2' } as any)
  await done($, 'sub done', 'agent-2')
  await settle(h)
  const e = h.trace(h.learns()[0]!).shown_by_retrieval
  expect(e.map((x: any) => [x.retrieval_id, x.cached])).toEqual([[RID8, true]])
})

test('mergeState: cached stays only while every contribution was cached (a fresh search of the same id wins)', () => {
  let s = mergeState(undefined, { retrievalId: 'r1', shown: { retrieval_id: 'r1', log_ids: [1], cached: true } } as any)
  expect(s.shown_searches).toEqual([{ retrieval_id: 'r1', log_ids: [1], cached: true }])
  s = mergeState(s, { shown: { retrieval_id: 'r1', log_ids: [2] } } as any)
  expect(s.shown_searches).toEqual([{ retrieval_id: 'r1', log_ids: [1, 2] }])
  expect(buildTrace({ ...base, shownSearches: [{ retrieval_id: 'r1', log_ids: [1], cached: true }] }).trace.shown_by_retrieval).toEqual([{ retrieval_id: 'r1', shown_log_ids: [1], cached: true }])
})

// ---------- review fixes ----------
test('compaction replay when the prompt showed nothing fresh: the copy has no entry to join, so it gets one of its own (that search\'s id)', async ($, on) => {
  const answers = [resp('rid-1', [[1, 11], [2, 12]]), resp('rid-2', [[1, 21], [2, 22]])]
  let n = 0
  const h = host(on, { search: () => ({ stdout: answers[Math.min(n++, 1)]! }) })
  await submit($)
  await $.turn.start({ text: HUMAN2, turnId: 't1' } as any)
  await done($)
  await submit($, HUMAN2 + ' again')               // task 2: 1 and 2 are still visible: nothing fresh, nothing injected
  await $.turn.start({ text: HUMAN2 + ' again', turnId: 't2' } as any)
  expect(h.state()!.shown_searches).toBeUndefined()
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as any)
  await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as any)
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z' } as any)
  await done($, 'ok')
  await settle(h)
  expect(h.trace(h.learns()[0]!).shown_by_retrieval).toEqual([{ retrieval_id: 'rid-2', shown_log_ids: [21, 22] }])
})

test('rendered_shown carries cached: a replay of a cache-served search keeps the flag; a fresh one never gets it', () => {
  const a = mergeState(undefined, { retrievalId: 'r1', rendered: 'x', renderedShown: [1, 2], renderedCached: true } as any)
  expect(a.rendered_shown).toEqual({ retrieval_id: 'r1', log_ids: [1, 2], cached: true })
  const b = mergeState(undefined, { retrievalId: 'r1', rendered: 'x', renderedShown: [1, 2] } as any)
  expect('cached' in b.rendered_shown).toBe(false)
  // the replay's update (the stored object) lands as an entry with the flag, and a fresh union later removes it
  const c = mergeState(undefined, { shown: a.rendered_shown })
  expect(c.shown_searches).toEqual([{ retrieval_id: 'r1', log_ids: [1, 2], cached: true }])
})

test('a late domain shift of task N never writes into task N+1 (the state moved on while its search ran)', async ($, on) => {
  const path = `${SDIR}/patterns-used-main.json`
  let h: any
  h = host(on, { search: argv => {
    if (!argv.includes('--pin-session')) {  // the shift's search is answered after a new task took the state
      const cur = JSON.parse(h.files.get(path)!)
      h.files.set(path, JSON.stringify({ ...cur, task_session_id: 'task-n-plus-1', pattern_ids: [], retrieval_log_ids: {}, shown_searches: undefined }))
    }
    return { stdout: argv.includes('--pin-session') ? S100 : S8 }
  } })
  await submit($)
  await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
  const st = h.state()!
  expect([st.task_session_id, st.pattern_ids, st.retrieval_log_ids, st.shown_searches]).toEqual(['task-n-plus-1', [], {}, undefined])
})
