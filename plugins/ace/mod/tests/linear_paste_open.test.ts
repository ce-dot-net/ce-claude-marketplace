// lib/paste.ts OPEN: the opening paste tag that oneBlock / shapeTask look for in the whole prompt. The old pattern below retried the search for the
// tag's end at every split of the whitespace run after an unclosed tag (7.8 s at 50k); the new one must find exactly the same matches.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { expectLinear } from './timing.ts'
import { MISC, SPACES, differ, strings } from './slow_gen.ts'
import { pasteOpens, shapeTask } from '../lib/paste.ts'

const OLD_OPEN = /<pasted_content\s+(?:[^<>]*>|(?=[^\s>/]))/gi
const matches = (rx: RegExp) => (s: string) => [[...s.matchAll(rx)].map(m => [m.index, m[0]]), s.match(rx)?.length ?? 0]
const O = (id: string) => `<pasted_content id="${id}">`, C = (id: string) => `</pasted_content id="${id}">`
const PROSE = 'I think we should wait with the release until the server team has confirmed the new field today.'
// shapes of paste.test.ts and around them
const FROM_TESTS = [`${O('1')}${PROSE} password:${C('1')} hunter2secretX`, `ab ${O('123456')}${PROSE}${C('123456')}`, 'the </pasted_content id="9"> tag',
  '<pasted_content id="1"', '<pasted_content >', '<pasted_content /x', '<PASTED_CONTENT\tid=2>', '<pasted_content\n\n', '<pasted_content x<y>', '<pasted_content']

test('OPEN: exactly the old matches on test, generated and worst inputs', () => {
  const gen = strings(3, 500, ['<pasted_content', '<PASTED_content', '</pasted_content', ' id="1"', '>', '<', '/', 'x', ...SPACES, ...MISC])
  const all = [...FROM_TESTS, ...gen, ...gen.map(s => '<pasted_content' + s), ...[1, 10, 100, 1000].flatMap(k => ['<pasted_content' + ' '.repeat(k), '<pasted_content' + ' '.repeat(k) + 'x', ('<pasted_content' + ' '.repeat(k)).repeat(3)])]
  expect(differ(all, matches(OLD_OPEN), s => { const o = pasteOpens(s); return [o.map(m => [m.index, m[0]]), o.length] })).toEqual([])
  expect(all.length).toBeGreaterThan(1000)
})

test('OPEN: linear on an unclosed tag followed by spaces, alone and through shapeTask', () => {
  expectLinear(f => '<pasted_content' + ' '.repeat(Math.floor(100_000 * f)), s => pasteOpens(s).length, 'OPEN')
  expectLinear(f => `${PROSE} <pasted_content x> <pasted_content` + ' '.repeat(Math.floor(100_000 * f)), s => shapeTask(s, 8000), 'shapeTask')
})
