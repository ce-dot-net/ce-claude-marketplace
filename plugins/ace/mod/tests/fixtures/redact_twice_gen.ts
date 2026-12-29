// Generated texts for the property "redacting twice equals redacting once" (redact_twice.test.ts): secret key words of several languages,
// separators and copulas, values of the secret shape, the labels the redaction writes, values pass 1 turns into labels, plain flags, gaps of 30 to
// 60 characters around the sentence rule's 40, sentence stops and line breaks. Deterministic: a fixed seed. Values are invented.
const KEYS = ['password', 'Password', 'secret', 'passphrase', 'credentials', 'Passwort', 'Kennwort', 'contraseña', 'senha', 'mot de passe', 'пароль',
  'パスワード', '密码', '비밀번호', 'token', 'api key', 'pwd', 'PIN', 'DB_PASSWORD', 'client_secret']
const SEPS = ['', ' ', ' ', ' is ', ' is now ', ' ist ', ' lautet ', ' es ', ' é ', ' est ', ': ', '=', ' = ', ' for the user ', ' of the account ', 'は', '是']
const LABELS = ['[redacted]', '[redacted:email]', '[redacted:phone]', '[redacted:iban]', '[redacted:env]', '[redacted:entropy]', '[redacted:url-cred]',
  '[redacted:name-value]', '[redacted:prefix:aws]', '[redacted:prefix:private-key]', '[redacted:php-define]', '[redacted:control-text]', ' [redacted] |']
// stretches pass 1 replaces by a label of its own (an e-mail address, a phone number, an IBAN, a token prefix, a high-entropy run, a URL with
// credentials) and some it leaves
const PASS1 = ['john.doe.longer.name@corp-mail.de', 'a@corp-mail.de', '+49 170 1234567', 'DE89370400440532013000', 'AKIAIOSFODNN7EXAMPLE',
  'ghp_' + 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5', 'https://bob:Hunt3rPw@db.corp-mail.de/x', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJlX3Rlc3Q',
  'Zq9xK7wPzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz', 'q8Fz2LmX9vRk4TnW7yBc3HdJ6sPa1GeU5oQi0', '--limit=100', '--password=Zq9xK7wP', 'v2.10.3-rc1']
const FLAGS = ['--limit=100', '-n=4', '--dry-run', '--since=2026', '--output=dist/v2', '--token=Zq9xK7wP', '--Zq9xK7wP!', '--user=Zq9xK7wP', '-p=Zq9xK7wP',
  '--seed=12345678', '--otp=48291355', '--id=48291355', '--port=8080', '--timeout=30s', '--out=./build/report.txt', '--pw=hunter2024']
const WORDS = ['and', 'then', 'the', 'new', 'one', 'we', 'set', 'it', 'for', 'our', 'service', 'later', 'again', 'here', 'with', 'und', 'dann', 'y', 'luego']
const STOPS = [' ', ' ', ' ', ', ', '. ', '\n', '\r\n', '! ', '。', ' (', ') ']

function rng(seed: number) {
  let s = seed >>> 0
  return () => { s = (s + 0x6d2b79f5) >>> 0; let x = s; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296 }
}
export function genTexts(n: number, seed = 20261229): string[] {
  const r = rng(seed), pick = <T>(a: T[]): T => a[Math.floor(r() * a.length)]!
  const ALNUM = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789', SYM = '!_-+#%@.'
  const value = () => {
    const len = 8 + Math.floor(r() * 12)
    let v = pick(['A', 'Q', 'Z']) + pick(['b', 'x', 'q']) + pick(['3', '7', '9'])
    while (v.length < len) v += r() < 0.12 ? pick([...SYM]) : pick([...ALNUM])
    return v
  }
  const filler = (len: number) => { let f = ''; while (f.length < len) f += (f ? ' ' : '') + pick(WORDS); return f.slice(0, len) }
  const piece = () => {
    const k = r()
    return k < 0.3 ? value() : k < 0.5 ? pick(LABELS) : k < 0.8 ? pick(PASS1) : k < 0.9 ? pick(FLAGS) : filler(4 + Math.floor(r() * 10))
  }
  const out: string[] = []
  for (let i = 0; i < n; i++) {
    let t = r() < 0.3 ? filler(Math.floor(r() * 20)) + ' ' : ''
    const parts = 1 + Math.floor(r() * 3)
    for (let p = 0; p < parts; p++) {
      const head = pick(SEPS) + (r() < 0.5 ? value() + 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzz'.slice(0, Math.floor(r() * 31)) : piece())
      // a later token 30 to 60 characters after the key word, around the reach of 40 (the filler makes up the rest after the first value)
      const gap = 30 + Math.floor(r() * 31)
      t += pick(KEYS) + head + ' ' + filler(Math.max(1, gap - head.length - 2)) + ' ' + (r() < 0.7 ? value() : piece())
      if (r() < 0.5) t += ' ' + filler(Math.floor(r() * 40))
      t += pick(STOPS)
    }
    out.push(t)
  }
  return out
}
