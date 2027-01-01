// 8.4.39, the plugin's one home rule (lib/home.ts): a star or a sign right before /home or /Users starts a home, so a glob with a home-named folder
// is masked as in 8.4.38 (**/home/components/*.tsx -> **<HOME>/*.tsx, a named limit), unless another folder stands before it (a/**/home/x). An
// @-alias stays only after from or require( (rule A); ~/home is a folder of one's own home (rule B). Cases from the server's test_home_forms241.py,
// names and values invented. Changed from the glob rule of aca827d4: globs and aliases outside a real import are masked again.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact, redactSafe } from '../lib/redact.ts'
import { cleanName, cleanText } from '../lib/clean.ts'
import { homeSpans, maskHome } from '../lib/home.ts'

const check = (rows: readonly (readonly [string, string])[]) => { for (const [t, want] of rows) expect([t, maskHome(t)]).toEqual([t, want]) }
const stays = (rows: readonly string[]) => check(rows.map(t => [t, t] as const))
const masked = (rows: readonly string[]) => { for (const t of rows) expect([t, maskHome(t).includes('<HOME>')]).toEqual([t, true]) }

test('8.4.39 glob: stars or ! right before a home-named folder start a home: masked, as in 8.4.38 (the server STAR_GLOBS keeps them)', () => {
  masked([
    '**/home/components/*.tsx',
    '*/home/components/*.tsx',
    '!**/home/components/*.tsx',
    '**/home/components/**',
    '*/home/components/*',
    '**/home/components/**/*.ts',
    '**/home/components/*.{ts,tsx}',
    '*/home/components/index.*',
    '{"include": ["**/home/components/*.tsx"]}',
    '**/home/qzovex/x*',  // the token does not close with the stars it opened with
    '**/home/page.tsx',  // a glob of one component
    'glob("**/home/page.tsx")',
    '!/home/keep.txt',
  ])
})

test('8.4.39 glob: the glob family in tool configs is masked, as in 8.4.38 (a named limit)', () => {
  masked([
    '"files": ["**/home/widgets/*.ts", "**/Users/list/*.tsx"]',  // ESLint flat config
    '{"include": ["**/home/views/**/*.ts"], "exclude": ["**/Users/panels/**"]}',  // tsconfig
    'content: ["**/home/cards/*.{js,tsx}"]',  // tailwind
    "matcher: ['**/home/settings/:path*']",  // Next.js middleware
    "testMatch: ['**/home/hooks/**/*.test.ts']",  // jest
  ])
})

test('8.4.39 glob: bold (the token closes with the stars it opened with) is masked (the server BOLD)', () => {
  check([
    ['**/home/qzovex/x**', '**<HOME>/x**'],
    ['*/home/qzovex/x*', '*<HOME>/x*'],
    ['see **/home/qzovex/x**.', 'see **<HOME>/x**.'],
    ['(**/Users/qzovex/repo**)', '(**<HOME>/repo**)'],
    ['**/home/qzovex/x-**', '**<HOME>/x-**'],
    ['{"t": "**/home/qzovex/x**\\n"}', '{"t": "**<HOME>/x**\\n"}'],
    ['**/Users/alice/repo**', '**<HOME>/repo**'],
  ])
})

test('8.4.39 glob: a real home next to a glob is still masked', () => {
  check([
    ['**/home/components/*.tsx in /home/alice/app', '**<HOME>/*.tsx in <HOME>/app'],
    ['cd /Users/alice/x && eslint "**/home/*.ts"', 'cd <HOME>/x && eslint "**/home/*.ts"'],
    ['"~/home/x" and /Users/alice/y', '"~/home/x" and <HOME>/y'],
  ])
})

test('8.4.39 alias: an @-alias after from or require(, in a module call or a bare import, and ~/home stay', () => {
  stays([
    "import('@/home/lib/x')",
    'import "@/home/styles/main.css"',
    "import Nav from '@/home/Nav'",
    '"~/home/x"',
    'require("~/home/x")',
    '~/home/config.nix',
    "import Nav from '@/home/components/Nav'",
    'require("@/home/lib/x")',
  ])
})

test('8.4.39 alias: an alias outside an import or a module call, and any alias under /Users, is masked, as in 8.4.38', () => {
  check([
    ["'@/home/Nav'", "'@<HOME>'"],
    ['"@/Users/UserList"', '"@<HOME>"'],
    ['import x from "@/Users/jdoe/x.ts"', 'import x from "@<HOME>/x.ts"'],
    ['{"c": "from \\"@/home/lib/x\\""}', '{"c": "from \\"@<HOME>/x\\""}'],  // a bare from in a string is no import
  ])
})

test('8.4.39 alias: a home behind a sigil that is no alias or glob is still masked (the server FOLDERS)', () => {
  check([
    ['#!/home/qzovex/venv/bin/python', '#!<HOME>/venv/bin/python'],
    ['curl -d "@/home/qzovex/payload.json"', 'curl -d "@<HOME>/payload.json"'],
    ["--data-binary '@/Users/qzovex/body.json'", "--data-binary '@<HOME>/body.json'"],
    ["curl -T '@/home/qzovex' h", "curl -T '@<HOME>' h"],
    ['--data-raw="@/home/qzovex"', '--data-raw="@<HOME>"'],
    ['open("@/home/qzovex/x.json")', 'open("@<HOME>/x.json")'],
    ["'@/home/qzovex/x'", "'@<HOME>/x'"],  // quoted, not imported, and the path goes on: a folder
    ['see @/home/alice/x', 'see @<HOME>/x'],
    ['src/@/home/qzovex/x', 'src/@<HOME>/x'],  // 8.4.39: a sign before the slash starts a home, also behind an earlier folder
  ])
})

test('8.4.39 glob: every outgoing path (redact, redactSafe, cleanName, cleanText) keeps an imported alias and ~/home and masks the bold form; homeSpans agrees', () => {
  for (const t of ["import Nav from '@/home/Nav'", '"~/home/x"', 'src/home/components/*.tsx']) {
    for (const [fn, o] of [['redact', redact(t)], ['redactSafe', redactSafe(t)], ['cleanName', cleanName(t)], ['cleanText', cleanText(t)?.text ?? '']] as const)
      expect([fn, t, o.includes('<HOME>')]).toEqual([fn, t, false])
    expect([t, homeSpans(t)]).toEqual([t, []])
  }
  for (const t of ['**/home/qzovex/x**', '*/Users/qzovex/repo*']) {
    for (const [fn, o] of [['redact', redact(t)], ['redactSafe', redactSafe(t)], ['cleanName', cleanName(t)], ['cleanText', cleanText(t)?.text ?? '']] as const)
      expect([fn, t, /qzovex/.test(o)]).toEqual([fn, t, false])
    expect([t, homeSpans(t).length]).toEqual([t, 1])
  }
})

test('8.4.39 glob: a second masking changes nothing', () => {
  for (const t of ['**/home/qzovex/x**', '**/home/components/*.tsx', "'@/home/Nav'", '"~/home/x"', "'@/home/qzovex/x'"])
    expect([t, maskHome(maskHome(t))]).toEqual([t, maskHome(t)])
})
