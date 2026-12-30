// io/usermsg.ts lastParagraphs: the end of the newest main answer (any length). Its first step dropped trailing whitespace with the old pattern
// below, which retried from every start inside a whitespace run that a letter ends (node 16.4 s at 100k; in bun through exec/test); trimEnd must give
// exactly its value.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { expectLinear } from './timing.ts'
import { MISC, SPACES, differ, strings } from './slow_gen.ts'
import { lastParagraphs } from '../io/usermsg.ts'

const oldStrip = (s: string) => s.replace(/\s+$/, '')
const newStrip = (s: string) => s.trimEnd()
// shapes of task_answer_end.test.ts (small copies) and around them
const FROM_TESTS = ['A short paragraph.\n\nFinal words here.\n\n', 'Final words here.', '\nPasswort lautet:\n\n\n\nHund7Katze', 'last line\n', 'p1\n\np2\n\n \t\n',
  'The very end.  \u3000', '\ufeff', ' \u0085', 'x\u180e', 'x\u200b', '']

test('answer end: trimEnd is exactly the old trailing-whitespace strip on test, generated and worst inputs', () => {
  const all = [...FROM_TESTS, ...strings(1, 600, [...SPACES, ...SPACES, ...MISC, 'word', '\n\n']),
    ...[0, 1, 10, 100, 1000].flatMap(k => [' '.repeat(k) + 'a', 'a' + ' \n\t'.repeat(k), ' '.repeat(k)])]
  expect(differ(all, oldStrip, newStrip)).toEqual([])
  expect(all.length).toBeGreaterThan(600)
})

// blind to a revert in bun: its non-global replace of a trailing-whitespace pattern has a fast path (the quadratic shows through exec/test and in
// node). The guard against a revert is the source test's literal list (tests/test_slow_patterns_source.py, io/usermsg.ts).
test('answer end: lastParagraphs is linear on one long whitespace run then a letter', () => {
  expectLinear(f => ' '.repeat(Math.floor(200_000 * f)) + 'a', lastParagraphs, 'spaces then a letter')
  expectLinear(f => ' \t\n'.repeat(Math.floor(70_000 * f)) + 'a', lastParagraphs, 'mixed whitespace then a letter')
})
