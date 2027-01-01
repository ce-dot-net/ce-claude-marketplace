// 8.4.40 repair: ordinary code and prose that the first 8.4.40 rules damaged stay as they are, and the rules keep hiding what they were made for.
// Checked in the text functions (redact, redactSafe, cleanText; cleanName is for names and may take a labelled part whole). Values are invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact, redactSafe } from '../lib/redact.ts'
import { cleanName, cleanText } from '../lib/clean.ts'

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

// the XML element rule and the registry login -p rule left 8.4.40 (named limits): the ordinary text that their first form damaged stays a guard
test('guard: generics stay', () => {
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
test('guard: placeholders, markup and Android strings with prose stay', () => {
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
test('guard: login lines with later commands stay', () => {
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
})

// point 4: behind a secret name, a whole number behind a counting name (plural tokens, or a name ending in count, limit, length, size, max, min) and
// code that is no literal (an identifier or an expression) stay, in the attribute, subscript and PowerShell rules. A number behind any other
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

// point 7: the name before '=key' / '=keys' stays readable only when it has a word shape: at most four words (split at separators and at a capital
// after a small letter), each of at most 11 letters, a capital only first or all capitals. A random run of letters is hidden as before 8.4.40.
test('a random letters-only name before =key stays hidden; word-shaped names stay readable', () => {
  const R = ['qWzRtPlK', 'jHgFdSaMnBvC'].join(''), r = ['qwzrtplk', 'jhgfdsamnbvc'].join('')
  expect(hidden([`/a?${R}${V}=key`])).toEqual([])
  for (const t of [`/a?${R}=key`, `KEY_${R}=keys/`, `/a?${r}=key`]) for (const [n, f] of TEXT) expect([n, t, f(t).includes(R.slice(0, 8)) || f(t).includes(r.slice(0, 8))]).toEqual([n, t, false])
  expect(unchanged(['GET /api/users?sort=key&order=asc', '/a?orderBy=key', 'KEY_DIR=keys/', 'export KEY_DIR=keys/', 'GET /v1/items?by=keys#top'])).toEqual([])
})

// point 4, follow-up: a boolean and a reference to another setting are no literal secret either ('true', '${db.password}', '$(ApiKey)')
test('booleans and setting references behind a secret name stay readable', () => {
  expect(unchanged(['<add key="RequirePasswordReset" value="true" />', '<property name="password" value="${db.password}"/>', '<Foo name="apiKey" value="$(ApiKey)"/>',
    'cfg["use_token"] = "false"', 'h["password"] = "${DB_PASSWORD}"'])).toEqual([])
  expect(hidden([`<property name="password" value="\${${V}}x"/>`, `<add key="ApiKey" value="true${V}" />`])).toEqual([])
})

// point 4, follow-up 2: a reference with a default part carries a literal: '${name:<v>}', '${NAME:-<v>}' go; a pure reference and the prefixes
// env, sys, secrets stay; a reference whose name has the secret shape goes
test('a reference with a literal default behind a secret name goes', () => {
  expect(hidden([`<property name="password" value="\${db.password:${V}}"/>`, `<add key="ApiKey" value="\${API_KEY:-${V}}" />`,
    `h["password"] = "\${DB_PASSWORD:-${V}}"`, `cfg['token'] = '\${token:${V}}'`, `<add key="ApiKey" value="\${${V}}" />`, `h["password"] = "$(${V})"`])).toEqual([])
  expect(unchanged(['<property name="password" value="${env:DB_PASSWORD}"/>'])).toEqual([])
})

// fuzz ruling: the label fix makes only the plain name right before '=key' / '=keys' readable (not before ':key', not the words before the name);
// and a secret subscript whose value ends a path part keeps the home behind it masked
test('label fix: only the plain name directly before =key is newly readable', () => {
  const e = cleanName('export KEY_DIR=keys/'), o = cleanName('GET /api/orders?by=key'), a = cleanName('/a?orderBy=key')
  expect([e.includes('export'), e.includes('KEY_DIR=keys/'), o.includes('orders'), o.includes('by=key'), a.includes('a?'), a.includes('orderBy=key')]).toEqual([false, true, false, true, false, true])
  for (const [n, f] of [...TEXT, ['cleanName', cleanName] as [string, (s: string) => string]]) expect([n, f('sort:key/' + V).startsWith('sort')]).toEqual([n, false])
  expect(redactSafe('<ns:Keys>abc</ns:Keys>')).toBe('<ns:Keys>abc</[redacted]:Keys>')
})
test('a secret subscript before a home path keeps the home masked', () => {
  const o = cleanName(`process.env['Authorization'] = '${V}', /Users/xysop/x`)
  expect([o.includes(V.slice(0, 5)), o.includes('xysop')]).toEqual([false, false])
})

// CHANGELOG probe: a number or a token of the secret shape behind a secret-named subscript key goes also with a comment after it
test('a literal behind a secret subscript key goes with a trailing comment', () => {
  const N = ['4821', '3977'].join('')
  for (const t of [`cfg["password"] = ${N} # comment`, `cfg["password"] = ${N}  // note`, `cfg['password']=${V} # x`])
    for (const [n, f] of TEXT) expect([n, t, f(t).includes(N) || f(t).includes(V.slice(0, 5))]).toEqual([n, t, false])
  expect(unchanged(['e["hmac"] = sign(key, e)  # signed'])).toEqual([])
  for (const [n, f] of TEXT) expect([n, f('counts["tokens"] = 5 # per batch')]).toEqual([n, 'counts["tokens"] = 5 # [redacted]'])  // the count stays, its comment goes
})

// a count is a whole number only: a comment start glued to it is no comment ('837465#<v>' goes whole), and the text of a comment after a count goes
test('a count glued to a comment start, and the comment after a count, do not spare a value', () => {
  const S = ['xQ9v', 'Lm2Rt'].join('')
  for (const t of [`Set-Item Env:API_TOKENS 837465#${S}`, `Set-Item Env:API_TOKENS 837465//${S}`, `cfg["tokens"] = 5 # ${S}`, `cfg["max_tokens"] = 5; // ${S}`, `Set-Item Env:MAX_TOKENS 1024 # ${S}`])
    for (const [n, f] of TEXT) expect([n, t, f(t).includes(S.slice(0, 5)) || f(t).includes(S.slice(-5))]).toEqual([n, t, false])
  for (const [n, f] of TEXT) expect([n, f(`cfg["tokens"] = 5 # ${S}`).startsWith('cfg["tokens"] = 5 # ')]).toEqual([n, true])
})
