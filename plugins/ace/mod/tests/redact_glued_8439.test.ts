// 8.4.39: a value glued to a secret label inside the NAME before '=' or ':' ('password.<v>:x', 'token_<v>: x', '<v>.password="..."') is hidden;
// 8.4.37 kept the whole name readable and hid only what follows the separator. The label word and every ordinary name stay as before.
// Values are invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact, redactSafe } from '../lib/redact.ts'
import { cleanName, cleanText } from '../lib/clean.ts'

const ALL: [string, (s: string) => string][] = [['redact', redact], ['redactSafe', redactSafe], ['cleanText', s => cleanText(s)?.text ?? String(cleanText(s))], ['cleanName', cleanName]]
const out = (f: (s: string) => string, s: string) => { const o = f(s) as any; return typeof o === 'string' ? o : JSON.stringify(o) }

const V = 'Wq2Zm8Xt5Vb1', W = 'Qn7NnwjtwN9QKC', H = 'Hunter2xyz'
// [text, the glued value, what stays readable (not checked for cleanName, which may take a labelled path part whole)]
const HIDE: [string, string, string[]][] = [
  [`password.${W}:x`, W, ['password.']],
  [`cat home\\password.${W}:x`, W, ['password.']],
  [`${H}.password="keys/token"`, H, ['.password=']],
  [`token_${V}: abc`, V, ['token_']],
  [`secret_${V}=x`, V, ['secret_']],
  [`api_key_${V}=x`, V, ['api_key_']],
  [`apiKey.${V}=1`, V, ['apiKey.']],
  [`access_token.${V}: x`, V, ['access_token.']],
  [`"client_secret_${V}": "x"`, V, []],  // the entropy rule takes the whole name (as in 8.4.37)
  [`db_password-${V}=abc`, V, []],
  [`senha_${V}=x`, V, ['senha_']],
  [`Passwort.${V}: x`, V, ['Passwort.']],
  [`пароль_${V}=x`, V, ['пароль']],  // the other-language rule takes the rest of the name (as in 8.4.37)
  [`${V}.token=x`, V, ['.token=']],
  [`${H}.parola_secret="keys/token"`, H, ['.parola_secret=']],
  [`export TOKEN_${V}=abc`, V, ['export TOKEN_']],
  [`cfg.passwd-${H}: y`, H, ['cfg.passwd-']],
]
test('a value glued to a label in the name before = or : is hidden (redact, redactSafe, cleanText, cleanName)', () => {
  const bad: string[] = []
  for (const [t, v, keep] of HIDE) for (const [n, f] of ALL) {
    const o = out(f, t)
    if (o.includes(v) || o.includes(v.slice(0, 5)) || o.includes(v.slice(-5))) bad.push(`${n} shows the value: ${JSON.stringify(t)} => ${JSON.stringify(o)}`)
    if (n !== 'cleanName') for (const k of keep) if (!o.includes(k)) bad.push(`${n} lost ${JSON.stringify(k)}: ${JSON.stringify(t)} => ${JSON.stringify(o)}`)
  }
  expect(bad).toEqual([])
})
test('the glued value alone goes; the label word and the rest of the name stay', () => {
  expect(redact(`token_${V}: abc`)).toBe('token_[redacted]: [redacted]')
  expect(redact(`${H}.password="keys/token"`)).toBe('[redacted].password=[redacted]')
  expect(redact(`password.${W}:x`)).toBe('password.[redacted]:x')
})

// ordinary names that hold a label word: the name stays exactly as 8.4.37 shows it (what follows the separator is not this rule's business)
const ORDINARY = ['password_reset=true', 'token_count: 5', 'api_key_header: X-Api-Key', 'passwordField: x', 'max_tokens=100', 'i18n=abc', '"password": "x"',
  'DB_PASSWORD=abc', 'password_hash=x', 'tokenizer_config=x', 'token_v2=x', 'password2=x', 'secret_name: db', 'api_key_env=API_KEY', 'auth_token_ttl=3600',
  'access_token_expires_in: 3600', 'passwordMinLength: 8', 'token_sha256Hex=x', 'secret_oauth2Client=x', 'api_key_fromBase64: x', 'token_toBase64Url=1',
  'password.validate: true', 'tokens.utf8Decoder=x', 'secret_s3BucketName=x', 'token_ec2InstanceId: x', 'password_policy.minDigits=2', 'client_secret_path: ./x',
  'token.refreshAfter: 30s', 'password_Reset2Form: x', 'TOKEN_V2_ENDPOINT=https://h.test', 'secretsManager.region: eu', 'jwt_token_header: Authorization',
  'password-input: #pw', 'token_int64Value: 0', 'secret_HTTP2Server=x', 'api_key_x509Cert: x', 'passwd.Utf8Reader=x', 'token.md5Sum=x', 'secret.ipv4address=x']
test('ordinary names with a label word keep their name as in 8.4.37', () => {
  const bad: string[] = []
  for (const t of ORDINARY) {
    const name = t.slice(0, t.search(/["']?[ \t]*[:=]/))
    for (const [n, f] of ALL) { const o = out(f, t); if (n !== 'cleanName' && !o.startsWith(name)) bad.push(`${n} ${JSON.stringify(t)} => ${JSON.stringify(o)}`) }
  }
  expect(bad).toEqual([])
})
test('code without a separator after the name and names without a label stay as they are', () => {
  for (const t of ['secretsManager.get(', 'i18n=abc', `user.${V}=x`, `cfg_${V}: y`, `const x = obj.password`, 'password_reset', `${V}.token`])
    expect(redact(t)).toBe(t)
})
