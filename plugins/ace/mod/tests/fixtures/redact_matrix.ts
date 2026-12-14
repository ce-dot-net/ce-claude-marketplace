// Redaction matrix: key variants x characters inside the value x quoting forms, generated, invented secrets only.
// Every value holds the two markers 'hunter2' and 'planted' around the character under test; a cell passes when neither marker
// remains (also the part after a backslash, a quote or a space). Twin: tests/test_redact_matrix.py builds the same cells with the
// same ids (the parity test there compares both chains cell by cell). RESIDUAL lists the cells left out on purpose.
export const PARTS = ['hunter2', 'planted']

export const KEYS = ['PASSWORD', 'PASSWD', 'PWD', 'SECRET', 'TOKEN', 'API_KEY', 'APIKEY', 'ACCESS_KEY', 'PRIVATE_KEY', 'CLIENT_SECRET', 'AUTH',
  'MY_SERVICE_PASSWORD', 'password', 'api_key', 'token', 'Password', 'ApiKey', 'clientSecret', 'db_password_hash', 'old_pwd', 'auth_token',
  'api-key', 'access-key', 'client-secret', 'db.password', 'client.secret', 'api.token']

const CHARS: [string, string][] = [['backslash-mid', '\\'], ['escaped-dquote', '\\"'], ['dquote', '"'], ['squote', "'"], ['backtick', '`'],
  ['space', ' '], ['tab', '\t'], ...[...'$!#%&;|<>(){}[]@:,=/'].map(c => [`char-${c}`, c] as [string, string]), ['umlaut', 'äöü'],
  ['cyrillic', 'пароль'], ['emoji', '😀'], ['none', '']]
export const VALUES: [string, string][] = [...CHARS.map(([n, c]) => [n, `hunter2${c}planted`] as [string, string]),
  ['backslash-start', '\\hunter2planted'], ['backslash-trailing', 'hunter2planted\\'], ['backslash-double', 'hunter2\\\\planted'],
  ['nonascii-start', 'ühunter2planted'], ['long', 'hunter2' + 'x'.repeat(2000) + 'planted'], ['empty', '']]

const kebab = (k: string) => k.replace(/([a-z])([A-Z])/g, '$1-$2').replace(/[_.]/g, '-').toLowerCase()
const dq = (v: string) => v.replace(/"/g, '\\"')

// [form, build(key, value) -> text | object]
export const FORMS: [string, (k: string, v: string) => string | object][] = [
  ['bare', (k, v) => `${k}=${v}`],
  ['dquoted', (k, v) => `${k}="${dq(v)}"`],
  ['dquoted-raw', (k, v) => `${k}="${v}"`],
  ['squoted', (k, v) => `${k}='${v}'`],
  ['backtick', (k, v) => `${k}=\`${v}\``],
  ['env-file', (k, v) => `NODE_ENV=production\n${k}=${v}\nPORT=3000`],
  ['export', (k, v) => `export ${k}="${dq(v)}"`],
  ['json', (k, v) => JSON.stringify({ [k]: v })],
  ['json-pretty', (k, v) => JSON.stringify({ name: 'svc', [k]: v, port: 3000 }, null, 2)],
  ['json-in-json', (k, v) => JSON.stringify({ body: JSON.stringify({ [k]: v }) })],
  ['json-escaped-raw', (k, v) => `{\\"${k}\\": \\"${v}\\"}`],
  ['yaml', (k, v) => `config:\n  ${k}: ${v}\n  port: 3000`],
  ['yaml-quoted', (k, v) => `${k}: "${dq(v)}"`],
  ['heredoc', (k, v) => `cat > .env <<'EOF'\n${k}=${v}\nEOF`],
  ['url-query', (k, v) => `GET https://api.svc.io/v1/items?${k.toLowerCase()}=${encodeURIComponent(v)}&page=2`],
  ['cli-eq', (k, v) => `mycli --${kebab(k)}=${v}`],
  ['cli-space', (k, v) => `mycli --${kebab(k)} ${v}`],
  ['cli-quoted', (k, v) => `mycli --${kebab(k)} "${dq(v)}"`],
  ['bash-input', (k, v) => ({ tool_name: 'Bash', tool_input: { command: `export ${k}="${dq(v)}" && ./run.sh`, description: 'run' } })],
  ['bash-response', (k, v) => ({ tool_name: 'Bash', tool_response: { stdout: `NODE_ENV=production\n${k}=${v}\n`, stderr: '', interrupted: false } })],
  ['deep-key', (k, v) => ({ config: { [k]: v } })],
]
// forms that do not depend on a key word
export const KEYLESS: [string, (v: string) => string | object][] = [
  ['url-userinfo', v => `git clone https://deploy:${encodeURIComponent(v)}@git.internal.io/org/repo.git`],
  ['bearer', v => `Authorization: Bearer ${v}`],
  ['curl-bearer', v => `curl -H "Authorization: Bearer ${dq(v)}" https://api.svc.io/v1`],
  ['bearer-input', v => ({ tool_name: 'Bash', tool_input: { command: `curl -H "Authorization: Bearer ${dq(v)}" https://api.svc.io` } })],
]

// Cells deliberately not required (see the report / changelog note): [id regex, reason]
// (two earlier gap cases are cells here: 'json-escaped-raw' = {\"password\": \"hunter2planted\"}, 'json ‖ * ‖ backslash-mid')
export const RESIDUAL: [RegExp, string][] = [
  [/^(?:url-query|url-userinfo) ‖ .* ‖ squote$/, "a raw ' inside a URL: a quote ends a URL token (quoted URLs 'https://…' keep their closing quote; the url-userinfo regex is the spec of the linear scan); encodeURIComponent leaves ' unencoded"],
]

export type Cell = { id: string, input: string | object, parts: string[] }
export function cells(): Cell[] {
  const out: Cell[] = []
  for (const [vn, v] of VALUES) {
    const parts = PARTS.filter(p => v.includes(p))
    for (const k of KEYS) for (const [fn, f] of FORMS) out.push({ id: `${fn} ‖ ${k} ‖ ${vn}`, input: f(k, v), parts })
    for (const [fn, f] of KEYLESS) out.push({ id: `${fn} ‖ - ‖ ${vn}`, input: f(v), parts })
  }
  return out
}
export const residual = (id: string) => RESIDUAL.some(([r]) => r.test(id))

// Prose that must come out unchanged (the words password / token / secret in ordinary sentences, short ids).
export const PROSE = ['Please reset your password in the settings page.', 'The token expired, so the request failed.',
  'Use a secret manager for production.', 'Rotate the API key every 90 days.', 'auth is handled by the gateway',
  'session abc123 started', 'Fixed the pwd command output.', 'The author field is required.', 'id: 42', 'see issue #123 and PR #63']
