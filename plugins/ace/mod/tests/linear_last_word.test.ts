// lib/humanpart.ts dropLastWord: a prompt cut at 200,000 code points loses the word at the cut. The old pattern below scanned from every start of a
// long token that whitespace follows to that whitespace (bun 5.65 s at 100k); the scan from the end must give exactly its value.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { expectLinear } from './timing.ts'
import { MISC, SPACES, differ, strings } from './slow_gen.ts'
import { dropLastWord, extractHuman } from '../lib/humanpart.ts'

const oldDrop = (s: string) => s.replace(/\S+$/, '')
// cut shapes of humanpart.test.ts (small copies) and around them
const FROM_TESTS = ['a ' + 'b'.repeat(50), 'bitte schau ' + 'wort '.repeat(20), 'ab '.repeat(20) + 'x', 'x '.repeat(40), 'word', 'word ', ' ', '']

test('dropLastWord: exactly the old trailing-token strip on test, generated and worst inputs', () => {
  const all = [...FROM_TESTS, ...strings(2, 600, [...SPACES, ...MISC, 'word', 'x'.repeat(30)]), ...[0, 1, 10, 100, 1000].flatMap(k => ['x'.repeat(k), 'a ' + 'x'.repeat(k), 'x'.repeat(k) + ' '])]
  expect(differ(all, oldDrop, dropLastWord)).toEqual([])
  expect(all.length).toBeGreaterThan(600)
})

test('dropLastWord: linear on one very long token; extractHuman drops the cut token of a 200,001-character one', () => {
  expectLinear(f => 'x'.repeat(Math.floor(200_000 * f)), dropLastWord, 'one long token')
  expectLinear(f => 'x'.repeat(Math.floor(200_000 * f)) + ' ', dropLastWord, 'a long token, then one space (the old worst)')
  expectLinear(f => 'x'.repeat(Math.floor(199_000 * f)) + ' ' + 'y'.repeat(200_001), extractHuman, 'extractHuman: long token, space, a token cut at the cap')
  expect(extractHuman('x'.repeat(200_001))).toBe('')
})
