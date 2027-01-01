// 8.4.39: the <HOME> masking aligned with the server's repaired rules (ace_server/redaction.py _posix_home_repl / _posix_name_repl): other address
// schemes, a name of several words inside a quote, and the next word kept only on an unquoted command line or an HTTP request line. Names and values
// are invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact, redactSafe } from '../lib/redact.ts'
import { cleanName, cleanText } from '../lib/clean.ts'
import { maskHome } from '../lib/home.ts'

const V = 'Wq2Zm8Xt5Vb1'
const check = (rows: readonly (readonly [string, string])[]) => { for (const [t, want] of rows) expect([t, maskHome(t)]).toEqual([t, want]) }

test('8.4.39 gap 1: a path inside any address scheme is masked, also behind + ? & ^ or an encoded blank in the host or route', () => {
  check([
    ['vscode-remote://wsl+ubuntu/home/alice/repo', 'vscode-remote://wsl+ubuntu<HOME>/repo'],
    ['vscode-remote://ssh-remote+devbox/home/alice/x', 'vscode-remote://ssh-remote+devbox<HOME>/x'],
    ['file:///My%20Files/home/alice/x', 'file:///My%20Files<HOME>/x'],
    ['code --folder-uri vscode-remote://dev-container+7b22/home/alice/app', 'code --folder-uri vscode-remote://dev-container+7b22<HOME>/app'],
    ['x-app://h.test/a?b&c/Users/alice/x', 'x-app://h.test/a?b&c<HOME>/x'],
    ['file:///a^b/Users/alice/x', 'file:///a^b<HOME>/x'],
    // an address is no command line: the further words of the name go too
    ['vscode-remote://wsl+ubuntu/home/alice Doe/x', 'vscode-remote://wsl+ubuntu<HOME> Doe/x'],
    ['file:///home/alice Doe/x', 'file://<HOME> Doe/x'],
    // as before
    ['ssh://h.test/home/alice/x', 'ssh://h.test<HOME>/x'],
    ['vscode://file/Users/alice/x.ts:12', 'vscode://file<HOME>/x.ts:12'],
  ])
})

test('8.4.39 gap 2: inside an open quote or JSON string the words after a home belong to the name', () => {
  check([
    ['"/Users/max Mustermann/"', '"<HOME>/"'],
    ['cd "/mnt/c/Users/jane Doe/"', 'cd "/mnt/c<HOME>/"'],
    ['{"cwd": "/Users/jane Doe/"}', '{"cwd": "<HOME>/"}'],
    ["'/home/jane Doe/'", "'<HOME> Doe/'"],  // under /home a lower-case first word is the name alone, as 8.4.38
    ['{"cmd": "cd \\"/Users/jane Doe/\\""}', '{"cmd": "cd \\"<HOME>/\\""}'],
    ['echo "a" && cp "/home/jane Doe/" x', 'echo "a" && cp "<HOME> Doe/" x'],
    // named limit, as on the server: the unquoted trailing-slash form keeps the word (cp /home/jdoe Backup/)
    ['/Users/jane Doe/', '<HOME> Doe/'],
    ['cp -r /home/jdoe Backup/', 'cp -r <HOME> Backup/'],
    ["it's /home/jane Doe/ now", "it's <HOME> Doe/ now"],  // an apostrophe between letters opens no quote
  ])
})

test('8.4.39 gap 4: the next word stays only on an HTTP request line or the unquoted trailing-slash form; else the name is masked whole', () => {
  check([
    ['/Users/user Smith/x', '<HOME>/x'],
    ['/home/jane Doe/x', '<HOME> Doe/x'],  // as 8.4.38: a lower-case first word under /home is the name alone
    ['/home/Jane Doe/x', '<HOME> Doe/x'],  // a Linux /home name holds no blank (a named limit)
    ['/home/Runner Backup/x', '/home/Runner Backup/x'],  // a kept account, as 8.4.38
    ['/home/shared Stuff/x', '/home/shared Stuff/x'],  // a kept account, as 8.4.38
    ['see /home/user HTTP/1.1', 'see /home/user HTTP/1.1'],  // user is a kept account, as 8.4.38
    ['GET /home/user HTTP/1.1', 'GET /home/user HTTP/1.1'],
    ['POST /home/user HTTP/2', 'POST /home/user HTTP/2'],
    ['/home/runner Backup/', '/home/runner Backup/'],  // a lower-case machine account and a second word (the server's _kept)
  ])
})

test('8.4.39: forms the server keeps readable that the plugin masks (the stricter side, named in the CHANGELOG)', () => {
  check([
    ['-I#/home/alice/x', '-I#<HOME>/x'],  // include flag with # (readable on the server in 5.15.241)
    ['#/home/dashboard', '#<HOME>'],  // a hash route
    ['C:\\Users\\root Backup\\x', '<HOME>\\x'],  // a Windows name of several words is masked whole unless the whole name is kept
  ])
})

test('8.4.39: an alias stays only after from or require(, a glob of one component is masked (the one home rule; redact_home_8439_glob)', () => {
  check([
    ["'@/home/Nav'", "'@<HOME>'"],
    ["import Nav from '@/home/Nav'", "import Nav from '@/home/Nav'"],
    ['**/home/page.tsx', '**<HOME>'],
    ['"~/home/x"', '"~/home/x"'],
  ])
})

test('8.4.39: as before and as the server: routes of http(s) addresses, quoted file arguments, a folder inside a path', () => {
  check([
    ['https://h.test/home/alice/x', 'https://h.test/home/alice/x'],
    ['curl -d "@/home/alice/body.json" h.test', 'curl -d "@<HOME>/body.json" h.test'],
    ['src/home/alice/x', 'src/home/alice/x'],
    ['#!/home/alice/bin/run', '#!<HOME>/bin/run'],
  ])
})

test('8.4.39: a second masking changes nothing', () => {
  for (const t of ['vscode-remote://wsl+ubuntu/home/alice/repo', '"/Users/max Mustermann/"', '/Users/jane Doe/', '/Users/user Smith/x', 'file:///My%20Files/home/alice/x'])
    expect([t, maskHome(maskHome(t))]).toEqual([t, maskHome(t)])
})

test('8.4.39: the new forms in every outgoing path (redact, redactSafe, cleanName, cleanText), also after a hidden value and inside a value', () => {
  for (const t of ['vscode-remote://wsl+ubuntu/home/alice/repo', 'file:///My%20Files/home/alice/x', '"/Users/max Mustermann/"', '/Users/user Smith/x',
    `token=${V} vscode-remote://wsl+ubuntu/home/alice/x`, `password=${V} "/Users/jane Doe/"`, 'path="/Users/jane Doe/x"', 'dir="C:\\Users\\Jane Doe\\x"',
    'vscode-remote://ssh-remote+devbox/home/alice/x?token=' + V]) {
    for (const [fn, o] of [['redact', redact(t)], ['redactSafe', redactSafe(t)], ['cleanName', cleanName(t)], ['cleanText', cleanText(t)?.text ?? '']] as const)
      expect([fn, t, /alice|Mustermann|Smith|jane|Jane|Wq2Zm8/.test(o)]).toEqual([fn, t, false])
  }
})
