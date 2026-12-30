// Small EXHAUSTIVE old-against-new tests of the thirteen linear rewrites (the eleven of the 2026-12-30 survey and the two of the git config): every
// string of up to 4 to 6 pieces over an alphabet chosen per spot (its tokens, whitespace of every kind, look-alikes). The old code is a frozen copy;
// the random and growth halves live in linear_*.test.ts. No timing here.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { allStrings, differ } from './slow_gen.ts'
import { gitdirOf, normalizeRemote, trimSlashes, urlValue } from '../context/resolve.ts'
import { dropLastWord } from '../lib/humanpart.ts'
import { pasteOpens } from '../lib/paste.ts'
import { stripMachineWrapper } from '../lib/text.ts'
import { caveatLine, clean } from '../lib/trace.ts'
import { dropMarks, redactedEmpty } from '../lib/redact.ts'
import { normalizeQuery } from '../lib/state.ts'
import { trimQuotes } from '../lib/evidence.ts'

const TRIMS = ['a', ' ', '\n', '\u00a0', '\ufeff', '\ud83d', '\ude00', '\u2028', '\u0085', '\u180e']
const check = (pieces: string[], n: number, old: (s: string) => unknown, now: (s: string) => unknown, min: number) => {
  const all = allStrings(pieces, n)
  expect(differ(all, old, now)).toEqual([])
  expect(all.length).toBeGreaterThanOrEqual(min)
}

test('exhaustive: gitdirOf (8 pieces, up to 5)', () => {
  check(['g', 'gitdir:', ' ', '\n', '\r', '\u2028', 'a', '\ufeff'], 5, s => /^\s*gitdir:\s*(.+?)\s*$/.exec(s)?.[1] ?? null, gitdirOf, 37449)
})
test('exhaustive: trimEnd and dropLastWord (10 pieces, up to 4)', () => {
  check(TRIMS, 4, s => s.replace(/\s+$/, ''), s => s.trimEnd(), 11111)
  check(TRIMS, 4, s => s.replace(/\S+$/, ''), dropLastWord, 11111)
})
test('exhaustive: OPEN (8 pieces, up to 5)', () => {
  const OLD = /<pasted_content\s+(?:[^<>]*>|(?=[^\s>/]))/gi
  check(['<pasted_content', '<PASTED_CONTENT', ' ', '\n', '>', '/', '<', 'a'], 5, s => [...s.matchAll(OLD)].map(m => [m.index, m[0]]), s => pasteOpens(s).map(m => [m.index, m[0]]), 37449)
})
test('exhaustive: stripMachineWrapper (8 pieces, up to 5)', () => {
  const old = (t: string) => t.replace(/<\/?(?:cross-session-message|agent-message|task-notification)\b[^>]*>/gi, ' ').replace(/^\s*\[system notification[^\]]*\]/i, ' ').trim()
  check(['<agent-message', '</task-notification', '<CROSS-SESSION-MESSAGE', '>', '<', '\u212a', 's', ' '], 5, old, stripMachineWrapper, 37449)
})
test('exhaustive: caveatLine (8 pieces, up to 5)', () => {
  check(['caveat:', 'messages below were generated', ' ', '\n', '\r', '\u2028', 'x', 'CAVEAT:'], 5, s => /caveat:.*messages below were generated/i.test(s), caveatLine, 37449)
})
test('exhaustive: dropMarks and redactedEmpty (8 and 7 pieces, up to 5)', () => {
  const RED = /\[redacted(?::[^\]\s]*)?\]/g, MARKS = /\[(?:redacted(?::[^\]\s]*)?|pasted block, \d+ chars)\]/g
  const P = ['[', ']', 'redacted', ':', 'x', ' ', '[redacted]', '[redacted:']
  check(P, 5, s => s.replace(RED, ' '), s => dropMarks(s), 37449)
  check(P, 5, s => s.replace(MARKS, ' '), s => dropMarks(s, true), 37449)
  check(P, 5, s => !/[\p{L}\p{N}]/u.test(s.replace(RED, ' ')), s => redactedEmpty(null, s), 37449)
  check(['[', 'pasted block, ', '1', '22', ' chars]', ']', 'x'], 5, s => s.replace(MARKS, ' '), s => dropMarks(s, true), 19608)
})
test('exhaustive: normalizeQuery (8 pieces, up to 5)', () => {
  const old = (q: string) => q.replace(/<task-id>[\s\S]*?<\/task-id>/gi, ' ').split(/\s+/).filter(Boolean).join(' ').toLowerCase()
  check(['<task-id>', '</task-id>', '<TASK-ID>', '</Task-Id>', '\u0130', '<task-id', '>', 'x'], 5, old, normalizeQuery, 37449)
})
test('exhaustive: clean (6 pieces, up to 6) and trimQuotes (11 pieces, up to 4)', () => {
  const pyStrip = (x: string, chars: string) => { let a = 0, b = x.length; while (a < b && chars.includes(x[a]!)) a++; while (b > a && chars.includes(x[b - 1]!)) b--; return x.slice(a, b) }
  const count = (x: string, c: string) => x.split(c).length - 1
  const oldClean = (x: string) => {
    x = pyStrip(x.replace(/["']/g, ''), '{}')
    while (x.endsWith(')') && count(x, ')') > count(x, '(')) x = x.slice(0, -1)
    while (x.startsWith('(') && count(x, '(') > count(x, ')')) x = x.slice(1)
    return x
  }
  check(['(', ')', 'a', '{', '}', '"'], 6, oldClean, clean, 55987)
  check(['`', "'", '"', '<', '[', '(', '>', ']', ')', '.', 'a'], 4, x => x.replace(/^[`'"<\[(]+|[`'">\]).]+$/g, ''), trimQuotes, 16105)
})
test('exhaustive: urlValue, trimSlashes and normalizeRemote (8, 4 and 8 pieces)', () => {
  check(['url', '=', ' ', '\t', '\u2028', 'x', '\r', 'URL'], 5, s => /^url\s*=\s*(.+)$/.exec(s)?.[1] ?? null, urlValue, 37449)
  check(['/', 'a', '//', '.'], 6, p => p.replace(/^\/+|\/+$/g, ''), trimSlashes, 5461)
  const oldNorm = (url: string) => {
    if (!url) return null
    url = url.trim()
    let host: string, path: string
    const m = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/(.*)$/.exec(url)
    if (m) { const i = m[1]!.indexOf('/'); const hp = i < 0 ? m[1]! : m[1]!.slice(0, i); path = i < 0 ? '' : m[1]!.slice(i + 1); host = hp.slice(hp.lastIndexOf('@') + 1) }
    else { const s = /^(?:[^@/]+@)?([^:/]+):(.+)$/.exec(url); if (!s) return null; host = s[1]!; path = s[2]! }
    host = host.toLowerCase()
    const a = /^(.+\.[a-z]+)-[A-Za-z0-9_-]+$/.exec(host)
    if (a) host = a[1]!
    path = path.replace(/^\/+|\/+$/g, '')
    if (path.endsWith('.git')) path = path.slice(0, -4)
    return host && path ? `${host}/${path}` : null
  }
  check(['h', ':', '/', '@', '.git', '-a', 's://', ' '], 5, oldNorm, normalizeRemote, 37449)
})
