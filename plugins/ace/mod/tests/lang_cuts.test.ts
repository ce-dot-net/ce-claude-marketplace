// ACE mod suite: cuts of user / model text by code point, never by UTF-16 unit: no lone surrogate at a cut (lib/trace.ts summarizeAction /
// summarizeResult, handlers/action_trigger.ts actionQuery). Astral characters as Japanese and Chinese text uses them (𩸽 𠮷 𠀋), emoji; BMP
// scripts (Japanese, Chinese, Arabic, Hebrew, Hindi, Thai, Cyrillic) and ASCII keep their old cut. Synthetic strings only.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { summarizeAction, summarizeResult } from '../lib/trace.ts'
import { actionQuery } from '../handlers/action_trigger.ts'

const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/
const ASTRAL = ['𩸽', '𠮷', '𠀋', '😀']
const BMP: Record<string, string> = { ja: 'テスト', zh: '测试', ar: 'اختبار', he: 'בדיקה', hi: 'परीक्षण', th: 'ทดสอบ', ru: 'тест' }
const cpn = (s: string) => Array.from(s).length

// each cut: [label, make(text) -> output, the limit in code points, '...' appended at a cut]
const CUTS: [string, (t: string) => string, number, boolean][] = [
  ['Grep pattern', t => summarizeAction('Grep', { pattern: t }).slice('Searched for: '.length), 100, true],
  ['Glob pattern', t => summarizeAction('Glob', { pattern: t }).slice('Found files matching: '.length), 100, true],
  ['Task description', t => summarizeAction('Task', { description: t }).slice('Spawned task: '.length), 60, true],
  ['string result', t => summarizeResult('Read', t), 100, true],
  ['error text', t => summarizeResult('Bash', {}, true, undefined, t).slice('Error: '.length), 100, false],
  ['res.error', t => summarizeResult('Bash', { error: t }).slice('Error: '.length), 100, false],
  ['res.stderr', t => summarizeResult('Bash', { stderr: t }).slice('Stderr: '.length), 100, false],
  ['Bash stdout first line', t => summarizeResult('Bash', { stdout: t + '\nnext' }), 60, true],
]

test('C1: no cut leaves a lone surrogate; the limit counts code points', () => {
  for (const [label, run, n, dots] of CUTS) for (const ch of ASTRAL) for (const off of [0, 1]) {
    const t = 'a'.repeat(off) + ch.repeat(n * 2)
    const o = run(t)
    expect([label, ch, off, LONE.test(o)]).toEqual([label, ch, off, false])
    const body = dots ? o.slice(0, -3) : o
    expect([label, ch, off, cpn(body), o.endsWith('...')]).toEqual([label, ch, off, n, dots])
  }
})
test('C1: a text over the limit in units but not in code points is kept whole, without "..."', () => {
  for (const [label, run, n] of CUTS) {
    const t = '😀'.repeat(n)  // 2n units, n code points
    expect([label, run(t)]).toEqual([label, t])
  }
})
test('C1: ASCII and the BMP scripts keep their old cut (code point = unit)', () => {
  for (const [label, run, n, dots] of CUTS) {
    const d = dots ? '...' : ''
    expect([label, run('x'.repeat(n + 50))]).toEqual([label, 'x'.repeat(n) + d])
    expect([label, run('x'.repeat(n))]).toEqual([label, 'x'.repeat(n)])
    for (const [lang, w] of Object.entries(BMP)) {
      const t = w.repeat(Math.ceil((n + 5) / w.length))
      expect([label, lang, run(t)]).toEqual([label, lang, t.slice(0, n) + d])
    }
  }
})

test('S7: the action query is cut at 400 code points, never inside a surrogate pair', () => {
  const cwd = '/work/proj', home = '/home/u'
  for (const ch of ASTRAL) for (const off of [0, 1]) {
    const task = 'a'.repeat(off) + ch.repeat(500)
    const q = actionQuery({ tool: 'Read', file_path: '/work/proj/src/a.ts' }, cwd, task, home)!
    expect([ch, off, LONE.test(q), cpn(q)]).toEqual([ch, off, false, 400])
  }
  const ascii = actionQuery({ tool: 'Read', file_path: '/work/proj/src/a.ts' }, cwd, 'x'.repeat(600), home)!
  expect([ascii.length, ascii.startsWith('read src/a.ts x')]).toEqual([400, true])
  const ja = actionQuery({ tool: 'Edit', file_path: '/work/proj/b.ts' }, cwd, BMP.ja!.repeat(300), home)!
  expect(ja.length).toBe(400)
})
