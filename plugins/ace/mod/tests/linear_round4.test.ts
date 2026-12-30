// Round 4 of the linear rewrites, each against a frozen copy of the old code (test shapes, generated, exhaustive, worst) with a growth test:
//  ui/status.ts minutesOf (learnLine, sessionTitle), lib/text.ts dropTrailingSlashes (trace base and subcommand token, the cwd walk, the action
//  trigger's roots, the update paths, the sink dir), lib/stale.ts dropEndMarks / dropLastToken (lessonNames, staleCheck).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { expectLinear } from './timing.ts'
import { MISC, SPACES, allStrings, differ, strings } from './slow_gen.ts'
import { learnLine, minutesOf, sessionTitle } from '../ui/status.ts'
import { dropTrailingSlashes } from '../lib/text.ts'
import { bashStep, summarizeAction } from '../lib/trace.ts'
import { dropEndMarks, dropLastToken, lessonNames } from '../lib/stale.ts'
import { num } from '../lib/pyjson.ts'

const oldMinutes = (t: string) => /(\d+)\s*m/.exec(t)?.[1] ?? null
function oldLearnLine(review: { quality_pct?: unknown; time_saved?: unknown } | null | undefined): string {
  let line = 'ACE \u00b7 learning sent'
  const pct = num(review?.quality_pct)
  if (pct !== undefined && Number.isFinite(pct)) line += ` \u00b7 ${pct}%`
  const m = /(\d+)\s*m/.exec(String(review?.time_saved ?? ''))
  if (m && Number(m[1]) > 0) line += ` \u00b7 ~${Number(m[1])}m saved`
  return line
}
const oldSlashes = (s: string) => s.replace(/\/+$/, '')
const oldEndMarks = (s: string) => s.replace(/[.!?]+$/, '')
const oldLastToken = (s: string) => s.replace(/\S+$/, '')
const TRIMS = ['a', ' ', '\n', '\u00a0', '\ufeff', '\ud83d', '\ude00', '\u2028', '\u0085', '\u180e']

test('minutesOf / learnLine / sessionTitle: exactly the old values (test shapes, generated, exhaustive, worst)', () => {
  const SHAPES = ['5m', '12 min', '30s', '1m30s', '0m', ' 4m ', '4\nm', '', 'm', '12', '007m']
  const ex = allStrings(['1', '22', ' ', '\n', 'm', 'x', '\u2028'], 5)
  const all = [...SHAPES, ...ex, ...strings(31, 400, ['1', '22', 'm', 'min', 's', ...SPACES, ...MISC]), ...[1, 10, 100, 1000].map(k => '1'.repeat(k) + 'x')]
  expect(differ(all, oldMinutes, minutesOf)).toEqual([])
  expect(differ(all, t => oldLearnLine({ quality_pct: 80, time_saved: t }), t => learnLine({ quality_pct: 80, time_saved: t }))).toEqual([])
  const pats = [{ domain: 'web-x', helpful: 30, confidence: 0.9, cumulative_v15_reward: 1 }, ...Array.from({ length: 4 }, () => ({ domain: 'web-x', confidence: 0.9 }))]
  const oldTitleRoi = (t: string) => { const m = /(\d+)\s*m/.exec(t.trim()); return m && Number(m[1]) > 0 ? ` \u00b7 +${m[1]}m` : '' }
  expect(differ(all, t => 'ACE ready \u00b7 web' + oldTitleRoi(t), t => sessionTitle(pats, { time_saved: t }))).toEqual([])
  expect(all.length).toBeGreaterThan(19000)
})

test('dropTrailingSlashes, dropEndMarks, dropLastToken: exactly the old trims (generated, exhaustive, worst)', () => {
  const sl = [...allStrings(['/', 'a', '//', '.', ' '], 6), ...strings(32, 300, ['/', 'a', ...MISC]), ...[1, 10, 100, 1000].map(k => 'a' + '/'.repeat(k) + 'x')]
  expect(differ(sl, oldSlashes, dropTrailingSlashes)).toEqual([])
  const em = [...allStrings(['.', '!', '?', 'a', ':', ' '], 6), ...[1, 10, 100, 1000].map(k => 'a' + '.'.repeat(k) + 'x')]
  expect(differ(em, oldEndMarks, dropEndMarks)).toEqual([])
  const lt = [...allStrings(TRIMS, 4), ...[1, 10, 100, 1000].map(k => 'x'.repeat(k) + ' ')]
  expect(differ(lt, oldLastToken, dropLastToken)).toEqual([])
  expect(sl.length + em.length + lt.length).toBeGreaterThan(80000)
})

test('round 4: linear on the old worst inputs, alone and through their callers', () => {
  expectLinear(f => '1'.repeat(Math.floor(200_000 * f)) + 'x', t => learnLine({ quality_pct: 80, time_saved: t }), 'learnLine: digit run')
  expectLinear(f => 'a' + '/'.repeat(Math.floor(200_000 * f)) + 'x', p => summarizeAction('Edit', { file_path: p }), 'summarizeAction: Edit path')
  expectLinear(f => 'git a' + '/'.repeat(Math.floor(100_000 * f)) + 'x', bashStep, 'bashStep: subcommand token')
  expectLinear(f => 'a' + '.'.repeat(Math.floor(200_000 * f)) + 'x', lessonNames, 'lessonNames: dots inside a chunk')
  expectLinear(f => 'x'.repeat(Math.floor(200_000 * f)) + ' ', dropLastToken, 'dropLastToken: token then one space')
})
