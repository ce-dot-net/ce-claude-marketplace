// 8.4.38: the <HOME> masking (the server's forms from 5.15.237: lib/home.ts), after the secret rules, wherever text leaves (redact / redactSafe /
// deepRedact / cleanName / cleanText). Names and values are invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { deepRedact, redact, redactSafe } from '../lib/redact.ts'
import { cleanName, cleanText } from '../lib/clean.ts'
import { maskHome } from '../lib/home.ts'

const V = 'Wq2Zm8Xt5Vb1'
const MASKED: [string, string][] = [
  ['/Users/jdoe/repos/app/x.ts', '<HOME>/repos/app/x.ts'],
  ['cd /home/jdoe && ls', 'cd <HOME> && ls'],
  ['{"p": "\\/Users\\/jdoe\\/x.ts"}', '{"p": "<HOME>\\/x.ts"}'],
  ['C:\\Users\\jdoe\\x.ts', '<HOME>\\x.ts'],
  ['{"p": "C:\\\\Users\\\\jdoe\\\\x.ts"}', '{"p": "<HOME>\\\\x.ts"}'],
  ['C:/Users/jdoe/x.ts', '<HOME>/x.ts'],
  ['C:\\Users\\Jane Doe\\Documents\\a.txt', '<HOME>\\Documents\\a.txt'],
  ['dir C:\\Users\\Jane Doe', 'dir <HOME> Doe'],
  ['/Users/Jane Doe/x', '<HOME>/x'],
  ['~/.claude/projects/-Users-jdoe-repos-app/s.jsonl', '~/.claude/projects/<HOME>-repos-app/s.jsonl'],
  ['-Users-jane-doe-repos-app', '<HOME>-repos-app'],
  ['-Users-jdoe--claude', '<HOME>--claude'],
  ['C--Users-jdoe-Documents-x', '<HOME>-Documents-x'],
  ['/x/-home-jdoe-src-app', '/x/<HOME>-src-app'],
  ['path=%2FUsers%2Fjdoe%2Fx', 'path=<HOME>%2Fx'],
  ['file:///Users/jdoe/x.ts', 'file://<HOME>/x.ts'],
  ['http://localhost:5173/@fs/Users/jdoe/app/x.ts', 'http://localhost:5173/@fs<HOME>/app/x.ts'],
  ['https://example.com/Users/jdoe/x', 'https://example.com<HOME>/x'],
  ['https://example.com/a?next=/home/jdoe/x', 'https://example.com/a?next=<HOME>/x'],
  ['gcc -I/home/jdoe/inc -c a.c', 'gcc -I<HOME>/inc -c a.c'],
  ['/mnt/c/Users/jdoe/x', '/mnt/c<HOME>/x'],
  ['/cygdrive/c/Users/jdoe/x', '/cygdrive/c<HOME>/x'],
  ['/Volumes/Backup/Users/jdoe/x', '/Volumes/Backup<HOME>/x'],
  ['/System/Volumes/Data/Users/jdoe/x', '/System/Volumes/Data<HOME>/x'],
  ['/var/home/jdoe/x', '/var<HOME>/x'],
  ['/data/home/jdoe/x', '/data<HOME>/x'],
  ['--- a/home/jdoe/x.ts\n+++ b/home/jdoe/x.ts', '--- a<HOME>/x.ts\n+++ b<HOME>/x.ts'],
  ['/home/dev/repos/github_com/ce-dot-net/ce-claude-marketplace/plugins/ace/mod/lib/trace.ts', '<HOME>/repos/github_com/ce-dot-net/ce-claude-marketplace/plugins/ace/mod/lib/trace.ts'],
]
const KEPT = ['/home/ubuntu/x', '/Users/Shared/x', 'C:\\Users\\Public\\x', 'C:\\Users\\Default User\\x', 'C:\\Users\\All Users\\x', '/home/runner/work/a',
  '/home/RunnerAdmin/x', '/home/ec2-user/x', '/home/vagrant/x', '/home/linuxbrew/.linuxbrew', '/home/circleci/project', '/home/vscode/x', '/home/node/app',
  '/Users/default/x', '-Users-Shared-repos-x',
  // named limits and no home at all
  '\\\\srv\\Users\\jdoe\\x', '~jdoe/x', '-home-jdoe-foo-bar', 'src/home/jdoe/x', '/home', 'https://example.com/docs/home/intro', 'see $HOME/x and /Users/$USER/x']

test('<HOME>: the server forms are masked', () => {
  for (const [t, want] of MASKED) expect([t, maskHome(t)]).toEqual([t, want])
})
test('<HOME>: system accounts (compared lower-case), the named limits and non-home paths stay', () => {
  for (const t of KEPT) expect([t, maskHome(t)]).toEqual([t, t])
})
test('<HOME>: a second masking changes nothing', () => {
  for (const [t] of MASKED) expect([t, maskHome(maskHome(t))]).toEqual([t, maskHome(t)])
})
test('<HOME> runs after the secret rules, in every outgoing path (redact, redactSafe, deepRedact, cleanName, cleanText)', () => {
  expect(redact('password=/Users/jdoe/x')).not.toContain('jdoe')
  for (const t of [`cat /Users/jdoe/secrets/${V}.txt`, `cat /Users/jdoe/src/token/${V}.txt`]) expect([t, /jdoe|Wq2Zm8/.test(redact(t))]).toEqual([t, false])
  expect(redactSafe('open /home/jdoe/app/a.ts')).toBe('open <HOME>/app/a.ts')
  expect(redactSafe('open /home/jdoe/app/\x1b[0ma.ts')).not.toContain('jdoe')
  expect(deepRedact({ file_path: '/Users/jdoe/a.ts', n: ['C:\\Users\\jdoe\\b.ts'] })).toEqual({ file_path: '<HOME>/a.ts', n: ['<HOME>\\b.ts'] })
  expect(cleanName('/Users/jdoe/src/token/index.ts')).toBe('<HOME>/src/token/index.ts')
  expect(/jdoe|Wq2Zm8/.test(cleanName(`/Users/jdoe/keys/${V}.ts`))).toBe(false)
  // a masked home is no hidden secret: a path setting is not refused as one
  expect(cleanText('/Users/jdoe/repos/app')).toEqual({ text: '<HOME>/repos/app', hidden: 0 })
  expect(cleanText(`/Users/jdoe/token=${V}`)?.hidden).toBeGreaterThan(0)
})
