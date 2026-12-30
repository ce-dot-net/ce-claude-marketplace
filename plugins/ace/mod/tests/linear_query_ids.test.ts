// lib/state.ts normalizeQuery and lib/evidence.ts parseUsedIds (trimQuotes), each against a frozen copy of the old code.
//  - normalizeQuery: the old lazy task-id pattern searched to the end from every opener without a closer (251 ms at 100k);
//  - trimQuotes: the old anchored pattern pair retried from every start inside a trailing run that a letter ends (16 s at 100k).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { expectLinear } from './timing.ts'
import { MISC, SPACES, differ, strings } from './slow_gen.ts'
import { normalizeQuery } from '../lib/state.ts'
import { parseUsedIds, trimQuotes } from '../lib/evidence.ts'
import { readMarks } from '../lib/marks.ts'

const oldNorm = (q: string) => String(q ?? '').replace(/<task-id>[\s\S]*?<\/task-id>/gi, ' ').split(/\s+/).filter(Boolean).join(' ').toLowerCase()
const oldTrim = (x: string) => x.replace(/^[`'"<\[(]+|[`'">\]).]+$/g, '')
function oldParse(text: string, injected: string[]): string[] {
  const m = /ACE_USED:\s*([^\n]*)/.exec(readMarks(text || ''))
  if (!m) return []
  const named = new Set(m[1]!.split(/[\s,;]+/).map(oldTrim).filter(Boolean))
  return injected.filter(id => named.has(id))
}
const QUERIES = ['fix the <task-id>a1</task-id> retry', '<TASK-ID>x</Task-Id> y', '<task-id>a<task-id>b</task-id>c</task-id>', '<task-id>open only', 'Plain Query  here',
  '<task-id></task-id>', '<task-\u212aid>x</task-id>', '<task-id>\u0130</task-id>']
const IDS = ['ctx-alpha', 'web-1', 'cpy-2', 'u-3']
const REPLIES = ['ACE_REVIEW: 50% | 1m | ok\nACE_USED: web-1, cpy-2', 'ACE_USED: `ctx-alpha`', 'ACE_USED: (web-1).', "ACE_USED: ['u-3']", 'ACE_USED: none', 'ACE_USED\\u003a ctx-alpha',
  'ACE_USED: <web-1>, "cpy-2";', 'ACE_USED: ))web-1((']

test('normalizeQuery: exactly the old text on test, generated and worst inputs', () => {
  const gen = strings(9, 700, ['<task-id>', '</task-id>', '<TASK-ID>', '</Task-id>', '<task-id', 'id', 'Query', 'x', ...SPACES, ...MISC])
  const all = [...QUERIES, ...gen, ...[1, 10, 100, 1000].flatMap(k => ['<task-id>'.repeat(k), '<task-id>'.repeat(k) + '</task-id>', 'a</task-id>'.repeat(k)])]
  expect(differ(all, oldNorm, normalizeQuery)).toEqual([])
  expect(all.length).toBeGreaterThan(700)
})

test('trimQuotes / parseUsedIds: exactly the old ids on test, generated and worst inputs', () => {
  const gen = strings(11, 700, ['`', "'", '"', '<', '>', '[', ']', '(', ')', '.', 'web-1', 'ctx-alpha', 'a', ...MISC])
  const toks = [...gen, ...[1, 10, 100, 1000].flatMap(k => [')'.repeat(k) + 'a', '('.repeat(k), "'".repeat(k), ')'.repeat(k)])]
  expect(differ(toks, oldTrim, trimQuotes)).toEqual([])
  const replies = [...REPLIES, ...strings(12, 400, ['ACE_USED:', ' ', ', ', ';', '\n', ...IDS, '`', '(', ')', '.', '"', '<', '>', ...SPACES])]
  expect(differ(replies, t => oldParse(t, IDS), t => parseUsedIds(t, IDS))).toEqual([])
  expect(toks.length + replies.length).toBeGreaterThan(1100)
})

test('normalizeQuery and parseUsedIds: linear on their worst inputs', () => {
  expectLinear(f => '<task-id>'.repeat(Math.floor(22_000 * f)), normalizeQuery, 'task-id opener repeated')
  expectLinear(f => 'ACE_USED: ' + ')'.repeat(Math.floor(200_000 * f)) + 'a', t => parseUsedIds(t, IDS), 'closing brackets then a letter')
})
