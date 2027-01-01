// 8.4.38: the <HOME> masking (the server's forms from 5.15.237: lib/home.ts), after the secret rules, wherever text leaves (redact / redactSafe /
// deepRedact / cleanName / cleanText). Names and values are invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { deepRedact, redact, redactSafe } from '../lib/redact.ts'
import { cleanName, cleanText } from '../lib/clean.ts'
import { maskHome } from '../lib/home.ts'
import { looksSecret } from '../commands/paths.ts'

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
  ['see @/home/jdoe/x', 'see @<HOME>/x'],
  ['**/Users/jdoe/x**', '**<HOME>/x**'],
  ['_/home/jdoe/x', '_<HOME>/x'],
  ['import x from "@/Users/jdoe/x.ts"', 'import x from "@<HOME>/x.ts"'],  // 8.4.39: an alias under /Users is never kept (as 8.4.38)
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
  // lib/clean.ts is 8.4.37's: any change counts at least one hidden value, a masked home too (a typed argument naming a home is refused, b2)
  expect(cleanText('/Users/jdoe/repos/app')).toEqual({ text: '<HOME>/repos/app', hidden: 1 })
  expect(cleanText(`/Users/jdoe/token=${V}`)?.hidden).toBeGreaterThan(0)
})

test('<HOME> with a control sequence or byte at the home (review of 12564dfe): never readable in any reading', () => {
  for (const t of ['cat /Users/\x1b[0mjdoe/x.ts', 'cat /Users/jd\x1b[0moe/x.ts', 'cat /\x1b[0mUsers/jdoe/x.ts', 'cat /Users/jd\x07oe/x.ts', 'cat /Users/\x00jdoe/x',
    'gcc -I\x07/home/jdoe/inc', '/Volumes/X\x07/Users/jdoe/x', 'file://host\x07/Users/jdoe/x', '-Users-jdoe\x07-src-x', '-Users-jdoe-\x07repos-x', '-Users-jdoe\x1b]0;t\x07-repos-x'])
    expect([JSON.stringify(t), /jd|oe\//.test(redactSafe(t))]).toEqual([JSON.stringify(t), false])
  // a colour code outside the home keeps the text readable, home masked
  expect(redactSafe('\x1b[32mopen /Users/jdoe/x.ts\x1b[0m')).toBe(' open <HOME>/x.ts ')  // as 8.4.37: each code reads as a space
  // final round: colour codes are handled as in 8.4.37 (read as a space, or the text refused); only a colour code right before or right after a home is a
  // boundary for the home; one inside the root or the name, or next to the folder of a context form, refuses the text
  expect(redactSafe('\x1b[2m/Users/jdoe/x\x1b[22m')).toBe(' <HOME>/x ')
  for (const t of ['gcc -I\x1b[0m/home/jdoe/inc', '-Users-jdoe\x1b[1m-repos-x', '/Volumes/X\x1b[0m/Users/jdoe/x']) expect([JSON.stringify(t), /jdoe/.test(redactSafe(t))]).toEqual([JSON.stringify(t), false])
  expect(redactSafe('password=Hunt\x1b[0mer2xyzQ9')).toBe('[redacted:control-text]')  // as 8.4.37
  expect(redactSafe('\x1b[0m' + 'cat /Users/jdoe/token=Wq2Zm8Xt5Vb1')).not.toContain('Wq2Zm8Xt5Vb1')
})

test('<HOME>: the same user once clean and once control-split is still refused (review of 5289140d)', () => {
  for (const t of ['cat /Users/alice/a.ts /Users/\x07alice/b.ts', 'cat /Users/alice/a.ts /Users/al\x07ice/b.ts', 'cat /Users/alice/a.ts /Users/al\x1b[0mice/b.ts'])
    expect([JSON.stringify(t), /alice|al |ice\//.test(redactSafe(t))]).toEqual([JSON.stringify(t), false])
})

test('<HOME>: a control inside or right next to a home in any reading refuses the text whole (decoys, review of 8e2702d3)', () => {
  const CM = '[redacted:control-text]'
  for (const t of ['cat /Users/alice/a.ts /Users/\x07alice/b.ts', 'cat /Users/alice/a.ts /Users/al\x1b[0Kice/b.ts', 'cat /Users/al\x07/x /Users/al\x07ice/b.ts',
    'cat /Users/al\x1b[2K /Users/al\x1b[2Kice/b.ts', 'cat /Users/bob\x07/x', 'cat \x1b[1K/home/bob/x'])
    expect([JSON.stringify(t), redactSafe(t)]).toEqual([JSON.stringify(t), CM])
  expect(redactSafe('\x1b[1;32mPASS\x1b[0m tests in /Users/alice/repo/a.test.ts')).toBe(' PASS  tests in <HOME>/repo/a.test.ts')
  expect(redactSafe('\x1b[2KPASS tests in /Users/alice/repo/a.test.ts')).toBe(' PASS tests in <HOME>/repo/a.test.ts')
})

test('reading a: more words only after a capitalised, unkept first word (a2); query, quote and script contexts (a4, a5); mount project folders (a6)', () => {
  for (const [t, want] of [['cp -r /home/jdoe Backup/', 'cp -r <HOME> Backup/'], ['GET /home/user HTTP/1.1', 'GET /home/user HTTP/1.1'], ['/home/ubuntu Backup/x', '/home/ubuntu Backup/x'],
    ['C:\\Users\\Jane Doe\\x', '<HOME>\\x'],
    ['http://localhost:3000/a?/Users/jdoe/x', 'http://localhost:3000/a?<HOME>/x'], ['http://h.test/s?q=open%20/Users/jdoe/x.ts', 'http://h.test/s?q=open%20<HOME>/x.ts'],
    ['http://h.test/s?q=open+/Users/jdoe/x.ts', 'http://h.test/s?q=open+<HOME>/x.ts'], ['http://h.test/s?x=%22/Users/jdoe/x%22', 'http://h.test/s?x=%22<HOME>/x%22'],
    ['cd /x &&/Users/jdoe/bin/run', 'cd /x &&<HOME>/bin/run'], ['\u201c/Users/jdoe/x.ts\u201d', '\u201c<HOME>/x.ts\u201d'], ['\u6587\u4ef6\u5728/Users/jdoe/x.ts', '\u6587\u4ef6\u5728<HOME>/x.ts'],
    ['\u8def\u5f84\uff1a/Users/jdoe/x.ts', '\u8def\u5f84\uff1a<HOME>/x.ts'], ['rg "^/Users/jdoe/"', 'rg "^<HOME>/"'], ['{"t": "\\u001b[32m/Users/jdoe/x"}', '{"t": "\\u001b[32m<HOME>/x"}'],
    ['~/.claude/projects/-mnt-c-Users-jdoe-repos-app/x.jsonl', '~/.claude/projects/-mnt-c<HOME>-repos-app/x.jsonl'], ['-Volumes-Data-Users-jdoe-repos-app', '-Volumes-Data<HOME>-repos-app']] as const)
    expect([t, maskHome(t)]).toEqual([t, want])
})

test('reading b2: a typed command argument the cleaning changes is refused also when it only names a home folder', () => {
  expect([looksSecret('C--Users-jdoe-repos-demo'), looksSecret('/Users/jdoe/x'), looksSecret('architecture'), looksSecret('0.7')]).toEqual([true, true, false, false])
})

// reading c 1 (final): colour codes as in 8.4.37: a code that joins or splits a secret refuses the text; a code right before a home is a boundary
test('reading c 1 (final): a colour code that joins or splits a secret refuses the text, as in 8.4.37; columns read as spaces', () => {
  const CM = '[redacted:control-text]', HF = 'hf' + '\u005f' + 'Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8Qr9St0Uv'
  for (const t of ['password\x1b[0m\x1b[32mHunter2xyz\x1b[0m', 'Bearer\x1b[0mTq7Lm3Zx9Rb2', '| password\x1b[0m|\x1b[32mHunter2xyz\x1b[0m |', 'deploy\x1b[0m' + HF])
    expect([JSON.stringify(t), redactSafe(t)]).toEqual([JSON.stringify(t), CM])
  expect(redactSafe('NAME\x1b[0m\x1b[1mVALUE\x1b[0m\x1b[1mAGE')).toBe('NAME  VALUE  AGE')
  expect(redactSafe('src\x1b[0m/Users/kim/x')).toBe('src <HOME>/x')
})
// a non-Latin word right before /home or /Users is text, so the home is masked; 8.4.39: behind an earlier slash it is a folder of a longer path
// ('src/组件/home/index.ts' stays, rule B); a Windows name is masked whole unless it is a kept account
test('reading c 4 (final): a non-Latin word before /home or /Users masks the home unless a slash stands before it; a Windows name of several words is masked whole unless kept', () => {
  for (const [t, want] of [['src/\u7ec4\u4ef6/home/index.ts', 'src/\u7ec4\u4ef6/home/index.ts'], ['\u6587\u4ef6\u5728/Users/jdoe/x.ts', '\u6587\u4ef6\u5728<HOME>/x.ts']] as const)
    expect([t, maskHome(t)]).toEqual([t, want])
  for (const [t, want] of [['C:\\Users\\Admin Team\\x', '<HOME>\\x'], ['C:\\Users\\Default User\\x', 'C:\\Users\\Default User\\x']] as const) expect([t, maskHome(t)]).toEqual([t, want])
})
