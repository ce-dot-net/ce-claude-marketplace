// The learn's gate decision for a sub-agent (trivial_task / no_substantial_work / none) is the 8.4.8 one, now that the whole brief is
// stored. Old side: the frozen 8.4.8 path (./frozen_848/text.ts subagentQuery = the e192dfd6 blob, judged with today's isTrivialTask rule,
// see below; the glue between them is the 8.4.8 lib/state.ts store `redact(cpSlice(userPrompt, 200000))` and the 8.4.8
// handlers/turn.ts gate line, both quoted below). New side: the REAL current code through the test host (spawn, optional tool call, stop).
// The two can only differ where the gate input differs: 8.4.8 saw redact(first 500 raw), now cpSlice(redact(whole brief), 500); that
// happens only when a redaction touches the first 500 characters (a secret across character 500, or one before it that changes the length).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { SECRETS } from './fixtures/secret_cases.ts'
import * as FT from './frozen_848/text.ts'
import { done, host, spawn } from './helpers.ts'
import { redact } from '../lib/redact.ts'
import { cpSlice, subagentBrief } from '../lib/text.ts'
import { isTrivialTask } from '../lib/trace.ts'

// 8.4.8 lib/state.ts:  const up = u.userPrompt ? redact(cpSlice(u.userPrompt, USER_PROMPT_MAX)) : p.user_prompt   (USER_PROMPT_MAX = 200_000)
// 8.4.8 handlers/turn.ts: const skip = !prompt || (!machine && isTrivialTask(prompt, s.extraPrefixes)) ? 'trivial_task' : !hasSubstantialWork(recs) ? 'no_substantial_work' : null
// The trivial RULE is today's (lib/trace.ts): since the command-only fix an ace command counts only when it is the whole text, a deliberate
// rule change (tests/trivial_command_gate.test.ts). This property is about the gate INPUT (8.4.8's window vs today's), so both sides judge with the same rule.
const oldGate = (brief: string, substantial: boolean) => {
  const q = FT.subagentQuery(brief), prompt = q ? redact(FT.cpSlice(q, 200_000)) : ''
  return !prompt || isTrivialTask(prompt, []) ? 'trivial_task' : !substantial ? 'no_substantial_work' : 'none'
}
const oldInput = (b: string) => { const q = FT.subagentQuery(b); return q ? redact(FT.cpSlice(q, 200_000)) : '' }
const newInput = (b: string) => { const q = subagentBrief(b); return q ? cpSlice(redact(cpSlice(q, 200_000)), 500) : '' }

let seed = 0x2545f491
const rnd = (n: number) => { seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return seed % n }
const WORDS = ['parser', 'tokenizer', 'branch', 'module', 'check', 'the', 'tests', 'keep', 'green', 'src/a.ts', 'fix', 'why', 'then', 'report', 'diff', 'list', '?', 'status', '\n', 'and']
const filler = (n: number) => { let s = ''; while (s.length < n) s += WORDS[rnd(WORDS.length)] + (rnd(9) ? ' ' : '\n'); return s.slice(0, n) }
const pick = <T,>(a: T[]) => a[rnd(a.length)]!
const SECS = SECRETS.map(([, , sec]) => sec).filter(s => s.length >= 8 && !/\s/.test(s)).slice(0, 40).concat(['password: Zq9Xk7WpBriefSec1'])
const at = (s: string, i: number, ins: string) => s.slice(0, i) + ins + s.slice(i)

type Case = [cls: string, brief: string]
const CASES: Case[] = []
const add = (cls: string, n: number, f: () => string) => { for (let i = 0; i < n; i++) CASES.push([cls, f()]) }
add('short (< 500)', 40, () => pick(['', 'list ', 'what ', 'Implement ', 'cat ', 'fix ']) + filler(rnd(480)) + pick(['', '?', ' git diff', ' ace-status']))
add('ends ? after 500', 30, () => pick(['what ', 'how ', 'why ', 'can you ', 'Implement ']) + filler(520 + rnd(2500)) + '?')
add('/ace-... after 500', 30, () => 'Implement ' + filler(520 + rnd(1500)) + pick([' /ace-search x ', ' ace-status', ' /ace-learn', ' /ace-patterns now', ' ace-search', ' /plugin ']) + filler(rnd(200)))
add('ends git diff', 20, () => 'Implement ' + filler(rnd(2000)) + pick([' git diff', '\ngit status', ' git log  ']))
add('starts list/show/ls/cat', 20, () => pick(['list ', 'show ', 'ls ', 'cat ', 'head ', 'view ']) + filler(rnd(3000)))
add('question word ... ?', 20, () => pick(['what ', 'how ', 'where ', 'when ', 'could you ']) + filler(rnd(3000)).replace(/\n/g, ' ') + '?')
add('workflow preamble', 20, () => 'Agent preamble. ' + filler(rnd(300)) + '\nThe computed task text follows:\n' + pick(['list ', 'what ', 'Fix ']) + filler(rnd(1500)) + pick(['', '?']))
add('secret across char 500', 60, () => { const sec = pick(SECS), b = pick(['what ', 'Implement ', 'list ']) + filler(1200) + pick(['', '?', ' git diff']); return at(b, 500 - 1 - rnd(sec.length - 1), ' ' + sec + ' ') })
add('secret before char 500', 60, () => { const sec = pick(SECS), b = pick(['what ', 'Implement ', 'how ']) + filler(500 + rnd(1500)).replace(/\n/g, ' ') + pick(['', '?', ' git diff']); return at(b, 5 + rnd(400), ' ' + sec + ' ') })
add('secret after char 500', 30, () => { const sec = pick(SECS), b = 'Implement ' + filler(600 + rnd(1500)) + pick(['', '?']); return at(b, 520 + rnd(60), ' ' + sec + ' ') })
add('plain long', 30, () => pick(['Implement ', 'Fix ', 'Review ']) + filler(500 + rnd(5000)))

test('gate decision property: the current code (via the host) vs the frozen 8.4.8 gate on sub-agent briefs; differences only where redaction touches the first 500', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const res: Record<string, { n: number; same: number; inputDiff: number; decisionDiff: number; other: number }> = {}
  const diffs: string[] = []
  for (let i = 0; i < CASES.length; i++) {
    const [cls, b] = CASES[i]!, id = `agent-${i + 1}`, substantial = i % 3 !== 2
    await spawn($, b)
    if (substantial) await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: id } as any)
    await done($, 'r', id)
    const row = h.rows().find((x: any) => x.event === 'learn_skipped' && x.agent_id === id)
    const got = row ? row.reason : 'none', want = oldGate(b, substantial)
    const r = res[cls] ??= { n: 0, same: 0, inputDiff: 0, decisionDiff: 0, other: 0 }
    const inDiff = oldInput(b) !== newInput(b)
    r.n++; if (got === want) r.same++; if (inDiff) r.inputDiff++
    if (got !== want) { r.decisionDiff++; if (!inDiff) r.other++; diffs.push(`${cls}: 8.4.8 ${want}, now ${got}`) }
  }
  console.log('gate property per class ' + JSON.stringify(res))
  for (const d of diffs) console.log('gate difference ' + d)
  // a decision may differ only where the gate input differs, and the input may differ only in a redaction class
  for (const [cls, r] of Object.entries(res)) {
    expect([cls, r.other]).toEqual([cls, 0])
    if (!cls.startsWith('secret ')) expect([cls, r.inputDiff, r.decisionDiff]).toEqual([cls, 0, 0])
  }
  expect(CASES.length).toBe(360)
})

// The one difference class, built on purpose: a secret before character 500 shrinks when redacted, so the 500-character window now
// reaches further into the brief; here it ends exactly on 'git diff', and the brief becomes trivial (the git rule reads the end of the window)
// (8.4.8 saw the raw secret, its window ended inside the brief). Redaction-shift only; the random corpus above hit none.
test('gate difference class (redaction shift), built on purpose: window end moves onto git diff after a redacted secret', async ($, on) => {
  const sec = SECS.find(s => !s.includes(':') && redact('x ' + s + ' y') === 'x [redacted] y' && s.length > 30)!
  const head = 'look about ' + sec + ' '
  const b = head + 'z'.repeat(491 - redact(head).length) + ' git diff and then fix the tokenizer branch in src/a.ts ' + 'and keep going '.repeat(20)
  expect([newInput(b).endsWith('git diff'), oldInput(b).endsWith('git diff'), oldInput(b) !== newInput(b)]).toEqual([true, false, true])
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, b)
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'r', 'agent-1')
  const row = h.rows().find((x: any) => x.event === 'learn_skipped' && x.agent_id === 'agent-1')
  expect([oldGate(b, true), row?.reason ?? 'none']).toEqual(['none', 'trivial_task'])
})
