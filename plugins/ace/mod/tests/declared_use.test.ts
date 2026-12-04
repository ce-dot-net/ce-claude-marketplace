// ACE mod suite, P1 + P4 (declared use): the applied_patterns tool and the "Patterns used:" trailer feed the used ids like a
// Haiku-confirmed id, behind the server switch declared_use (stored like feedback_upvote, default off), decided once per
// conversation with the render arm. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { DECLARED_LINE, parseTrailer } from '../lib/evidence.ts'
import { DECLARED_USE_FILE, serverDeclaredUse, storedDeclaredUse } from '../lib/cohort.ts'
import S8 from './fixtures/search_8.ts'
import { HUMAN, ROOT, SDIR, done, host, mainTask, spawn, submit } from './helpers.ts'

const TOOL = 'mcp__ace__applied_patterns'
const SWITCH = `${ROOT}/${DECLARED_USE_FILE}`
const on1 = (h: any, on = true) => JSON.stringify({ on, at: Math.floor(h.now() / 1000) })
const BUDGET = { ACE_RENDER_FULL_PCT: '0' }
const SECRET = 'zebra-secret-reason'
const invalidated: string[] = []
function regs(on: any) {
  const seen: any[] = []
  invalidated.length = 0
  on('tool.register', (_$: any, e: any) => { seen.push(e); return { value: { tool: `mcp__ace__${e.name}` } } })
  on('tool.offer', () => ({ isOffered: true }))  // beneath the plugins: every tool offered
  on('ui.invalidate', (_$: any, e: any) => { invalidated.push(e.event); return { value: undefined } })
  return seen
}
// is the tool shown to that loop's model (for: list) / is that call let through (for: call); agentId = a subagent's loop
const offered = async ($: any, agentId?: string, forWhat: 'list' | 'call' = 'list') =>
  (await $.tool.offer({ tool: TOOL, provider: { plugin: 'ace' }, for: forWhat, ...(agentId ? { agentId } : {}) } as any)).isOffered as boolean
// a host whose stored server switch is on (or off / absent), the tool registry captured, session.start heard
async function setup($: any, on: any, sw: boolean | undefined, o: any = {}) {
  const seen = regs(on)
  const h = host(on, { ...o, env: { ...BUDGET, ...(o.env ?? {}) } })
  if (sw !== undefined) h.files.set(SWITCH, on1(h, sw))
  await $.session.start({ cwd: '/proj', surface: null, isInteractive: o.headless ? false : true } as any)
  return { h, seen }
}
const callTool = ($: any, ids: unknown, agentId?: string) => $.tool.call({ tool: TOOL, ids, how: `applied ${SECRET}`, ...(agentId ? { agentId } : {}) } as any)
const lastLine = (ctx: string) => ctx.slice(ctx.lastIndexOf('\n') + 1)
const traceOf = (h: any, i = 0) => h.trace(h.learns()[i]!)

// ---------- pure parts ----------
test('P4 parseTrailer: shapes, none: reason, garbage, absent', () => {
  expect(parseTrailer('done\nPatterns used: ctx-1, ctx-2').ids).toEqual(['ctx-1', 'ctx-2'])
  expect(parseTrailer('done\n**Patterns used:** `ctx-1`; `ctx-2`.').ids).toEqual(['ctx-1', 'ctx-2'])
  expect(parseTrailer('done\npatterns used: [ctx-1 ctx-2]').ids).toEqual(['ctx-1', 'ctx-2'])
  expect(parseTrailer('- Patterns used: "ctx-1"').ids).toEqual(['ctx-1'])
  const none = parseTrailer(`done\nPatterns used: none: ${SECRET}`)
  expect([none.found, none.none, none.ids]).toEqual([true, true, []])
  expect(none.rest).toBe('done')
  expect(parseTrailer('Patterns used: none').none).toBe(true)
  const garbage = parseTrailer('Patterns used: <script>alert(1)</script> lol ???')
  expect(garbage.found).toBe(true)
  expect(garbage.ids.every(x => /^[A-Za-z0-9_.:-]+$/.test(x))).toBe(true)
  const absent = parseTrailer('no trailer here\nthe patterns used were fine')
  expect([absent.found, absent.ids, absent.rest]).toEqual([false, [], 'no trailer here\nthe patterns used were fine'])
})

test('P1 switch: serverDeclaredUse reads only a bool; storedDeclaredUse is off when missing, stale or not exactly true', () => {
  expect([serverDeclaredUse({ declared_use: true }), serverDeclaredUse({ declared_use: 'yes' }), serverDeclaredUse({})]).toEqual([true, undefined, undefined])
  const now = 1_800_000_000_000
  expect([storedDeclaredUse(undefined, now), storedDeclaredUse(JSON.stringify({ on: true, at: now / 1000 - 8 * 86400 }), now),
    storedDeclaredUse(JSON.stringify({ on: true, at: now / 1000 - 60 }), now), storedDeclaredUse(JSON.stringify({ on: 1, at: now / 1000 }), now)]).toEqual([false, false, true, false])
})

test('P1 switch: a search answer with declared_use stores it for the next conversation', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: JSON.stringify({ ...JSON.parse(S8), declared_use: true }) }) })
  await submit($)
  expect(JSON.parse(h.files.get(SWITCH)!).on).toBe(true)
})

// ---------- P1: the tool ----------
test('P1: switch on -> session.start registers applied_patterns (in the prompt list, ids array schema)', async ($, on) => {
  const { seen } = await setup($, on, true)
  expect(seen.length).toBe(1)
  expect(seen[0].name).toBe('applied_patterns')
  expect(seen[0].isDeferred).toBe(false)
  expect(seen[0].inputSchema.properties.ids.type).toBe('array')
  expect(seen[0].inputSchema.required).toEqual(['ids'])
})

// the declared ids travel in their own trace fields; the credit (applied_log_ids, evidence_source, the Haiku / token lists) stays as off
test('P1: tool only: validated ids -> used_ids_declared + declared_via tool; unknown ids ignored; credit as off', async ($, on) => {
  const { h } = await setup($, on, true)
  await mainTask($, h)
  const injected: string[] = h.state()!.pattern_ids
  const r: any = await callTool($, [injected[1], 'ctx-unknown-0000', injected[0], 42])
  expect(r.result).toBe('ok')
  expect(h.state()!.declared_ids).toEqual([injected[1], injected[0]])
  await done($, 'finished the change')
  const t = traceOf(h)
  expect([t.used_ids_declared, t.declared_via]).toEqual([[injected[0], injected[1]], 'tool'])
  expect([t.used_ids_model_list, t.used_ids_tokens_list, t.applied_log_ids, t.evidence_source]).toEqual([[], [], [], 'none'])
  expect(JSON.stringify(t)).not.toContain(SECRET)  // `how` is never stored
  expect(JSON.stringify(t)).not.toContain(TOOL)    // the declaration is no trajectory step
  const row = h.rows().find((x: any) => x.event === 'declared_use')!
  expect([row.via, row.declared, row.ignored, row.agent_id]).toEqual(['tool', 2, 2, null])
})

test('P1: a subagent declares into ITS own task state (agentId), not main', async ($, on) => {
  const { h } = await setup($, on, true)
  await submit($)
  await spawn($, 'review the domain shift python port for parity bugs')
  const sub: string[] = h.state('agent-1')!.pattern_ids
  expect(sub.length > 0).toBe(true)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b', agentId: 'agent-1' } as any)
  await callTool($, [sub[0]], 'agent-1')
  expect(h.state('agent-1')!.declared_ids).toEqual([sub[0]])
  expect(h.state()!.declared_ids).toBe(undefined)
  await done($, 'subagent done', 'agent-1')
  const t = traceOf(h)
  expect(t.agent_id).toBe('agent-1')
  expect([t.used_ids_declared, t.declared_via, t.used_ids_model_list]).toEqual([[sub[0]], 'tool', []])
})

// ---------- P4: the line and the trailer ----------
test('P4: switch on -> the injected block carries ONE factual line (golden), within the 10K hook cap', async ($, on) => {
  const { h } = await setup($, on, true)
  const r: any = await submit($)
  const ctx: string = r.context[r.context.length - 1]
  expect(lastLine(ctx)).toBe(DECLARED_LINE)
  expect(DECLARED_LINE).toBe('Each pattern has an id. The ids of the patterns applied in a task can be reported with the applied_patterns tool or as a final line "Patterns used: <ids>" ("Patterns used: none: <reason>" when none applied).')
  expect(ctx.split(DECLARED_LINE).length).toBe(2)
  expect(ctx.length <= 10_000).toBe(true)
  const sp: any = await spawn($, 'review the domain shift python port for parity bugs')
  expect(lastLine(String(sp.seenPrompt))).toBe(DECLARED_LINE)
  void h
})

test('P4: trailer only -> declared_via trailer; the token credit stays what it is off; none: reason sends no field and no text', async ($, on) => {
  const { h } = await setup($, on, true)
  await mainTask($, h)
  const injected: string[] = h.state()!.pattern_ids
  await done($, `finished\nPatterns used: ${injected[2]}, ctx-not-injected-1`)
  const t = traceOf(h)
  expect([t.used_ids_declared, t.declared_via, t.used_ids_model_list]).toEqual([[injected[2]], 'trailer', []])
  expect(t.used_ids_tokens_list).toEqual([injected[2]])  // as off: an id in the final message is token evidence
  expect(JSON.stringify(t)).not.toContain('Patterns used')
  await mainTask($, h)
  await done($, `finished again\nPatterns used: none: ${SECRET}`)
  const t2 = traceOf(h, 1)
  expect(JSON.stringify(t2)).not.toContain(SECRET)
  expect('used_ids_declared' in t2 || 'declared_via' in t2).toBe(false)
  const rows = h.rows().filter((x: any) => x.event === 'declared_use' && x.via === 'trailer')
  expect(rows.map((x: any) => [x.declared, x.ignored, x.none])).toEqual([[1, 1, false], [0, 0, true]])
  for (const x of rows) expect(JSON.stringify(x)).not.toContain(SECRET)
})

test('P1+P4: tool and trailer both -> one list, declared_via tool', async ($, on) => {
  const { h } = await setup($, on, true)
  await mainTask($, h)
  const injected: string[] = h.state()!.pattern_ids
  await callTool($, [injected[3]])
  await done($, `finished\nPatterns used: ${injected[1]}, ${injected[3]}`)
  const t = traceOf(h)
  expect([t.used_ids_declared, t.declared_via]).toEqual([[injected[1], injected[3]], 'tool'])
  expect(t.used_ids_model_list).toEqual([])
})

test('P4 review: the trailer never reaches the local rejection record (answer_tail), with or without a task', async ($, on) => {
  const { h } = await setup($, on, true)
  await mainTask($, h)
  await done($, `finished\nPatterns used: none: ${SECRET}`)
  expect(h.files.get(`${SDIR}/last-main-applied.json`)!).not.toContain(SECRET)
  await submit($, 'why that?')  // a short human prompt: no task, its answer replaces the record
  await $.turn.start({ text: 'why that?', turnId: 't2' } as any)
  await $.turn.complete({ answer: `because\nPatterns used: none: ${SECRET}`, durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any)
  const rec = h.files.get(`${SDIR}/last-main-applied.json`)!
  expect(rec).toContain('because')
  expect(rec).not.toContain(SECRET)
})

test('P4: a subagent trailer (its report) is declared for the subagent', async ($, on) => {
  const { h } = await setup($, on, true)
  await submit($)
  await spawn($, 'review the domain shift python port for parity bugs')
  const sub: string[] = h.state('agent-1')!.pattern_ids
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b', agentId: 'agent-1' } as any)
  await done($, `report\nPatterns used: ${sub[1]}`, 'agent-1')
  const t = traceOf(h)
  expect([t.used_ids_declared, t.declared_via]).toEqual([[sub[1]], 'trailer'])
})

test('P4 headless (-p, no Haiku self-eval): declared use is still recorded', async ($, on) => {
  const { h } = await setup($, on, true, { headless: true, selfEval: true })
  await mainTask($, h)
  const injected: string[] = h.state()!.pattern_ids
  await callTool($, [injected[0]])
  await done($, `finished\nPatterns used: ${injected[3]}`)
  expect(h.modelCalls.length).toBe(0)
  const t = traceOf(h)
  expect([t.used_ids_declared, t.declared_via]).toEqual([[injected[0], injected[3]], 'tool'])
})

// ---------- off: nothing changes ----------
async function offRun($: any, on: any, sw: boolean | undefined) {
  const { h, seen } = await setup($, on, sw)
  const r: any = await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  const injected: string[] = h.state()!.pattern_ids
  await callTool($, [injected[0]])
  await done($, `finished\nPatterns used: ${injected[0]}`)
  const t = traceOf(h)
  return { h, seen, ctx: r.context[r.context.length - 1] as string, t, injected }
}
for (const sw of [undefined, false] as const) {
  test(`off (switch ${sw === undefined ? 'never sent' : 'false'}): no tool, no line, nothing declared, the trailer stays as it was`, async ($, on) => {
    const { h, seen, ctx, t, injected } = await offRun($, on, sw)
    expect(seen.length).toBe(0)
    expect(ctx.endsWith('</ace-patterns>')).toBe(true)
    expect(ctx).not.toContain('applied_patterns')
    expect(h.state()?.declared_ids).toBe(undefined)
    expect(h.rows().some((x: any) => x.event === 'declared_use')).toBe(false)
    expect(t.used_ids_model_list).toEqual([])
    expect(t.used_ids_tokens_list).toEqual([injected[0]])  // 8.x behaviour: an id in the final message is token evidence
    expect(JSON.stringify(t)).toContain('Patterns used')
    expect('used_ids_declared' in t || 'declared_via' in t).toBe(false)
  })
}

test('off -> on mid-conversation: only NEW conversations get it (the arm already drawn keeps it off, even after a reload registers the tool)', async ($, on) => {
  const { h, seen } = await setup($, on, false)
  await submit($)
  h.files.set(SWITCH, on1(h, true))  // the server now sends declared_use: true
  await $.session.start({ cwd: '/proj', surface: null, isInteractive: true } as any)  // a reload: session.start fires again
  expect(seen.length).toBe(1)
  await callTool($, h.state()!.pattern_ids.slice(0, 1))
  expect(h.state()!.declared_ids).toBe(undefined)
  const r: any = await submit($, HUMAN + ' second')
  expect((r.context ?? []).join('\n')).not.toContain(DECLARED_LINE)
  expect(JSON.parse(h.files.get(`${SDIR}/declared-use.json`)!).on).toBe(false)
})

// ---------- per conversation: the tool is offered only where this conversation's declared use is on ----------
test('offer: an ON conversation is offered applied_patterns, its subagents too; the Read tool is untouched', async ($, on) => {
  await setup($, on, true)
  expect(await offered($)).toBe(true)
  expect(await offered($, 'agent-1')).toBe(true)
  expect(await offered($, 'agent-1', 'call')).toBe(true)
  expect((await $.tool.offer({ tool: 'Read', provider: { plugin: 'engine' }, for: 'list' } as any)).isOffered).toBe(true)
})

test('offer: a CONTROL conversation is not offered it (main, subagent, and a call is refused)', async ($, on) => {
  const { h } = await setup($, on, true, { env: { ACE_AB_CONTROL_PCT: '100' } })
  await submit($)
  expect(JSON.parse(h.files.get(`${SDIR}/render-arm.json`)!).arm).toBe('control')
  expect(JSON.parse(h.files.get(`${SDIR}/declared-use.json`)!).on).toBe(false)  // control is never a declared-use conversation
  expect([await offered($), await offered($, 'agent-1'), await offered($, undefined, 'call')]).toEqual([false, false, false])
})

test('offer: an OFF conversation is not offered it (its arm was drawn off; a reload then registered the tool)', async ($, on) => {
  const { h, seen } = await setup($, on, false)
  await submit($)
  h.files.set(SWITCH, on1(h, true))
  await $.session.start({ cwd: '/proj', surface: null, isInteractive: true } as any)
  expect(seen.length).toBe(1)
  expect(invalidated).toContain('tool.offer')  // the reload asks the loops again
  expect([await offered($), await offered($, 'agent-1')]).toEqual([false, false])
})

test('offer: asked before the first prompt, a fresh conversation draws its arm there (the prompt then keeps it)', async ($, on) => {
  const { h } = await setup($, on, true)
  expect(await offered($)).toBe(true)
  expect(JSON.parse(h.files.get(`${SDIR}/declared-use.json`)!).on).toBe(true)
  const r: any = await submit($)
  expect(lastLine(r.context[r.context.length - 1])).toBe(DECLARED_LINE)
})

test('offer: a new conversation (/clear: a new session id and thread) re-decides', async ($, on) => {
  let sid = 'sess-1'
  const { h } = await setup($, on, true, { sid: () => sid })
  expect(await offered($)).toBe(true)
  h.files.set(SWITCH, on1(h, false))  // the server switched it off since
  sid = 'sess-2'
  expect(await offered($)).toBe(false)
  sid = 'sess-1'  // the first conversation keeps its own decision
  expect(await offered($)).toBe(true)
})
