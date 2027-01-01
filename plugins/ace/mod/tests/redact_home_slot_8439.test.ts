// 8.4.39: a route slot keeps a /home/ path only when the quoted argument ends there: behind the closing quote only blanks and then ) or , for a
// call or require(, ; or the line end for from '...' (and only in a real import or export). getRouter() is no router and
// prose with "from" is no import. Names are invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { maskHome } from '../lib/home.ts'

const check = (rows: readonly (readonly [string, string])[]) => {
  for (const [t, want] of rows) {
    expect([t, maskHome(t)]).toEqual([t, want])
    expect([t, maskHome(want)]).toEqual([t, want])
  }
}

test('8.4.39 slot: a quoted argument that goes on behind the closing quote is no whole argument', () => {
  check([
    ['router.push("/home/qzovex/" + path)', 'router.push("<HOME>/" + path)'],
    ["history.replace('/home/qzovex' + q)", "history.replace('<HOME>' + q)"],
    ["app.get('/home/qzovex' + x, h)", "app.get('<HOME>' + x, h)"],
    ['useRouter().push("/home/qzovex".concat(x))', 'useRouter().push("<HOME>".concat(x))'],
    ['navigate(`/home/qzovex`+id)', 'navigate(`<HOME>`+id)'],
    ['<Link href={"/home/qzovex" + part} />', '<Link href={"<HOME>" + part} />'],
    ["<Link href={'/home/qzovex'} />", "<Link href={'<HOME>'} />"], ['<a href="/home/qzovex" class="x">', '<a href="<HOME>" class="x">'],  // no href= slot any more
    ['require("@/home/qzovex" + part)', 'require("@<HOME>" + part)'],
    ["import x from '@/home/qzovex' + y", "import x from '@<HOME>' + y"],
    ['{"c": "from \\"@/home/lib/x\\""}', '{"c": "from \\"@<HOME>/x\\""}'],
  ])
})

test('8.4.39 slot: getRouter() and prose with from are no slot', () => {
  check([
    ['getRouter().push("/home/qzovex/")', 'getRouter().push("<HOME>/")'],
    ["this.getRouter().replace('/home/qzovex')", "this.getRouter().replace('<HOME>')"],
    ['copied from "@/home/qzovex/x"', 'copied from "@<HOME>/x"'],
    ["I took it from '@/home/qzovex'", "I took it from '@<HOME>'"],
  ])
})

test('8.4.39 slot: a whole argument still keeps its route', () => {
  for (const t of [
    "router.push('/home/qzovex', { replace: true })", "router.push( '/home/qzovex' )", 'app.get("/home/qzovex",h)',
    "useRouter().push('/home/qzovex')",
    "import Nav from '@/home/Nav';", "} from '@/home/qzovex/x'", '  import { a } from "@/home/qzovex/x"',
    "import type { T } from '@/home/types'", "export { a } from '@/home/a'", "a(); import Nav from '@/home/Nav'",
    "const x = require('@/home/lib/x');",
  ]) check([[t, t]])
})

test('8.4.39 slot: prose after import or export is no import clause', () => {
  check([
    ["import the data from '@/home/jqdoe/x.json'", "import the data from '@<HOME>/x.json'"],
    ['export all keys from "@/home/jqdoe/x"', 'export all keys from "@<HOME>/x"'],
  ])
  for (const t of ["import Nav, { a } from '@/home/Nav'", "import * as m from '@/home/m'", "export * as m from '@/home/m'", "import Nav, * as all from '@/home/Nav'"]) check([[t, t]])
})

test('8.4.39 slot: the line end after from or a bare import is the real end, not the end of a short look-ahead', () => {
  check([
    ["import x from '@/home/qzovex'" + ' '.repeat(20) + '+ y', "import x from '@<HOME>'" + ' '.repeat(20) + '+ y'],
    ["import '@/home/qzovex'" + ' '.repeat(20) + 'as x', "import '@<HOME>'" + ' '.repeat(20) + 'as x'],
  ])
})
