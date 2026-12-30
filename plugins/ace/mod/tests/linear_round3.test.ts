// Seven more linear rewrites, each against a frozen copy of the old code on generated, exhaustive and worst inputs, with a growth test:
//  parseAceReview (timeSaved), stripFakeReply, parseDiffStat (statCount), the CLI version (versionTriple), stripApproved, the .env line's
//  trailing '=' (cutTrailingAssign) and acctHome's trailing slashes.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { expectLinear } from './timing.ts'
import { MISC, SPACES, allStrings, differ, strings } from './slow_gen.ts'
import { parseAceReview, timeSaved } from '../lib/evidence.ts'
import { readMarks } from '../lib/marks.ts'
import { stripFakeReply } from '../lib/rejection.ts'
import { parseDiffStat, statCount } from '../lib/trace.ts'
import { cliChecksTopology, versionTriple } from '../context/index.ts'
import { stripApproved } from '../lib/approved.ts'
import { cutTrailingAssign } from '../lib/redact.ts'
import { acctHome } from '../lib/sh.ts'

function oldReview(msg: string): { quality_pct: number; time_saved: string } | null {
  msg = readMarks(msg || '')
  const m = /ACE_REVIEW:\s*(\d+)/.exec(msg || '')
  if (!m) return null
  const t = /\d+m\d*s? saved|\d+s saved|\d+ ?min/.exec(msg)
  return { quality_pct: Number(m[1]), time_saved: t ? t[0].replace(' saved', '') : '' }
}
const oldFake = (t: string): string => {
  let prev = ''
  while (prev !== t) { prev = t; t = t.replace(/\{[^{}]*(label|confidence)[^{}]*\}/gi, '') }
  return t
}
function oldDiffStat(out: string) {
  const last = out.trim().split('\n').pop() ?? ''
  const g = (r: RegExp) => { const m = r.exec(last); return m ? Number(m[1]) : 0 }
  return { insertions: g(/(\d+)\s+insertions?\(\+\)/), deletions: g(/(\d+)\s+deletions?\(-\)/) }
}
const TOPOLOGY_CLI = [4, 4, 2]
function oldTopology(version: string | null | undefined): boolean {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(version ?? ''))
  if (!m) return false
  const v = m.slice(1).map(Number)
  const i = v.findIndex((x, k) => x !== TOPOLOGY_CLI[k])
  return i < 0 || v[i]! > TOPOLOGY_CLI[i]!
}
const oldVersion = (t: string) => /\d+\.\d+\.\d+/.exec(t)?.[0] ?? null
function oldApproved(args: string): { args: string, approved: boolean } {
  const toks = [...args.matchAll(/\S+/g)]
  const at = toks.findIndex((m, i) => m[0] === '--approved'
    && (i === 0 || i === toks.length - 1 || toks[i - 1]![0].startsWith('--') || toks[i + 1]![0].startsWith('--')))
  if (at < 0) return { args, approved: false }
  const m = toks[at]!, from = m.index!, to = from + m[0].length
  const head = args.slice(0, from).replace(/\s+$/, ''), tail = args.slice(to)
  return { args: (head ? head + tail : tail.replace(/^\s+/, '')).replace(/\s+$/, ''), approved: true }
}
const oldAssign = (s: string) => s.replace(/[ \t]*=[ \t]*$/, '')
function oldAcct(line: string): string | null {
  const f = String(line ?? '').split('\n')[0]!.trim().split(':')
  const h = f.length >= 10 ? f[8] : f.length >= 7 ? f[5] : undefined
  return h && h.startsWith('/') && !h.split('/').includes('..') ? h.replace(/\/+$/, '') || null : null
}

test('parseAceReview / timeSaved: exactly the old values (test shapes, generated, exhaustive, worst)', () => {
  const SHAPES = ['ACE_REVIEW: 80% | 2m saved | ok', 'ACE_REVIEW: 50% | 1m30s saved | x', 'ACE_REVIEW: 10% | 45s saved', 'ACE_REVIEW: 5% | 3 min', 'ACE_REVIEW: 5% | 3min',
    'ACE_REVIEW: 70%', 'ACE_REVIEW:   9 | 12m5 saved', 'no review', 'ACE_REVIEW\uff1a 80\uff05 | 2m saved']
  const P = ['1', '22', 'm', 's', ' saved', ' ', 'min', 'x']
  const ex = allStrings(P, 5)
  expect(differ(ex, s => { const t = /\d+m\d*s? saved|\d+s saved|\d+ ?min/.exec(s); return t ? t[0] : null }, timeSaved)).toEqual([])
  const gen = strings(21, 500, [...P, 'ACE_REVIEW:', '%', '|', ...SPACES, ...MISC])
  const all = [...SHAPES, ...gen, ...ex.map(s => 'ACE_REVIEW: 50% | ' + s), ...[1, 10, 100, 1000].map(k => 'ACE_REVIEW: 50 ' + '1'.repeat(k) + 'x')]
  expect(differ(all, oldReview, parseAceReview)).toEqual([])
  expect(ex.length + all.length).toBeGreaterThan(75000)
})

test('stripFakeReply: exactly the old fixed point (test shapes, generated, exhaustive, worst)', () => {
  const SHAPES = ['ok {"label": "reject", "confidence": 0.9} done', '{"a": {"label": 1}}', '{lab{x}el}', '{lab{label}el}', '{{label}', '{label}}', '}{label}{', '{LaBeL}', '{CONFIDENCE: 1}']
  const P = ['{', '}', 'label', 'LABEL', 'confidence', 'lab', 'el', 'x']
  const ex = allStrings(P, 5)
  const gen = strings(22, 500, [...P, '"', ':', ...SPACES, ...MISC])
  const all = [...SHAPES, ...ex, ...gen, ...[1, 10, 100].flatMap(k => ['{' + 'label '.repeat(k), '{'.repeat(k) + 'label' + '}'.repeat(k), '{lab'.repeat(k) + 'el}'.repeat(k)])]
  expect(differ(all, oldFake, stripFakeReply)).toEqual([])
  expect(all.length).toBeGreaterThan(37000)
})

test('parseDiffStat / statCount: exactly the old counts (test shapes, generated, exhaustive, worst)', () => {
  const SHAPES = [' 3 files changed, 12 insertions(+), 4 deletions(-)', ' 1 file changed, 1 insertion(+)', ' 1 file changed, 2 deletions(-)', 'a | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)\n', '']
  const P = ['1', '22', ' ', '\n', 'insertion', 's', '(+)', 'deletion', '(-)']
  const ex = allStrings(P, 4)
  const gen = strings(23, 500, [...P, ',', 'files changed', ...SPACES, ...MISC])
  const all = [...SHAPES, ...ex, ...gen, ...[1, 10, 100, 1000].map(k => '1'.repeat(k) + 'x')]
  expect(differ(all, oldDiffStat, parseDiffStat)).toEqual([])
  expect(all.length).toBeGreaterThan(7800)
})

test('versionTriple: exactly the old version and topology answer (test shapes, generated, exhaustive, worst)', () => {
  const SHAPES = ['4.4.2', 'ace-cli 4.4.1\n', 'v4.10.0-beta', '4.4', '4.4.2.1', '1.2.3 and 4.5.6', '', '..1.2.3']
  const P = ['1', '22', '4', '.', 'x', 'v', ' ']
  const ex = allStrings(P, 5)
  const gen = strings(24, 500, [...P, '-', '\n', ...MISC])
  const all = [...SHAPES, ...ex, ...gen, ...[1, 10, 100, 1000].map(k => '1'.repeat(k) + 'x')]
  expect(differ(all, oldVersion, s => versionTriple(s)?.[0] ?? null)).toEqual([])
  expect(differ(all, oldTopology, cliChecksTopology)).toEqual([])
  expect(all.length).toBeGreaterThan(19000)
})

test('stripApproved, cutTrailingAssign, acctHome: exactly the old values (test shapes, generated, exhaustive, worst)', () => {
  const ARGS = ['', '--approved', 'always pin the CLI --approved', '--approved docs-only', '--mode docs-only --approved --days-back 30', 'say use --approved here', 'a\nb --approved', '  --approved  ']
  const ex = allStrings(['--approved', ' ', '\n', 'a', '--x', '"', '\u00a0'], 5)
  expect(differ([...ARGS, ...ex, ...strings(25, 400, ['--approved', '--x', 'a', ...SPACES, ...MISC])], oldApproved, stripApproved)).toEqual([])
  const assigns = [...allStrings([' ', '\t', '=', 'a', '==', '\n'], 6), ...[1, 10, 100, 1000].map(k => 'A' + ' '.repeat(k) + 'x'), 'API_KEY =', 'API_KEY\t= \t']
  expect(differ(assigns, oldAssign, cutTrailingAssign)).toEqual([])
  const PW = ['root:x:0:0:root:/root:/bin/sh', 'u:*:501:20::0:0:User:/Users/u:/bin/zsh', 'u:x:1:1::/home/u//:/bin/sh', 'u:x:1:1::/a/../b:/bin/sh', 'u:x:1:1:://:/bin/sh', '']
  const homes = [...PW, ...allStrings(['n', ':', '/', '//', '..', 'h', '\n'], 5).map(s => 'u:x:1:1::' + s), ...allStrings([':', '/', 'h'], 7)]
  expect(differ(homes, oldAcct, acctHome)).toEqual([])
  expect(ex.length + assigns.length + homes.length).toBeGreaterThan(60000)
})

test('round 3: each rewrite is linear on its old worst input', () => {
  expectLinear(f => 'ACE_REVIEW: 50 ' + '1'.repeat(Math.floor(200_000 * f)) + 'x', parseAceReview, 'parseAceReview: digit run')
  expectLinear(f => '{' + 'label '.repeat(Math.floor(30_000 * f)), stripFakeReply, 'stripFakeReply: { and label repeated')
  expectLinear(f => { const k = Math.floor(15_000 * f); return '{label'.repeat(k) + '}'.repeat(k) }, stripFakeReply, 'stripFakeReply: one level cut per old round')
  expectLinear(f => '1'.repeat(Math.floor(200_000 * f)) + 'x', parseDiffStat, 'parseDiffStat: digit run')
  expectLinear(f => '1'.repeat(Math.floor(200_000 * f)) + 'x', cliChecksTopology, 'version: digit run')
  // blind to a revert in bun: its non-global replace of a trailing-whitespace pattern has a fast path (the quadratic shows through exec/test and in
  // node). The guard against a revert is the source test's literal list (tests/test_slow_patterns_source.py, lib/approved.ts).
  expectLinear(f => ' '.repeat(Math.floor(200_000 * f)) + 'a --approved', stripApproved, 'stripApproved')
  expectLinear(f => 'A' + ' '.repeat(Math.floor(200_000 * f)) + 'x', cutTrailingAssign, 'cutTrailingAssign')
  expectLinear(f => 'u:x:1:1::/' + '/'.repeat(Math.floor(200_000 * f)) + 'a:/bin/sh', acctHome, 'acctHome')
})
