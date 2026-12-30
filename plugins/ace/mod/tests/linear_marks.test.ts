// lib/redact.ts dropMarks, behind redactedEmpty (spot: only marks left?) and lib/paste.ts hasWords (with the pasted-block mark). The old mark patterns
// below scanned their label class to the end again from every '[redacted:' (1.75 s at 100k); dropMarks must give exactly their text.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { expectLinear } from './timing.ts'
import { MISC, SPACES, differ, strings } from './slow_gen.ts'
import { dropMarks, redactedEmpty } from '../lib/redact.ts'

const OLD_RED = /\[redacted(?::[^\]\s]*)?\]/g, OLD_MARKS = /\[(?:redacted(?::[^\]\s]*)?|pasted block, \d+ chars)\]/g
const oldEmpty = (raw: unknown, red: unknown): boolean => red !== raw && !/[\p{L}\p{N}]/u.test(String(red ?? '').replace(OLD_RED, ' '))
const FROM_TESTS = ['[redacted]', '[redacted:api_key]', 'key [redacted:aws.secret] ok', '[redacted:a b]', '[redacted:]', '[redacted', '[Redacted]', '[[redacted]]',
  '[pasted block, 123 chars]', '[pasted block, chars]', '[pasted block, 12 chars', 'a [redacted:x[redacted]] b', '[redacted:x\u00a0y]', '[redacted:x\u200b]']

test('dropMarks: exactly the old mark replace (both mark sets) and redactedEmpty on test, generated and worst inputs', () => {
  const gen = strings(6, 800, ['[redacted', '[redacted]', '[redacted:', ':', 'label', ']', '[', '[pasted block, ', '12', ' chars]', ' chars', 'x', '9', ...SPACES, ...MISC])
  const all = [...FROM_TESTS, ...gen, ...[1, 10, 100, 1000].flatMap(k => ['[redacted:'.repeat(k), '[redacted:'.repeat(k) + ']', '[redacted:'.repeat(k) + ' x', '[pasted block, '.repeat(k) + '1 chars]'])]
  expect(differ(all, s => s.replace(OLD_RED, ' '), s => dropMarks(s))).toEqual([])
  expect(differ(all, s => s.replace(OLD_MARKS, ' '), s => dropMarks(s, true))).toEqual([])
  expect(differ(all, s => oldEmpty(null, s), s => redactedEmpty(null, s))).toEqual([])
  expect(differ(all, s => oldEmpty(s, s), s => redactedEmpty(s, s))).toEqual([])
  expect(all.length).toBeGreaterThan(800)
})

test('dropMarks / redactedEmpty: linear on the mark opening repeated', () => {
  expectLinear(f => '[redacted:'.repeat(Math.floor(20_000 * f)), s => redactedEmpty(null, s), 'redactedEmpty')
  expectLinear(f => '[redacted:'.repeat(Math.floor(20_000 * f)), s => dropMarks(s, true), 'dropMarks pasted')
})
