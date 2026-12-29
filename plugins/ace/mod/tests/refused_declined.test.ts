// A call a person declined in Claude Code's permission dialog (lib/refused.ts personDeclined): recognised by the host's own fixed sentences
// (r.text, what the model read) and the short stored result `User rejected tool use` (r.result). Then nothing of the call is sent, for every
// server, whatever the verdict or events. An ask nobody approved otherwise (a session without a person, a safety check) is sent as before.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { HUMAN, host, settle, submit, done } from './helpers.ts'
import { DECLINE_STARTS, DECLINE_WINDOW, personDeclined, refusedBy, refusedCounts } from '../lib/refused.ts'
import { buildTrace, toolRec } from '../lib/trace.ts'

const CMD = 'curl -s https://cmd-marker.test/CMDMARK_41'
const S1 = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file)."
const TYPED = `${S1} To tell you how to proceed, the user said:\nPERSONMARK_77 not like that`
const PERM = 'Permission for this tool use was denied. The tool use was rejected. The user said:\nPERSONMARK_77 not now'
const DECLINED_IT = 'Permission for this tool use was denied. The user declined it. Carry on without it. PERSONMARK_77'
const RIGHT_NOW = "The user doesn't want to take this action right now. Stop what you are doing. PERSONMARK_77"
const PLAN = 'The agent proposed a plan that was rejected by the user. PERSONMARK_77 the plan text'
const WRAPPED = `<system-reminder>made-up wrapper</system-reminder>${S1} PERSONMARK_77`
const STORED = 'User rejected tool use'
const MACHINE = 'cd names a path that is computed at run time, which cannot be checked against the read block REASONMARK_5'
const CORR = `${S1} Correction to the text above: this call was stopped while running, not refused before it ran. REASONMARK_5`
const MARKS = ['CMDMARK_41', 'PERSONMARK_77']

// ---------- pure ----------
test('the fixed forms: four starts, the exact stored result, the belt, the 400-character window', () => {
  expect(DECLINE_STARTS).toEqual(["The user doesn't want to proceed with this tool use", 'Permission for this tool use was denied',
    "The user doesn't want to take this action right now", 'The agent proposed a plan that was rejected by the user'])
  expect(DECLINE_WINDOW).toBe(400)
  for (const s of DECLINE_STARTS) expect([personDeclined(s), personDeclined(undefined, s), personDeclined(s.replace("'", '’'))]).toEqual([true, true, true])
  expect([personDeclined(undefined, STORED), personDeclined(undefined, `  ${STORED}\n`), personDeclined(STORED), personDeclined(undefined, `${STORED}, then more`)]).toEqual([true, true, true, false])
  expect([personDeclined('x THE USER SAID: y'), personDeclined('the User Said: y'), personDeclined('the user said y')]).toEqual([true, true, false])
  expect([personDeclined(TYPED), personDeclined(PERM), personDeclined(DECLINED_IT), personDeclined(RIGHT_NOW), personDeclined(PLAN), personDeclined(WRAPPED)]).toEqual([true, true, true, true, true, true])
  expect([personDeclined(MACHINE), personDeclined('Exit code 1'), personDeclined(undefined, { stdout: S1 }), personDeclined(7 as any)]).toEqual([false, false, false, false])
})
test('the window: a start after a 60-character prefix closes; a sentence quoted only at the end of 2,000 characters does not', () => {
  expect(personDeclined('p'.repeat(60) + S1)).toBe(true)
  const quoted = 'log line\n'.repeat(223) + 'x' + `${S1} the user said: hi`
  expect(quoted.indexOf(S1)).toBeGreaterThan(1999)
  expect([personDeclined(quoted), personDeclined(undefined, quoted)]).toEqual([false, false])
})
// the side chosen: a form counts when it BEGINS within the first 400 characters (index 0..399), even if it runs past the edge: the safe side
test('the boundary: a start at index 399 closes, one at index 401 does not (it must begin within the first 400 characters)', () => {
  expect([personDeclined('p'.repeat(399) + S1), personDeclined('p'.repeat(400) + S1), personDeclined('p'.repeat(401) + S1)]).toEqual([true, false, false])
  expect([personDeclined('p'.repeat(399) + 'the user said: x'), personDeclined('p'.repeat(401) + 'the user said: x')]).toEqual([true, false])
})
const CORR_TYPED = `${S1} To tell you how to proceed, the user said:\nPERSONMARK_77 Correction to the text above: this call was stopped while running`
test('the correction exception holds only without the belt in the window: a typed reason that carries the phrase is closed', () => {
  expect([personDeclined(CORR_TYPED), personDeclined(undefined, CORR_TYPED), personDeclined('p'.repeat(401) + 'the user said: x ' + CORR)]).toEqual([true, true, false])
  expect(refusedBy({ check: 'allow' }, true, 'User rejected tool use', true, CORR_TYPED)).toBe('ask_declined')
})
test('order: the exact stored result and the belt close first; the correction phrase excuses only a fixed start', () => {
  expect([personDeclined(CORR, STORED), personDeclined(`${STORED} `, CORR), personDeclined(`the user said: x ${CORR}`)]).toEqual([true, true, true])
  expect([personDeclined(CORR, CORR), personDeclined(CORR, 'Exit code 1'), personDeclined(CORR, `${STORED}, then more`)]).toEqual([false, false, false])
})
test('a structured result: string fields text / content / error / message, string items, one level into content (20 items), same window', () => {
  const D = (res: any) => personDeclined(undefined, res)
  expect([D({ content: [{ type: 'text', text: S1 }] }), D(['User rejected tool use']), D({ error: TYPED }), D({ message: PERM }), D({ text: PLAN }), D({ content: RIGHT_NOW })]).toEqual([true, true, true, true, true, true])
  expect([D({ stdout: S1 }), D({ content: [{ type: 'text', text: 'p'.repeat(401) + S1 }] }), D({ a: { text: S1 } }), D({ content: [{ inner: { text: S1 } }] })]).toEqual([false, false, false, false])
  expect([D({ content: [...Array(20).fill({ type: 'text', text: 'ok' }), { type: 'text', text: S1 }] }), D({ content: [...Array(19).fill({ type: 'text', text: 'ok' }), { type: 'text', text: S1 }] })]).toEqual([false, true])
  expect([D({ content: [{ type: 'text', text: CORR }] }), D({ content: [{ type: 'text', text: CORR }, STORED] })]).toEqual([false, true])
})
test('matching robustness: letter case, apostrophe variants, Unicode spaces, zero-width marks, whitespace runs', () => {
  expect(personDeclined('The user doesn\u2018t want to proceed with this tool use')).toBe(true)  // a curly opening apostrophe
  expect([personDeclined("The user doesn\u02BCt want to proceed with this tool use"), personDeclined("The user doesn\u2032t want to proceed with this tool use")]).toEqual([true, true])
  expect(personDeclined("The user doesn't\u00A0want to proceed with this tool use")).toBe(true)  // a non-breaking space inside
  expect(personDeclined("THE USER DOESN'T WANT TO PROCEED WITH THIS TOOL USE")).toBe(true)
  expect([personDeclined('x the user\nsaid: PERSONMARK_77'), personDeclined('x the  user \t\n said: y'), personDeclined('x the user\u3000said: y')]).toEqual([true, true, true])
  expect([personDeclined(undefined, 'User rejected tool use\u200B'), personDeclined(undefined, '\uFEFFUser rejected\u2060 tool use'), personDeclined("The user doesn\u200D't want to proceed with this tool use")]).toEqual([true, true, true])
  expect(personDeclined('\u0130'.repeat(250) + 'the user said: PERSONMARK_77')).toBe(true)  // case folding never moves a match out of the window
  expect([personDeclined('Exit code 1'), personDeclined('the users aid: x')]).toEqual([false, false])
})
test('the correction exception excuses a start only when the belt is nowhere in that string', () => {
  const t = `${S1}${'p'.repeat(450)} the user said: PERSONMARK_77 ${CORR}`
  expect([personDeclined(t, 'x'), refusedBy({ check: 'allow' }, true, 'x', true, t)]).toEqual([true, 'ask_declined'])
  expect(personDeclined(CORR, 'x')).toBe(false)
})
test('the correction form (a call stopped while running) is not a refusal by rule A', () => {
  expect(personDeclined(CORR)).toBe(false)
  expect(refusedBy({ check: 'allow' }, true, CORR, true, CORR)).toBe(undefined)
})
test('rule A wins whatever the verdict or events: allow, none, ran, judge deny, a rule deny, an interrupted result', () => {
  const r = (c: any, res: any = STORED, text: any = S1, ps = true) => refusedBy(c, true, res, ps, text)
  expect([r({ check: 'allow' }), r(undefined), r({ check: 'ask', ran: true }), r({ check: 'ask', judgeDeny: true }), r({ check: 'deny', rule: true }), r({}, { interrupted: true }), r(undefined, STORED, undefined, false), r(undefined, 'x', S1, false)])
    .toEqual(Array(8).fill('ask_declined'))
  expect(refusedBy({ check: 'allow' }, false, STORED, true, S1)).toBe(undefined)  // no error: never refused
})
test('rule B / C: an ask, not ran, not matched by A -> ask_unapproved once a post event was seen; an ordinary failed step while none was', () => {
  expect([refusedBy({ check: 'ask' }, true, MACHINE, true, MACHINE), refusedBy({ check: 'ask' }, true, MACHINE, false, MACHINE)]).toEqual(['ask_unapproved', undefined])
})
test('refusedCounts: counts only, absent when none', () => {
  const recs: any[] = [{ rcls: 'ask_declined' }, { rcls: 'ask_unapproved' }, { rcls: 'ask_unapproved' }, {}, { rcls: 'rule' }]
  expect(refusedCounts(recs)).toEqual({ refused: { ask_declined: 1, ask_unapproved: 2, rule: 1 } })
  expect(refusedCounts([{}, {}] as any)).toEqual({})
})

// ---------- end to end ----------
const RAN = { n: 0 }
const xtest = (name: string, fn: ($: any, on: any) => Promise<unknown>, needJudge = false) =>
  test(name, async ($, on) => { if (typeof ($ as any).tool?.check !== 'function' || (needJudge && typeof ($ as any).tool?.judge !== 'function')) return; await fn($, on); RAN.n++ })
// tu-1 without a core answer: the kit's own text after an ask; tu-2: an ok call
// The test kit answers an ask verdict with its own refusal text (a machine's: no dialog in the kit) and never asks the core; a verdict without a
// decision is refused. So a person's sentence reaches tool.call here only after an allow verdict (or none, or a call that ran): rule A does not
// read the verdict (the pure tests above cover it after an ask), and an ask's end-to-end cases use the kit's own machine text.
const ALLOW = { decision: 'allow' }
const WORD = (on: boolean) => JSON.stringify({ ...JSON.parse(S8), supports: on ? ['refused_by'] : [] })
function setup(on: any, check: any, result: any, word = false) {
  const h = host(on, { search: () => ({ stdout: WORD(word) }), selfEval: true, model: () => ({ isAnswered: true, text: 'ACE_REVIEW: 70% | 1m saved | ok\nACE_USED: none' }),
    toolResult: (e: any) => e.tool_use_id === 'tu-1' ? result : undefined })
  on('tool.check', (_$: any, e: any) => e.tool_use_id === 'tu-1' && check ? check : { decision: 'allow' })
  on('classic.PostToolUseFailure', () => ({}) as any)
  return h
}
const post = ($: any, id: string) => $.classic?.PostToolUseFailure?.({ tool_use_id: id, tool_name: 'Bash', tool_input: { command: CMD }, error: 'e', is_interrupt: false } as any)
async function task($: any, h: any, run: () => Promise<unknown>) {
  await submit($)
  await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await run()
  const disk = JSON.stringify([...h.files.values(), ...h.wrote.values()])
  await done($)
  await settle(h, 1)
  const t = h.learns().map((l: any) => h.trace(l)).find((x: any) => x.agent_type !== 'permission_gate')
  // the execution row travels in the learn launcher's argv (a failed launch writes it to the log itself)
  const rows = [...h.rows(), ...h.learns().flatMap((l: any) => l.argv.flatMap((a: string) => { try { const o = JSON.parse(a); return o && typeof o === 'object' && o.event ? [o] : [] } catch { return [] } }))]
  return { t, rows, everything: JSON.stringify([disk, [...h.files.values()], [...h.wrote.values()], h.logs, h.runs, h.modelCalls, h.enqueued]) }
}
const bash = ($: any, id = 'tu-1') => $.tool.call({ tool: 'Bash', command: CMD, tool_use_id: id } as any)
const keys = (s: any) => ({ action: s.action, result: s.result, status: s.status, tool_input: s.tool_input, tool_response: s.tool_response, refused_by: s.refused_by })
const DENIED = { action: 'Denied Bash', result: 'Error: denied', status: 'denied', tool_input: undefined, tool_response: undefined, refused_by: undefined }
// the step the code before the refused_by branch made of the same failed call (toolRec without a class)
const today = (text: string) => keys(buildTrace({ userPrompt: 'p', tools: [toolRec('Bash', { command: CMD }, text, true, undefined, 0, 1, text)], answer: 'a', playbookUsed: [], agentType: 'main', appliedLogIds: [], effort: 'normal' } as any).trace.trajectory[0])
const ASK = { decision: 'ask', reason: 'x' }

const DECLINED: [string, any][] = [
  ['the sentence in text and the short stored result', { result: STORED, isError: true, text: TYPED }],
  ['only the short stored result, no text', { result: STORED, isError: true }],
  ['only the sentence (text and result)', { result: TYPED, isError: true, text: TYPED }],
  ['a typed reason after Permission ... denied', { result: STORED, isError: true, text: PERM }],
  ['the "declined it. Carry on" form', { result: STORED, isError: true, text: DECLINED_IT }],
  ['a made-up wrapper in front of the sentence', { result: STORED, isError: true, text: WRAPPED }],
  ['the plan rejection form', { result: STORED, isError: true, text: PLAN }]]
for (const word of [false, true])
  for (const [name, res] of DECLINED)
    xtest(`declined by a person (${name}), word ${word ? 'on' : 'off'}: the closed form, markers nowhere; denied_steps`, async ($, on) => {
      const h = setup(on, ALLOW, res, word)
      const { t, everything } = await task($, h, () => bash($))
      expect(keys(t.trajectory[0])).toEqual({ ...DENIED, refused_by: word ? 'ask_declined' : undefined })
      expect([t.result.failed_steps, t.result.denied_steps]).toEqual([0, 1])
      expect(MARKS.filter(m => everything.includes(m))).toEqual([])
    })
for (const [name, check, ran] of [['verdict allow', { decision: 'allow' }, false], ['no verdict at all', null, false], ['the call ran (a post event)', ALLOW, true]] as const)
  xtest(`rule A with ${name}: the closed form anyway`, async ($, on) => {
    const h = setup(on, check, { result: STORED, isError: true, text: TYPED })
    const { t, everything } = await task($, h, async () => { if (ran) await post($, 'tu-1'); await bash($) })
    expect(keys(t.trajectory[0])).toEqual(DENIED)
    expect(MARKS.filter(m => everything.includes(m))).toEqual([])
  })
xtest('a machine text after an ask (the kit\'s own), a post event seen (B), word off: the step the released plugin sends', async ($, on) => {
  const h = setup(on, ASK, undefined)
  const { t } = await task($, h, async () => { await post($, 'tu-0'); await bash($) })
  const s = t.trajectory[0]
  expect(keys(s)).toEqual(today(s.tool_response))
  expect([s.status, 'refused_by' in s, s.tool_input.command, String(s.tool_response).length > 0]).toEqual(['failed', false, CMD, true])
})
xtest('the safety net changed (C), word on: an ask, no post event ever in this load, not matched by A: an ordinary failed step with its text', async ($, on) => {
  const h = setup(on, ASK, undefined, true)
  const { t } = await task($, h, () => bash($))
  const s = t.trajectory[0]
  expect(keys(s)).toEqual(today(s.tool_response))
  expect([s.status, 'refused_by' in s, s.tool_input.command]).toEqual(['failed', false, CMD])
})
// the cd text after an ask: the kit cannot carry it to tool.call after an ask verdict; the same pieces tool.call uses (handlers/tool.ts)
const SECRET = 'sk-ant-api03-SECRETSECRET1234567890abcdef'
const CD = `${MACHINE} ${SECRET}`
test('the cd machine text after an ask (a post event seen): word off the released step; word on ask_unapproved, denied, text kept and redacted', () => {
  const by = refusedBy({ check: 'ask' }, true, CD, true, CD)
  expect(by).toBe('ask_unapproved')
  const step = (r: any) => buildTrace({ userPrompt: 'p', tools: [r], answer: 'a', playbookUsed: [], agentType: 'main', appliedLogIds: [], effort: 'normal' } as any).trace.trajectory[0]
  expect(keys(step(toolRec('Bash', { command: CMD }, CD, true, undefined, 0, 1, CD)))).toEqual(today(CD))  // word off: tool.ts passes no class
  const on = step(toolRec('Bash', { command: CMD }, CD, true, undefined, 0, 1, CD, true, by))
  expect([on.status, on.refused_by, on.tool_input.command, String(on.tool_response).includes('cd names a path'), String(on.tool_response).includes('REASONMARK_5')]).toEqual(['denied', 'ask_unapproved', CMD, true, true])
  expect(JSON.stringify(on).includes(SECRET)).toBe(false)
})
xtest('the correction form: not closed by rule A; an ordinary failed step with its text', async ($, on) => {
  const h = setup(on, { decision: 'allow' }, { result: CORR, isError: true, text: CORR })
  const { t } = await task($, h, () => bash($))
  expect(keys(t.trajectory[0])).toEqual(today(CORR))
})
xtest('a typed reason that carries the correction phrase: the closed form, the marker nowhere', async ($, on) => {
  const h = setup(on, ALLOW, { result: STORED, isError: true, text: CORR_TYPED })
  const { t, everything } = await task($, h, () => bash($))
  expect(keys(t.trajectory[0])).toEqual(DENIED)
  expect(MARKS.filter(m => everything.includes(m))).toEqual([])
})
xtest('a structured result with the sentence inside content and no text: the closed form, the marker nowhere', async ($, on) => {
  const h = setup(on, ALLOW, { result: { content: [{ type: 'text', text: TYPED }] }, isError: true })
  const { t, everything } = await task($, h, () => bash($))
  expect(keys(t.trajectory[0])).toEqual(DENIED)
  expect(MARKS.filter(m => everything.includes(m))).toEqual([])
})
// the sentence ONLY in r.text (what the model read), the stored result not matching: the r.text wiring of handlers/tool.ts
for (const [name, res] of [['a structured result { stdout }', { stdout: 'x' }], ['a plain string that does not match', 'command failed']] as const)
  for (const [tn, text] of [['the sentence', S1 + ' PERSONMARK_77'], ['the sentence and a typed reason', TYPED]] as const)
    xtest(`${tn} only in text, ${name} as the result: the closed form, the marker nowhere`, async ($, on) => {
      const h = setup(on, ALLOW, { result: res, isError: true, text })
      const { t, everything } = await task($, h, () => bash($))
      expect(keys(t.trajectory[0])).toEqual(DENIED)
      expect(MARKS.filter(m => everything.includes(m))).toEqual([])
    })
xtest('a failed command whose 2,000-character output quotes the sentence only at the end: sent exactly as today', async ($, on) => {
  const out = 'log line REASONMARK_5\n'.repeat(100) + `${S1} the user said: hi`
  const h = setup(on, { decision: 'allow' }, { result: out, isError: true, text: out })
  const { t } = await task($, h, () => bash($))
  expect(keys(t.trajectory[0])).toEqual(today(out))
})
xtest('the local log: the execution row counts the refusal classes (word off too), counts only', async ($, on) => {
  const h = setup(on, ALLOW, { result: STORED, isError: true, text: TYPED })
  const { rows } = await task($, h, async () => { await bash($); await bash($, 'tu-2') })
  const ex = rows.find((x: any) => x.event === 'execution')
  expect(ex.refused).toEqual({ ask_declined: 1 })
  expect(JSON.stringify(ex.refused).includes('PERSONMARK_77')).toBe(false)
})
xtest('the local log: no refusal, no refused object', async ($, on) => {
  const h = setup(on, { decision: 'allow' }, { result: 'ok', isError: false, text: 'ok' })
  const { rows } = await task($, h, async () => { await bash($); await bash($, 'tu-2') })
  expect('refused' in rows.find((x: any) => x.event === 'execution')).toBe(false)
})
test('no silent no-op: on a kit with $.tool.check the end-to-end cases above ran', async ($) => {
  if (typeof ($ as any).tool?.check === 'function') expect(RAN.n).toBeGreaterThan(20)
})

// the whole-text belt search behind the correction exception is linear: a long run of marks or spaces cannot make it backtrack
test('the correction exception: a belt hidden behind 150,000 zero-width marks or spaces past the window is still found; without a belt the call stays excused', () => {
  const pad = 'x'.repeat(600)
  expect(personDeclined(`${CORR} ${pad} the${'​'.repeat(150_000)} user said: PERSONMARK_77`, 'command failed')).toBe(true)
  expect(personDeclined(`${CORR} ${pad} the${' '.repeat(150_000)}user said: PERSONMARK_77`, 'command failed')).toBe(true)
  expect(personDeclined(`${CORR} ${pad} the${'​'.repeat(150_000)} user sai`, 'command failed')).toBe(false)
})

// the window search is linear too: a few hundred marks behind the first word of a form took seconds with a loose pattern
test('the window search: 850 zero-width marks or spaces after the first word of a form do not stall it, and the form is still found', () => {
  const marks = '​'.repeat(850)
  expect([personDeclined(`the${marks}`), personDeclined(`the user${marks}`), personDeclined(`The user doesn${marks}`)]).toEqual([false, false, false])
  expect(personDeclined(`the${'​'.repeat(300)} user${' '.repeat(300)}said: PERSONMARK_77`)).toBe(true)
  expect(personDeclined(`The${'​'.repeat(200)} user doesn't${'\n'.repeat(200)}want to proceed with this tool use.`)).toBe(true)
})

// a zero-width mark as the ONLY separator between two words, NEL and the Mongolian vowel separator as a space, and the bound of the excuse
test('marks as the only separator, NEL / U+180E as a space, and a correction text over the bound is never excused', () => {
  const Z = '​', F = '﻿'
  expect([personDeclined(`the${Z}user said: PERSONMARK_77`), personDeclined(`The${Z}user doesn't want to proceed with this tool use`),
    personDeclined(`the${F}user${F}said: PERSONMARK_77`), personDeclined(`the\u0085user᠎said: PERSONMARK_77`)]).toEqual([true, true, true, true])
  // the mark-only separator beside the correction phrase: the typed words still close the call
  expect(personDeclined(`${CORR} ${'x'.repeat(600)} the${Z}user${Z}said: PERSONMARK_77`, 'command failed')).toBe(true)
  // an interrupted call's correction text is excused up to the bound, and not above it
  expect(personDeclined(`${CORR} ${'x'.repeat(1000)}`, 'command failed')).toBe(false)
  expect(personDeclined(`${CORR} ${'x'.repeat(200_001)}`, 'command failed')).toBe(true)
})
