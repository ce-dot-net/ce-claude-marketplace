// ACE mod suite, 8.4.30: the coverage the removed file-name search used to carry, re-created with the ACTION search as a task's second search
// (handlers/action_trigger.ts: engine only, gated on the stored `action_trigger_async`, main agent). shown_by_retrieval keeps one entry per search
// that showed something, the trace sink carries both, a search with zero results adds no entry, and a mid-task re-inject copy counts as visible.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import S100 from './fixtures/search_100.ts'
import { isValidPatternId } from '../lib/render.ts'
import { pyLoads } from '../lib/pyjson.ts'
import { switchFileFor } from '../lib/cohort.ts'
import { HUMAN, PRJ, PROOT, ROOT, bodyOf, done, host, settle, shownOf, submit } from './helpers.ts'

const T0S = 1_800_000_000
const ON = { [`${ROOT}/${switchFileFor('action-trigger-async.json', 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: T0S, org: 'org_t', project: PRJ }) }
const ENGINE = { [`${PROOT}/engine/search.js`]: '' }
const RID100 = JSON.parse(S100).retrieval_id, RID8 = JSON.parse(S8).retrieval_id
// every answer keeps the switch on; spliced into the RAW text (a JSON round trip would turn the fixture's 5.0 floats into integer log ids)
const withCap = (stdout: string) => ({ stdout: stdout.replace(/\}\s*$/, ', "supports": ["action_trigger_async"]}') })
// the engine: the action search (body origin 'action') answers `act`, every other search (the prompt's) answers `main`
const eng = (act: string, main = S100) => (stdin?: string) => withCap(JSON.parse(stdin ?? '{}').origin === 'action' ? act : main)
const READ = { tool: 'Read', file_path: '/proj/src/deep/foo.py' }
const EDIT = { tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }
const rank = (x: any) => x?.match_factors?.bandit_rank ?? 1e9
const logsOf = (fx: string, n?: number): number[] => {
  const seen = new Set<string>(), out: number[] = []
  for (const p of [...(pyLoads(fx) as any).similar_patterns].sort((x: any, y: any) => rank(x) - rank(y)).filter((p: any) => isValidPatternId(p?.id)).slice(0, n)) {
    const log = p?.match_factors?.retrieval_log_id
    if (seen.has(p.id)) continue
    seen.add(p.id)
    if (typeof log === 'number' && Number.isInteger(log) && !out.includes(log)) out.push(log)
  }
  return out
}
const ctx = (r: any) => (r?.context ?? []).join('\n')
const actionBlock = (r: any) => (r?.context ?? []).find((c: string) => c.startsWith('<ace-patterns-action')) as string | undefined
const setup = async ($: any, on: any, o: any = {}) => {
  const h = host(on, { ...o, engine: o.engine, files: { ...ENGINE, ...ON, ...(o.files ?? {}) } })
  await $.session.start({ cwd: '/proj', surface: null, isInteractive: true } as any)
  const r1: any = await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  return { h, r1 }
}

test('(a) prompt search + action search: two entries, each its own ids; playbook_used the union, retrieval_id the first', async ($, on) => {
  const { h, r1 } = await setup($, on, { engine: eng(S8) })
  const st1 = h.state()!
  const r: any = await $.tool.call(READ as any)
  expect(actionBlock(r)).toBeDefined()  // the action search delivered with the Read
  const st2 = h.state()!
  await $.tool.call(EDIT as any)
  await done($)
  await settle(h)
  const t = h.trace(h.learns()[0]!)
  expect(t.shown_by_retrieval.map((e: any) => e.retrieval_id)).toEqual([RID100, RID8])
  expect(t.shown_by_retrieval[0]).toEqual({ retrieval_id: RID100, shown_log_ids: logsOf(S100, shownOf(r1.context[0])) })
  expect(t.shown_by_retrieval[1].shown_log_ids.length).toBeGreaterThan(0)
  expect(t.shown_by_retrieval[1].shown_log_ids.every((x: number) => logsOf(S8).includes(x))).toBe(true)  // only rows of THAT search
  expect(t.playbook_used).toEqual(st2.pattern_ids)  // the union
  expect(t.playbook_used.length).toBeGreaterThan(st1.pattern_ids.length)
  expect(t.retrieval_id).toBe(RID100)  // the task's FIRST
})

test('(c) an action search with zero results adds no entry', async ($, on) => {
  const empty = JSON.stringify({ retrieval_id: 'rid-empty', count: 0, similar_patterns: [] })
  const { h } = await setup($, on, { engine: eng(empty) })
  const r: any = await $.tool.call(READ as any)
  expect(actionBlock(r)).toBeUndefined()
  await $.tool.call(EDIT as any)
  await done($)
  await settle(h)
  const row = h.rows().find((x: any) => x.event === 'action_trigger')!
  expect([row.ok, row.patterns_injected]).toEqual([true, 0])  // the second search answered, with zero results
  expect(h.trace(h.learns()[0]!).shown_by_retrieval.map((e: any) => e.retrieval_id)).toEqual([RID100])
})

test('(g) the trace is stored as built: the sink file carries the shown_by_retrieval of the two searches', async ($, on) => {
  const SINK = '/home/u/sink'
  const { h, r1 } = await setup($, on, { engine: eng(S8), env: { ACE_TRACE_SINK: 'file:' + SINK } })
  await $.tool.call(EDIT as any)
  await $.tool.call(READ as any)  // the first relevant action is the Edit: its search delivers there or with the Read
  await done($)
  const f = [...h.files.keys()].find(k => k.startsWith(SINK + '/'))!
  const sent = JSON.parse(h.files.get(f)!)
  expect(sent.shown_by_retrieval.map((e: any) => e.retrieval_id)).toEqual([RID100, RID8])
  expect(sent.shown_by_retrieval[0].shown_log_ids).toEqual(logsOf(S100, shownOf(r1.context[0])))
  expect(sent.shown_by_retrieval[1].shown_log_ids.every((x: number) => logsOf(S8).includes(x))).toBe(true)
})

test('stage c: after a mid-task compaction the re-inject copy counts as visible: the action search adds none of its ids', async ($, on) => {
  const VALID8 = JSON.parse(S8).similar_patterns.filter((p: any) => isValidPatternId(p.id))
  const three = JSON.stringify({ ...JSON.parse(S8), similar_patterns: VALID8.slice(0, 3) })  // a subset of what the prompt showed
  const { h, r1 } = await setup($, on, { engine: eng(three, S8), env: { ACE_RENDER_FULL_PCT: '0' } })
  const shown = (bodyOf(r1.context[0]).similar_patterns as any[]).map(p => p.id).filter(isValidPatternId) as string[]
  expect(VALID8.slice(0, 3).every((p: any) => shown.includes(p.id))).toBe(true)
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as any)  // the visible set is reset
  const c: any = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as any)
  expect(c.sections.some((x: any) => x.id === 'ace:patterns')).toBe(true)  // the re-inject copy is back in the context
  const r: any = await $.tool.call(READ as any)
  for (const p of VALID8.slice(0, 3)) expect(ctx(r)).not.toContain(p.id)  // the copy's ids are visible: not delivered again
  expect(h.rows().some((x: any) => x.event === 'action_trigger' && x.ok === true)).toBe(true)  // the search ran and answered
})
