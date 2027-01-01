// 8.4.39: the plugin's one home rule (lib/home.ts). A /home/<name> or /Users/<name> is masked, except (A) a /home/ route as the WHOLE quoted argument
// of a router's .push( / .replace(, redirect( / navigate(, a server verb on app router server api fastify mux,
// or an @-alias after from / require(; and (B) a folder inside another path. When unsure, it is masked. Names are invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { maskHome } from '../lib/home.ts'

const check = (rows: readonly (readonly [string, string])[]) => {
  for (const [t, want] of rows) {
    expect([t, maskHome(t)]).toEqual([t, want])
    expect([t, maskHome(want)]).toEqual([t, want])  // a second masking changes nothing
  }
}
const stays = (rows: readonly string[]) => check(rows.map(t => [t, t] as const))

test('8.4.39 rule A: each route slot keeps a /home/ path that is its whole quoted argument', () => {
  stays([
    "router.push('/home/qzovex')", 'history.replace("/home/qzovex")', "this.$router.push('/home/qzovex')", "useRouter().replace('/home/qzovex')",
    "navigation.push('/home/qzovex')", "location.replace('/home/qzovex')", "this.router.push('/home/qzovex/x')",
    'return redirect("/home/qzovex")', "navigate('/home/qzovex/x')", "res.redirect('/home/qzovex')",
    'app.get("/home/qzovex", handler)', "router.use('/home/qzovex', mw)", "server.post('/home/qzovex', h)", "api.put('/home/qzovex', h)",
    "fastify.delete('/home/qzovex', h)", "mux.get('/home/qzovex', h)",
    "import Nav from '@/home/Nav'", 'import { a } from "@/home/qzovex/x"', "export * from '@/home/types'", "const x = require('@/home/lib/x')",
    "import m from '@@/home/models'",
  ])
})

test('8.4.39 rule A: a module call keeps an @/home/ alias that is its whole quoted first argument', () => {
  stays([
    "jest.mock('@/home/Nav/menu')", 'jest.unmock("@/home/qzovex")', "jest.requireActual('@/home/utils')", "jest.doMock('@/home/a', () => ({}))",
    "vi.mock('@/home/components/Nav')", "vi.importActual('@/home/utils/date')", "vi.doMock('@/home/a')", "const p = require.resolve('@/home/config')",
    "const Nav = lazy(() => import('@/home/Nav/index'))", 'const Nav = lazy(() => import(/* webpackChunkName: "nav" */ \'@/home/Nav/index\'))',
    "import '@/home/styles/main.css'", 'import "@/home/qzovex";',
  ])
})

test('8.4.39 rule A: a module call under /Users, without the @, not the whole first argument, or another call: masked', () => {
  check([
    ['jest.mock("@/Users/qzovex")', 'jest.mock("@<HOME>")'],
    ["jest.mock('/home/qzovex/x')", "jest.mock('<HOME>/x')"],
    ["jest.mock('@/home/qzovex' + x)", "jest.mock('@<HOME>' + x)"],
    ["jest.mock(x, '@/home/qzovex')", "jest.mock(x, '@<HOME>')"],
    ["mock.module('@/home/qzovex')", "mock.module('@<HOME>')"],
    ["import '@/home/qzovex' as x", "import '@<HOME>' as x"],
    ['curl -d "@/home/qzovex/b.json"', 'curl -d "@<HOME>/b.json"'],
  ])
})

test('8.4.39 rule A: not a slot, or not the whole argument, or under /Users: masked', () => {
  check([
    ['<a href="/Users/qzovex">', '<a href="<HOME>">'],
    ['<a href="/home/qzovex">x</a>', '<a href="<HOME>">x</a>'], ["<Link href={'/home/qzovex/x'}>", "<Link href={'<HOME>/x'}>"],
    ['href="/home/qzovex"', 'href="<HOME>"'], ["  href='/home/qzovex/x'", "  href='<HOME>/x'"],
    [`<a title="see href='/home/qzovex'">`, `<a title="see href='<HOME>'">`],  // href= inside another attribute's text
    ['href="see /home/qzovex"', 'href="see <HOME>"'],
    ['<a href="/home/qzovex x">', '<a href="<HOME> x">'],
    ['href="/home/Jqzo Doe/x"', 'href="<HOME> Doe/x"'],
    ["app.get('/home/Jqzo Doe/x')", "app.get('<HOME> Doe/x')"],
    ['<a data-href="/home/qzovex">', '<a data-href="<HOME>">'],
    ['x.href = "/home/qzovex"', 'x.href = "<HOME>"'],
    ['<img src="/home/qzovex/x.png">', '<img src="<HOME>/x.png">'],
    ['src="/home/qzovex/x"', 'src="<HOME>/x"'],
    ["<form action='/home/qzovex'>", "<form action='<HOME>'>"],
    ["<Link to='/home/qzovex'>", "<Link to='<HOME>'>"],
    ["{ path: '/home/qzovex', component: Page }", "{ path: '<HOME>', component: Page }"],
    ["matcher: ['/home/qzovex']", "matcher: ['<HOME>']"],
    ['await fetch("/home/qzovex")', 'await fetch("<HOME>")'],
    ['location /home/qzovex/ {', 'location <HOME>/ {'],
    ['rewrite ^/old$ /home/qzovex permanent;', 'rewrite ^/old$ <HOME> permanent;'],
    ['open /home/qzovex?tab=1', 'open <HOME>?tab=1'],
    ['see /home/qzovex/x#top', 'see <HOME>/x#top'],
    ['s.replace("/home/qzovex/x", "")', 's.replace("<HOME>/x", "")'],
    ['paths.push("/home/qzovex")', 'paths.push("<HOME>")'],
    ["nav.push('/home/qzovex')", "nav.push('<HOME>')"],
    ['cfg.get("/home/qzovex")', 'cfg.get("<HOME>")'],
    ["router.push('/Users/qzovex')", "router.push('<HOME>')"],
    ["'@/home/qzovex'", "'@<HOME>'"],
    ["import x from '/home/qzovex/x'", "import x from '<HOME>/x'"],
    ['import x from "@/Users/qzovex/x.ts"', 'import x from "@<HOME>/x.ts"'],
  ])
})

test('8.4.39 rule B: a folder inside another path is no home, also behind a non-ASCII folder name', () => {
  stays([
    'src/home/qzovex/x', 'docs/c++/home/qzovex/x', 'app/home/page.tsx', './home/qzovex/x', '../home/qzovex/x', '~/home/qzovex/x',
    'src/\u7ec4\u4ef6/home/index.ts', 'caf\u00e9/home/qzovex/x', '$(pwd)/home/qzovex/x', 'g++/home/qzovex/x', '/opt/c++/home/qzovex/x',
  ])
})

test('8.4.39 rule B: a /home/ or /Users/ that starts a path is a home (word start, quote, = : & ? +, a sign, a flag word, a mount, file://)', () => {
  check([
    ['cd /home/qzovex/x', 'cd <HOME>/x'],
    ['"/home/qzovex/x"', '"<HOME>/x"'],
    ['cwd=/home/qzovex', 'cwd=<HOME>'],
    ['PATH=/usr/bin:/home/qzovex/bin', 'PATH=/usr/bin:<HOME>/bin'],
    ['file:///home/qzovex/x', 'file://<HOME>/x'],
    ['/mnt/c/Users/qzovex/x', '/mnt/c<HOME>/x'],
    ['gcc -I/opt/c++/home/qzovex/inc', 'gcc -I/opt/c++<HOME>/inc'],
    ['see @/home/qzovex/x', 'see @<HOME>/x'],
    ['**/home/qzovex/x**', '**<HOME>/x**'],
    ['**/home/components/*.tsx', '**<HOME>/*.tsx'],
    ['#/home/qzovex', '#<HOME>'],
    ['12\u2192/home/qzovex/x', '12\u2192<HOME>/x'],
    ['\u2026/home/qzovex/x', '\u2026<HOME>/x'],
    ['!/home/qzovex/x', '!<HOME>/x'],
    ['^/home/qzovex/x', '^<HOME>/x'],
    ['_/home/qzovex/x', '_<HOME>/x'],
    ['\u6587\u4ef6\u5728/Users/qzovex/x.ts', '\u6587\u4ef6\u5728<HOME>/x.ts'],
    ['x?/home/qzovex', 'x?<HOME>'],
    ['a&/home/qzovex', 'a&<HOME>'],
    ['q=open+/home/qzovex', 'q=open+<HOME>'],
    ['a%20/home/qzovex', 'a%20<HOME>'],
    // a sign ends the text before the slash also behind an earlier slash; a non-Latin folder only as a whole segment of a relative path; ++ only in c++ or g++
    ['src/@/home/qzovex/x', 'src/@<HOME>/x'],
    ['a/**/home/qzovex/x', 'a/**<HOME>/x'],
    ['a/12\u2192/home/qzovex/x', 'a/12\u2192<HOME>/x'],
    ['src/\u2026/home/qzovex/x', 'src/\u2026<HOME>/x'],
    ['/opt/\u7ec4\u4ef6/home/qzovex/x', '/opt/\u7ec4\u4ef6<HOME>/x'],
    ['a\u590d\u5236\u5230/home/qzovex/x', 'a\u590d\u5236\u5230<HOME>/x'],
    ['++/home/qzovex/x', '++<HOME>/x'],
    ['q=open++/home/qzovex/x', 'q=open++<HOME>/x'],
  ])
})

test('8.4.39 rule B: a home behind a masked Windows home in the same path is masked when a sign starts it, as after a POSIX home', () => {
  check([
    ["C:\\Users\\jqab'jqcd\\Desktop%20!/home/qzovex/x", '<HOME>\\Desktop%20!<HOME>/x'],
    ['C:\\Users\\qzabcd\\Desktop%20!/home/qzovex/x', '<HOME>\\Desktop%20!<HOME>/x'],
    ['C:\\Users\\qzabcd\\Desktop%20@/home/qzovex', '<HOME>\\Desktop%20@<HOME>'],
    ['/Users/qzabcd/Desktop%20!/home/qzovex/x', '<HOME>/Desktop%20!<HOME>/x'],
  ])
  stays(['C:\\Users\\qzabcd\\Desktop/home/x'.replace('C:\\Users\\qzabcd', '<HOME>'), '<HOME>/src/home/x', '<HOME>/home/x'])
})

test('8.4.39: under /home the first word is the name (a Linux account name holds no blank): web logs and copy targets keep their words, as 8.4.38', () => {
  check([
    ['cp -r /home/jqdoe Backup/', 'cp -r <HOME> Backup/'], ["'cp -r /home/jqdoe Backup/'", "'cp -r <HOME> Backup/'"],
    ['GET /home/news HTTP/1.1', 'GET <HOME> HTTP/1.1'], ['"GET /home/news HTTP/1.1"', '"GET <HOME> HTTP/1.1"'],
    ['cp "/home/jqdoe Backup/" x', 'cp "<HOME> Backup/" x'],
    ['/home/Jqane Doe/x', '<HOME> Doe/x'], ["'/home/Jqane Doe/'", "'<HOME> Doe/'"],
    // named limits: a Linux account name holds no blank, so a second word after a /home name stays, also quoted, when the path goes on, after a
    // non-Latin first word; a kept account keeps its whole path
    ['"/home/jqane Doe/x"', '"<HOME> Doe/x"'], ['/home/admin Smith/x', '/home/admin Smith/x'], ['/home/\u7530\u4e2d Taro/x', '<HOME> Taro/x'],
    ['"/Users/jqane Doe/"', '"<HOME>/"'],  // /Users keeps the 8.4.39 rule
  ])
})
