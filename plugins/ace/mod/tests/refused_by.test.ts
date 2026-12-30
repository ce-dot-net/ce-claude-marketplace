// Who refused a tool call (lib/refused.ts). Claude Code reports most refusals to tool.call as a tool error (isError + text), exactly like a
// command that ran and failed; the verdict lives at tool.check (and tool.judge in auto mode), joined by tool_use_id. Privacy part, for every
// server: a call a person declined (Claude Code's own fixed sentences, refused_declined.test.ts) carries no input, no output and no reason,
// the same form as a denied step. A person's "no" and anything they typed never reaches the trace, the eval input or the records on disk.
// An ask nobody approved otherwise (a machine-written text, no person) is sent as the released plugin sends it.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { HUMAN, host, settle, submit, done } from './helpers.ts'
import { CALLS_MAX, noteCheck, noteJudge, noteRan, refusedBy, takeCall } from '../lib/refused.ts'
import { buildTrace, toolRec } from '../lib/trace.ts'
import { selfEvalPrompt } from '../lib/evidence.ts'

const CMD = 'curl -s https://cmd-marker.test/CMDMARK_41'
const REASON = 'Reason given: PERSONMARK_77 do not touch that'  // a machine's text (a person's typed reason closes the call: refused_declined.test.ts)
const ERR = `Permission denied. ${REASON}`
const MARKS = ['CMDMARK_41', 'PERSONMARK_77']
// a person declined in the dialog: the host's fixed sentence (r.text) and the short stored result
const DECL_TEXT = `The user doesn't want to proceed with this tool use. The tool use was rejected. To tell you how to proceed, the user said:\nPERSONMARK_77`
const DECL = { result: 'User rejected tool use', isError: true, text: DECL_TEXT }

// ---------- the classifier (pure) ----------
// postSeen: this load has heard classic.PostToolUse / PostToolUseFailure for some call (the proof a call ran); ran: heard for THIS id
const C = (seen: any, isError = true, res: any = ERR, postSeen = true) => refusedBy(seen, isError, res, postSeen)
test('classification: not ran + tool.check deny with rule -> rule; with hook -> hook; with plugin -> hook; with neither -> unknown', () => {
  expect([C({ check: 'deny', rule: true }), C({ check: 'deny', hook: true }), C({ check: 'deny', plugin: true }), C({ check: 'deny' })]).toEqual(['rule', 'hook', 'hook', 'unknown'])
  expect([C({ check: 'deny', rule: true }, true, ERR, false), C({ check: 'deny', hook: true }, true, ERR, false)]).toEqual(['rule', 'hook'])
})
test('classification: a deny naming a plugin is hook whatever else it carries (rule, hook): the closed form', () => {
  expect([C({ check: 'deny', rule: true, plugin: true }), C({ check: 'deny', rule: true, hook: true, plugin: true }), C({ check: 'deny', rule: true, plugin: true }, true, ERR, false)]).toEqual(['hook', 'hook', 'hook'])
})
test('classification: a judge deny counts only when the last check verdict is ask', () => {
  expect([C({ check: 'allow', judgeDeny: true }), C({ judgeDeny: true }), C({ check: 'allow', judgeDeny: true }, true, ERR, false)]).toEqual([undefined, undefined, undefined])
})
test('classification: an allow verdict that carries a rule (the floor sends one for an allow rule) is not refused', () => {
  expect([C({ check: 'allow', rule: true }), C({ check: 'allow', rule: true }, true, ERR, false)]).toEqual([undefined, undefined])
})
test('classification: a judge deny without plugin -> auto, either way', () => {
  expect([C({ check: 'ask', judgeDeny: true }), C({ check: 'ask', judgeDeny: true }, true, ERR, false)]).toEqual(['auto', 'auto'])
})
test('classification: an ask, not ran, no person sentence -> ask_unapproved once a post event was seen in this load; an ordinary failed step while none ever was', () => {
  expect([C({ check: 'ask' }), C({ check: 'ask' }, true, ERR, false)]).toEqual(['ask_unapproved', undefined])
})
test('classification: ran for the id -> an ordinary failed step, whatever the verdict (ask approved, judge allow, allow)', () => {
  expect([C({ check: 'ask', ran: true }), C({ check: 'ask', ran: true, judgeDeny: true }), C({ check: 'allow', ran: true }), C({ ran: true }), C({ check: 'deny', rule: true, ran: true })]).toEqual([undefined, undefined, undefined, undefined, undefined])
})
test('classification: verdict allow or none + isError, not ran (an input-validation error of an allowed call) -> an ordinary failed step, either way', () => {
  expect([C({ check: 'allow' }), C(undefined), C({}), C({ check: 'allow' }, true, ERR, false), C(undefined, true, ERR, false)]).toEqual([undefined, undefined, undefined, undefined, undefined])
})
test('classification: no error -> never refused; an interrupted result -> never refused; never "person" or "sandbox"', () => {
  expect([C({ check: 'deny', rule: true }, false), C({ check: 'ask' }, false)]).toEqual([undefined, undefined])
  expect(C({ check: 'ask' }, true, { stdout: '', stderr: '', interrupted: true })).toBe(undefined)
  const all = new Set<string | undefined>()
  for (const check of [undefined, 'allow', 'deny', 'ask']) for (const rule of [false, true]) for (const hook of [false, true]) for (const plugin of [false, true])
    for (const judgeDeny of [false, true]) for (const ran of [false, true]) for (const ps of [false, true]) for (const e of [false, true]) for (const [res, text] of [[ERR, ERR], [DECL.result, DECL.text], [{ interrupted: true }, undefined]] as const)
      all.add(refusedBy({ check, ...(rule ? { rule } : {}), ...(hook ? { hook } : {}), ...(plugin ? { plugin } : {}), ...(judgeDeny ? { judgeDeny } : {}), ...(ran ? { ran } : {}) } as any, e, res, ps, text))
  expect([...all].filter(x => x !== undefined).sort()).toEqual(['ask_declined', 'ask_unapproved', 'auto', 'hook', 'rule', 'unknown'])
})
test('memory: a post event notes ran for a call whose verdict is noted, and that the load has seen one; nothing else of its input is kept', () => {
  const L: any = {}
  noteCheck(L, 'tu-r', { decision: 'ask', reason: REASON })
  noteRan(L, 'tu-r')
  noteRan(L, undefined)
  expect([L.postSeen, takeCall(L, 'tu-r'), L.calls.size]).toEqual([true, { check: 'ask', ran: true }, 0])
  const M: any = {}
  noteRan(M, 7 as any)
  expect(M.postSeen).toBe(true)  // the host raises the events: seen even without a usable id
})

// ---------- the per-load memory ----------
test('memory: a later check verdict for the same id replaces the earlier one (flags do not pile up); ran and a judge deny stay', () => {
  const L: any = {}
  noteCheck(L, 'tu-1', { decision: 'deny', plugin: 'guard', hook: 'PreToolUse' })
  noteCheck(L, 'tu-1', { decision: 'deny', rule: 'Bash(x)' })
  noteCheck(L, 'tu-2', { decision: 'deny', rule: 'Bash(x)' })
  noteCheck(L, 'tu-2', { decision: 'allow' })
  noteCheck(L, 'tu-3', { decision: 'ask' }); noteJudge(L, 'tu-3', { decision: 'deny' }); noteRan(L, 'tu-3'); noteCheck(L, 'tu-3', { decision: 'ask' })
  expect([takeCall(L, 'tu-1'), takeCall(L, 'tu-2'), takeCall(L, 'tu-3')]).toEqual([{ check: 'deny', rule: true }, { check: 'allow' }, { check: 'ask', judgeDeny: true, ran: true }])
})
test('memory: a post event for a call that already ended leaves no entry behind; a new verdict for that id starts a new call', () => {
  const L: any = {}
  noteCheck(L, 'tu-1', { decision: 'ask' })
  takeCall(L, 'tu-1')
  noteRan(L, 'tu-1')
  expect([L.calls.size, L.postSeen]).toEqual([0, true])
  noteCheck(L, 'tu-1', { decision: 'ask' }); noteRan(L, 'tu-1')
  expect(takeCall(L, 'tu-1')).toEqual({ check: 'ask', ran: true })
  for (let i = 0; i < CALLS_MAX + 10; i++) takeCall(L, `e-${i}`)
  expect(L.callsEnded.size).toBe(CALLS_MAX)
})
test('memory: the verdict flags by tool_use_id; no reason, rule or input text is kept; take removes the entry', () => {
  const L: any = {}
  noteCheck(L, 'tu-1', { decision: 'deny', reason: REASON, rule: 'Bash(curl:*) RULEMARK_3' })
  noteCheck(L, 'tu-2', { decision: 'ask', reason: REASON })
  noteJudge(L, 'tu-2', { decision: 'deny', reason: REASON })
  noteJudge(L, 'tu-3', { decision: 'deny', reason: REASON, plugin: 'other' })  // a mod's judge verdict is not the automatic check
  noteCheck(L, 'tu-4', { decision: 'deny', reason: REASON, hook: 'PreToolUse' })
  noteCheck(L, 'tu-5', { decision: 'deny', reason: REASON, plugin: 'guard' })
  expect(JSON.stringify([...L.calls])).not.toContain('MARK')
  expect([takeCall(L, 'tu-1'), takeCall(L, 'tu-2'), takeCall(L, 'tu-3'), takeCall(L, 'tu-4'), takeCall(L, 'tu-5')]).toEqual([
    { check: 'deny', rule: true }, { check: 'ask', judgeDeny: true }, undefined, { check: 'deny', hook: true }, { check: 'deny', plugin: true }])
  expect([takeCall(L, 'tu-1'), L.calls.size]).toEqual([undefined, 0])
})
test('memory: bounded (the oldest go first), ids that are not strings are ignored, a throwing input never throws', () => {
  const L: any = {}
  for (let i = 0; i < CALLS_MAX + 50; i++) noteCheck(L, `tu-${i}`, { decision: 'allow' })
  expect(L.calls.size).toBe(CALLS_MAX)
  expect([takeCall(L, 'tu-0'), takeCall(L, `tu-${CALLS_MAX + 49}`)]).toEqual([undefined, { check: 'allow' }])
  noteCheck(L, undefined, { decision: 'deny' }); noteCheck(L, 7 as any, { decision: 'deny' }); noteCheck(L, 'x', null); noteJudge(L, 'y', undefined)
  expect([takeCall(L, undefined), takeCall(L, 'x'), takeCall(L, 'y')]).toEqual([undefined, undefined, undefined])
})

// ---------- end to end: tool.check verdict -> tool.call error -> trace, eval input, disk ----------
// Claude Code 2.1.311 (the floor) may lack $.tool.check / $.tool.judge: those tests pass vacuously there (register_floor.test.ts proves the module loads)
// executed end-to-end cases, by need: the last test of this file fails when the kit has the functions and none ran (no silent no-op)
const RAN = { check: 0, judge: 0, post: 0 }
const xtest = (name: string, fn: ($: any, on: any) => Promise<unknown>, needJudge = false) =>
  test(name, async ($, on) => { if (typeof ($ as any).tool?.check !== 'function' || (needJudge && typeof ($ as any).tool?.judge !== 'function')) return; await fn($, on); RAN.check++; if (needJudge) RAN.judge++ })
type V = { check?: any; judge?: any; post?: boolean }  // post: the host raised classic.PostToolUseFailure for the id (the call ran)
function setup(on: any, verdicts: Record<string, V>, results: Record<string, any> = {}) {
  const h = host(on, { search: () => ({ stdout: S8 }), selfEval: true, model: () => ({ isAnswered: true, text: 'ACE_REVIEW: 70% | 1m saved | ok\nACE_USED: none' }),
    toolResult: (e: any) => results[e.tool_use_id] ?? (verdicts[e.tool_use_id] ? { result: ERR, isError: true, text: ERR } : undefined) })
  on('tool.check', (_$: any, e: any) => { const v = verdicts[e.tool_use_id]?.check; return (typeof v === 'function' ? v() : v) ?? { decision: 'allow' } })
  on('classic.PostToolUseFailure', () => ({}) as any)  // the core's answer (the kit has none)
  return h
}
// $.tool.call runs the host's own chain: tool.check (answered by the verdict above) and, refused, the host's error text in place of the tool
// The test kit raises no classic post event when a test hook answers tool.call; the test raises it for the id before the call. Correctness depends
// on the host raising the post event BEFORE tool.call ends (measured on 2.1.311 and 2.1.358 for a failed shell command): one after the call ended
// is too late for that step and leaves nothing behind. Raised before the call's own tool.check, it still counts because that check keeps `ran`.
const post = ($: any, id: string) => $.classic.PostToolUseFailure({ tool_use_id: id, tool_name: 'Bash', tool_input: { command: CMD }, error: ERR, is_interrupt: false } as any)
async function call($: any, id: string, v: V | undefined, extra: any = {}) {
  if (v?.post) await post($, id)
  if (v?.judge) await $.tool.judge({ tool: 'Bash', input: { command: CMD }, tool_use_id: id, ...extra } as any)
  return $.tool.call({ tool: 'Bash', command: CMD, tool_use_id: id, ...extra } as any)
}
async function task($: any, h: any, run: () => Promise<unknown>, n = 1) {
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await run()
  const disk = JSON.stringify([...h.files.values(), ...h.wrote.values()])  // before the reap: every record file of the task
  await done($)
  await settle(h, n)
  const t = h.learns().map((l: any) => h.trace(l)).find((x: any) => x.agent_type !== 'permission_gate')  // a judge deny also sends its own permission_gate trace
  const everything = JSON.stringify([disk, [...h.files.values()], [...h.wrote.values()], h.logs, h.runs, h.modelCalls, h.enqueued])
  return { t, disk, everything }
}
const ASK = { check: { decision: 'ask', reason: REASON } }
// the kit answers an ask with its own (machine) refusal text and never asks the core: a person's sentence reaches tool.call here only after an
// allow verdict; rule A does not read the verdict (refused_declined.test.ts)
const DLG = () => ({ check: { decision: 'allow' } })
const keys = (s: any) => ({ action: s.action, result: s.result, status: s.status, tool_input: s.tool_input, tool_response: s.tool_response, refused_by: s.refused_by })
// what today's code makes of the same call: the step built by toolRec from the error text the host gave (tool_response: redacted, here unchanged)
const today = (isError: boolean, deny?: string, text = ERR) => { const r = toolRec('Bash', { command: CMD }, deny ? undefined : text, isError, deny, 0, 1, deny ? undefined : text); return keys(buildTrace({ userPrompt: 'p', tools: [r], answer: 'a', playbookUsed: [], agentType: 'main', appliedLogIds: [], effort: 'normal' } as any).trace.trajectory[0]) }
const DENIED = { action: 'Denied Bash', result: 'Error: denied', status: 'denied', tool_input: undefined, tool_response: undefined, refused_by: undefined }

xtest('a person declined, with a reason: a denied step with no text; denied_steps, not failed_steps; nothing anywhere', async ($, on) => {
  const h = setup(on, { 'tu-1': DLG() }, { 'tu-1': DECL })
  const { t, everything } = await task($, h, () => call($, 'tu-1', undefined))
  expect(keys(t.trajectory[0])).toEqual(DENIED)
  expect([t.result.failed_steps, t.result.denied_steps]).toEqual([0, 1])
  expect(MARKS.filter(m => everything.includes(m))).toEqual([])
})
xtest('positive control: an allowed command that failed keeps its command and error text (the scan above can see them)', async ($, on) => {
  const h = setup(on, { 'tu-1': { check: { decision: 'allow' } } })
  const { t, disk } = await task($, h, () => call($, 'tu-1', { check: { decision: 'allow' } }))
  expect(keys(t.trajectory[0])).toEqual(today(true))
  expect([t.result.failed_steps, t.result.denied_steps]).toEqual([1, undefined])
  expect(MARKS.every(m => disk.includes(m) && JSON.stringify(t).includes(m))).toBe(true)
})
xtest('no verdict at all (a host without tool.check data) + isError: an ordinary failed step as today', async ($, on) => {
  const h = setup(on, {}, { 'tu-1': { result: ERR, isError: true, text: ERR } })
  const { t } = await task($, h, () => call($, 'tu-1', undefined))
  expect(keys(t.trajectory[0])).toEqual(today(true))
})
for (const [name, check] of [['a permission rule', { decision: 'deny', reason: REASON, rule: 'Bash(curl:*)' }], ['a classic PreToolUse hook', { decision: 'deny', reason: REASON, hook: 'PreToolUse' }]] as const)
  xtest(`${name} (no server word): byte for byte as today, a failed step with its text and no field`, async ($, on) => {
    const h = setup(on, { 'tu-1': { check } })
    const { t } = await task($, h, () => call($, 'tu-1', { check }))
    expect(keys(t.trajectory[0])).toEqual(today(true, undefined, t.trajectory[0].tool_response))
    expect(String(t.trajectory[0].tool_response)).toContain('PERSONMARK_77')  // the machine's reason is kept (today)
  })
xtest('the automatic check refused (ask, then a judge deny without plugin; no server word): as today', async ($, on) => {
  const v = { check: { decision: 'ask', reason: 'x' }, judge: true }
  const h = setup(on, { 'tu-1': v })
  on('tool.judge', () => ({ decision: 'deny', reason: REASON }) as any)
  const { t } = await task($, h, () => call($, 'tu-1', v), 2)
  expect(keys(t.trajectory[0])).toEqual(today(true, undefined, t.trajectory[0].tool_response))
  expect(t.trajectory[0].status).toBe('failed')
}, true)
xtest('another plugin\'s tool.call deny (no server word): today\'s denied form', async ($, on) => {
  const h = setup(on, {}, { 'tu-1': { deny: REASON } })
  const { t, everything } = await task($, h, () => call($, 'tu-1', undefined))
  expect(keys(t.trajectory[0])).toEqual(today(false, REASON))
  expect(keys(t.trajectory[0])).toEqual(DENIED)
  expect(everything.includes('PERSONMARK_77')).toBe(false)
})
xtest('parallel calls with different ids: the declined one is denied with no text, the allowed failing one keeps its text', async ($, on) => {
  const h = setup(on, { 'tu-a': DLG(), 'tu-b': { check: { decision: 'allow' } } }, { 'tu-a': DECL })
  const { t } = await task($, h, () => Promise.all([call($, 'tu-a', undefined), call($, 'tu-b', { check: { decision: 'allow' } })]))
  expect(t.trajectory.map((s: any) => s.status).sort()).toEqual(['denied', 'failed'])
  const failed = t.trajectory.find((s: any) => s.status === 'failed')
  expect(keys(failed)).toEqual(today(true))
})
// a judge deny noted for the id makes its call 'auto' (failed with text, no word); were it left behind, the next call of that id would be 'auto' too
xtest('the memory is cleaned at the call\'s end: a judge deny of one call does not reach a later call of the same id', async ($, on) => {
  const h = setup(on, { 'tu-1': ASK })
  on('tool.judge', () => ({ decision: 'deny', reason: 'x' }) as any)
  const { t } = await task($, h, async () => { await call($, 'tu-1', { judge: true }); await call($, 'tu-1', undefined) }, 2)
  expect(t.trajectory.map((s: any) => s.status)).toEqual(['failed', 'failed'])  // word off: auto and an unapproved ask both stay failed; the class is checked in refused_by_word.test.ts
}, true)
xtest('a subagent call declined: its record on disk holds no text either', async ($, on) => {
  const h = setup(on, { 'tu-s': DLG() }, { 'tu-s': DECL })
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await call($, 'tu-s', undefined, { agentId: 'agent-1' })
  await call($, 'tu-pos', undefined, { agentId: 'agent-1' })  // an ok step of the same agent: proves its records are on disk
  const disk = JSON.stringify([...h.files.entries(), ...h.wrote.entries()])
  expect(disk.includes('agent-1') && disk.includes('Denied Bash')).toBe(true)
  expect(MARKS.filter(m => disk.includes(m)).length).toBe(1)  // only the ok step's command (CMDMARK); never the person's reason
  expect(disk.includes('PERSONMARK_77')).toBe(false)
})

// ---------- the eval input ----------
test('the self-eval input of a denied-form step names the tool only', () => {
  const r = toolRec('Bash', { command: CMD }, ERR, true, 'refused', 0, 1, ERR)
  expect(MARKS.filter(m => selfEvalPrompt({ task: 't', answer: 'a', ids: [], contents: {}, tools: [r] }).includes(m))).toEqual([])
})

// ---------- the proof a call ran: classic.PostToolUse / PostToolUseFailure ----------
const ptest = (name: string, fn: ($: any, on: any) => Promise<unknown>, needJudge = false) =>
  xtest(name, async ($, on) => { if (typeof ($ as any).classic?.PostToolUseFailure !== 'function') return; await fn($, on); RAN.post++ }, needJudge)
ptest('an ask the person approved, then the command failed (a post event for its id): an ordinary failed step with its text; failed_steps', async ($, on) => {
  const v = { ...ASK, post: true }
  const h = setup(on, { 'tu-1': v })
  const { t } = await task($, h, () => call($, 'tu-1', v))
  expect(keys(t.trajectory[0])).toEqual(today(true, undefined, t.trajectory[0].tool_response))
  expect([t.trajectory[0].status, t.result.failed_steps, t.result.denied_steps]).toEqual(['failed', 1, undefined])
})
ptest('an ask, not ran, once the load has heard a post event, a machine text (no person): the released failed step with its text, no field', async ($, on) => {
  const h = setup(on, { 'tu-1': ASK, 'tu-0': { check: { decision: 'allow' }, post: true } }, { 'tu-0': { result: { stdout: 'ok', stderr: '', interrupted: false } } })
  const { t } = await task($, h, async () => { await call($, 'tu-0', { post: true }); await call($, 'tu-1', ASK) })
  expect(keys(t.trajectory[1])).toEqual(today(true, undefined, t.trajectory[1].tool_response))  // the kit's own ask text: a machine's text
  expect(t.trajectory[1].status).toBe('failed')
})
ptest('auto mode: the classifier allowed, the command ran and failed: an ordinary failed step with its text', async ($, on) => {
  const v = { check: { decision: 'ask', reason: 'x' }, judge: true, post: true }
  const h = setup(on, { 'tu-1': v })
  on('tool.judge', () => ({ decision: 'allow' }) as any)
  const { t } = await task($, h, () => call($, 'tu-1', v))
  expect([t.trajectory[0].status, String(t.trajectory[0].tool_response).length > 0, t.trajectory[0].tool_input?.command]).toEqual(['failed', true, CMD])
}, true)
ptest('an allowed call that errors without any post event (its own input check), in a load that has heard one: an ordinary failed step with its text', async ($, on) => {
  const h = setup(on, { 'tu-0': { check: { decision: 'allow' }, post: true }, 'tu-1': { check: { decision: 'allow' } } })
  const { t } = await task($, h, async () => { await call($, 'tu-0', { post: true }); await call($, 'tu-1', undefined) })
  expect(keys(t.trajectory[1])).toEqual(today(true))
})
ptest('the memory is cleaned: `ran` of one call does not reach a later call of the same id', async ($, on) => {
  const h = setup(on, { 'tu-1': ASK })
  const { t } = await task($, h, async () => { await call($, 'tu-1', { ...ASK, post: true }); await call($, 'tu-1', ASK) })
  expect(t.trajectory.map((s: any) => s.status)).toEqual(['failed', 'failed'])  // word off: ran and an unapproved ask both stay failed; the class is checked in refused_by_word.test.ts
})
ptest('the classic post events pass their input and result through unchanged', async ($, on) => {
  host(on)
  const got: any[] = []
  on('classic.PostToolUseFailure', (_$: any, e: any) => { got.push(e); return { hookSpecificOutput: { additionalContext: 'CORE-F' } } as any })
  on('classic.PostToolUse', (_$: any, e: any) => { got.push(e); return { hookSpecificOutput: { additionalContext: 'CORE-P' } } as any })
  const inF = { tool_use_id: 'tu-9', tool_name: 'Bash', tool_input: { command: 'x' }, error: 'boom', is_interrupt: false }
  const inP = { tool_use_id: 'tu-8', tool_name: 'Bash', tool_input: { command: 'y' }, tool_response: { stdout: 'ok' } }
  const rF = await $.classic.PostToolUseFailure(inF as any), rP = await $.classic.PostToolUse(inP as any)
  expect([rF, rP]).toEqual([{ hookSpecificOutput: { additionalContext: 'CORE-F' } }, { hookSpecificOutput: { additionalContext: 'CORE-P' } }])
  expect(got.map(e => ({ tool_use_id: e.tool_use_id, tool_input: e.tool_input }))).toEqual([{ tool_use_id: 'tu-9', tool_input: { command: 'x' } }, { tool_use_id: 'tu-8', tool_input: { command: 'y' } }])
})

// another plugin's function hook refused at tool.check: like its tool.call deny, nothing of the call is sent, for every server
for (const [name, check] of [['another plugin\'s tool.check verdict', { decision: 'deny', reason: REASON, plugin: 'guard' }],
  ['a verdict naming both a hook and a plugin', { decision: 'deny', reason: REASON, hook: 'PreToolUse', plugin: 'guard' }],
  ['a verdict naming a rule and a plugin', { decision: 'deny', reason: REASON, rule: 'Bash(curl:*)', plugin: 'guard' }],
  ['a verdict naming a rule, a hook and a plugin', { decision: 'deny', reason: REASON, rule: 'Bash(curl:*)', hook: 'PreToolUse', plugin: 'guard' }]] as const)
  xtest(`${name} (no server word): the denied form, no command and no reason anywhere`, async ($, on) => {
    const h = setup(on, { 'tu-1': { check } })
    const { t, everything } = await task($, h, () => call($, 'tu-1', { check }))
    expect(keys(t.trajectory[0])).toEqual(DENIED)
    expect([t.result.failed_steps, t.result.denied_steps]).toEqual([0, 1])
    expect(MARKS.filter(m => everything.includes(m))).toEqual([])
  })

xtest('the last check verdict for an id wins: a plugin deny seen first, then a rule deny for the call -> rule (failed with its text, no word)', async ($, on) => {
  let n = 0
  const h = setup(on, { 'tu-1': { check: () => (++n === 1 ? { decision: 'deny', reason: 'x', plugin: 'guard' } : { decision: 'deny', reason: REASON, rule: 'Bash(curl:*)' }) } })
  const { t } = await task($, h, async () => { await $.tool.check({ tool: 'Bash', input: { command: CMD }, tool_use_id: 'tu-1' } as any); await call($, 'tu-1', undefined) })
  expect([t.trajectory[0].status, String(t.trajectory[0].tool_response).includes('PERSONMARK_77')]).toEqual(['failed', true])
})
ptest('a post event for a call that already ended leaves nothing behind: the next call of that id, asked and not approved, is a failed step (word off)', async ($, on) => {
  const h = setup(on, { 'tu-1': ASK, 'tu-0': { check: { decision: 'allow' } } }, { 'tu-0': { result: { stdout: 'ok', stderr: '', interrupted: false } } })
  const { t } = await task($, h, async () => { await call($, 'tu-0', { post: true }); await call($, 'tu-1', ASK); await post($, 'tu-1'); await call($, 'tu-1', ASK) })
  expect(t.trajectory.map((x: any) => x.status)).toEqual(['ok', 'failed', 'failed'])  // the class (no `ran` left behind) is checked in refused_by_word.test.ts
})
test('no silent no-op: on a kit with $.tool.check (and $.tool.judge, the post events) the end-to-end cases above ran', async ($) => {
  if (typeof ($ as any).tool?.check === 'function') expect(RAN.check).toBeGreaterThan(10)
  if (typeof ($ as any).tool?.judge === 'function') expect(RAN.judge).toBeGreaterThan(1)
  if (typeof ($ as any).classic?.PostToolUseFailure === 'function') expect(RAN.post).toBeGreaterThan(4)
})
