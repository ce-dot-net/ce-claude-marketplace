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
  ['https://example.com/a?next=/home/jdoe/x', 'https://example.com/a?next=<HOME>/x'],
  ['https://h.test/a#/Users/jdoe/x', 'https://h.test/a#<HOME>/x'],
  ['HTTP://localhost:5173/@fs/Users/jdoe/x.ts', 'HTTP://localhost:5173/@fs<HOME>/x.ts'],
  // a sigil before the slash is no folder (review of 12564dfe); a real folder stays (src/home/<name> in KEPT)
  ['import x from "@/Users/jdoe/x.ts"', 'import x from "@<HOME>/x.ts"'],
  ['see @/home/jdoe/x', 'see @<HOME>/x'],
  ['**/Users/jdoe/x**', '**<HOME>/x**'],
  ['_/home/jdoe/x', '_<HOME>/x'],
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
  '\\\\srv\\Users\\jdoe\\x', '~jdoe/x', '-home-jdoe-foo-bar', 'src/home/jdoe/x', '/home', 'https://example.com/docs/home/intro', 'see $HOME/x and /Users/$USER/x',
  // the server's live code (5.15.237): more kept accounts, a name of digits only, and an http(s) route stays readable (only /@fs/ in it is masked)
  '/home/app/x', '/home/postgres/x', '/home/jovyan/work', '/home/user/x', '/home/git/x', '/home/admin/x', '/home/deploy/x', '/home/www-data/x', '/home/root/x',
  '/home/1000/x', '-home-www-data-repos-x', 'https://h.test:8080/Users/alice/x', 'https://site/home/feed', 'HTTPS://H.TEST/Users/alice/x', '{"u": "https:\\/\\/h.test\\/Users\\/alice\\/x"}']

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

test('<HOME> with a control sequence or byte at the home (review of 12564dfe): never readable in any reading', () => {
  for (const t of ['cat /Users/\x1b[0mjdoe/x.ts', 'cat /Users/jd\x1b[0moe/x.ts', 'cat /\x1b[0mUsers/jdoe/x.ts', 'cat /Users/jd\x07oe/x.ts', 'cat /Users/\x00jdoe/x'])
    expect([JSON.stringify(t), /jd|oe\//.test(redactSafe(t))]).toEqual([JSON.stringify(t), false])
  // a colour code outside the home keeps the text readable, home masked
  expect(redactSafe('\x1b[32mopen /Users/jdoe/x.ts\x1b[0m')).toBe(' open <HOME>/x.ts ')
})

test('<HOME>: the same user once clean and once control-split is still refused (names counted, review of 5289140d)', () => {
  for (const t of ['cat /Users/alice/a.ts /Users/\x1b[0malice/b.ts', 'cat /Users/alice/a.ts /Users/al\x1b[0mice/b.ts'])
    expect([JSON.stringify(t), /alice|al |ice\//.test(redactSafe(t))]).toEqual([JSON.stringify(t), false])
})

test('<HOME>: a control inside or right next to a home in any reading refuses the text whole (decoys, review of 8e2702d3)', () => {
  const CM = '[redacted:control-text]'
  for (const t of ['cat /Users/alice/a.ts /Users/\x07alice/b.ts', 'cat /Users/alice/a.ts /Users/al\x1b[0mice/b.ts', 'cat /Users/al\x07/x /Users/al\x07ice/b.ts',
    'cat /Users/al\x1b[0m /Users/al\x1b[0mice/b.ts', 'cat /Users/bob\x07/x', 'cat \x1b[1m/home/bob/x'])
    expect([JSON.stringify(t), redactSafe(t)]).toEqual([JSON.stringify(t), CM])
  expect(redactSafe('\x1b[1;32mPASS\x1b[0m tests in /Users/alice/repo/a.test.ts')).toBe(' PASS  tests in <HOME>/repo/a.test.ts')
})
