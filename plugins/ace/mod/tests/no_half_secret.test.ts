// Redaction before every cut: a secret that straddles a length limit must not leave as an unmatched half
// (the search text, the local search row, the stored task, the follow-up text). Synthetic secrets only.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { PLACEHOLDER, host, spawn } from './helpers.ts'
import { searchRow } from '../io/log.ts'
import { mergeState, USER_PROMPT_MAX } from '../lib/state.ts'
import { humanPart } from '../lib/humanpart.ts'

const URL_A = 'https://user:Kq7Wd9P', URL_B = 'z2Lm4Xv8@example.org/x'   // one URL credential, cut after URL_A
const KEY_A = 'Zq9xT4mW8pL2vK7n', KEY_B = 'R3sB6yH1cF5jD0gA'               // one high-entropy key, cut after KEY_A
const HALVES = ['Kq7Wd9P', 'z2Lm4Xv8', KEY_A, KEY_B]
const fill = (n: number) => 'review the parser module carefully and '.repeat(Math.ceil(n / 39) + 1).slice(0, n - 1) + ' '
// the secret's first half ends exactly at code point `at`
const straddle = (at: number, a: string, b: string) => fill(at - a.length) + a + b + ' and report back'
const halvesIn = (s: string) => HALVES.filter(x => s.includes(x))
// a deterministic 360-char high-entropy run: redacted to a short marker, so text after it moves forward past a later cut
const RUN = Array.from({ length: 360 }, (_, i) => 'Aq7ZkP3xW9mR2tB5nL8vC4jH6yD1gF0s'[(i * 7 + (i >> 3)) % 32]).join('')

for (const [a, b] of [[URL_A, URL_B], [KEY_A, KEY_B]])
  test(`sub-agent search text: a secret across code point 500 (${a.slice(0, 6)}...) leaves no half`, async ($, on) => {
    const h = host(on, { search: () => ({ stdout: S8 }) })
    await spawn($, straddle(500, a, b))
    const stdin = h.searches().map((x: any) => String(x.stdin)).join('\n')
    expect(halvesIn(stdin)).toEqual([])
  })

for (const [a, b] of [[URL_A, URL_B], [KEY_A, KEY_B]])
  test(`late search text (first tool call of a run): a secret across code point 500 (${a.slice(0, 6)}...) leaves no half`, async ($, on) => {
    const h = host(on, { search: () => ({ stdout: S8 }) })
    await spawn($, PLACEHOLDER, { workflow: { runId: 'wf_x', agentIndex: 2 } })
    await $.turn.start({ text: straddle(500, a, b), turnId: 'w1', agentId: 'agent-1' } as any)
    await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'agent-1' } as any)
    expect(h.searches().length).toBe(2)
    expect(halvesIn(String(h.searches()[1]!.stdin))).toEqual([])
  })

test('search row: user_prompt and search_query hold no half of a secret across code point 400', () => {
  const raw = RUN + ' ' + straddle(400 - RUN.length - 1, URL_A, URL_B)
  const row = searchRow({ hook: 'UserPromptSubmit', sessionId: 's', userPrompt: raw, query: raw, returned: [], injected: [], projectId: 'p', agentType: 'main', cohort: 'c', hookMs: 1, nowIso: 'x' })
  expect([halvesIn(row.user_prompt), halvesIn(row.search_query)]).toEqual([[], []])
})

test('stored task text: a secret across the 200,000 code point store cap leaves no half', () => {
  const st = mergeState({}, { userPrompt: straddle(USER_PROMPT_MAX, URL_A, URL_B) } as any)
  expect(halvesIn(String(st.user_prompt).slice(-200))).toEqual([])
})

test('follow-up text (humanPart): a secret across the 200,000 code point input cap leaves no half', () => {
  const text = 'please look at this again ' + 'wort '.repeat(39_990)
  const at = USER_PROMPT_MAX - URL_A.length - [...text].length
  expect(halvesIn(humanPart(text + 'w '.repeat(at / 2) + URL_A + URL_B + ' danke'))).toEqual([])
})
