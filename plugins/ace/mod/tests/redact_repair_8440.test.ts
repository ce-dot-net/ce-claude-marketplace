// 8.4.40 repair: ordinary code and prose that the first 8.4.40 rules damaged stay as they are, and the rules keep hiding what they were made for.
// Checked in the text functions (redact, redactSafe, cleanText; cleanName is for names and may take a labelled part whole). Values are invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact, redactSafe } from '../lib/redact.ts'
import { cleanText } from '../lib/clean.ts'

const V = ['Wq2Zm8', 'Xt5Vb1'].join('')
const TEXT: [string, (s: string) => string][] = [['redact', redact], ['redactSafe', redactSafe], ['cleanText', s => { const o = cleanText(s) as any; return typeof o === 'string' ? o : String(o?.text ?? o) }]]
function unchanged(lines: string[]): string[] {
  const bad: string[] = []
  for (const t of lines) for (const [n, f] of TEXT) { const o = f(t); if (o !== t) bad.push(`${n}: ${JSON.stringify(t)} => ${JSON.stringify(o)}`) }
  return bad
}
function hidden(lines: string[]): string[] {
  const bad: string[] = []
  for (const t of lines) for (const [n, f] of TEXT) { const o = f(t); if (o.includes(V.slice(0, 5)) || o.includes(V.slice(-5))) bad.push(`${n} shows the value: ${JSON.stringify(t)} => ${JSON.stringify(o)}`) }
  return bad
}

// point 1: the XML element rule. An element counts only when its open tag stands at the line start, behind another tag, a blank or a quote (not glued
// to a word, '.' or ')'), and a close tag of the same name follows with no '{', '}', ';', '(' and no other tag between. No close tag: no rule.
test('element rule: generics are no tags', () => {
  const body = Array.from({ length: 40 }, (_, i) => `  const row${i} = compute(${i})`).join('\n')
  expect(unchanged([
    'async function f(): Promise<Token> {\n  const a = 1\n  return b\n}',
    'let v: Vec<Token> = Vec::new();',
    'private List<Token> lex(String s) {\n  int i = 0;\n  return out;\n}',
    'const [t, setT] = useState<AuthToken>()',
    'fn lex(s: &str) -> Vec<Token> {\n    let mut i = 0;\n    i\n}',
    'Map<String, List<Token>> m = new HashMap<>();',
    'interface A extends Base<Token> {\n  id: string\n}',
    `async function load(): Promise<Token> {\n${body}\n}`,
    `Use Array<Token> here.\n\n${body}\n\n</Token>`,
    'export function localValue(L: { localSalt?: Promise<Salt> }, root: string): Promise<Salt> {\n  return L.localSalt\n}',
  ])).toEqual([])
})
test('element rule: placeholders, markup and Android strings with prose stay', () => {
  expect(unchanged([
    'Usage: mycli login <user> <password> [--force]',
    'verify_bump.py <old_pin> <new_version>\nCompares every changed file against `git show HEAD:<file>`.',
    '<string name="forgot_password">Forgot your password?</string>',
    '<string name="password">Password</string>',
    '<Password>\n  <Input />\n</Password>',
    '<Secret name="x">\n  <Child />\n  <p>Hello world</p>\n</Secret>',
    '<Password onChange={f}>\n  Enter it\n</Password>',
    '<token>\n  <type>ident</type>\n</token>',
  ])).toEqual([])
})
test('element rule: a closed secret element still hides its value', () => {
  expect(hidden([
    `<password>${V}</password>`,
    `  <server><id>r</id><password>${V}</password></server>`,
    `<ns:ApiKey>${V}</ns:ApiKey>`,
    `<password type="plain">${V}</password>`,
    `<string name="api_key">${V}</string>`,
    `<string name="stripe_secret">${V}</string>`,
    `<password>\n  ${V}\n</password>`,
    `<password><![CDATA[${V}]]></password>`,
    `<x title="<password>${V}</password>">`,
  ])).toEqual([])
})
