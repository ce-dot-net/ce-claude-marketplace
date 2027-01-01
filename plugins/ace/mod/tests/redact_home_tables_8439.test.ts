// 8.4.39: the owner's two fixed home tables (the ACE server's tests/data lines), copied into tests-fixtures/home-tables/ (twin
// ./fixtures/home_tables.ts), against the plugin's one home rule (lib/home.ts). In every must-hide line the made-up home name (jqdoe, Jqane) is
// gone from every output (redactSafe, redact, cleanText, cleanName). Everyday lines come out word for word, except the lines the rule gives up on
// purpose (LOST, named in the CHANGELOG limits): import aliases outside a real import, globs, regex starts, signs and the bare # behind a path.
// Plus the three decided lines, the eleven review forms and the must-hide examples of the 160,000-line reading. Names are invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact, redactSafe } from '../lib/redact.ts'
import { cleanName, cleanText } from '../lib/clean.ts'
import { maskHome } from '../lib/home.ts'
import { EVERYDAY, MUST_HIDE } from './fixtures/home_tables.ts'

const outs = (t: string) => [['redactSafe', redactSafe(t)], ['redact', redact(t)], ['cleanText', cleanText(t)?.text], ['cleanName', cleanName(t)]] as const
const NAME = /jqdoe|jqane/i
const hidden = (rows: readonly string[]) => {
  for (const t of rows) for (const [fn, o] of outs(t)) expect([t, fn, NAME.test(String(o))]).toEqual([t, fn, false])
}
// everyday lines (1-based) the rule masks on purpose: an @-alias outside an import or a module call (2, 6, 12-17, 19-23, 25-29), !/home (30, 31), a regex
// start ^/home (34, 36, 38, 39), an ellipsis or arrow (40-42), a glob (49), a hash route (52), a path with a bare # (58)
const LOST = [2, 6, 12, 13, 14, 15, 16, 17, 19, 20, 21, 22, 23, 25, 26, 27, 28, 29, 30, 31, 34, 36, 38, 39, 40, 41, 42, 49, 52, 58]

test('8.4.39 tables: both tables are whole', () => {
  expect([EVERYDAY.length, MUST_HIDE.length]).toEqual([58, 27])
})

test('8.4.39 tables: every everyday line the rule keeps comes out word for word in every outgoing path', () => {
  EVERYDAY.forEach((t, i) => {
    if (LOST.includes(i + 1)) return
    for (const [fn, o] of outs(t)) expect([i + 1, fn, o]).toEqual([i + 1, fn, t])
  })
})

test('8.4.39 tables: the everyday lines the rule gives up on purpose are masked (named limits)', () => {
  for (const i of LOST) expect([i, maskHome(EVERYDAY[i - 1]!).includes('<HOME>')]).toEqual([i, true])
})

test('8.4.39 tables: no must-hide line keeps its made-up home name in any outgoing path', () => {
  MUST_HIDE.forEach((t, i) => {
    for (const [fn, o] of outs(t)) expect([i + 1, fn, NAME.test(String(o))]).toEqual([i + 1, fn, false])
  })
})

test('8.4.39 tables: the three decided lines', () => {
  hidden(['{"path": "/home/jqdoe"}', '2027-01-01T10:00:00Z INFO opened "/home/jqdoe"'])
  // href= as a pasted attribute is a route slot: it stays word for word (a named limit: a person's home written as an href is readable)
  const route = 'href="/home/jqdoe"'
  for (const [fn, o] of outs(route)) expect([fn, o]).toEqual([fn, route])
})

test('8.4.39 tables: the eleven review forms keep their home name hidden', () => {
  hidden(['see @/Users/jqdoe/x', '@/home/jqdoe/repo/a.ts', '12→/Users/jqdoe/x', '/home/jqdoe/file?', 'open /home/jqdoe/x#L3', '"/home/jqdoe"?',
    'src="/home/jqdoe/pic.png"', 's.replace("/home/jqdoe/x", "")', '^/home/jqdoe/repo', '!/home/jqdoe/x', 'the location of /home/jqdoe/x is fine'])
})

test('8.4.39 tables: the must-hide examples of the 160,000-line reading of the server rule keep their home name hidden', () => {
  hidden(['nix build /home/jqdoe/nixos#host', 'cd /home/jqdoe/projects/C#/App', 'sqlite3 "/home/jqdoe/db?mode=ro"',
    'src="/home/jqdoe/repo"; cp -r "$src" /backup', 'action="/home/jqdoe/run"', 'readonly to="/home/jqdoe/out"',
    '{"path": "/home/jqdoe/repo", "children": []}', "await fetch('/home/jqdoe/data.json')", 'rewrite /home/jqdoe/x.py today;'])
})

test('8.4.39 tables: the forms of the review of the one rule keep their home name hidden', () => {
  hidden(['a/12\u2192/home/jqdoe/x', 'src/\u2026/home/jqdoe/x', '/opt/\u7ec4\u4ef6/home/jqdoe/x', 'a\u590d\u5236\u5230/home/jqdoe/x', '++/home/jqdoe/x',
    'q=open++/home/jqdoe/x', 'href="/home/Jqane Doe/x"', "app.get('/home/Jqane Doe/x')"])
})
