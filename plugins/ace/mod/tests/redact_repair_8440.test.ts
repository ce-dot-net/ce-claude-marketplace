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

// point 1, second round: a single token between a secret open tag and its close tag is hidden whatever characters or entities it holds; the code
// exemption is for text that reads like statements only. Lines of diffs, grep -n output and JSON-escaped text are read (nothing before '<' matters
// when the close tag is the next '<'). A key / name attribute names the secret on any element; Android '<string>' keeps its narrow reading.
test('element rule: one token between the tags is hidden whatever it holds', () => {
  expect(hidden([`<password>${V};x</password>`, `<password>a(${V}</password>`, `<password>{${V}}</password>`, `<password>${V}&amp;x</password>`,
    `<password>${V}&lt;&gt;</password>`, `<password>a&amp;b ${V}</password>`])).toEqual([])
})
test('element rule: diff, grep -n and JSON-escaped lines are read', () => {
  expect(hidden([`+<password>${V}</password>`, `-    <password>${V}</password>`, `12:<password>${V}</password>`, `settings.xml:12:  <password>${V}</password>`,
    `{"x": "<a>\\n<password>${V}</password>"}`, `a=<password>${V}</password>`, `(<password>${V}</password>)`, `x,<password>${V}</password>`])).toEqual([])
})
test('element rule: a secret key or name attribute names the value on any element', () => {
  expect(hidden([`<entry key="db.password">${V}</entry>`, `<property name="api.token">${V}</property>`, `<setting name="Secret">${V}</setting>`])).toEqual([])
  expect(unchanged(['<string name="api_key">Password</string>', '<string name="auth_token">Your token here</string>'])).toEqual([])
})

// point 3: the registry login rule ends at the command: ';', '&&', '|', a backtick, the line end or the next tool word (docker, podman, ...)
test('login -p: a later command on the same line keeps its -p', () => {
  expect(unchanged([
    'Run `docker login` and then `docker run -p 8080:80 nginx` to start.',
    'After docker login, start it with docker run -p 8080:80 nginx',
    'docker login # then docker run -p 8080:80 nginx',
    'docker login\ndocker run -p 8080:80 nginx',
    'docker login && docker run -p 8080:80 nginx',
    'docker login; mkdir -p /srv/data',
    '- docker login, docker compose -p shop up -d',
    'podman login, podman run -p 5432:5432 db',
    '| docker login | docker run -p 80:80 |',
  ])).toEqual([])
  expect(hidden([`docker login -u ci -p ${V} r.test`, `docker login \\\n  -u ci \\\n  -p ${V} r.test`, `docker login r.test && docker login -u ci -p ${V} r2.test`,
    `helm registry login r.test -u x -p ${V}`, `docker --config /d login -p=${V}`])).toEqual([])
})

// point 4: behind a secret name, a whole number behind a counting name (plural tokens, or a name ending in count, limit, length, size, max, min) and
// code that is no literal (an identifier or an expression) stay, in the attribute, element, subscript and PowerShell rules. A number behind any other
// secret name (password, pin, ...) and a literal (a quoted string, a bare token of the secret shape) still go.
test('secret-named keys with harmless values stay readable', () => {
  expect(unchanged([
    '<add key="PasswordMinLength" value="12" />',
    '<input type="password" name="password" value={password} />',
    'counts["tokens"] = 5', 'usage["max_tokens"] = 1024', 'df["tokens"] = df["text"].apply(tok)',
    'Set-Item Env:MAX_TOKENS 1024', 'Set-Item Env:TOKEN_COUNT 5', 'Set-Item Env:API_KEY $null',
    '    e["hmac"] = sign(key, _signed_part(entry_id, e))', '        trace["used_ids_tokens"] = len(_used)', '    e["hmac"] = "0" * 64',
    '    job["sig"] = Q.sign(key, job)', "    git_context['session_commits'] = commits", 'params["token"] = token', 'errors["password"] = []',
    "    read['repeated_inside_the_same_session_only'] = sum(1 for x in units if x['station'] == SAME_SESSION)",
    '    e["clean"], e["clean_sig"] = Q.CLEAN, "0" * 64',
  ])).toEqual([])
})
test('numbers behind other secret names and literals still go', () => {
  expect(hidden([`<add key="DbPassword" value="${V}" />`, `cfg['password']=${V}`, `headers["X-Api-Key"] = "${V}"`, `h["token"] = "${V}"; // note`,
    'h["token"] = `' + V + '`', `Set-Item Env:API_KEY ${V}`, `Set-Item Env:MAX_TOKENS ${V}`, `counts["tokens"] = "${V}"`, `<add key="ApiKey" value={"${V}"} />`])).toEqual([])
  const N = '48213977'
  for (const t of [`<add key="DbPassword" value="${N}" />`, `counts["password"] = ${N}`, `Set-Item Env:DB_PASSWORD ${N}`])
    for (const [n, f] of TEXT) expect([n, t, f(t).includes(N)]).toEqual([n, t, false])
})
