// context/resolve.ts originUrl / normalizeRemote: the origin url of the repository's own git config (up to 64 KiB) and its key. Two old patterns,
// frozen below, were quadratic on it: the url line pattern (2.4 s on one 60k line) and the slash trim of the path (2.1 s at 64k). The new code
// (urlValue, trimSlashes) must give exactly the old values, in linear time.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { expectLinear } from './timing.ts'
import { MISC, SPACES, differ, strings } from './slow_gen.ts'
import { normalizeRemote, originUrl, trimSlashes, urlValue } from '../context/resolve.ts'

const oldUrl = (s: string) => /^url\s*=\s*(.+)$/.exec(s)?.[1] ?? null
const oldTrim = (p: string) => p.replace(/^\/+|\/+$/g, '')
function oldOrigin(text: string | null): string | null {
  let section: string | null = null
  for (const line of (text ?? '').split(/\r?\n/)) {
    const s = line.trim()
    if (s.startsWith('[')) { section = s; continue }
    if (section === '[remote "origin"]') {
      const m = /^url\s*=\s*(.+)$/.exec(s)
      if (m) return m[1]!.trim()
    }
  }
  return null
}
const ALIAS_RE = /^(.+\.[a-z]+)-[A-Za-z0-9_-]+$/
function oldNormalize(url: string | null): string | null {
  if (!url) return null
  url = url.trim()
  let host: string, path: string
  const m = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/(.*)$/.exec(url)
  if (m) {
    const i = m[1]!.indexOf('/')
    const hostpart = i < 0 ? m[1]! : m[1]!.slice(0, i)
    path = i < 0 ? '' : m[1]!.slice(i + 1)
    host = hostpart.slice(hostpart.lastIndexOf('@') + 1)
  } else {
    const s = /^(?:[^@/]+@)?([^:/]+):(.+)$/.exec(url)
    if (!s) return null
    host = s[1]!; path = s[2]!
  }
  host = host.toLowerCase()
  const a = ALIAS_RE.exec(host)
  if (a) host = a[1]!
  path = oldTrim(path)
  if (path.endsWith('.git')) path = path.slice(0, -4)
  return host && path ? `${host}/${path}` : null
}
// the config texts and urls of context.test.ts, and the shapes around them
const CONFIGS = ['[core]\n[remote "origin"]\n\turl = git@github.com:acme/widget.git\n', '[remote "origin"]\n\turl = https://github.com/acme/widget.git\n',
  '[remote "origin"]\n\turl = git@github.com:victim/repo.git\n', '[remote "origin"]\r\n\turl=x\r\n', '[remote "upstream"]\n\turl = a:b\n[remote "origin"]\n url =  c:d  \n',
  '[remote "origin"]\nURL = a:b\n', '[remote "origin"]\nurl =\n', '[remote "origin"]\nurl = a\u2028b\n', '']
const URLS = ['git@github.com:acme/widget.git', 'https://github.com/acme/widget.git', 'ssh://git@host.xz:22//path/to/repo.git/', 'github.com-work:acme/x.git',
  'https://u@h/a//', 'h:/x', 'x', '', '/abs', 'a://', 'a:b\u2028', 'host.com-alias_1:p']

test('urlValue / originUrl: exactly the old url on test, generated and worst inputs', () => {
  const gen = strings(13, 600, ['url', 'URL', '=', ' = ', 'a:b', 'https://h/p', 'x', ...SPACES, ...MISC])
  const lines = [...gen, ...gen.map(s => 'url' + s), ...gen.map(s => 'url =' + s), ...[0, 1, 10, 100, 1000].flatMap(k => ['url =' + ' '.repeat(k) + 'x\u2028', 'url' + ' '.repeat(k) + '=' + ' '.repeat(k) + 'x', 'url =' + ' '.repeat(k)])]
  expect(differ(lines, oldUrl, urlValue)).toEqual([])
  const configs = [...CONFIGS, ...strings(14, 300, ['[remote "origin"]', '[core]', '\n', '\r\n', '\turl = ', 'url=', 'a:b', 'git@h:p.git', ' ', '\u2028', 'x'])]
  expect(differ(configs, oldOrigin, originUrl)).toEqual([])
  expect(lines.length + configs.length).toBeGreaterThan(2000)
})

test('trimSlashes / normalizeRemote: exactly the old key on test, generated and worst inputs', () => {
  const paths = [...strings(15, 600, ['/', '//', 'a', '.git', ...MISC]), ...[1, 10, 100, 1000].flatMap(k => ['x' + '/'.repeat(k) + 'x', '/'.repeat(k), '/'.repeat(k) + 'x' + '/'.repeat(k)])]
  expect(differ(paths, oldTrim, trimSlashes)).toEqual([])
  const urls = [...URLS, ...strings(16, 600, ['https://', 'ssh://', 'git@', '@', 'h.com', '-alias', ':', '/', '//', 'p', '.git', 'A', ...SPACES, ...MISC])]
  expect(differ(urls, oldNormalize, normalizeRemote)).toEqual([])
  expect(paths.length + urls.length).toBeGreaterThan(1200)
})

test('originUrl and normalizeRemote: linear on their worst config line and path (64 KiB, the reader cap)', () => {
  expectLinear(f => '[remote "origin"]\nurl =' + ' '.repeat(Math.floor(65_000 * f)) + 'x\u2028\n', originUrl, 'url line')
  expectLinear(f => 'https://h/x' + '/'.repeat(Math.floor(65_000 * f)) + 'x', normalizeRemote, 'slash run')
})
