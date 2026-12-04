// ACE mod suite, P3 "moment of need": behind the server switch moment_of_need (stored like declared_use, default off), decided once
// per conversation with the stage-c arm. (a) the main prompt renders at most MOMENT_PROMPT_N fresh rows; (b) the first successful
// Edit/Write/MultiEdit/NotebookEdit of a file and (c) the first failed tool call of a task re-surface the top MOMENT_TOP fresh rows
// as context on that tool result, at most MOMENT_CAP per task. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S100 from './fixtures/search_100.ts'
import S8 from './fixtures/search_8.ts'
import { isValidPatternId, renderBudget } from '../lib/render.ts'
import { pyLoads } from '../lib/pyjson.ts'
import { DECLARED_LINE } from '../lib/evidence.ts'
import { MOMENT_OF_NEED_FILE, serverMomentOfNeed, storedMomentOfNeed } from '../lib/cohort.ts'
import { HUMAN, ROOT, SDIR, bodyOf, host, ranked, shownOf, spawn, submit } from './helpers.ts'

const SWITCH = `${ROOT}/${MOMENT_OF_NEED_FILE}`
const AT = 1_800_000_000  // the harness clock (s)
const sw = (on: boolean) => JSON.stringify({ on, at: AT })
const BUDGET = { ACE_RENDER_FULL_PCT: '0' }
const ON = { [SWITCH]: sw(true) }
const TAG = '<ace-patterns-domain-shift'
const none = (r: any) => r === null || r === undefined || r.context === undefined || r.context.length === 0
const lastCtx = (r: any) => r.context[r.context.length - 1] as string
const monIds = (ctx: string) => (JSON.parse(ctx.slice(ctx.indexOf('>') + 1, ctx.indexOf('</ace-patterns-domain-shift>'))).similar_patterns as any[]).map(p => p.id).filter(isValidPatternId) as string[]
const idsOf = (ctx: string) => (bodyOf(ctx).similar_patterns as any[]).map(p => p.id).filter(isValidPatternId) as string[]
const topK = (h: any) => h.searches().filter((r: any) => r.argv.includes('--top-k'))
const edit = ($: any, file = '/proj/src/alpha.ts', agentId?: string) => $.tool.call({ tool: 'Edit', file_path: file, old_string: 'a', new_string: 'b', ...(agentId ? { agentId } : {}) } as any)
const fail = ($: any, command = 'fail pytest -q', agentId?: string) => $.tool.call({ tool: 'Bash', command, ...(agentId ? { agentId } : {}) } as any)
const seen = (h: any) => new Set<string>(JSON.parse(h.files.get(`${SDIR}/full-injected.json`) ?? '[]'))
// the server's answer in bandit_rank order without the visible ids: the first n rows, then their trackable ids
// (S8 carries rows without a valid id: shown, never credited)
const want = (visible: Set<string>, n = 3, text = S8) => ranked(text).filter((p: any) => !visible.has(p.id)).slice(0, n).map((p: any) => p.id).filter(isValidPatternId)
const rows = (h: any) => h.rows().filter((x: any) => x.event === 'moment_of_need')

// ---------- the switch ----------
test('P3 switch: serverMomentOfNeed reads only a bool; storedMomentOfNeed is off when missing, stale or not exactly true', () => {
  expect([serverMomentOfNeed({ moment_of_need: true }), serverMomentOfNeed({ moment_of_need: 1 }), serverMomentOfNeed({})]).toEqual([true, undefined, undefined])
  const now = AT * 1000
  expect([storedMomentOfNeed(undefined, now), storedMomentOfNeed(JSON.stringify({ on: true, at: AT - 8 * 86400 }), now),
    storedMomentOfNeed(sw(true), now), storedMomentOfNeed(JSON.stringify({ on: 'yes', at: AT }), now)]).toEqual([false, false, true, false])
})

test('P3 switch: a search answer with moment_of_need stores it', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: JSON.stringify({ ...JSON.parse(S8), moment_of_need: true }) }) })
  await submit($)
  expect(JSON.parse(h.files.get(SWITCH)!).on).toBe(true)
})

// ---------- off: nothing changes ----------
for (const s of [undefined, false] as const) {
  test(`P3 off (switch ${s === undefined ? 'never sent' : 'false'}): prompt renders the budget render, edits and failures add nothing, no extra search`, async ($, on) => {
    const h = host(on, { env: BUDGET, files: s === undefined ? {} : { [SWITCH]: sw(false) } })
    const r: any = await submit($)
    const S100Y = pyLoads(S100)
    expect(r.context[0]).toBe(renderBudget(S100Y, 'ace-patterns', 'agent-type="main"').context)
    expect(none(await edit($))).toBe(true)
    const f: any = await fail($)
    expect(f.isError).toBe(true)
    expect(none(f)).toBe(true)
    expect(h.searches().length).toBe(1)
    expect(rows(h).length).toBe(0)
  })
}

test('P3 off -> on mid-conversation: only NEW conversations get it (the arm already drawn keeps it off)', async ($, on) => {
  const h = host(on, { env: BUDGET })
  await submit($)
  h.files.set(SWITCH, sw(true))
  const r: any = await submit($, HUMAN + ' second')
  expect(shownOf(r.context[0]) > 5).toBe(true)
  expect(none(await edit($))).toBe(true)
  expect(JSON.parse(h.files.get(`${SDIR}/moment-of-need.json`)!).on).toBe(false)
})

// ---------- (a) fewer at prompt time ----------
test('P3 (a): on -> the main prompt renders the first 5 fresh rows in bandit_rank order; the next prompt refills with the next 5', async ($, on) => {
  const h = host(on, { env: BUDGET, files: ON })
  const r1: any = await submit($)
  expect(shownOf(r1.context[0])).toBe(5)
  const a = idsOf(r1.context[0])
  expect(a).toEqual(want(new Set(), 5, S100))
  expect(h.state()!.pattern_ids).toEqual(a)
  const r2: any = await submit($, HUMAN + ' second')
  expect(idsOf(r2.context[0])).toEqual(want(new Set(a), 5, S100))
})

test('P3 (a): subagent start keeps its count', async ($, on) => {
  host(on, { env: BUDGET, files: ON })
  await submit($)
  const sp: any = await spawn($, 'review the domain shift python port for parity bugs')
  const block = sp.seenPrompt.slice(sp.seenPrompt.indexOf('<ace-patterns-subagent'))
  expect(shownOf(block) > 5).toBe(true)
})

// ---------- (b) first edit ----------
test('P3 (b): the first Edit of a file injects the top 3 fresh rows once; the second Edit of that file injects nothing', async ($, on) => {
  const h = host(on, { env: BUDGET, files: ON })
  await submit($)
  const vis = seen(h)
  const r: any = await edit($)
  const ctx = lastCtx(r)
  expect(ctx.startsWith(`${TAG} reason="first_edit">`)).toBe(true)
  const ids = monIds(ctx)
  expect(ids).toEqual(want(vis))
  expect(topK(h).length).toBe(1)
  expect(topK(h)[0].stdin).toBe('alpha')
  for (const id of ids) { expect(h.state()!.pattern_ids).toContain(id); expect(seen(h).has(id)).toBe(true) }
  expect(none(await edit($))).toBe(true)
  expect(topK(h).length).toBe(1)
  const row = rows(h)[0]
  expect([row.reason, row.returned, row.injected, row.ids, row.search_succeeded]).toEqual(['first_edit', 8, 3, ids.length, true])
  expect(typeof row.search_ms).toBe('number')
  expect(JSON.stringify(row)).not.toContain('alpha')  // text-free
})

test('P3 (b): Write, MultiEdit and NotebookEdit count as a first edit too (each its own file)', async ($, on) => {
  host(on, { env: BUDGET, files: ON })
  await submit($)
  expect(lastCtx(await $.tool.call({ tool: 'Write', file_path: '/proj/a.ts', content: 'x' } as any))).toContain('reason="first_edit"')
  await submit($, HUMAN + ' second')
  expect(lastCtx(await $.tool.call({ tool: 'MultiEdit', file_path: '/proj/b.ts', edits: [] } as any))).toContain('reason="first_edit"')
  await submit($, HUMAN + ' third')
  expect(lastCtx(await $.tool.call({ tool: 'NotebookEdit', notebook_path: '/proj/c.ipynb', new_source: 'x' } as any))).toContain('reason="first_edit"')
})

test('P3 (d): the exact header, no imperative text; with declared use on the factual id line follows the block', async ($, on) => {
  const h = host(on, { env: BUDGET, files: ON })
  await submit($)
  const ctx = lastCtx(await edit($))
  expect(ctx.slice(0, ctx.indexOf('{'))).toBe('<ace-patterns-domain-shift reason="first_edit">')
  expect(ctx.endsWith('</ace-patterns-domain-shift>')).toBe(true)
  const h2ctx = await (async () => {
    h.files.set(`${SDIR}/declared-use.json`, JSON.stringify({ on: true }))
    return lastCtx(await fail($))
  })()
  expect(h2ctx.startsWith('<ace-patterns-domain-shift reason="first_failure">')).toBe(true)
  expect(h2ctx.endsWith('</ace-patterns-domain-shift>\n' + DECLARED_LINE)).toBe(true)
  expect(h2ctx.length <= 10_000).toBe(true)
})

// ---------- (c) first failure ----------
test('P3 (c): the first failed tool call injects the top 3 fresh rows once per task; a new task opens it again', async ($, on) => {
  const h = host(on, { env: BUDGET, files: ON })
  await submit($)
  const vis = seen(h)
  const r: any = await fail($)
  expect(r.isError).toBe(true)
  expect(r.text).toContain('FAILED')
  expect(monIds(lastCtx(r))).toEqual(want(vis))
  expect(none(await fail($, 'fail pytest -q again'))).toBe(true)
  expect(topK(h).length).toBe(1)
  expect(rows(h)[0].reason).toBe('first_failure')
  await submit($, HUMAN + ' second')
  expect(none(await fail($))).toBe(false)
})

test('P3 (c): a fake secret in the failing command never reaches the search query (redacted, head <= 200 chars)', async ($, on) => {
  const SECRET = 'ghp_' + 'Zq9'.repeat(12)
  const h = host(on, { env: BUDGET, files: ON })
  await submit($)
  await fail($, `fail curl -H "Authorization: token ${SECRET}" https://api.example.test/${'x'.repeat(400)}`)
  const q: string = topK(h)[0].stdin
  expect(q).not.toContain(SECRET)
  expect(q).not.toContain('Zq9Zq9')
  expect(q).toContain('[redacted')
  expect([...q].length <= 200).toBe(true)
})

test('P3: cap: at most 2 re-surfaces per task', async ($, on) => {
  const h = host(on, { env: BUDGET, files: ON })
  await submit($)
  expect(none(await edit($, '/proj/a.ts'))).toBe(false)
  expect(none(await edit($, '/proj/b.ts'))).toBe(false)
  expect(none(await fail($))).toBe(true)
  expect(none(await edit($, '/proj/c.ts'))).toBe(true)
  expect(topK(h).length).toBe(2)
})

test('P3: ids already visible are skipped, the next ones refill (bandit_rank order)', async ($, on) => {
  const valid = JSON.parse(S8).similar_patterns.filter((p: any) => isValidPatternId(p.id))
  const first2 = ranked(S8).filter((p: any) => isValidPatternId(p.id)).slice(0, 2)
  const h = host(on, { env: BUDGET, files: ON, search: (argv) => ({ stdout: argv.includes('--top-k') ? S8 : JSON.stringify({ ...JSON.parse(S100), similar_patterns: first2 }) }) })
  await submit($)
  const vis = seen(h)
  expect(vis.size).toBe(2)
  const ids = monIds(lastCtx(await edit($)))
  expect(ids.some(id => vis.has(id))).toBe(false)
  expect(ids).toEqual(want(vis))
  expect(valid.length >= 5).toBe(true)
})

// ---------- control / fail closed ----------
test('P3: control arm: prompt, first edit and first failure inject nothing (moment of need is never drawn on for control)', async ($, on) => {
  const h = host(on, { env: { ACE_AB_CONTROL_PCT: '100' }, files: ON })
  expect(none(await submit($))).toBe(true)
  expect(none(await edit($))).toBe(true)
  expect(none(await fail($))).toBe(true)
  expect(h.state()!.pattern_ids).toEqual([])
  expect(JSON.parse(h.files.get(`${SDIR}/moment-of-need.json`)!).on).toBe(false)  // control never draws it on: no extra searches
  expect(h.searches().length).toBe(1)
  expect(rows(h).length).toBe(0)
})

test('P3: fail closed: moment of need on but the arm flag unreadable -> edit and failure inject nothing', async ($, on) => {
  const h = host(on, { env: BUDGET, files: ON })
  await submit($)
  h.files.set(`${SDIR}/render-arm.json`, 'garbage')
  expect(none(await edit($))).toBe(true)
  expect(none(await fail($))).toBe(true)
  expect(rows(h).map((r: any) => [r.render_cohort, r.injected])).toEqual([['unset', 0], ['unset', 0]])
})

test('P3: a failed search injects nothing and the tool result stays as it was', async ($, on) => {
  const h = host(on, { env: BUDGET, files: ON, search: (argv) => argv.includes('--top-k') ? { exitCode: 1, stderr: 'boom' } : { stdout: S100 } })
  await submit($)
  const r: any = await edit($)
  expect(none(r)).toBe(true)
  expect(r.result).toEqual({ filePath: '/proj/src/alpha.ts' })
  expect(rows(h)[0].search_succeeded).toBe(false)
  expect(rows(h)[0].injected).toBe(0)
})

// ---------- subagent / headless ----------
test('P3: subagent path by agentId: its own once-per-file, its own visible set, ids into ITS state', async ($, on) => {
  const h = host(on, { env: BUDGET, files: ON })
  await submit($)
  await spawn($, 'review the domain shift python port for parity bugs')
  const subVis = new Set<string>(h.state('agent-1')!.pattern_ids)
  const mainBefore = [...h.state()!.pattern_ids]
  const ids = monIds(lastCtx(await edit($, '/proj/src/alpha.ts', 'agent-1')))
  expect(ids).toEqual(want(subVis))
  for (const id of ids) expect(h.state('agent-1')!.pattern_ids).toContain(id)
  expect(h.state()!.pattern_ids).toEqual(mainBefore)
  expect(none(await edit($, '/proj/src/alpha.ts', 'agent-1'))).toBe(true)
  expect(none(await edit($, '/proj/src/alpha.ts'))).toBe(false)  // main: its own task
  expect(rows(h)[0].agent_id).toBe('agent-1')
})

test('P3 headless (-p): the same behaviour', async ($, on) => {
  host(on, { env: BUDGET, files: ON })
  await $.session.start({ cwd: '/proj', surface: null, isInteractive: false } as any)
  const r1: any = await submit($)
  expect(shownOf(r1.context[0])).toBe(5)
  expect(lastCtx(await edit($))).toContain('reason="first_edit"')
  expect(lastCtx(await fail($))).toContain('reason="first_failure"')
})
