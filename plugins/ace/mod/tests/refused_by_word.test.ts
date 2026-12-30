// The contract part of lib/refused.ts: ONLY while the server announces the capability word "refused_by" (stored like every `supports` word,
// lib/cohort.ts CAPABILITY_CONTRACTS), a refused step carries the additive field refused_by and the status denied (denied_steps). Rule, hook
// (a classic or mod hook verdict, and another plugin's tool.call deny) and auto steps keep the command and the machine's reason through the
// existing redaction and size cuts, and so does an ask nobody approved (ask_unapproved, a machine's text); ask_declined (a person declined, Claude
// Code's own sentences) / unknown steps keep nothing (the privacy part). Without the word: as today (refused_by.test.ts).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { HUMAN, host, settle, submit, done } from './helpers.ts'
import { buildTrace, toolRec } from '../lib/trace.ts'

const SECRET = 'sk-ant-api03-SECRETSECRET1234567890abcdef'
const CMD = `curl https://cmd-marker.test/CMDMARK_41 -H "x-api-key: ${SECRET}"`  // the marker before the key: the redaction around the key cannot hide it
const REASON = `blocked by policy REASONMARK_5 key ${SECRET} ` + 'y'.repeat(300)
const ERR = `Permission denied. ${REASON}`
const WORD = (on: boolean) => JSON.stringify({ ...JSON.parse(S8), supports: on ? ['refused_by'] : [] })

// executed end-to-end cases: the last test of this file fails when the kit has the functions and none ran (no silent no-op)
const RAN = { check: 0, judge: 0 }
const xtest = (name: string, fn: ($: any, on: any) => Promise<unknown>, needJudge = false) =>
  test(name, async ($, on) => { if (typeof ($ as any).tool?.check !== 'function' || (needJudge && typeof ($ as any).tool?.judge !== 'function')) return; await fn($, on); RAN.check++; if (needJudge) RAN.judge++ })
function setup(on: any, word: boolean, check: any, result?: any) {
  const h = host(on, { search: () => ({ stdout: WORD(word) }), toolResult: (e: any) => e.tool_use_id === 'tu-1' ? result ?? { result: ERR, isError: true, text: ERR } : undefined })
  on('tool.check', (_$: any, e: any) => e.tool_use_id === 'tu-1' && check ? check : { decision: 'allow' })
  on('classic.PostToolUseFailure', () => ({}) as any)  // the core's answer (the kit has none)
  return h
}
// the word is stored from the task's own search (prompt.submit), before its first tool call
async function task($: any, h: any, run: () => Promise<unknown>, n = 1) {
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await run()
  const disk = JSON.stringify([...h.files.values(), ...h.wrote.values()])
  await done($)
  await settle(h, n)
  const t = h.learns().map((l: any) => h.trace(l)).find((x: any) => x.agent_type !== 'permission_gate')
  return { t, disk, everything: JSON.stringify([disk, [...h.files.values()], h.logs, h.runs, h.modelCalls, h.enqueued]) }
}
const bash = ($: any, id = 'tu-1') => $.tool.call({ tool: 'Bash', command: CMD, tool_use_id: id } as any)
// reason: the machine's text holds REASON (rule / hook / deny); the test kit's auto refusal is the host's own text, not the judge's reason
const kept = (s: any, by: string, reason = true) => {
  expect([s.status, s.refused_by]).toEqual(['denied', by])
  expect([s.action.includes('CMDMARK_41'), s.tool_input.command.includes('CMDMARK_41'), typeof s.tool_response === 'string' && s.tool_response.length > 0, s.result.length > 'Error: '.length]).toEqual([true, true, true, true])
  if (reason) expect([String(s.tool_response).includes('REASONMARK_5'), s.result.includes('REASONMARK_5')]).toEqual([true, true])
  expect(JSON.stringify(s).includes(SECRET)).toBe(false)  // the existing redaction, command and reason alike
  expect(s.result.startsWith('Error: ') && [...s.result].length <= 'Error: '.length + 100).toBe(true)  // the existing 100-char result cut
}

for (const [name, check, by] of [['a permission rule', { decision: 'deny', reason: REASON, rule: 'Bash(curl:*)' }, 'rule'], ['a classic PreToolUse hook', { decision: 'deny', reason: REASON, hook: 'PreToolUse' }, 'hook']] as const)
  xtest(`word on: ${name} -> refused_by ${by}, status denied, command and reason kept, redacted and cut; denied_steps`, async ($, on) => {
    const h = setup(on, true, check)
    const { t } = await task($, h, () => bash($))
    kept(t.trajectory[0], by)
    expect([t.result.failed_steps, t.result.denied_steps]).toEqual([0, 1])
  })
xtest('word on: the automatic check refused -> refused_by auto, text kept', async ($, on) => {
  const h = setup(on, true, { decision: 'ask', reason: 'x' })
  on('tool.judge', () => ({ decision: 'deny', reason: REASON }) as any)
  const { t } = await task($, h, async () => { await $.tool.judge({ tool: 'Bash', input: { command: CMD }, tool_use_id: 'tu-1' } as any); await bash($) }, 2)
  kept(t.trajectory[0], 'auto', false)
}, true)
xtest('word on: another plugin\'s tool.call deny -> today\'s closed form plus refused_by hook: no command, no reason', async ($, on) => {
  const h = setup(on, true, undefined, { deny: REASON })
  const { t, everything } = await task($, h, () => bash($))
  expect(t.trajectory[0]).toEqual(expect.objectContaining({ action: 'Denied Bash', result: 'Error: denied', status: 'denied', refused_by: 'hook' }))
  expect(['tool_input', 'tool_response'].some(k => k in t.trajectory[0])).toBe(false)
  expect(['CMDMARK_41', 'REASONMARK_5', SECRET].filter(m => everything.includes(m))).toEqual([])
  expect([t.result.failed_steps, t.result.denied_steps]).toEqual([0, 1])
})
xtest('word off: another plugin\'s tool.call deny stays today\'s form (no text, no field); a rule refusal stays failed with text, no field', async ($, on) => {
  const h = setup(on, false, undefined, { deny: REASON })
  const { t, everything } = await task($, h, () => bash($))
  expect(t.trajectory[0]).toEqual(expect.objectContaining({ action: 'Denied Bash', result: 'Error: denied', status: 'denied' }))
  expect(['tool_input', 'tool_response', 'refused_by'].some(k => k in t.trajectory[0])).toBe(false)
  expect(['CMDMARK_41', 'REASONMARK_5'].filter(m => JSON.stringify(t).includes(m))).toEqual([])
  expect(everything.includes('REASONMARK_5')).toBe(false)
})
xtest('word off: a rule refusal is a failed step with its text and no field (as today)', async ($, on) => {
  const h = setup(on, false, { decision: 'deny', reason: REASON, rule: 'Bash(curl:*)' })
  const { t } = await task($, h, () => bash($))
  expect([t.trajectory[0].status, 'refused_by' in t.trajectory[0], String(t.trajectory[0].tool_response).includes('REASONMARK_5')]).toEqual(['failed', false, true])
})
xtest('word on: an ask nobody approved, no post event ever in this load (the safety net) -> an ordinary failed step with its text, no field', async ($, on) => {
  const h = setup(on, true, { decision: 'ask', reason: REASON })
  const { t } = await task($, h, () => bash($))
  expect([t.trajectory[0].status, 'refused_by' in t.trajectory[0], t.trajectory[0].tool_input.command.includes('CMDMARK_41'), String(t.trajectory[0].tool_response).length > 0]).toEqual(['failed', false, true, true])
})
xtest('word off: an ask nobody approved is sent without the field, with its text (as released)', async ($, on) => {
  const h = setup(on, false, { decision: 'ask', reason: REASON })
  const { t } = await task($, h, () => bash($))
  expect([t.trajectory[0].status, 'refused_by' in t.trajectory[0], 'tool_input' in t.trajectory[0]]).toEqual(['failed', false, true])
})
xtest('word on: an allowed command that failed and an ok step carry no field', async ($, on) => {
  const h = setup(on, true, { decision: 'allow' })
  const { t } = await task($, h, async () => { await bash($); await bash($, 'tu-2') })
  expect(t.trajectory.map((s: any) => [s.status, 'refused_by' in s])).toEqual([['failed', false], ['ok', false]])
})

// ---------- pure: the record and the trace ----------
const T = (tools: any[], fullSteps?: boolean) => buildTrace({ userPrompt: 'p', tools, answer: 'a', playbookUsed: [], agentType: 'main', appliedLogIds: [], effort: 'normal', fullSteps } as any).trace
test('toolRec with a refused_by class: denied, not failed; the field only there; full steps off keeps the field on the closed form', () => {
  const r = toolRec('Bash', { command: CMD }, ERR, true, undefined, 0, 1, ERR, true, 'rule')
  expect([r.denied, r.failed, (r as any).refused_by]).toEqual([true, false, 'rule'])
  const q = toolRec('Bash', { command: CMD }, ERR, true, 'refused', 0, 1, ERR, true, 'unknown')
  expect([q.action, q.result, q.input, q.output, (q as any).refused_by]).toEqual(['Denied Bash', 'Error: denied', undefined, undefined, 'unknown'])
  const off = T([r, q], false).trajectory
  expect(off.map((s: any) => [s.action, s.result, s.status, s.refused_by])).toEqual([['Denied Bash', 'denied', 'denied', 'rule'], ['Denied Bash', 'denied', 'denied', 'unknown']])
  expect(JSON.stringify(off).includes('CMDMARK_41')).toBe(false)
  expect('refused_by' in T([toolRec('Bash', { command: 'ls' }, ERR, true, undefined, 0, 1, ERR)]).trajectory[0]).toBe(false)
})
test('the hard byte cap still applies to a kept refusal\'s payloads', () => {
  const big = 'z'.repeat(50_000)
  const r = toolRec('Bash', { command: big }, big, true, undefined, 0, 1, big, true, 'hook')
  const t = buildTrace({ userPrompt: 'p', tools: [r], answer: 'a', playbookUsed: [], agentType: 'main', appliedLogIds: [], effort: 'normal', hardCap: 20_000 } as any).trace
  expect([t.trajectory[1].refused_by, String(t.trajectory[1].tool_response).startsWith('<truncated:'), t.metadata.trace_truncated]).toEqual(['hook', true, true])
})

xtest('word on: an ask, not ran, after a post event in this load, a machine text -> refused_by ask_unapproved, text kept, redacted and cut', async ($, on) => {
  if (typeof ($ as any).classic?.PostToolUseFailure !== 'function') return
  const h = setup(on, true, { decision: 'ask', reason: REASON })
  const { t } = await task($, h, async () => { await $.classic.PostToolUseFailure({ tool_use_id: 'tu-0', tool_name: 'Bash', tool_input: {}, error: 'e' } as any); await bash($) })
  kept(t.trajectory[0], 'ask_unapproved', false)  // the kit's own ask text (it holds no reason)
  expect([t.result.failed_steps, t.result.denied_steps]).toEqual([0, 1])
})
// the kit answers an ask with its own (machine) text and never asks the core: a person's sentence reaches tool.call here only after an allow
// verdict; rule A does not read the verdict. The cd text after an ask is checked on the pieces tool.call uses (refused_declined.test.ts).
xtest('word on: a person declined (the host sentence + the stored result) -> refused_by ask_declined on the closed form, nothing anywhere', async ($, on) => {
  const txt = "The user doesn't want to proceed with this tool use. To tell you how to proceed, the user said:\nREASONMARK_5"
  const h = setup(on, true, { decision: 'allow' }, { result: 'User rejected tool use', isError: true, text: txt })
  const { t, everything } = await task($, h, () => bash($))
  expect(t.trajectory[0]).toEqual(expect.objectContaining({ action: 'Denied Bash', result: 'Error: denied', status: 'denied', refused_by: 'ask_declined' }))
  expect(['tool_input', 'tool_response'].some(k => k in t.trajectory[0])).toBe(false)
  expect(['CMDMARK_41', 'REASONMARK_5'].filter(m => everything.includes(m))).toEqual([])
})
// the memory is cleaned at the call's end (moved here from refused_by.test.ts: without the word these classes all stay failed steps)
const pf = ($: any, id: string) => $.classic.PostToolUseFailure({ tool_use_id: id, tool_name: 'Bash', tool_input: {}, error: 'e' } as any)
xtest('word on: a judge deny of one call does not reach a later call of the same id (auto, then ask_unapproved)', async ($, on) => {
  if (typeof ($ as any).classic?.PostToolUseFailure !== 'function') return
  const h = setup(on, true, { decision: 'ask', reason: 'x' })
  on('tool.judge', () => ({ decision: 'deny', reason: 'x' }) as any)
  const { t } = await task($, h, async () => { await pf($, 'tu-0'); await $.tool.judge({ tool: 'Bash', input: { command: CMD }, tool_use_id: 'tu-1' } as any); await bash($); await bash($) }, 2)
  expect(t.trajectory.map((s: any) => s.refused_by)).toEqual(['auto', 'ask_unapproved'])
}, true)
xtest('word on: `ran` of one call, and a post event after a call ended, do not reach a later call of the same id', async ($, on) => {
  if (typeof ($ as any).classic?.PostToolUseFailure !== 'function') return
  const h = setup(on, true, { decision: 'ask', reason: 'x' })
  const { t } = await task($, h, async () => { await pf($, 'tu-1'); await bash($); await bash($); await pf($, 'tu-1'); await bash($) })
  expect(t.trajectory.map((s: any) => [s.status, s.refused_by])).toEqual([['failed', undefined], ['denied', 'ask_unapproved'], ['denied', 'ask_unapproved']])
})
xtest('word on: an ask the person approved, the command ran and failed -> no field, failed with text', async ($, on) => {
  if (typeof ($ as any).classic?.PostToolUseFailure !== 'function') return
  const h = setup(on, true, { decision: 'ask', reason: 'x' })
  const { t } = await task($, h, async () => { await $.classic.PostToolUseFailure({ tool_use_id: 'tu-1', tool_name: 'Bash', tool_input: {}, error: 'e' } as any); await bash($) })
  expect([t.trajectory[0].status, 'refused_by' in t.trajectory[0], t.trajectory[0].tool_input.command.includes('CMDMARK_41')]).toEqual(['failed', false, true])
})

for (const [name, check] of [['another plugin\'s tool.check verdict', { decision: 'deny', reason: REASON, plugin: 'guard' }],
  ['a verdict naming both a hook and a plugin', { decision: 'deny', reason: REASON, hook: 'PreToolUse', plugin: 'guard' }],
  ['a verdict naming a rule and a plugin', { decision: 'deny', reason: REASON, rule: 'Bash(curl:*)', plugin: 'guard' }],
  ['a verdict naming a rule, a hook and a plugin', { decision: 'deny', reason: REASON, rule: 'Bash(curl:*)', hook: 'PreToolUse', plugin: 'guard' }]] as const)
  xtest(`word on: ${name} -> the closed form plus refused_by hook; no command, no reason`, async ($, on) => {
    const h = setup(on, true, check)
    const { t, everything } = await task($, h, () => bash($))
    expect(t.trajectory[0]).toEqual(expect.objectContaining({ action: 'Denied Bash', result: 'Error: denied', status: 'denied', refused_by: 'hook' }))
    expect(['tool_input', 'tool_response'].some(k => k in t.trajectory[0])).toBe(false)
    expect(['CMDMARK_41', 'REASONMARK_5', SECRET].filter(m => everything.includes(m))).toEqual([])
  })

xtest('word on: a judge deny noted for an id whose check verdict is allow, then an error without a post event -> an ordinary failed step, no field', async ($, on) => {
  const h = setup(on, true, { decision: 'allow' })
  on('tool.judge', () => ({ decision: 'deny', reason: 'x' }) as any)
  const { t } = await task($, h, async () => { await $.tool.judge({ tool: 'Bash', input: { command: CMD }, tool_use_id: 'tu-1' } as any); await bash($) }, 2)
  expect([t.trajectory[0].status, 'refused_by' in t.trajectory[0], t.trajectory[0].tool_input.command.includes('CMDMARK_41')]).toEqual(['failed', false, true])
}, true)
test('no silent no-op: on a kit with $.tool.check (and $.tool.judge) the end-to-end cases above ran', async ($) => {
  if (typeof ($ as any).tool?.check === 'function') expect(RAN.check).toBeGreaterThan(8)
  if (typeof ($ as any).tool?.judge === 'function') expect(RAN.judge).toBeGreaterThan(1)
})
