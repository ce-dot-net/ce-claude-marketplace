// Secret redaction (8.1.3 + full steps), FAIL-CLOSED: Claude Code does not redact hook inputs, so every text the trace sends,
// the task state stores or Haiku sees goes through redact(). Rule DATA lives in lib/redact_rules.ts; this file is the engine.
// Layers, in this order (each later layer leaves an earlier '[redacted' value alone):
//    1. stdin bodies of --password-stdin / --with-token (here-strings, here-docs)    redactStdin      '[redacted]'
//    2. key / flag / header spans (password=, --token, mysql -p, Bearer ...)          SPAN_RULES       '[redacted]'
//    3. echo | --password-stdin, URL userinfo, the 8.1.3 token prefixes / JWTs        SECRET_RULES     '[redacted]'
//    4. PEM private keys (to the END line, else to the text end)                     redactPem        '[redacted:prefix:private-key]'
//    5. known token prefixes (aws, google, gitlab, stripe, huggingface, shopify)      PREFIX_RULES     '[redacted:prefix:<name>]'
//    6. .env lines with a secret-like key segment                                    ENV_LINE         '[redacted:env]'
//    7. user:password@host without a scheme                                          URL_CRED         '[redacted:url-cred]'
//    8. file formats: .netrc, .pgpass, docker auth, cookie jar, PHP define()         FORMAT_RULES     '[redacted:<kind>]'
//    9. name / value pairs (K8s env YAML, JSON {name|key, value})                    NV_RULES         '[redacted:name-value]'
//   10. personal data: IBAN, e-mail, phone (+CC, national after a keyword), PII keys  PII_RULES        '[redacted:email|phone|iban]'
//       (an e-mail address with letters outside ASCII: pass 2, emailSpans, '[redacted]')
//   11. high entropy runs                                                            redactEntropy    '[redacted:entropy]'
// plus, in pass 2 (langSpans): the key words of other languages (lib/redact_words.ts, the treatment of the English word of their class) and every
// key-word rule once more on the match reading of the text (invisible characters, full-width ASCII, Unicode spaces, look-alike letters, escapes)
// and the prose rule (U2, sentenceSpans): a token of the secret shape told after a secret key word in the same sentence, without a separator, at
// most 40 characters on, counted on the original text and its match reading (never on pass 1's output, whose labels are shorter than what they
// replaced); a plain command-line flag with a harmless value (plainFlag: '--limit=100', '--timeout=30s') is no such token.
// deepRedact applies redact() to every string of a structured value and drops the whole value under a secret-named key.
// ponytail: over-redacts on purpose (a key span takes the rest of the line), never under-redacts.
// KNOWN LIMITS (README): bare secrets with no key word and no known format (a lowercase or hex token, anything under 20 chars, an
// unlabelled value in prose), hex-only key material (SHAs and UUIDs must stay readable), a .netrc password more than four lines after its machine line.
// Personal data: names and postal addresses, quoted local parts (outside the PII key rule), bare national
// phone numbers without a keyword, and a '+' diff constant of 11-15 digits with a valid country code (redacted: a false alarm).
// The only redaction since 8.4.12 (the Python redact.py is gone); fixture tests-fixtures/secret-filter/cases.json (redact.test.ts). Comments below that name
// `redact.py _x` as a twin record where a rule came from.
// Linear: no backtracking regex, indexOf scans, cached next matches.
import { DOMAIN_MAX, EMAIL_FILE_TLDS, EMAIL_SCALE, ENTROPY_LEN_FACTOR, ENTROPY_MIN, ENTROPY_RUN, ENV_HARMLESS, ENV_LINE, ENV_SEGS, ENV_STRIP,
  EXAMPLE_DOMAINS, EXAMPLE_TLDS, FORMAT_RULES, IBAN_LEN, IBAN_SEP, KW_VERSION, KW_VERSION_DIGITS_MAX, KW_CALL_PHONE, EMAIL_CALL_TLD_MAX, PII_KEY_PHONE, NV_RULES, OBJECT_ID, PHONE_CC, PHONE_REJECT, PII_KEY_KIND, PII_KEY_SUFFIX, PII_RULES,
  ADD_MAX_SPANS, ADD_RULES, PREFIX_RULES, REDACT_BLOCK, SECRET_RULES, SPAN_RULES, SWITCH_MIN, URL_CRED,
  KEY_SHAPES, JWT_TAIL, PHONE_KW_INTL, PROSE_ATTACHED, PROSE_DIRECT, PROSE_EN, PROSE_EN_COPULA, PROSE_GAP, PROSE_KEEP, PROSE_UUID, PROSE_VERSION, PROSE_PATH, PROSE_SEGMENT, PROSE_TOKEN, EMAIL_LOCAL, EMAIL_DOMAIN, EMAIL_SHORT, CRED_PROSE, CRED_VALUE, START, START_BLOCK, START_EMPTY, START_NV_JSON, START_ENV, START_HEAD, START_LINE_HEAD, START_NV, START_NV_848, START_NV_JSON_848, START_PGPASS, START_NAME_X, START_PLACEHOLDER, START_SEGS,
  START_LONE, START_OPEN_REF, START_VF, START_VF_NAME, START_VF_JSON, START_VF_JSON_HEAD, NETRC_LINES, START_TAIL_RE, START_NUM, START_KEY, START_AUTH_KEEP, VALUE_CODE, VALUE_FORMAT, VALUE_PROSE, VALUE_TAIL, CLOSE_TAIL, PIPED, WEAK_SEGS, START_CLOSED, ESC_COOKIE, ESC_COOKIE_VALUE, ESC_DEFINE, QUOTE_OR_EOL } from './redact_rules'

import { back, keyClass, listedName, norm, OPEN_SECRET } from './redact_words'
import { homeSpans, maskHome } from './home'
import { PyFloat } from './pyjson'
export { ENTROPY_LEN_FACTOR, ENTROPY_MIN, REDACT_BLOCK, SWITCH_MIN } from './redact_rules'

// ---------- layer 1: stdin bodies ----------
// Run BEFORE the span rules (which cut the line at the flag): the stdin value of --password-stdin / --with-token that they
// cannot see. A LOGICAL line is the physical lines joined over an unescaped trailing backslash (and, below, over a
// multi-line quoted here-string word). On a logical line holding the flag (any case, left or right of the value, behind a
// pipe): every shell word after a '<<<' (quotes, $'..', backslashes; a word starting $( ` ${ runs to the end of the logical
// line; an open quote runs to the closing quote on a later line, else to the TEXT END) and the body of every here-doc
// ('<<[-]DELIM', quoted or \DELIM; case-sensitive; '<<-' allows leading tabs) on the lines below, up to the terminator line, or
// to the TEXT END when there is none or the delimiter cannot be parsed. Fail closed, a heuristic, not a shell parser. Linear:
// one cheap flag test first, no backtracking regex. Parity: redact.py _redact_stdin.
const STDIN_FLAG = /--(?:password-stdin|with-token)/i
const WORD_END = ' \t\n;&|)'
const DELIM_END = ' \t\n;&|)<>\'"\\('
const DELIM_MAX = 256
// The end of the shell word starting at i in text (an open quote runs to the closing quote on a later line, else to the end).
function stdinWordEnd(t: string, i: number): number {
  const n = t.length
  while (i < n && !WORD_END.includes(t[i]!)) {
    const c = t[i]
    if (c === '\\') i += 2
    else if (c === "'" || c === '"' || (c === '$' && t[i + 1] === "'")) {
      const q = c === '$' ? "'" : c, esc = q === '"' || c === '$'
      let j = c === '$' ? i + 2 : i + 1
      while (j < n && t[j] !== q) j += esc && t[j] === '\\' ? 2 : 1
      if (j >= n) return n
      i = j + 1
    } else i++
  }
  return Math.min(i, n)
}
// The end (index of the '\n' or text end) of the logical line that holds index p.
function logicalEnd(t: string, p: number): number {
  let e = t.indexOf('\n', p)
  while (e >= 0) {
    let b = 0
    while (e - 1 - b >= p && t[e - 1 - b] === '\\') b++
    if (b % 2 === 0) return e
    e = t.indexOf('\n', e + 1)
  }
  return t.length
}
// The delimiters of the here-docs on one logical line: [delimiter, dash][], or null when one cannot be parsed.
function hereDocs(l: string): [string, boolean][] | null {
  const out: [string, boolean][] = []
  let k = 0
  while ((k = l.indexOf('<<', k)) >= 0) {
    if (l[k + 2] === '<') { k += 1; continue }
    if (k > 0 && l[k - 1] === '<') { k += 2; continue }
    let i = k + 2
    const dash = l[i] === '-'
    if (dash) i++
    while (l[i] === ' ' || l[i] === '\t') i++
    let d: string
    if (l[i] === "'" || l[i] === '"') { const e = l.indexOf(l[i]!, i + 1); if (e < 0) return null; d = l.slice(i + 1, e); i = e + 1 }
    else { if (l[i] === '\\') i++; let e = i; while (e < l.length && !DELIM_END.includes(l[e]!)) e++; d = l.slice(i, e); i = e }
    if (!d || d.length > DELIM_MAX) return null
    out.push([d, dash])
    k = i
  }
  return out
}
function redactStdin(t: string): string {
  if (!STDIN_FLAG.test(t)) return t
  const n = t.length, out: string[] = []
  let p = 0, nextK = -2
  while (p <= n) {
    let e = logicalEnd(t, p)
    let flag = STDIN_FLAG.test(t.slice(p, e))
    const words: [number, number][] = []
    let pos = p
    for (;;) {
      if (nextK !== -1 && nextK < pos) nextK = t.indexOf('<<<', pos)
      if (nextK < 0 || nextK >= e) break
      let s = nextK + 3
      while (t[s] === ' ' || t[s] === '\t' || (t[s] === '\\' && t[s + 1] === '\n')) s += t[s] === '\\' ? 2 : 1
      const subst = t[s] === '`' || (t[s] === '$' && (t[s + 1] === '(' || t[s + 1] === '{'))
      const w = subst ? e : stdinWordEnd(t, s)
      words.push([s, w])
      if (w > e) { const e2 = logicalEnd(t, w); flag = flag || STDIN_FLAG.test(t.slice(e, e2)); e = e2 }
      pos = Math.max(w, nextK + 3)
    }
    if (!flag) { out.push(t.slice(p, e)); p = e + 1; continue }
    let line = '', q = p
    for (const [s, w] of words) { line += t.slice(q, s) + (w > s ? '[redacted]' : ''); q = w }
    out.push(line + t.slice(q, e))
    const docs = hereDocs(t.slice(p, e))
    let ls = e + 1
    if (!docs) { if (ls <= n) out.push('[redacted]'); break }
    let done = false
    for (const [d, dash] of docs) {
      if (ls > n) break
      let b = ls, found = false
      while (b <= n) {
        let le = t.indexOf('\n', b); if (le < 0) le = n
        const ln = t.slice(b, le)
        if ((dash ? ln.replace(/^\t+/, '') : ln) === d) { found = true; if (b > ls) out.push('[redacted]'); out.push(ln); ls = le + 1; break }
        b = le + 1
      }
      if (!found) { out.push('[redacted]'); done = true; break }
    }
    if (done) break
    p = ls
  }
  return out.join('\n')
}

// ---------- layer 2: key / flag / header spans ----------
const BLANK_LINE = /\n[ \t\r]*\n/g
const URL_VALUE_END = /[&# \t\n\r\x0b\x0c"']/g
const TOKEN_SEP = ' \t\n\r\x0b\x0c"\''
const searchFrom = (rx: RegExp, s: string, pos: number) => { rx.lastIndex = pos; return rx.exec(s) }
// Round 10 / L3: the first keyword at or after pos whose own line (after it) holds the flag: the same match as kw[^\n]*?flag,
// linear: when a keyword's line has no flag, no later keyword on that line can have one (its range is a subset): skip the line.
function lazySearch([kw, flag]: [RegExp, RegExp], s: string, pos: number, cache: ScanCache): RegExpExecArray | null {
  for (;;) {
    const m = searchFrom(kw, s, pos)
    if (!m) return null
    const from = m.index + m[0].length
    // Round 11 / W1: the end of the line cached too (one long line was rescanned per keyword)
    if (cache.eol === undefined || cache.eol < from) { const e = s.indexOf('\n', from); cache.eol = e < 0 ? s.length : e }
    const eol = cache.eol
    // Round 11 / W1: the flag's next match cached like the rule matches (no copy of the rest of the line per keyword)
    if (cache.f === undefined || (cache.f !== null && cache.f.index < from)) cache.f = searchFrom(flag, s, from)
    const f = cache.f
    if (f && f.index < eol) return Object.assign([s.slice(m.index, f.index + f[0].length)], { index: m.index, input: s, groups: undefined }) as any
    pos = eol
  }
}
// The 'key' / 'flag' scanners (rules and reasons: redact_rules.ts). Twins: redact.py _key_search / _flag848_search / _flag_add_search.
type ScanCache = { f?: RegExpExecArray | null; eol?: number; from?: number; runEnd?: number; q?: number; close?: Map<number, number>; line?: LineCache; plain?: (a: number, b: number) => boolean }
const NAME_RUN = /[A-Za-z0-9_ÄÖÜäöüß-]*/y  // umlauts: 'token_schlüssel', 'passwort_für_admin'
const KEY_RUN = /key[A-Za-z0-9-]*/iy
const API_END = /api$/i
const QUOTE_CHAR = /["'`]/g
const BRACKET = /[()[\]{}]/g
// 'auth: refresh expiry off by one' (a conventional commit scope): after a bare auth with ':' a rest of the line of >= 3
// lowercase words (and an optional PR ref ' (#42)') is prose, not a secret. ponytail: a lowercase multi-word passphrase after a bare 'auth:' stays (8.4.8 had no bare auth key).
const AUTH_PROSE = /[a-z]+(?: [a-z]+){2,}\.?(?: \(#\d+\))?(?=\r?\n|$)/y
// The first echo / printf / tee / '<<<' of the line holding p, found once per line.
type LineCache = { ls: number, eol: number, at: number }
function piped(s: string, p: number, c: LineCache): boolean {
  if (p < c.ls || p > c.eol) {
    c.ls = s.lastIndexOf('\n', p - 1) + 1
    const e = s.indexOf('\n', p)
    c.eol = e < 0 ? s.length : e
    const m = PIPED.exec(s.slice(c.ls, c.eol))
    c.at = m ? c.ls + m.index : s.length
  }
  return c.at < p
}
const newLine = (): LineCache => ({ ls: 1, eol: 0, at: 0 })
// The quote of a string still open before position k on its line (looking back at most 200 chars; further: unknown, none).
function openQuote(s: string, k: number): string {
  const w = s.slice(Math.max(0, k - 201), k), nl = w.lastIndexOf('\n')
  if (nl < 0 && k > 201) return ''
  let q = ''
  for (const c of w.slice(nl + 1)) if (!q && (c === '"' || c === "'" || c === '`')) q = c; else if (c === q) q = ''
  return q
}
// The whole rest of the line behind the key `name` (at k) is no value (rules: redact_rules.ts VALUE_CODE).
// caseless (the key words of other languages only): a name without cased letters is not 'all capitals'; the released rules pass false
function harmless(s: string, v: number, name: string, k: number, c: LineCache, caseless = false): boolean {
  if ((name === name.toUpperCase() && !(caseless && name === name.toLowerCase())) || piped(s, v, c)) return false  // all capitals (an env name)
  const w = s.slice(v, v + 201), nl = w.indexOf('\n')
  if (nl < 0 && w.length > 200) return false
  let body = nl < 0 ? w : w.slice(0, nl)
  const open = openQuote(s, k), i = open ? body.indexOf(open) : -1
  if (i >= 0) { if (!CLOSE_TAIL.test(body.slice(i + 1))) return false; body = body.slice(0, i) }
  if (/["'`]/.test(body)) return false
  if (VALUE_CODE.test(body) || (i >= 0 && VALUE_FORMAT.test(body))) return true
  const own = name.replace(/^_+/, '')
  if (body.startsWith(own) && VALUE_TAIL.test(body.slice(own.length))) return true  // conn=conn
  return (name === 'auth' || name === 'conn') && s[k - 1] !== '-' && s[k - 1] !== '.' && VALUE_PROSE.test(body)
}
const fakeMatch = (s: string, a: number, b: number) => Object.assign([s.slice(a, b)], { index: a, input: s, groups: undefined }) as any as RegExpExecArray
// 'pin' / 'pincode' is a key word only at a segment ('_', '-', '.', any non-letter) or camel-case boundary: userPin, simPIN, not spin / pinned.
function pinWord(s: string, a: number, b: number): boolean {
  const letter = /\p{L}/u, low = /[a-z]/, up = /[A-Z]/, before = s[a - 1] ?? '', after = s[b] ?? ''
  return (!letter.test(before) || (low.test(before) && up.test(s[a]!))) && (!letter.test(after) || (up.test(after) && (low.test(s[b - 1]!) || low.test(s[b + 1] ?? ''))))  // userPinHash, PINNeu (not PINNED)
}
// 8.4.8's key rule (pass 1) and the key addition (pass 2): a secret word starts the key; the name run after it is read once per run (a
// later word in the same run ends at the same place, so a failing tail skips the whole run: 8.4.8's leftmost match, linear); in pass 2 a
// bare auth / .key key (group 1) skips a code value and 'auth:' prose.
function keySearch([start, tail]: [RegExp, RegExp], s: string, pos: number, c: ScanCache): RegExpExecArray | null {
  for (;;) {
    const m = searchFrom(start, s, pos)
    if (!m) return null
    const we = m.index + m[0].length
    if (/^pin/i.test(m[0]) && !pinWord(s, m.index, we)) { pos = m.index + 1; continue }
    if (c.from === undefined || we < c.from || we > c.runEnd!) { searchFrom(NAME_RUN, s, we); c.from = we; c.runEnd = NAME_RUN.lastIndex }
    const t = searchFrom(tail, s, c.runEnd!)
    if (!t) { pos = c.runEnd!; continue }
    const v = c.runEnd! + t[0].length
    if (m[1] !== undefined && (codeValue(s, v, c) || (t[0].includes(':') && m[1].toLowerCase() === 'auth' && searchFrom(AUTH_PROSE, s, v) && !piped(s, v, c.line ??= newLine())))) { pos = m.index + 1; continue }
    // pass 2 only (pass 1's rows have no group 1 and no '-key'): code or prose behind a bare auth / .key / -key key
    const base = m[1] ?? (m[0][0] === '-' ? m[0].slice(1) : undefined)
    if (base !== undefined) {
      let k = m.index
      while (k > 0 && m.index - k < 64 && /[A-Za-z0-9_]/.test(s[k - 1]!)) k--  // verify_auth, not auth
      if (harmless(s, v, s.slice(k, m.index) + base, k, c.line ??= newLine())) { pos = m.index + 1; continue }
    }
    return fakeMatch(s, m.index, v)
  }
}
// The value span of a KEY addition (flag additions keep the rest of the line): none for a bare true / false / null / number (JSON stays valid; a numeric PIN is a documented gap);
// a quoted value: inside its quotes, up to the same quote token (same backslash run) on the line (an empty quoted value: unclear); a bracket value: to its closing bracket
// on the line; an unquoted value: to the first ',' / ')' / ']' / '}' at bracket depth 0; when the end is not clear (a quote inside an
// unquoted value, an empty value, no closing token on the line, anything but a clear rest after it): to the end of the line. A bare
// literal skips the addition only when it is the whole value (the rest of the line is clear), so 'auth: 12345 Zq9Xk7Wp' is hidden.
const BARE_VALUE = /(?:true|false|null|-?\d+(?:\.\d+)?)(?=[ \t\r\n,}\])]|$)/y
// A quote token is a backslash run (maybe empty) and the quote right after it. One forward pointer on the current line: a run is read
// once, never re-entered (a regex '\\*["\']' retried from every position of a long run is quadratic).
const bsEnd = (s: string, i: number, eol: number) => { while (i < eol && s[i] === '\\') i++; return i }
const isQuote = (ch: string | undefined) => ch === '"' || ch === "'"
function valueSpan(s: string, v: number, eol: number, c: ScanCache): [number, number] | null {
  const b = searchFrom(BARE_VALUE, s, v)
  if (b && searchFrom(CLEAR_BARE, s, v + b[0].length)) return null
  const qe = bsEnd(s, v, eol)
  if (qe < eol && isQuote(s[qe])) {
    const run = qe - v, qc = s[qe], from = qe + 1
    for (let i = from; i < eol; ) {
      const j = bsEnd(s, i, eol)
      if (j < eol && s[j] === qc && j - i === run) return i > from && searchFrom(CLEAR_VALUE, s, j + 1) ? [from, i] : [v, eol]
      i = j + 1  // past the run and the character after it (a quote of another token, or no token start)
    }
    return [v, eol]
  }
  const ch = s[v]
  if (ch === '(' || ch === '{' || ch === '[') { const e = closeMap(s, c).get(v); return e !== undefined && e < eol && searchFrom(CLEAR_VALUE, s, e + 1) ? [v, e + 1] : [v, eol] }
  let depth = 0
  for (let i = v; i < eol; i++) {
    const x = s[i]!
    if (x === '"' || x === "'" || x === '`') return [v, eol]
    if (x === '(' || x === '[' || x === '{') depth++
    else if (x === ')' || x === ']' || x === '}') { if (depth === 0) return i > v && searchFrom(CLEAR_VALUE, s, i) ? [v, i] : [v, eol]; depth-- }
    else if (x === ',' && depth === 0) return i > v && searchFrom(NEXT_KEY, s, i) ? [v, i] : [v, eol]
  }
  return [v, eol]
}
// The rest of the line after a value is clear only when it is blanks to the line end, or ',' / ')' / ']' / '}' then blanks and a key
// ('port:', '"port":', 'port=') or the line end; after a quoted / bracket / unquoted value also a comment start after a blank (' #', ' //'). Anything
// else (a word, a quote, more value) keeps the end unclear: to the end of the line. An unquoted value ends at a ',' only when a key follows.
const CLEAR_BARE = /[ \t\r]*(?:(?=\n|$)|[,}\])]+[ \t\r]*(?:(?=\n|$)|["']?[A-Za-z_][A-Za-z0-9_.-]*["']?[ \t]*[:=]))/y
const CLEAR_VALUE = /(?:[ \t\r]*(?=\n|$)|[ \t]+(?:#|\/\/)|[ \t\r]*[,}\])]+(?:[ \t\r]*(?=\n|$)|[ \t]+(?:#|\/\/)|[ \t\r]*["']?[A-Za-z_][A-Za-z0-9_.-]*["']?[ \t]*[:=]))/y
const NEXT_KEY = /,[ \t]*["']?[A-Za-z_][A-Za-z0-9_.-]*["']?[ \t]*[:=]/y
// The bracket pairs of the text, found once (a stack over all brackets).
function closeMap(s: string, c: ScanCache): Map<number, number> {
  if (!c.close) {
    const close = new Map<number, number>(), st: number[] = []
    BRACKET.lastIndex = 0
    for (let b; (b = BRACKET.exec(s)); ) { if ('([{'.includes(b[0])) st.push(b.index); else if (st.length) close.set(st.pop()!, b.index) }
    c.close = close
  }
  return c.close
}
// Code after a bare auth / .key key: '=' while the rest of the line has no quote; '(', '{', '[' while the bracket closes before any quote.
// The next quote and the line end are cached forward, the bracket pairs found once per text (a stack over all brackets).
function codeValue(s: string, v: number, c: ScanCache): boolean {
  const ch = s[v]
  if (ch !== '=' && ch !== '(' && ch !== '{' && ch !== '[') return false
  if (c.q === undefined || c.q < v) { const m = searchFrom(QUOTE_CHAR, s, v); c.q = m ? m.index : s.length }
  if (ch === '=') {
    if (c.eol === undefined || c.eol < v) { const e = s.indexOf('\n', v); c.eol = e < 0 ? s.length : e }
    return c.q >= c.eol
  }
  const e = closeMap(s, c).get(v)
  return e !== undefined && c.q > e
}
// 8.4.8's flag rule `--[A-Za-z0-9-]*WORD[A-Za-z0-9-]*(?:=|[ \t]+)` (pass 1), linear: from the first '--' the name run (no '_') must hold
// a word and end at '=' or a blank; the one word with '_' (api_key) may join a second run. A later '--' inside the run ends at the same
// place, so a failing start skips the run (8.4.8's leftmost match).
function flag848Search([name, word]: [RegExp, RegExp], s: string, pos: number, _c: ScanCache): RegExpExecArray | null {
  for (;;) {
    const m = searchFrom(name, s, pos)
    if (!m) return null
    let e = m.index + m[0].length
    pos = e
    word.lastIndex = 0
    let ok = word.test(m[1]!)
    if (s[e] === '_' && API_END.test(m[1]!) && searchFrom(KEY_RUN, s, e + 1)) { e = KEY_RUN.lastIndex; ok = true }
    if (!ok) continue
    let v = e
    if (s[e] === '=') v++
    else { while (s[v] === ' ' || s[v] === '\t') v++; if (v === e) continue }
    return fakeMatch(s, m.index, v)
  }
}
// The flag addition (pass 2): '--NAME' (NAME = [A-Za-z0-9_-]*) with a secret word anywhere in it, then '=' or blanks.
function flagAddSearch([name, word]: [RegExp, RegExp], s: string, pos: number, _c: ScanCache): RegExpExecArray | null {
  for (;;) {
    const m = searchFrom(name, s, pos)
    if (!m) return null
    const ne = m.index + m[0].length
    pos = ne
    word.lastIndex = 0
    if (!word.test(m[1]!)) continue
    let v = ne
    if (s[ne] === '=') v++
    else { while (s[v] === ' ' || s[v] === '\t') v++; if (v === ne) continue }
    return fakeMatch(s, m.index, v)
  }
}
// The key words of other languages (lib/redact_words.ts keyClass), scanned on the match reading. A key is a run of letters, marks, digits, '_', '-', '.'
// followed by the tail; each run is read once (a run without a tail or a listed word skips to its end). wordSearch: secret class, pass-1 tail and
// extent ('password' in pass 1: to the line end and the block below); wordAddSearch: the 'key+' tail and value span, a key-class word with the exemptions
// of a bare '.key' (codeValue, harmless); wordFlagSearch: '--NAME' with a listed word as a segment, then '=' or blanks (to the line end, as 'flag+').
function wordRun([run, tail]: [RegExp, RegExp], s: string, pos: number, c: ScanCache, ok: (cls: string, a: number, e: number, v: number) => boolean): RegExpExecArray | null {
  for (;;) {
    const m = searchFrom(run, s, pos)
    if (!m) return null
    const a = m.index, e = a + m[0].length, t = searchFrom(tail, s, e)
    // a run that holds an English or German key word is left to the released rules (their windows and exemptions; nothing changes for those words)
    if (t) { const cls = keyClass(s, a, e, true, c.plain); if (cls && !releasedWord(s.slice(a, e)) && ok(cls, a, e, e + t[0].length)) return fakeMatch(s, a, e + t[0].length) }
    pos = e
  }
}
const wordSearch = (rx: [RegExp, RegExp], s: string, pos: number, c: ScanCache) => wordRun(rx, s, pos, c, cls => cls === 'secret')
const wordAddSearch = (rx: [RegExp, RegExp], s: string, pos: number, c: ScanCache) =>
  wordRun(rx, s, pos, c, (cls, a, e, v) => cls === 'secret' || !(codeValue(s, v, c) || harmless(s, v, s.slice(a, e), a, c.line ??= newLine(), true)))
function wordFlagSearch([name]: [RegExp, RegExp], s: string, pos: number, c: ScanCache): RegExpExecArray | null {
  for (;;) {
    const m = searchFrom(name, s, pos)
    if (!m) return null
    const ne = m.index + m[0].length
    pos = ne
    // a flag name the released flag rows take (a released word, and a name of their characters only) is theirs
    if (!m[1] || !keyClass(s, m.index + 2, ne, false, c.plain) || (RELEASED_FLAG.test(m[1]) && /^[A-Za-z0-9_üÜ-]*$/.test(m[1]))) continue
    let v = ne
    if (s[ne] === '=') v++
    else { while (s[v] === ' ' || s[v] === '\t') v++; if (v === ne) continue }
    return fakeMatch(s, m.index, v)
  }
}
const SCANNERS: Record<string, typeof lazySearch> = { key: keySearch, flag: flag848Search, 'key+': keySearch, 'flag+': flagAddSearch, word: wordSearch, 'key+w': wordAddSearch, 'flag+w': wordFlagSearch }
const WORD_RUN = /[\p{L}\p{M}\p{Nd}_.-]+/gu
// the unconditional key words of the released rules (SPAN_RULES 'key': hidden whatever the value): a run holding one is theirs. The weak
// alternatives of ADD_RULES 'key+' ('-key', '.key', a bare 'auth', which exempt code and plain values) never take a run from a listed word.
const RELEASED_KEY = new RegExp((SPAN_RULES[0]![1] as [RegExp, RegExp])[0].source, 'gi')
// the released key rule takes this run: a released key word in it ('pin' / 'pincode' only at a word or camel-case boundary: pinWord) whose name run
// (NAME_RUN) reaches the end of the run, so the released tail starts at the same separator. The start of the run's NAME_RUN-only tail is found once.
const isNameCh = (c: string) => /[A-Za-z0-9_ÄÖÜäöüß-]/.test(c)
function releasedWord(run: string): boolean {
  let tail = run.length
  while (tail > 0 && isNameCh(run[tail - 1]!)) tail--
  for (const m of run.matchAll(RELEASED_KEY)) {
    const e = m.index + m[0].length
    if (e >= tail && (!/^pin/i.test(m[0]) || pinWord(run, m.index, e))) return true
  }
  return false
}
const RELEASED_FLAG = new RegExp(`${(SPAN_RULES[1]![1] as [RegExp, RegExp])[1].source}|${(ADD_RULES[2]![1] as [RegExp, RegExp])[1].source}`, 'i')
// the rows of the key words (pass 1's 'key' / 'flag' rows and pass 2's 'key+' row, for the listed words): tails as SPAN_RULES 'key' and ADD_RULES 'key+'
const WORD_SPAN_RULES: [string, [RegExp, RegExp], boolean][] = [['word', [WORD_RUN, /["']?[ \t]*[:=][ \t]*/y], true], ['flag+w', [/--([\p{L}\p{M}\p{Nd}_-]*)/gu, /(?:)/], false]]
const WORD_ADD_RULES: [string, [RegExp, RegExp], boolean][] = [['key+w', [new RegExp(WORD_RUN.source, 'gu'), /[*_]{0,3}(?:\\{1,7})?["']?[*_]{0,3}[ \t]*[:=][ \t]*/y], false]]
// The index REDACT_BLOCK code points after start (Python counts code points).
function cpAdvance(s: string, start: number, n: number): number {
  let k = start
  while (k < s.length && n-- > 0) { const c = s.charCodeAt(k); k += c >= 0xd800 && c <= 0xdbff && k + 1 < s.length && (s.charCodeAt(k + 1) & 0xfc00) === 0xdc00 ? 2 : 1 }
  return k
}
function redactSpans(text: string): string {
  let out = '', pos = 0
  for (const [start, end] of ruleSpans(text, SPAN_RULES)) { out += text.slice(pos, start) + '[redacted]'; pos = end }
  return out + text.slice(pos)
}
// The value spans [start, end, key start] of a row list in pass 1's way (SPAN_RULES: redactSpans; the key-word rows: langSpans), left to right.
// overlap = true (the key-word rows of other languages, pass 2 only): the scan goes on right after each key and its separator, not after its value, so a
// later key inside an earlier window still reaches as far as its own window would (a word added to the list, matching earlier, never shortens what a
// later word hides); the spans may overlap (the caller merges them). Pass 1 keeps 8.4.8's scan (overlap = false).
const KEY_MARGIN = 256
function ruleSpans(text: string, rules: [string, RegExp | [RegExp, RegExp], boolean][], init: ScanCache = {}, overlap = false): [number, number, number][] {
  const out: [number, number, number][] = []
  let pos = 0
  // Each rule's next match is cached and searched again only once pos has passed it (same matches as a fresh search from pos:
  // the first match at or after an earlier pos that is still >= pos is the first one at or after pos). Linear on long outputs.
  const next: (RegExpExecArray | null | undefined)[] = rules.map(() => undefined)
  let scanned = 0, lastSep = -1, schemeAt = -1, blank: RegExpExecArray | null | undefined, eolAt = -1, urlEnd = -1
  const flagCache = rules.map(() => ({ ...init } as ScanCache))
  const wide = /[\ud800-\udbff]/.test(text)  // a surrogate pair: the block window counts code points, else code units are code points
  // cpAdvance(text, start, REDACT_BLOCK) as a sliding window (starts only grow): [wS, wE) holds wN code points; linear over all matches
  let wS = 0, wE = 0, wN = 0
  const step = (i: number) => { const c = text.charCodeAt(i); return c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00 ? 2 : 1 }
  const cpWindow = (start: number) => {
    if (wE <= start) { wS = wE = start; wN = 0 }
    while (wS < start) { wS += step(wS); wN-- }
    while (wN < REDACT_BLOCK && wE < text.length) { wE += step(wE); wN++ }
    return wE
  }
  for (;;) {
    let best = null as RegExpExecArray | null, block = false  // `as`: assigned inside the forEach closure; plain `: T = null` narrows to never (TS2339 in `claude plugin validate`)
    rules.forEach(([name, rx, b], k) => {
      let m = next[k]
      if (m === undefined || (m !== null && m.index < pos)) next[k] = m = Array.isArray(rx) ? (SCANNERS[name] ?? lazySearch)(rx, text, pos, flagCache[k]!) : searchFrom(rx, text, pos)
      if (m && (!best || m.index < best.index)) { best = m; block = b }
    })
    if (!best) break
    const start = best.index + best[0].length
    // Round 10 / L3: the token start remembered forward (was a backward scan per match: quadratic inside one long URL token)
    while (scanned < best.index) {
      if (TOKEN_SEP.includes(text[scanned]!)) lastSep = scanned
      else if (schemeAt <= lastSep && text.startsWith('://', scanned)) schemeAt = scanned  // the token's first '://'
      scanned++
    }
    const k = lastSep
    let end: number
    // the next URL value end and line end are cached forward (the same results as a fresh search: start only grows), so overlapping scans stay linear
    if (schemeAt > k && schemeAt + 3 <= best.index) { if (urlEnd < start) { const e = searchFrom(URL_VALUE_END, text, start); urlEnd = e ? e.index : text.length } end = urlEnd }  // a URL query value
    else {
      if (eolAt < start) { eolAt = text.indexOf('\n', start); if (eolAt < 0) eolAt = text.length }
      end = eolAt
      if (block) {  // Round 10 / L3: the next blank line cached like the rule matches (was searched again per match)
        if (blank === undefined || (blank !== null && blank.index < start)) blank = searchFrom(BLANK_LINE, text, start)
        // 500 code points reach at least 500 code units: a blank line within that needs no count
        const lim = blank ? blank.index : text.length
        end = Math.max(end, lim <= start + REDACT_BLOCK || !wide ? Math.min(lim, start + REDACT_BLOCK) : Math.min(lim, cpWindow(start)))
      }
    }
    // overlapping spans of the overlap scan are joined at once (the hidden stretch is their union; the key start of the first is kept)
    const l = overlap ? out[out.length - 1] : undefined
    if (l && l[1] >= start) l[1] = Math.max(l[1], end); else out.push([start, end, best.index])
    // (KEY_MARGIN: a later key and its separator stand before its window: a key that STARTS up to that many characters before the window bound is
    // read too; ponytail: a key with its separator longer than KEY_MARGIN on a line cut by the window is the documented limit)
    // the overlap scan reads on only where a later key could reach past this end: after a value to its line end (a flag form) every later key is read
    // (a key on the same line may have a block window); after a block window, a key that starts more than a window before its end ends earlier,
    // unless the end cuts a long line (a later key on that line reaches its line end): then every key after this one is read
    pos = !overlap ? end : end >= text.length ? end : block && (text[end] === '\n' || text[end] === '\r') ? Math.max(start, end - (wide ? 2 : 1) * REDACT_BLOCK - KEY_MARGIN) : Math.max(start, best.index + 1)
  }
  return out
}

// ---------- layer 3: echo | --password-stdin ----------
// Round 11 / W2: SECRET_RULES 'stdin-echo' (`\b(echo|printf)\b[^\n]*\|(?=[^|\n]*--(?:password-stdin|with-token))`) on one line, linear
// and with the same result: the greedy [^\n]* takes the LAST pipe whose segment (up to the next pipe) holds the flag; the match starts
// at the first echo/printf ending before that pipe; one replacement per line (no later qualifying pipe remains). Twin: redact.py _echo_stdin.
const ECHO_WORD = /\b(echo|printf)\b/gi
function echoStdin(l: string): string {
  let q = -1
  for (let p = l.indexOf('|'); p >= 0; ) {
    const nx = l.indexOf('|', p + 1)
    if (STDIN_FLAG.test(l.slice(p + 1, nx < 0 ? l.length : nx))) q = p
    p = nx
  }
  if (q < 0) return l
  ECHO_WORD.lastIndex = 0
  const m = ECHO_WORD.exec(l)
  if (!m || m.index + m[0].length > q) return l
  return l.slice(0, m.index) + m[1] + ' [redacted] |' + l.slice(q + 1)
}

// Round 13: SECRET_RULES 'url-userinfo' (`(\b[A-Za-z][A-Za-z0-9+.-]*:\/\/)[^ \t\n\r\x0b\x0c"']*@` -> '$1[redacted]@') in linear time and
// with the same result: per '://' (left to right, not inside the previous match) a scheme start exists when the run of scheme chars
// before it (not before the previous match end) holds a letter at a word boundary; the value then runs to the LAST '@' before the next
// whitespace / quote. The span end and its last '@' are cached (a long span with many '://' is scanned once). Twin: redact.py _url_userinfo.
const isSchemeCh = (c: string) => /[A-Za-z0-9+.\-]/.test(c)
const isWordCh = (c: string | undefined) => c !== undefined && /[A-Za-z0-9_]/.test(c)
const USERINFO_END = /[ \t\n\r\x0b\x0c"']/g
function urlUserinfo(t: string): string {
  let p = t.indexOf('://')
  if (p < 0) return t
  let out = '', pos = 0, spanEnd = -1, lastAt = -1, nextAt = -2  // nextAt: the first '@' not yet looked at (-1: none left)
  while (p >= 0) {
    let r = p
    while (r > pos && isSchemeCh(t[r - 1]!)) r--
    let ok = false
    for (let s = r; s < p && !ok; s++) ok = /[A-Za-z]/.test(t[s]!) && !isWordCh(t[s - 1])
    if (ok) {
      if (spanEnd < p + 3) {  // a new span: its end and its last '@'
        USERINFO_END.lastIndex = p + 3
        const e = USERINFO_END.exec(t)
        spanEnd = e ? e.index : t.length
        lastAt = -1
        if (nextAt !== -1 && nextAt < p + 3) nextAt = t.indexOf('@', p + 3)
        while (nextAt >= 0 && nextAt < spanEnd) { lastAt = nextAt; nextAt = t.indexOf('@', nextAt + 1) }
      }
      if (lastAt >= p + 3) { out += t.slice(pos, p + 3) + '[redacted]@'; pos = lastAt + 1 }
    }
    p = t.indexOf('://', Math.max(p + 1, pos))
  }
  return out + t.slice(pos)
}

// ---------- layer 4: PEM private keys ----------
// -----BEGIN ... PRIVATE KEY----- through its END line, or to the text end when there is none (fail closed).
function pemSpans(t: string): [number, number][] {
  const out: [number, number][] = []
  for (let pos = 0; ;) {
    const b = t.indexOf('-----BEGIN ', pos)
    if (b < 0) return out
    const hEnd = t.indexOf('-----', b + 11)
    if (hEnd < 0 || hEnd - b > 80 || !t.slice(b, hEnd).endsWith('PRIVATE KEY')) { pos = b + 11; continue }
    const e = t.indexOf('-----END ', hEnd + 5)
    const eEnd = e < 0 ? -1 : t.indexOf('-----', e + 9)
    pos = eEnd < 0 ? t.length : eEnd + 5
    out.push([b, pos])
  }
}
function redactPem(t: string): string {
  let out = '', pos = 0
  for (const [a, b] of pemSpans(t)) { out += t.slice(pos, a) + '[redacted:prefix:private-key]'; pos = b }
  return out + t.slice(pos)
}

// ---------- layer 6: .env lines ----------
// the text without a trailing `=` and the spaces or tabs around it (unchanged when it does not end so): the cut of the former trailing pattern,
// by index; the pattern retried from every space of a run before the '=' (quadratic on a long run in a .env line)
export function cutTrailingAssign(s: string): string {
  let q = s.length
  while (q > 0 && (s[q - 1] === ' ' || s[q - 1] === '\t')) q--
  if (q === 0 || s[q - 1] !== '=') return s
  let p = q - 1
  while (p > 0 && (s[p - 1] === ' ' || s[p - 1] === '\t')) p--
  return s.slice(0, p)
}
const envLine = (m: string, head: string, value: string) => {
  const segs = cutTrailingAssign(head.replace(ENV_STRIP, '')).toUpperCase().split('_')
  if (value.startsWith('[redacted') || !segs.some(x => ENV_SEGS.has(x)) || ENV_HARMLESS.has(segs[segs.length - 1]!)) return m
  return head + '[redacted:env]'
}

// ---------- layer 8: file formats ----------
function redactFormats(s: string): string {
  for (const [kind, rx, vg, tg] of FORMAT_RULES)
    s = s.replace(rx, (m: string, ...g: any[]) => {
      const v: string = g[vg - 1]
      return !v || v.startsWith('[redacted') ? m : `${g[0]}[redacted:${kind}]${tg ? g[tg - 1] : ''}`
    })
  return s
}

// ---------- layer 9: name / value pairs ----------
function redactNameValue(s: string): string {
  for (const [, rx, tg, valueFirst] of NV_RULES)
    s = s.replace(rx, (m: string, a: string, x: string, b: string, y: string, ...g: any[]) => {
      const [n, v] = valueFirst ? [y, x] : [x, y], tail = tg ? g[tg - 5] : ''
      if (!v || v.startsWith('[redacted') || !secretKey848(n)) return m
      return valueFirst ? `${a}[redacted:name-value]${b}${n}${tail}` : `${a}${n}${b}[redacted:name-value]${tail}`
    })
  return s
}

// ---------- layer 10: personal data ----------
const isExampleDomain = (d: string) => {
  const l = d.toLowerCase()
  for (const x of EXAMPLE_DOMAINS) if (l === x || l.endsWith('.' + x)) return true
  return EXAMPLE_TLDS.has(l.slice(l.lastIndexOf('.') + 1))
}
// mod-97 of the IBAN with its first four chars moved to the end, letters as 10..35 (ISO 13616); 1 = valid
const ibanMod97 = (c: string) => {
  let m = 0
  for (const ch of c.slice(4) + c.slice(0, 4)) { const v = parseInt(ch, 36); m = (v < 10 ? m * 10 + v : m * 100 + v) % 97 }
  return m
}
const digits = (x: string) => x.replace(/[^0-9]/g, '')
// Round 14: lookups keyed by user text read own keys only ('constructor', '__proto__' are no keys)
const own = <V>(table: Record<string, V>, k: string): V | undefined => Object.prototype.hasOwnProperty.call(table, k) ? table[k] : undefined
// Round 18 / N2: a digit suffix (iban2, email_1, mail1) is stripped first; the key rule allows it on every stem
const piiKind = (k: string, key = k.replace(/[_-]?[0-9]{1,2}$/, '') || k) => own(PII_KEY_KIND, key.toLowerCase()) ?? own(PII_KEY_KIND, key.toLowerCase().replace(PII_KEY_SUFFIX, ''))  // 'rufnummer' is a stem
  ?? (PII_KEY_PHONE.test(k) ? 'phone' : undefined)  // Round 16: Mobiltelefon, festnetz, cell, MobilePhone, phone2 ...
// whether a value behind a PII key looks like its kind (email: an '@' and no example domain; phone: >= 6 digits; iban: a digit)
const piiValue = (kind: string, v: string) => !v.startsWith('[redacted') && (kind === 'email' ? v.includes('@') && !isExampleDomain(v.slice(v.lastIndexOf('@') + 1))
  : kind === 'phone' ? digits(v).length >= 6 : /[0-9]/.test(v))
// The length of an IBAN-shaped value behind a key: up to its country's IBAN length (alnum chars, single spaces between), when that
// length ends at a space or the value end; else (unknown country, too short, too long) only its first token.
// Round 16: the end of the IBAN's country length in v (alnum chars, separators between), when it ends at a non-alnum char or the end;
// else -1. The candidate holds only alnum chars and IBAN_SEP / spaces, so 'not alnum' is a separator.
const isAlnum = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
function ibanCountrySpan(v: string): number {
  const want = own(IBAN_LEN, v.slice(0, 2).toUpperCase())
  if (want === undefined) return -1
  let n = 0, i = 0
  for (; i < v.length && n < want; i++) if (isAlnum(v.charCodeAt(i))) n++
  return n === want && (i === v.length || !isAlnum(v.charCodeAt(i))) ? i : -1
}
// Round 17 / C1': from a start candidate at i walk exactly the country's length, one optional IBAN_SEP before each 4-char group; the end
// when a non-alnum char or the text end follows and mod-97 is 1, else -1. At most 2 * 34 chars per start (linear over all starts).
function ibanWalk(s: string, i: number): number {
  const want = own(IBAN_LEN, s.slice(i, i + 2).toUpperCase())
  if (want === undefined) return -1
  let c = '', j = i
  while (c.length < want && j < s.length) {
    if (c.length && c.length % 4 === 0 && IBAN_SEP.test(s.charAt(j)) && j + 1 < s.length && isAlnum(s.charCodeAt(j + 1))) j++
    if (!isAlnum(s.charCodeAt(j))) return -1
    c += s.charAt(j++)
  }
  return c.length === want && (j === s.length || !isAlnum(s.charCodeAt(j))) && ibanMod97(c.toUpperCase()) === 1 ? j : -1
}
// Round 18 / B1, 18b: a number behind a bare 'call' stays when it is no phone number: a compact number after a code word (timeout, took,
// settled, used, ratio), a date / IPv4 / decimal (PHONE_REJECT), a line range behind a file name, call(N) without a leading 0, or a
// number without a phone shape (KW_CALL_PHONE)
const callKeeps = (gap: string, num: string) => /^[1-9][0-9]*$/.test(num) && /(?:^|[^A-Za-z])(?:timeout|took|settled|used|ratio)[ \t:=]*$/i.test(gap)
  || PHONE_REJECT.some(r => r.test(num)) || /[A-Za-z0-9_]\.[A-Za-z0-9]{1,5}:$/.test(gap) && /^[0-9]{1,7}(?:-[0-9]{1,7})?$/.test(num)
  || gap === '(' && /^[1-9][0-9]*$/.test(num) || !KW_CALL_PHONE.test(num)
function ibanSpan(kind: string, v: string): number {
  const first = v.indexOf(' ') < 0 ? v.length : v.indexOf(' ')
  if (kind !== 'iban') return first
  const c = ibanCountrySpan(v)
  if (c >= 0) return c
  // Round 16 / I1 (fail-closed): no country length: every group that has a digit or 4 chars, up to the first other word
  let end = first
  for (let i = first; i < v.length; ) {
    const j = v.indexOf(' ', i + 1) < 0 ? v.length : v.indexOf(' ', i + 1), tok = v.slice(i + 1, j)
    if (!(/[0-9]/.test(tok) || tok.length === 4)) break
    end = j; i = j
  }
  return end
}
const PII_HANDLERS: Record<string, (s: string, rx: RegExp, label: string) => string> = {
  'iban': (s, rx, label) => {  // Round 17 / C1': every start candidate is walked; a valid IBAN is replaced, the scan goes on after its end
    let out = '', pos = 0
    for (const m of s.matchAll(rx)) {
      if (m.index < pos) continue
      const e = ibanWalk(s, m.index)
      if (e >= 0) { out += s.slice(pos, m.index) + `[redacted:${label}]`; pos = e }
    }
    return out + s.slice(pos)
  },
  'email': (s, rx, label) => s.replace(rx, (m, d: string, at: number, str: string) => d.length > DOMAIN_MAX || isExampleDomain(d) || EMAIL_SCALE.test(d)
    || EMAIL_FILE_TLDS.has(d.slice(d.lastIndexOf('.') + 1).toLowerCase())
    || ('(['.includes(str[at + m.length] ?? 'x') && d.length - d.lastIndexOf('.') - 1 > EMAIL_CALL_TLD_MAX) ? m : `[redacted:${label}]`),
  'phone-intl': (s, rx, label) => s.replace(rx, (m, body: string) => {
    const dg = digits(body)
    if (PHONE_REJECT.some(r => r.test(body))) return m  // Round 14: a date, an IPv4 address, a decimal number
    if (dg.length < 8 || dg.length > 15 || !(PHONE_CC.has(dg.slice(0, 1)) || PHONE_CC.has(dg.slice(0, 2)) || PHONE_CC.has(dg.slice(0, 3)))) return m
    return dg.length !== body.length || dg.length >= 11 ? `[redacted:${label}]` : m  // no separator: only 11-15 digits (diff lines)
  }),
  'phone-kw': (s, rx, label) => {
    const one = (m: string, kw: string, gap: string, num: string): string => {
      if (gap.endsWith('/') && KW_VERSION.test(num) && digits(num).length <= KW_VERSION_DIGITS_MAX) return m
      // Round 18b / B1': the gap after a bare 'call' is scanned again (it may hold another phone keyword: 'call or fax 5550123')
      if (kw.toLowerCase() === 'call' && callKeeps(gap, num)) return kw + (gap + num).replace(rx, one)
      return `${kw}${gap}[redacted:${label}]`
    }
    return s.replace(rx, one)
  },
  'pii-key': (s, rx) => s.replace(rx, (m, _q: string, key: string, v1?: string, v2?: string, v3?: string, v4?: string, _v4groups?: string, v5?: string) => {  // Round 18b / B2: v4 is atomic
    const v = (v1 ?? v2 ?? v3 ?? v4 ?? v5)!, kind = piiKind(key)!, close = v1 !== undefined || v2 !== undefined ? 1 : 0
    const span = v4 === undefined ? v.length : ibanSpan(kind, v4)  // Round 15: an IBAN-shaped value only up to its country length
    return piiValue(kind, v.slice(0, span)) ? m.slice(0, m.length - v.length - close) + `[redacted:${kind}]` + v.slice(span) + m.slice(m.length - close) : m
  }),
}
function redactPii(s: string): string {
  for (const [name, label, pre, rx] of PII_RULES) if (pre.test(s)) s = PII_HANDLERS[name]!(s, rx, label)
  return s
}

// ---------- layer 11: high entropy ----------
export const shannon = (x: string): number => {
  const f = new Map<string, number>()
  for (const c of x) f.set(c, (f.get(c) ?? 0) + 1)
  let h = 0
  for (const n of f.values()) { const p = n / x.length; h -= p * Math.log2(p) }
  return Math.round(h * 1e6) / 1e6
}
const cls = (c: string) => c >= 'a' && c <= 'z' ? 1 : c >= 'A' && c <= 'Z' ? 2 : 3
export const classSwitches = (x: string): number => { let n = 0; for (let i = 1; i < x.length; i++) if (cls(x[i]!) !== cls(x[i - 1]!)) n++; return x.length > 1 ? n / (x.length - 1) : 0 }
// Hex-only strings (git SHAs, sha256, UUIDs) never qualify (no upper case); a data-URI image ('base64,...') and an integrity hash
// ('sha512-...') are skipped; the longest '/'-free piece decides (paths stay paths); separators do not count toward the entropy.
function redactEntropy(t: string): string {
  return t.replace(ENTROPY_RUN, (run, at: number) => {
    const before = t.slice(Math.max(0, at - 7), at)
    if (before === 'base64,' || /^sha(?:256|384|512)-/.test(run)) return run
    for (const piece of run.split('/')) {
      if (OBJECT_ID.test(piece)) continue  // a known object id (Claude / ACE / Stripe), not key material
      const core = piece.replace(/[-_=+]/g, '')
      if (core.length >= 20 && /[A-Z]/.test(core) && /[a-z]/.test(core) && /[0-9]/.test(core) && shannon(core) >= Math.min(ENTROPY_MIN, ENTROPY_LEN_FACTOR * Math.log2(core.length)) && classSwitches(core) >= SWITCH_MIN) return '[redacted:entropy]'
    }
    return run
  })
}

// ---------- pass 2: the additions (ADD_RULES), line-only spans on the original text ----------
function addSpans(text: string, rules: [string, RegExp | [RegExp, RegExp], boolean][] = ADD_RULES, init: ScanCache = {}): [number, number][] {
  const out: [number, number][] = []
  const next: (RegExpExecArray | null | undefined)[] = rules.map(() => undefined)
  const caches = rules.map(() => ({ ...init } as ScanCache))
  let scanned = 0, lastSep = -1, schemeAt = -1, eol = -1  // as in redactSpans: inside a scheme:// token (a URL query) the value ends at '&', '#' or a blank
  if (!text.includes('://')) scanned = text.length  // no scheme token anywhere: skip the token tracking (same result)
  for (let pos = 0; ;) {
    let best = null as RegExpExecArray | null, bname = ''  // `as`: assigned inside the forEach closure
    rules.forEach(([name, rx], k) => {
      let m = next[k]
      if (m === undefined || (m !== null && m.index < pos)) next[k] = m = Array.isArray(rx) ? SCANNERS[name]!(rx, text, pos, caches[k]!) : searchFrom(rx, text, pos)
      if (m && (!best || m.index < best.index)) { best = m; bname = name }
    })
    if (!best) break
    const bi = (best as RegExpExecArray).index, start = bi + (best as RegExpExecArray)[0].length
    while (scanned < bi) {
      if (TOKEN_SEP.includes(text[scanned]!)) lastSep = scanned
      else if (schemeAt <= lastSep && text.startsWith('://', scanned)) schemeAt = scanned
      scanned++
    }
    let a = start, end: number
    if (bname !== 'docker+' && schemeAt > lastSep && schemeAt + 3 <= bi) { const e = searchFrom(URL_VALUE_END, text, start); end = e ? e.index : text.length }
    else if (bname === 'docker+') { end = text.indexOf('"', start); if (end < 0) end = text.length }
    else {
      if (eol < start) { eol = text.indexOf('\n', start); if (eol < 0) eol = text.length }  // the line end, found once per line
      const vs = bname === 'key+' || bname === 'key+w' ? valueSpan(text, start, eol, caches[0]!) : [start, eol] as [number, number]
      if (!vs) { pos = start; continue }  // a bare true / false / null / number: no addition
      [a, end] = vs
    }
    if (end > a) { const l = out[out.length - 1]; if (l && l[1] >= a) l[1] = Math.max(l[1], end); else out.push([a, end]) }
    pos = Math.max(end, start)
    // the documented work bound: at ADD_MAX_SPANS (20,000) or more addition spans in one text the remainder is hidden (fail closed)
    if (out.length >= ADD_MAX_SPANS) { if (pos < text.length) out.push([pos, text.length]); break }
  }
  return out
}

// ---------- pass 2, starts (8.4.10): the line-start shapes at every START (rules: redact_rules.ts START_*) ----------
// Twin: redact.py _start_spans / _url_at_spans.
export const envSecretX = (n: string) => { const u = n.toUpperCase(), s = u.split('_'); return (s.some(x => START_SEGS.has(x)) || START_NAME_X.test(u)) && !ENV_HARMLESS.has(s[s.length - 1]!) && s[s.length - 1] !== 'SOCK' }
function noValue(t: string, s: number, v: number): boolean {
  if (searchFrom(START_EMPTY, t, v) || searchFrom(START_PLACEHOLDER, t, v) || t.startsWith('[redacted', v)) return true
  // the string opened right before the name (at s) and not closed by a quoted name: its closing quote is no part of the value
  const q = t.slice(t[s - 2] === '\\' ? s - 2 : Math.max(s - 1, 0), s)
  // after a word char the quote closes a string, it opens none
  if (!isQuote(q[q.length - 1]) || /["']/.test(t.slice(s, v)) || /[A-Za-z0-9_]/.test(t[s - q.length - 1] ?? '')) return false
  if (t.startsWith(q, v)) {  // a matching quote later on the line: a quoted value
    if (searchFrom(START_CLOSED, t, v)) return true
    const j = t.indexOf(q, v + q.length)
    return (j < 0 || t.slice(v, j).includes('\n')) && !!searchFrom(START_LONE, t, v)
  }
  const m = searchFrom(START_OPEN_REF, t, v), e = m ? v + m[0].length : 0
  return !!m && t.startsWith(q, e) && !!searchFrom(START_TAIL_RE, t, e + q.length)
}
// The YAML block scalar whose indicator sits on the line holding v (that line ends at e): [end, first content position, content lines]. A
// tool's line prefix (number + tab, file:N:) and a diff mark are stripped from every line before the indentation is compared. When the block
// looks empty, fail closed: lines at the same indentation belong to it up to a clear dedent (less indented, or a key). Twin: redact.py _block.
function block(t: string, v: number, e: number): [number, number, number] {
  const ls = t.lastIndexOf('\n', v - 1) + 1, num = searchFrom(START_NUM, t, ls), a = num ? ls + num[0].length : ls
  const d = t[a] === ' ' || t[a] === '+' || t[a] === '-' ? t[a]! : ''  // a diff line: ' ', '+' or '-' on the header and the lines
  const blanks = (i: number) => { while (t[i] === ' ' || t[i] === '\t') i++; return i }
  const ind = blanks(a + d.length) - a - d.length
  const scan = (loose: boolean): [number, number, number] => {
    let end = e, first = -1, count = 0
    while (end < t.length) {
      const n = t.indexOf('\n', end + 1), ne = n < 0 ? t.length : n
      let i0 = end + 1
      if (num) { const m = searchFrom(START_NUM, t, i0); if (m && i0 + m[0].length <= ne) i0 += m[0].length }
      if (d && (t[i0] === ' ' || t[i0] === '+' || t[i0] === '-')) i0++
      const i = blanks(i0)
      if (i < ne && t[i] !== '\r') {
        const c = i - i0
        if (c < ind || (c === ind && (!loose || searchFrom(START_KEY, t, i)))) break
        count++; if (first < 0) first = i
      }
      end = ne
    }
    return [end, first, count]
  }
  const r = scan(false)
  return r[1] >= 0 ? r : scan(true)
}
export function startSpans(t: string, view = false): [number, number][] {
  const out: [number, number][] = []
  let skip = 0
  const line = newLine()
  // a name secret only by AUTH / CONN, followed by code or prose: no value
  const weak = (n: string, k: number, v: number) => !searchFrom((SPAN_RULES[0]![1] as [RegExp, RegExp])[0], n, 0) && !START_NAME_X.test(n.toUpperCase())
    && n.toUpperCase().split('_').every(x => WEAK_SEGS.has(x) || !START_SEGS.has(x)) && harmless(t, v, n, k, line)
  const shape = (p: number): number => {
    let m: RegExpExecArray | null
    // the released readings first, then the readings with names in any script (the released match stays a match)
    for (const rx of [START_NV_848, START_NV, START_NV_JSON_848, START_NV_JSON])
      if ((m = searchFrom(rx, t, p)) && (secretKey848(m[1]!) || envSecretX(m[1]!) || listedName(m[1]!, !view))) return p + m[0].length
    if ((m = searchFrom(START_ENV, t, p)) && envSecretX(m[1]!) && !(m[1] === 'auth' && m[2] === ':' && !(/[A-Za-z]/.test(t[p + m[0].length] ?? '') && piped(t, p, line)) && searchFrom(START_AUTH_KEEP, t, p + m[0].length))) return weak(m[1]!, p, p + m[0].length) ? -1 : p + m[0].length
    if ((m = searchFrom(START_PGPASS, t, p))) return p + m[0].length
    return -1
  }
  const named = (n: string) => secretKey848(n) || envSecretX(n) || listedName(n, !view)  // the gate of the readings above
  // C744: the value BEFORE the name (pass 2 only). JSON: the span is the value string. YAML: the value (or its block scalar) when the name / key
  // line follows at the COLUMN OF THE VALUE KEY. Columns are counted after the line's tool prefix and, when the header line carries a diff
  // mark (' ', '+' or '-' right after the prefix, as block() reads it), after ONE such mark on every line (a YAML '- ' item stays aligned the
  // same way). A block scalar ends at the first non-blank line at or left of that column. Linear: each block scan stops at that line, so the
  // scans of nested headers (deeper columns) together read at most the input once per column level; the line's bounds and its next escaped
  // line break are cached (positions only move forward). A JSON-escaped '\n' / '\r\n' ends the value too (as START_NV reads it).
  let lineS = -1, lineE = -1, escNext = -2
  const lineOf = (v: number) => {
    if (!(v >= lineS && v <= lineE)) { lineS = t.lastIndexOf('\n', v - 1) + 1; const n = t.indexOf('\n', v); lineE = n < 0 ? t.length : n }
  }
  const nextEsc = (v: number): number => {  // the next '\n' (backslash n) at or after v on v's line, or -1; ONE forward-only search over the text (linear)
    if (escNext !== -1 && escNext < v) escNext = t.indexOf('\\n', v)
    return escNext >= v && escNext < lineE ? escNext : -1
  }
  // the line at ls: [content start (after its tool prefix and one diff mark), indentation]; ONE place decides both
  const lineAt = (ls: number, num: boolean, d: boolean): [number, number] => {
    let i = ls
    if (num) { const m = searchFrom(START_NUM, t, i); if (m) i += m[0].length }
    if (d && (t[i] === ' ' || t[i] === '+' || t[i] === '-')) i++
    let c = 0; while (t[i + c] === ' ' || t[i + c] === '\t') c++
    return [i, c]
  }
  const colOf = (ls: number, num: boolean, d: boolean): number => lineAt(ls, num, d)[1]
  const valueFirst = (p: number): [number, number] | null => {
    let m = searchFrom(START_VF_JSON, t, p)
    if (m) { if (!named(m[2]!)) return null; const vs = p + searchFrom(START_VF_JSON_HEAD, t, p)![0].length; return m[1] ? [vs, vs + m[1].length] : null }
    if (!(m = searchFrom(START_VF, t, p))) return null
    const v = p + m[0].length
    lineOf(v)
    const ls0 = lineS, num0 = searchFrom(START_NUM, t, ls0)
    const base = num0 && ls0 + num0[0].length <= p ? ls0 + num0[0].length : ls0, num = base !== ls0
    const d = base < p && (t[base] === ' ' || t[base] === '+' || t[base] === '-')  // a diff mark on the header (block()'s d)
    const col = p - base - (d ? 1 : 0)  // the value key's column after prefix and mark
    let e = lineE < t.length ? lineE : -1
    const k = nextEsc(v)
    if (k >= 0) {  // an escaped line break inside one physical line: the name right after it
      const ve = k >= v + 2 && t[k - 2] === '\\' && t[k - 1] === 'r' ? k - 2 : k, after = k + 2
      const nm = searchFrom(START_VF_NAME, t, after + (searchFrom(START_HEAD, t, after)?.[0].length ?? 0))
      if (nm && named(nm[1]!) && ve > v) return [v, ve]  // else a literal '\n' in the value: the real line break below decides
    }
    if (e < 0) return null  // a name must follow on a later line
    if (searchFrom(START_BLOCK, t, v)) {  // the block's lines: indented right of col; it ends at the first non-blank line at or left of col
      let q = e, first = -1
      while (q < t.length) {
        const ls = q + 1, n = t.indexOf('\n', ls), ne = n < 0 ? t.length : n
        const [lead, c] = lineAt(ls, num, d)
        const nonBlank = lead + c < ne && t[lead + c] !== '\r' && !(num && !searchFrom(START_NUM, t, ls))
        if (nonBlank && c <= col) break
        if (nonBlank && first < 0) first = ls
        q = ne
      }
      if (first < 0 || q >= t.length) return null  // an empty block, or nothing after it
      e = q
    }
    const ls = e + 1
    if (colOf(ls, num, d) !== col) return null  // the name / key line sits at the value key's column
    const h = searchFrom(START_LINE_HEAD, t, ls)![0].length, nm = searchFrom(START_VF_NAME, t, ls + h)
    return nm && named(nm[1]!) ? [v, e] : null
  }
  const at = (s: number) => {
    if (s < skip) return
    const p0 = s + searchFrom(START_HEAD, t, s)![0].length, p1 = s + searchFrom(START_LINE_HEAD, t, s)![0].length
    let v = shape(p0)
    if (v < 0 && p1 !== p0) v = shape(p1)
    if (v < 0) {
      const r = valueFirst(p0) ?? (p1 !== p0 ? valueFirst(p1) : null)
      if (r && !noValue(t, s, r[0])) { out.push(r); skip = r[1] }
      return
    }
    if (noValue(t, s, v)) return
    let e = t.indexOf('\n', v); if (e < 0) e = t.length
    if (searchFrom(START_BLOCK, t, v)) {  // a block scalar: its lines below; a body that is one placeholder ('${API_TOKEN}') is no value
      const [e2, k, count] = block(t, v, e)
      if (k < 0) return
      const ph = count === 1 ? searchFrom(START_PLACEHOLDER, t, k) : null
      if (ph) {
        const eol = t.indexOf('\n', k)
        if (!t.slice(k + ph[0].length, eol < 0 ? t.length : eol).trim()) return
      }
      e = e2
    }
    out.push([v, e]); skip = e
  }
  at(0)
  START.lastIndex = 0
  for (let m; (m = START.exec(t)); ) at(m.index + m[0].length)
  return out
}
// C744 (pass 2): THE LABEL RULE for paths and file names (no shape test of the value). A part (between '/') that IS or CONTAINS a secret label
// hides the rest of its own name, and every FOLLOWING part at any depth is hidden, unless made only of harmless words; the extension (a closed
// list) stays. A label is a word run holding password, passwd, passphrase, secret, token, bearer, credential, apikey or privatekey (a plural too),
// a run pwd, the pairs api + key and private + key, a key joined by '_' ('signing_key': the shared rule's '_key'), key / keys as the whole part,
// a run pwd or cred(s), and the other languages' secret words and phrases of the shared list (keyClass 'secret'). 'auth', 'pin' and other weak names are no labels. No exception
// for digits, case or punctuation: over-hiding a name costs learning little. Linear: one pass over the parts and their runs.
const LABEL_IN = /password|passwd|passphrase|secret|token|bearer|credential|apikey|privatekey/
// the words a name under a label may be made of: common words of code and project layout (never fitted to a list of test paths)
const HARMLESS_WORDS = new Set(['index', 'main', 'test', 'tests', 'spec', 'readme', 'license', 'changelog', 'example', 'sample', 'template', 'default',
  'config', 'configuration', 'settings', 'setup', 'init', 'util', 'utils', 'helper', 'common', 'shared', 'core', 'base', 'type', 'schema', 'model',
  'view', 'controller', 'service', 'provider', 'handler', 'router', 'route', 'api', 'client', 'server', 'app', 'src', 'lib', 'doc', 'docs', 'asset',
  'static', 'public', 'private', 'script', 'tool', 'bin', 'build', 'dist', 'tmp', 'temp', 'cache', 'data', 'store', 'state', 'hook', 'component',
  'page', 'layout', 'style', 'mock', 'fixture', 'manager', 'reset', 'rotate', 'rotation', 'refresh', 'revoke', 'verify', 'validate', 'validator',
  'validation', 'generate', 'generator', 'create', 'update', 'delete', 'remove', 'list', 'get', 'set', 'new', 'old', 'edit', 'form', 'input',
  'field', 'button', 'modal', 'dialog', 'card', 'policy', 'policies', 'role', 'user', 'account', 'admin', 'login', 'logout', 'signin', 'signup',
  'session', 'auth', 'oauth', 'jwt', 'vault', 'storage', 'backup', 'local', 'dev', 'prod', 'production', 'staging', 'stage', 'development', 'env',
  'environment', 'docker', 'deploy', 'deployment', 'migration', 'seed', 'db', 'database', 'sql', 'query', 'queries', 'parser', 'parse', 'encoder',
  'decoder', 'encode', 'decode', 'crypto', 'hash', 'hasher', 'cipher', 'encrypt', 'decrypt', 'sign', 'signer', 'signing', 'interface', 'error',
  'event', 'log', 'logger', 'metric', 'monitor', 'health', 'status', 'check', 'enum', 'constant', 'module', 'package', 'plugin', 'middleware',
  'guard', 'strategy', 'resolver', 'mapper', 'factory', 'builder', 'loader', 'reader', 'writer', 'file', 'name', 'id', 'key', 'value', 'item',
  'entry', 'access', 'refresh', 'expire', 'expiry', 'store', 'request', 'response', 'context', 'option', 'param', 'result', 'action', 'command',
  'cli', 'web', 'http', 'url', 'json', 'yaml', 'xml', 'html', 'css', 'fetch', 'load', 'save', 'read', 'write', 'open', 'close', 'start', 'stop',
  'run', 'runner', 'job', 'task', 'worker', 'queue', 'flow', 'step', 'form', 'field', 'show', 'hide', 'toggle', 'strength', 'meter', 'policy',
  'forgot', 'change', 'confirm', 'match', 'input', 'random', 'issue', 'exchange', 'header', 'cookie', 'secure', 'safe', 'util', 'types', 'd', 'e2e',
  'unit', 'integration', 'snapshot', 'story', 'demo', 'count', 'counter', 'counting', 'usage', 'limit', 'budget', 'estimate', 'estimator', 'scan',
  'scanner', 'detect', 'detector', 'detection', 'filter', 'mask', 'redact', 'redaction', 'sanitize', 'sanitizer', 'track', 'tracker', 'stat', 'stats',
  'report', 'analysis', 'analyzer', 'cost', 'price', 'pricing', 'size', 'max', 'min', 'total', 'util', 'test', 'by', 'to', 'from', 'for', 'of', 'and',
  'with', 'in', 'on', 'is', 'has', 'no', 'not', 'all', 'one', 'per', 'tab', 'menu', 'icon', 'item', 'panel', 'screen', 'widget', 'container',
  'native', 'device', 'map', 'operation', 'processor', 'profile', 'section', 'fetcher', 'resource', 'add', 'scope', 'custom', 'internal', 'mobile',
  'implementation', 'impl', 'document', 'fake', 'reference', 'empty', 'prefix', 'timer', 'archive', 'function', 'watcher', 'extension', 'wrapper',
  'adapter', 'bridge', 'utility', 'stub', 'spy', 'mixin', 'context', 'container', 'repository', 'repo', 'entity', 'dto', 'e2e', 'cy', 'variable', 'output', 'path', 'dsn', 'gitignore', 'gitkeep', 'gitattributes', 'dockerignore', 'desktop', 'project', 'proj', 'tokenizer', 'tokenize', 'tokenized', 'tokenization', 'aws', 'gcp', 'azure', 'github', 'gitlab'])
const LABEL_TOKEN = /\[redacted[^\]\s]*\]|[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[\p{L}\p{M}]+|[0-9]+|[^\p{L}\p{M}0-9]/gu
// the closed list of kept extensions: the copy's (io/bootstrap_copy.ts KEEP_EXT) and other common source and config files
export const PATH_EXT = /\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts|md|mdx|json|txt|ya?ml|toml|py|swift|kt|java|go|rs|rb|php|cs|c|h|cpp|hpp|m|mm|sh|sql|html?|css|scss|vue|svelte|xml|ini|cfg|conf|lock|gradle|dart|tf|hcl)$/i
// the kept tail of a part, found by one backward scan (linear): a line / column number (':' + 1-6 digits, two groups at most, an optional ':'
// after) or a test name after '::' (starting with test / Test, or made of harmless words), and only when the body before it ends in a listed
// extension; else '' (the tail stays in the stem and is judged)
const isDigit = (c: string | undefined) => c !== undefined && c >= '0' && c <= '9'
// where a trailing ':<digits>' (any count of groups, an optional ':' after) or '::<name>' tail of a stem starts (stem.length: none); one backward scan
function colonTail(stem: string): number {
  let i = stem.length, groups = 0
  if (stem[i - 1] === ':') i--
  for (;;) { let j = i; while (j > 0 && isDigit(stem[j - 1])) j--; if (j < i && stem[j - 1] === ':') { i = j - 1; groups++ } else break }
  if (groups) return i
  const dc = stem.lastIndexOf('::')
  return dc >= 0 && !stem.includes(':', dc + 2) ? dc : stem.length
}
function pathSuffix(part: string): string {
  const dc = part.lastIndexOf('::')
  if (dc > 0) {
    const name = part.slice(dc + 2)
    if (/^[A-Za-z0-9_.[\]-]+$/.test(name) && (/^test/i.test(name) || harmlessStem(name)) && PATH_EXT.test(part.slice(0, dc))) return part.slice(dc)
    return ''
  }
  let i = part.length
  if (part[i - 1] === ':') i--
  let groups = 0
  while (groups < 2) {
    let j = i
    while (j > 0 && i - j < 7 && isDigit(part[j - 1])) j--
    if (j === i || i - j > 6 || part[j - 1] !== ':') break
    i = j - 1; groups++
  }
  return groups && PATH_EXT.test(part.slice(0, i)) ? part.slice(i) : ''
}
const letterRun = (r: string) => /^[\p{L}\p{M}]+$/u.test(r)
const sep = (r: string) => !/[\p{L}\p{M}0-9]/u.test(r) || r.startsWith('[redacted')
const one = (l: string) => (l.length > 3 && l.endsWith('s') ? [l, l.slice(0, -1)] : [l])
const harmlessWord = (r: string) => one(r.toLowerCase()).some(w => HARMLESS_WORDS.has(w))
const labelRun = (r: string) => { const l = r.toLowerCase(); return LABEL_IN.test(l) || /^(?:pwds?|creds?)$/.test(l) || keyClass(r, 0, r.length, false) === 'secret' }
const keyRun = (r: string) => /^keys?$/i.test(r)
// 8.4.40: a plain name of word shape: ASCII letters, '_' and '-' only, at most four words (split at non-letters and at a capital after a small letter),
// each of at most 11 letters with a capital only first, or all capitals ('sort', 'orderBy', 'KEY_DIR', 'GPG-HOME'; not a random run of letters)
const wordName = (s: string) => {
  if (/[^A-Za-z_-]/.test(s)) return false
  const w = s.split(/[^A-Za-z]+/).filter(Boolean).flatMap(p => p.split(/(?<=[a-z])(?=[A-Z])/))
  return w.length > 0 && w.length <= 4 && w.every(x => /^(?:[A-Z]?[a-z]{1,10}|[A-Z]{1,11})$/.test(x))
}
// a run that IS a label word (a plural too): only such a run is kept; a run that merely contains one is a label whose rest is hidden
const LABEL_IS = /^(?:password|passwd|passphrase|secret|token|bearer|credential|apikey|privatekey|pwd|cred)s?$/
const exactLabel = (r: string) => LABEL_IS.test(r.toLowerCase()) || keyClass(r, 0, r.length, false) === 'secret'
// the whole part read by the shared key-name test (the other languages' words and phrases), weak names exempt
const WEAK = /^(?:auth|pin|pins|pincode)$/i
// (the wider key-name tests secretKey848 / envSecretX read session, private, cookie ... as labels: 1.25 % of real path parts changed, not used)
const labelStem = (stem: string) => !!stem && !WEAK.test(stem) && keyClass(stem, 0, stem.length, false) === 'secret'
// a part's stem under a label is harmless: every word run a harmless word or a label, a plain version (v2, v1.2), separators; nothing else
const harmlessStem = (stem: string): boolean => /^v[0-9]+(?:\.[0-9]+)*$/i.test(stem)
  || (stem.match(LABEL_TOKEN) ?? []).every(r => sep(r) || (letterRun(r) && (harmlessWord(r) || exactLabel(r))))
// the spans to hide in one path (offsets within it); [] when no part is a label
export function pathLabelSpans1(p: string): [number, number][] {
  const out: [number, number][] = []
  let off = 0, labelled = false
  let prev: [number, string] | null = null  // the part right before: its offset and stem
  for (const part of p.split(/[\/\\]/)) {  // '/' and '\\' (a Windows path) separate parts
    // kept as they are: a line number after a file ('x.sol:42:') or a test name after '::', then the extension (closed list)
    const sfx = pathSuffix(part), body = part.slice(0, part.length - sfx.length)
    const ext = PATH_EXT.exec(body)?.[0] ?? '', stem = body.slice(0, body.length - ext.length)
    if (labelled) { if (stem && !harmlessStem(stem)) out.push([off, off + stem.length]) }
    else {
      const runs = [...stem.matchAll(LABEL_TOKEN)].map(m => [m.index!, m[0]] as [number, string])
      // the label's own runs: a label run, or a key after api / private / '_' (and that api / private), or the whole part key / keys
      const own = new Set<number>(), within = new Set<number>(), words = runs.filter(([, r]) => !sep(r)).length
      runs.forEach(([, r], k) => {
        if (letterRun(r) && exactLabel(r)) own.add(k)
        else if (letterRun(r) && labelRun(r)) within.add(k)
        if (keyRun(r)) {
          const gap = runs[k - 1]?.[1] === '_' || runs[k - 1]?.[1] === '-', w = gap ? k - 2 : k - 1, prev = runs[w]?.[1]?.toLowerCase()
          // key / keys as the part's only word run (a quote around it does not count) or as the whole value after '=' / ':' ('x=key/<v>')
          if (words === 1 || ((runs[k - 1]?.[1] === '=' || runs[k - 1]?.[1] === ':') && runs.slice(k + 1).every(([, r]) => sep(r)))) own.add(k)
          else if (prev === 'api' || prev === 'private') { own.add(k); own.add(w) }
          else if (runs[k - 1]?.[1] === '_' && w >= 0 && letterRun(runs[w]![1])) own.add(k)
        }
      })
      if (own.size || within.size || labelStem(stem)) {
        labelled = true
        // the folder right before the label part, unless harmless ('<v>/password.txt'; every earlier folder too changed 0.72 % of real path parts)
        if (prev && prev[1] && !harmlessStem(prev[1])) out.push([prev[0], prev[0] + prev[1].length])
        // the rest of the label's own name: each run that is no separator, label or harmless word; neighbours merge into one span
        // a key name ('MY_SERVICE_PASSWORD=<v>', 'clave-secreta=<v>': a label before the first '=' or ':') stays whole; the value after it goes
        // a ':' of a trailing ':<digits>' / '::<name>' tail (a rejected line or test suffix) is no key separator: that tail is judged as name
        const tail = colonTail(stem), eq = runs.findIndex(([at, r]) => (r === '=' || r === ':') && at < tail)
        // 8.4.40: key / keys as the whole value right after that first '=' ('?sort=key', 'KEY_DIR=keys/'): the plain name right before it (letters,
        // digits, '_', '-'), when it has a word shape (wordName), is a name, not a value glued to a label, and stays too. Only that plain name: the
        // text before it is judged as before ('export KEY_DIR=keys' in a path keeps 'export' hidden), and so is a name before ':key' or with a digit
        let p = eq
        while (p > 0 && /^[A-Za-z0-9_-]+$/.test(runs[p - 1]![1])) p--
        const valueKey = eq > 0 && runs[eq]![1] === '=' && p < eq && own.has(eq + 1) && keyRun(runs[eq + 1]![1]) && runs.slice(eq + 2).every(([, r]) => sep(r)) && wordName(stem.slice(runs[p]![0], runs[eq]![0]))
        const labelKey = eq > 0 && (runs.some((_, k) => k < eq && (own.has(k) || within.has(k))) || labelStem(stem.slice(0, runs[eq]![0])))
        const keyEnd = labelKey || valueKey ? eq : 0, keyFrom = labelKey ? 0 : p
        let a = -1, b = -1
        runs.forEach(([at, r], k) => {
          if (k >= keyFrom && k < keyEnd) {  // the spared name: a span open before the plain name reaches up to it (no blank of its end)
            if (a >= 0) { b = Math.max(b, at); while (b > a && /\s/.test(stem[b - 1]!)) b--; out.push([off + a, off + b]); a = -1 }
            return
          }
          if (sep(r)) return
          if (own.has(k) || (letterRun(r) && harmlessWord(r))) { if (a >= 0) { out.push([off + a, off + b]); a = -1 } return }
          const lm = within.has(k) ? LABEL_IN.exec(r.toLowerCase()) : null
          if (lm) {  // only the label inside the run stays: the text before it joins the open span, the text after it opens a new one
            if (lm.index > 0) { if (a < 0) a = at; b = at + lm.index }
            if (a >= 0) { out.push([off + a, off + b]); a = -1 }
            if (lm.index + lm[0].length < r.length) { a = at + lm.index + lm[0].length; b = at + r.length }
            return
          }
          if (a < 0) a = at
          b = at + r.length
        })
        if (a >= 0) out.push([off + a, off + b])
      } else prev = [off, stem]
    }
    off += part.length + 1
  }
  return out
}
// pass 2: every path-like token of a FREE text through the label rule: a token runs to a blank, a backtick, '<' or '>' (commas, '=', quotes and
// backslashes stay in it: 'secrets/db,prod,<v>.txt', 'secrets/"<v>".txt', 'C:\\keys\\token\\<v>'), cut only at JSON structure ('":"', '","',
// '"}', an escaped '\\n' '\\r' '\\"'; a raw Windows folder starting with n or r right after a label is cut there too: a known limit), and is read when it holds '/' or '\\' or ends in a listed extension
const PATH_CH = /[\/\\.]/g
const pathBound = (c: string) => c === '`' || c === '<' || c === '>' || /\s/.test(c)
const JSON_CUT = /"\s*[:,]\s*"|"\s*[}\]]|[{\[]\s*"|(?<!\\)\\[nr"]/g  // also an escaped line break or quote of a JSON string (not '\\\\n')
// the end of a token without its trailing punctuation (one backward scan)
const trimEnd = (t: string) => { let e = t.length; while (e > 0 && '"\'),;:.]'.includes(t[e - 1]!)) e--; return e }
const pieces = (tok: string): [number, string][] => {
  const out: [number, string][] = []
  let last = 0
  for (const c of tok.matchAll(JSON_CUT)) { out.push([last, tok.slice(last, c.index!)]); last = c.index! + c[0].length }
  out.push([last, tok.slice(last)])
  return out
}
export function pathLabelSpans(t: string): [number, number][] {
  const out: [number, number][] = []
  // only the tokens around a '/', '\\' or '.' are read (a text without them costs one scan); each token is found by scanning out from it once
  PATH_CH.lastIndex = 0
  for (let m, from = 0; (m = PATH_CH.exec(t)); ) {
    let a = m.index, e = m.index + 1
    while (a > from && !pathBound(t[a - 1]!)) a--
    while (e < t.length && !pathBound(t[e]!)) e++
    from = e; PATH_CH.lastIndex = e
    for (const q of pieces(t.slice(a, e))) {
    const tok = q[1], base = a + q[0]
    if (tok.length < 3 || (!/[\/\\]/.test(tok) && !PATH_EXT.test(tok.slice(0, trimEnd(tok))))) continue
    // a URL: scheme and host are cut ('://' found once, no backtracking); its path, query and fragment pieces (split at '?' '#' '&') are each read
    const sch = tok.indexOf('://')
    let at = 0
    if (sch > 0) { at = sch + 3; while (at < tok.length && !'/?#'.includes(tok[at]!)) at++ }
    for (const piece of tok.slice(at).matchAll(/[^?#&]+/g))
      for (const [x, y] of pathLabelSpans1(piece[0])) out.push([base + at + piece.index! + x, base + at + piece.index! + y])
    }
  }
  return out
}
// 8.4.39 (pass 2): the query of a path WITHOUT a host ('/api/x?key=V', './x.html?api_key=V'): a token (to a blank, quote, backtick, '<', '>', ']' or a label's '[redacted')
// whose text before its first '?' holds a '/', '\\' or '.' and no '://'; each piece of the query (to the first '#', split at '&') whose name is 'key' or a secret
// name (keyClass) hides its value (up to '&', '#' or '/'). A web address with a host is left to the URL rules. Each token is read once (linear).
const QUERY_TOKEN = /(?:[^\s"'`<>[\]]|\[(?!redacted))+/g  // a label's '[redacted' and any ']' end it too: on pass 1's output a label never joins two pieces
const VALUE_END_MARK = /(?:\\[nrt]|\x1b\[[0-9;?]*[A-Za-z])$/
function queryLabelSpans(t: string): [number, number][] {
  const out: [number, number][] = []
  if (!t.includes('?')) return out
  for (const m of t.matchAll(QUERY_TOKEN)) {
    const tok = m[0], q = tok.indexOf('?')
    const head = q < 1 ? '' : tok.slice(0, q)
    if (!/[\/\\.]/.test(head) || head.includes('://')) continue
    const h = tok.indexOf('#', q), end = h < 0 ? tok.length : h
    for (let a = q + 1, eq = -1, sl = -1; a < end; ) {
      let b = tok.indexOf('&', a); if (b < 0 || b > end) b = end
      if (eq < a && eq !== Infinity) { eq = tok.indexOf('=', a); if (eq < 0) eq = Infinity }  // the next '=' and '/' searched only once passed (linear)
      if (eq > a && eq < b - 1 && eq - a <= 64 && (/^key$/i.test(tok.slice(a, eq)) || keyClass(tok, a, eq, false) === 'secret')) {
        if (sl <= eq && sl !== Infinity) { sl = tok.indexOf('/', eq + 1); if (sl < 0) sl = Infinity }
        // the value ends at a '/' (a path's part count stays: lib/clean.ts cleanName cleans part by part) and keeps readable what may end it
        // as a boundary: trailing punctuation, a non-ASCII letter, an escaped '\\n' '\\r' '\\t' or a colour code (a home right after the
        // value stays masked as before: '<v>,dk=/Users/<name>', '<v>\\n/home/<name>')
        let v = Math.min(b, sl)
        for (let x; v > eq + 1; ) {
          if (!/[A-Za-z0-9_-]/.test(tok[v - 1]!)) v--
          else if ((x = VALUE_END_MARK.exec(tok.slice(Math.max(eq + 1, v - 16), v)))) v -= x[0].length
          else break
        }
        if (v > eq + 1) out.push([m.index + eq + 1, m.index + v])
      }
      a = b + 1
    }
  }
  return out
}
// 8.4.39 (pass 2): a value glued to a label inside the NAME before '=' or ':' ('password.<v>:x', 'token_<v>: x', '<v>.password="..."'). The name is a run of
// letters, marks, digits, '_', '.' and '-' right before an optional quote or '*' and a ':' or '=' (its last 256 characters); its pieces (split at '_', '.', '-')
// of the glued-value shape go when the name without them is a secret name (secretKey: 8.4.37 hides the value after it). Glued-value shape: the prose
// rule's shape (shapeOf: 8 or more characters, a digit, a letter, both cases), no label word inside, and either an end of two or more lower-case
// letters right after a digit ('Hunter2xyz') or at least two digit runs with the entropy rule's class-switch rate ('Wq2Zm8Xt5Vb1'); so 'oauth2Client',
// 'toBase64Url', 'sha256Hex', 'argon2idParams' stay. Only runs holding a whole ASCII piece of that shape are read (so dense key-word text costs
// nothing more). A run right after '%' starts after its two hex digits ('%2Fs3BucketName'), one right after '[' or ';' after a colour code's
// digits and 'm' (the reading with the control bytes deleted: '[32ms3BucketName'). Each run is read once;
// secretKey is asked only when a piece has the shape (linear).
const NAME_SEP = /["'*]{0,3}[ \t]*[:=]/y
const GLUED_MAX = 256
let gluedOn = true  // off only inside redactSafeCore37 (lib/clean.ts cleanName: which parts of a path are cleaned alone is decided as in 8.4.37)
const gluedValue = (p: string) => shapeOf(p) && !labelRun(p) && (/[0-9][a-z]{2,}$/.test(p) || (classSwitches(p) >= SWITCH_MIN && (p.match(/[0-9]+/g)?.length ?? 0) >= 2))
const GLUED_PIECE = /[A-Za-z0-9]{8,}/g
const isNameCp = (c: string | undefined) => c !== undefined && /[\p{L}\p{M}\p{Nd}_.-]/u.test(c)
const isPieceCp = (c: string | undefined) => c !== undefined && /[\p{L}\p{M}\p{Nd}]/u.test(c)
function gluedNameSpans(t: string): [number, number][] {
  const out: [number, number][] = []
  if (!gluedOn || !/[:=]/.test(t)) return out
  // only a run that holds a whole piece of the glued-value shape is read: each run's bounds are found once (its first such piece), so linear
  let rs = -1, e = -1
  for (const c of t.matchAll(GLUED_PIECE)) {
    const pa = c.index, pb = pa + c[0].length
    if (pa < e || isPieceCp(t[pa - 1]) || isPieceCp(t[pb]) || !gluedValue(c[0])) continue
    for (rs = pa; isNameCp(t[rs - 1]); ) rs--
    for (e = pb; isNameCp(t[e]); ) e++
    NAME_SEP.lastIndex = e
    if (!NAME_SEP.test(t)) continue
    // pieces of the name with their offsets; a name cut at 256 characters drops its first, partial piece
    const run = t.slice(rs, e)
    const s = rs + (t[rs - 1] === '%' && /^[0-9A-Fa-f]{2}/.test(run) ? 2 : /[[;]/.test(t[rs - 1] ?? '') ? (/^[0-9]+m/.exec(run)?.[0].length ?? 0) : 0), a = Math.max(s, e - GLUED_MAX), ps: [number, number][] = []
    for (let i = a, j = a; j <= e; j++) if (j === e || '._-'.includes(t[j]!)) { if (j > i && (i > s || a === s)) ps.push([i, j]); i = j + 1 }
    const val = ps.map(([x, y]) => gluedValue(t.slice(x, y)))
    if (!val.includes(true)) continue
    let rest = ''
    ps.forEach(([x, y], k) => { if (!val[k]) rest += (rest ? t[x - 1] : '') + t.slice(x, y) })
    if (/\p{L}/u.test(rest) && secretKey(rest)) out.push(...ps.filter((_, k) => val[k]))
  }
  return out
}
// C744 (pass 2): the multi-line .netrc entry whose lines carry a tool's line prefix (NETRC_LINES)
function netrcSpans(t: string): [number, number][] {
  const out: [number, number][] = []
  NETRC_LINES.lastIndex = 0
  for (let m; (m = NETRC_LINES.exec(t)); ) out.push([m.index + m[1]!.length, m.index + m[0].length])
  return out
}
// 8.4.40 (pass 2): a value attribute whose sibling key / name attribute in the same tag is a secret name (secretKey), in any order and with other
// attributes between: '<add key="ConnectionPassword" value="<v>" />', '<add value="<v>" description="x" name="ApiKey"/>'. A tag's attributes are read
// from '<name' on (blanks and line breaks between them, at most 64; a key or name of at most 128 characters), up to anything that is no attribute ('>', '/>'); a quoted value runs to its own
// closing quote on its line (the other quote may stand inside; none on the line: to the line end), an unquoted one to a blank or '>'. Each scan resumes
// after the last attribute read (linear).
const TAG_OPEN = /<[A-Za-z_][A-Za-z0-9_.:-]*/g
const TAG_ATTR = /[ \t\r\n]+([A-Za-z_][A-Za-z0-9_.:-]*)[ \t]*=[ \t]*(?:"([^"\n]*)(?:"|(?=\n|$))|'([^'\n]*)(?:'|(?=\n|$))|([^\s>"']+))/dy
// 8.4.40 repair: what stays behind a secret name in the attribute, subscript and PowerShell rules. A whole number behind a counting name (plural tokens,
// or a name ending in count, limit, length, size, max or min: 'PasswordMinLength' value="12", counts["tokens"] = 5); a number behind any other secret
// name (password, pin, code, otp, secret, ...) goes. And code that is no literal: the value to the line end is not one quoted string (closed or not, then
// at most ';', ',', ')' and a comment start: the comment itself is not read) and not one bare token of the secret shape or a
// number (a comment may follow): an identifier or an expression ('token', 'sign(key, e)',
// '"0" * 64', '[]', '$null'). Each test is sticky at the value start and stops at the first character that does not fit (linear).
const COUNT_NAME = /(?:tokens|count|limit|length|size|max|min)$/i
const WHOLE_AT = /[ \t]*(["']?)[0-9]+\1(?:[ \t;,)]*(?=\r?\n|$)|[ \t;,)]+(?:#|\/\/)[ \t]*)/y
const QUOTED_AT = /[ \t]*(["'`])(?:(?!\1)[^\\\n]|\\.)*(?:\1[ \t;,)]*(?=#|\/\/|\r?\n|$)|(?=\r?\n|$))/y
// the bare token is taken once, greedily; what follows it is read by its own test, and its trailing ';' ',' ')' are stripped by a backward scan (the
// token and a trailing run in one pattern overlapped: quadratic on a long run of ')')
const BARE_TOKEN = /[ \t]*([^\s"'`]+)/y
const BARE_REST = /[ \t;,)]*(?=#|\/\/|\r?\n|$)/y
const secretShape = (v: string) => v.length >= 8 && /[0-9]/.test(v) && /[a-z]/.test(v) && /[A-Z]/.test(v)
// a count: the whole number alone, or followed by a comment start after a blank or a closing delimiter ('837465#<v>' is no count); returns where
// the hidden rest starts (the comment text: it goes to the line end, fail closed), or -1 when the value is no count
const countEnd = (name: string, t: string, a: number) => { if (!COUNT_NAME.test(name)) return -1; const m = searchFrom(WHOLE_AT, t, a); return m ? m.index + m[0].length : -1 }
// a boolean or a pure reference to another setting ('true', '${db.password}', '$(ApiKey)', '%PASSWORD%', '${env:NAME}' with the prefixes env, sys,
// secrets only), quoted or not, as the whole value. A default part ('${NAME:-<v>}', '${name:<v>}') is a literal and no reference; neither is a
// reference whose name has a piece of the secret shape
const REF_BODY = String.raw`(?:true|false|null|none|\$\{(?:(?:env|sys|secrets):)?[A-Za-z_][\w.]{0,127}\}|\$\((?:(?:env|sys|secrets):)?[A-Za-z_][\w.]{0,127}\)|%[A-Za-z_][\w.]{0,127}%)`
const REF_VALUE = new RegExp(`^${REF_BODY}$`, 'i')
const REF_AT = new RegExp(`[ \\t]*(["'\`]?)(${REF_BODY})\\1[ \\t;,)]*(?=\\r?\\n|$)`, 'iy')
const refValue = (v: string) => REF_VALUE.test(v) && !v.split(/[^A-Za-z0-9]+/).some(secretShape)
function codeAt(t: string, a: number): boolean {
  const r = searchFrom(REF_AT, t, a)
  if (r && refValue(r[2]!)) return true
  if (searchFrom(QUOTED_AT, t, a)) return false
  const m = searchFrom(BARE_TOKEN, t, a)
  if (!m || !searchFrom(BARE_REST, t, a + m[0].length)) return true  // more than one bare token: an expression
  let k = m[1]!.length
  while (k > 0 && (m[1]![k - 1] === ';' || m[1]![k - 1] === ',' || m[1]![k - 1] === ')')) k--
  const tok = m[1]!.slice(0, k)
  return !!tok && /^[$A-Za-z_([{]/.test(tok) && !secretShape(tok)
}
// a JSX expression value: value={name} (an identifier: stays) or anything else in braces (value={"<v>"}: hidden, to the '}' or at most 256 characters)
const JSX_IDENT = /\{[ \t]*\$?[A-Za-z_][\w$.]*[ \t]*\}/y
const JSX_ANY = /\{[^}\n]{0,256}\}?/y
function attrSpans(t: string): [number, number][] {
  const out: [number, number][] = []
  if (!/value/i.test(t)) return out
  TAG_OPEN.lastIndex = 0
  for (let m; (m = TAG_OPEN.exec(t)); ) {
    let secret = '', at = m.index + m[0].length
    const values: [number, number, string][] = []
    for (let k = 0; k < 64; k++) {
      TAG_ATTR.lastIndex = at
      const a = TAG_ATTR.exec(t)
      if (!a) break
      at = TAG_ATTR.lastIndex
      const name = a[1]!.toLowerCase(), g = a[2] !== undefined ? 2 : a[3] !== undefined ? 3 : 4, v = a[g]!
      if (name === 'value') {
        if (!v) continue
        const [x, y] = a.indices![g]! as [number, number]
        if (g === 4 && v.startsWith('{')) {  // JSX: an identifier stays, anything else goes to its '}'
          const id = searchFrom(JSX_IDENT, t, x)
          if (!id || secretShape(id[0])) values.push([x, x + searchFrom(JSX_ANY, t, x)![0].length, ''])
        } else values.push([x, y, v])
      }
      else if ((name === 'key' || name === 'name') && v && v.length <= 128 && secretKey(v)) secret = v  // a name of at most 128 characters
    }
    if (secret) for (const [x, y, v] of values) if (!(COUNT_NAME.test(secret) && /^[0-9]+$/.test(v)) && !refValue(v)) out.push([x, y])
    TAG_OPEN.lastIndex = Math.max(at, m.index + 1)
  }
  return out
}
// 8.4.40 (pass 2): a subscript assignment with a secret-named quoted key, on any receiver: 'os.environ["API_KEY"] = "<v>"', 'headers["X-Api-Key"] = "<v>"',
// "$arr['client_secret'] = ...": the rest of the line goes when the key is a secret name (secretKey). A read ('x = os.environ["X"]') and a comparison
// ('== "x"', '=== "x"') or a PHP '=>' stay. Keys are at most 128 characters; one forward scan.
const SUBSCRIPT_SET = /\[[ \t]*(["'])([^"'\n\]]{1,128})\1[ \t]*\][ \t]*=(?![=>~])[ \t]*/g
function subscriptSpans(t: string): [number, number][] {
  const out: [number, number][] = []
  if (!t.includes('[')) return out
  let e = -1  // the end of the current line, found once per line (one-line text with many assignments: linear)
  for (const m of t.matchAll(SUBSCRIPT_SET)) {
    const a = m.index + m[0].length
    if (e < a) { e = t.indexOf('\n', a); if (e < 0) e = t.length; while (e > a && /[ \t\r]/.test(t[e - 1]!)) e-- }  // the value ends before trailing blanks
    if (e <= a || !secretKey(m[2]!)) continue
    const c = countEnd(m[2]!, t, a)
    if (c >= 0) { if (c < e) out.push([c, e]) } else if (!codeAt(t, a)) out.push([a, e])
  }
  return out
}
// 8.4.40 (pass 2): a PowerShell write of a secret-named environment variable: 'Set-Item Env:API_KEY "<v>"', 'New-Item -Path Env:\X -Value <v>',
// '[Environment]::SetEnvironmentVariable("API_KEY", "<v>")': the rest of the line goes when the name is a secret name (secretKey or the .env rule's
// envSecretX). ('$env:API_KEY = "<v>"' is the key rule's.) Names are at most 128 characters; one forward scan each.
const PS_ENV = [/\b(?:Set-Item|New-Item|si|ni)[ \t]+(?:-Path[ \t]+)?Env:\\?([A-Za-z_][A-Za-z0-9_]{0,127})[ \t]+(?:-Value[ \t]+)?(?=[^ \t\n])/gi,
  /\bSetEnvironmentVariable[ \t]*\([ \t]*(["'])([A-Za-z_][A-Za-z0-9_]{0,127})\1[ \t]*,[ \t]*/gi]
function psEnvSpans(t: string): [number, number][] {
  const out: [number, number][] = []
  if (!/env/i.test(t)) return out
  for (const rx of PS_ENV) {
    let e = -1  // the line end, found once per line (linear)
    for (const m of t.matchAll(rx)) {
      const n = m[m.length - 1]!, a = m.index + m[0].length
      if (e < a) { e = t.indexOf('\n', a); if (e < 0) e = t.length; while (e > a && /[ \t\r]/.test(t[e - 1]!)) e-- }  // the value ends before trailing blanks
      // a PowerShell bare word is a string literal: only a variable or an expression ('$null', '$x', '(Get-X)') or a count stays
      if (e <= a || !(secretKey(n) || envSecretX(n))) continue
      const c = countEnd(n, t, a)
      if (c >= 0) { if (c < e) out.push([c, e]) } else if (!/[$(]/.test(t[a] ?? '')) out.push([a, e])
    }
  }
  return out
}
const isAlnumCh = (c: string | undefined) => c !== undefined && /[A-Za-z0-9]/.test(c)
function urlAtSpans(t: string): [number, number][] {
  const out: [number, number][] = []
  for (let p = t.indexOf('://'); p >= 0; ) {
    let i = p + 3, last = -1
    if (isAlnumCh(t[p - 1])) {
      for (; i < t.length; i++) {
        const c = t[i]!
        if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '/') break
        if (c === '@') last = i
        else if (c === '"' || c === "'" || (c === '\\' && isQuote(t[i + 1]))) {
          const q = c === '\\' ? i + 1 : i
          if (!(isAlnumCh(t[i - 1]) && isAlnumCh(t[q + 1]))) break
          i = q
        }
      }
      if (last > p + 3) out.push([p + 3, last])
    }
    p = t.indexOf('://', Math.max(i, p + 1))
  }
  return out
}
function escapedSpans(t: string): [number, number][] {
  const out: [number, number][] = []
  // each scan resumes behind the value it hid: a header inside a hidden value is not read again (linear)
  const add = (rx: RegExp, a: number, b: number) => { if (b > a && !t.startsWith('[redacted', a)) out.push([a, b]); rx.lastIndex = Math.max(a, b) }
  ESC_COOKIE.lastIndex = 0
  for (let m; (m = ESC_COOKIE.exec(t)); ) {
    const a = m.index + m[0].length
    add(ESC_COOKIE, a, a + searchFrom(ESC_COOKIE_VALUE, t, a)![0].length)
  }
  ESC_DEFINE.lastIndex = 0
  for (let m; (m = ESC_DEFINE.exec(t)); ) {
    const a = m.index + m[0].length
    let b = t.length
    QUOTE_OR_EOL.lastIndex = a
    for (let q; (q = QUOTE_OR_EOL.exec(t)); ) {
      if (q[0] === '\n') { b = q.index; break }
      if (q[0] !== m[2]) continue
      let i = q.index
      while (i > a && t[i - 1] === '\\') i--
      if (q.index - i === m[1]!.length) { b = i; break }
    }
    add(ESC_DEFINE, a, b)
  }
  return out
}
// The sorted union of sorted span lists (overlapping or touching spans joined).
function mergeSpans(...lists: [number, number][][]): [number, number][] {
  const all = lists.flat().sort((a, b) => a[0] - b[0]), out: [number, number][] = []
  for (const [a, b] of all) { const l = out[out.length - 1]; if (l && l[1] >= a) l[1] = Math.max(l[1], b); else out.push([a, b]) }
  return out
}
// 8.4.21: key shapes glued to anything and JWTs (rules: redact_rules.ts KEY_SHAPES ...).
function keySpans(t: string): [number, number][] {
  const out: [number, number][] = []
  for (const m of t.matchAll(KEY_SHAPES)) out.push([m.index, m.index + m[0].length])
  for (const m of t.matchAll(JWT_TAIL)) {
    let i = m.index
    while (i > 0 && /[A-Za-z0-9_-]/.test(t[i - 1]!)) i--
    const head = t.indexOf('eyJ', i)
    if (head >= 0 && head + 8 <= m.index) out.push([head, m.index + m[0].length])
  }
  return out
}
// The prose form: 'das Passwort ist Sommer2026!' (rules: redact_rules.ts CRED_PROSE).
function proseSpans(t: string): [number, number][] {
  const out: [number, number][] = []
  for (const m of t.matchAll(CRED_PROSE)) {
    const a = m.index + m[0].length
    CRED_VALUE.lastIndex = a
    const v = CRED_VALUE.exec(t)?.[0].replace(/(?<![.,;:!?)"'“”*_`])[.,;:!?)"'“”*_`]+$/, '')
    if (v && v.length >= 6 && !v.startsWith('[redacted') && (/[0-9]/.test(v) || (/\p{Ll}/u.test(v) && /.\p{Lu}/u.test(v)))) out.push([a, a + v.length])
  }
  return out
}
// U7: a phone number after a phone key word of another language (rules: redact_rules.ts PHONE_KW_INTL); a version behind '/' stays, as in 'phone-kw'
// (a text without a digit or without a stem of the words is skipped at once: the full rule costs about as much again as the rest on long CJK text)
const PHONE_STEM = /t[eé]l|τηλ|тел|m[oó]vil|cel{1,2}ular|portable|мобильн|điện|dien|נייד|電話|电话|手[机機]|携帯|ケータイ|전화|휴대폰|핸드폰|هاتف|جوال|טלפון|फ|\u095e|दूरभाष|मोबाइल|โทรศัพท์|เบอร์โทร|มือถือ/iu
function phoneSpans(t: string): [number, number][] {
  const out: [number, number][] = []
  if (!/[0-9]/.test(t) || !PHONE_STEM.test(t)) return out
  for (const m of t.matchAll(PHONE_KW_INTL)) {
    const gap = m[2]!, num = m[3]!
    if (gap.endsWith('/') && KW_VERSION.test(num) && digits(num).length <= KW_VERSION_DIGITS_MAX) continue
    out.push([m.index + m[0].length - num.length, m.index + m[0].length])
  }
  return out
}
// U8: an e-mail address with a character outside ASCII or a punycode label (rules: redact_rules.ts EMAIL_LOCAL / EMAIL_DOMAIN), with the exemptions
// of the ASCII row (layer 10 'email'); an ASCII address is that row's. A text without an '@', or without a character outside ASCII and without
// 'xn--', is skipped at once.
const NON_ASCII = /[^\x00-\x7f]/
// the code point that ends at index i (exclusive), or '' at the text start
const cpBefore = (t: string, i: number) => i >= 2 && /[\udc00-\udfff]/.test(t[i - 1]!) && /[\ud800-\udbff]/.test(t[i - 2]!) ? t.slice(i - 2, i) : t.slice(Math.max(0, i - 1), i)
// an exemption of the 'email' row for the domain d whose match ends at e (the method call only after a TLD of plain ASCII letters)
const emailExempt = (t: string, d: string, e: number) => {
  const tld = d.slice(d.lastIndexOf('.') + 1)
  return d.length > DOMAIN_MAX || isExampleDomain(d) || EMAIL_SCALE.test(d) || EMAIL_FILE_TLDS.has(tld.toLowerCase())
    || (/^[A-Za-z]+$/.test(tld) && '(['.includes(t[e] ?? 'x') && tld.length > EMAIL_CALL_TLD_MAX)
}
function emailSpans(t: string): [number, number][] {
  const out: [number, number][] = []
  if (!t.includes('@') || (!NON_ASCII.test(t) && !/xn--/i.test(t))) return out
  for (let at = t.indexOf('@'); at >= 0; at = t.indexOf('@', at + 1)) {
    let a = at
    for (let n = 0, c: string; n < 64 && (c = cpBefore(t, a)) && EMAIL_LOCAL.test(c); n++) a -= c.length
    if (a === at || (t[a - 1] === '/' && t[a - 2] === '/')) continue  // no local part; URL userinfo ('//' before it)
    const m = searchFrom(EMAIL_DOMAIN, t, at + 1)
    if (!m) continue
    const d = m[1]!, e = at + 1 + m[0].length
    if (!(NON_ASCII.test(t.slice(a, e)) || /(?:^|\.)xn--/i.test(d))) continue
    const short = EMAIL_SHORT.exec(d)?.[0]
    if (emailExempt(t, d, e) && (!short || short === d || emailExempt(t, short, at + 1 + short.length))) continue
    out.push([a, e])
  }
  return out
}
// U2: a value told in a sentence without a separator (rules: redact_rules.ts PROSE_*). The tokens are found left to right; the key words before
// them are read forward, each once: the runs of letters (lib/redact_words.ts keyClass) only inside the window of a token (PROSE_GAP + 64 characters
// before it, not before the last sentence stop), the English words and the words of the scripts without blanks (OPEN_SECRET, also inside a longer
// word) by a forward search from the window. Only the latest key word counts (it ends nearest to the token). Linear: a token is read at most 256
// characters, a window at most PROSE_GAP + 128 characters back, every character once by the stop scan.
const isProseStop = (t: string, i: number) => {
  const c = t[i]!
  return c === '\n' || c === '\r' || c === '。' || c === '！' || c === '？' || ((c === '.' || c === '!' || c === '?') && (i + 1 >= t.length || /\s/.test(t[i + 1]!)))
}
const shapeOf = (v: string) => v.length >= 8 && v.length <= 256 && /[0-9]/.test(v) && /[A-Za-z]/.test(v) && ((/[a-z]/.test(v) && /[A-Z]/.test(v)) || /[^A-Za-z0-9]/.test(v))
// ONE rule for the token (the unbroken ASCII run as matched): it qualifies when it has the secret shape, or when it has it without the wrapping around
// it (PROSE_WRAPPING: quotes, brackets, emphasis, backslashes, punctuation at both ends); the wrapping only decides, the WHOLE run is hidden (a quote,
// bracket or full stop goes with the value: accepted over-redaction). The exemptions are judged on the run itself, never on a trimmed form (a version,
// digest or UUID may carry one trailing '.', ',' or '?' in PROSE_KEEP; the path check drops one such mark before reading the path).
const PROSE_WRAPPING = /^["'`*_()[\]{}<>\\.,;:!?]+|["'`*_()[\]{}<>\\.,;:!?]+$/g
// a plain command-line flag ('--limit=100', '--timeout=30s'): one or two dashes, a lower-case kebab name of 2 or more characters, '=' and a
// harmless value. The name is no credential word: none of its parts is a listed credential name (FLAG_ABBR: abbreviations, one-time codes, seeds,
// salts, signatures, hashes, certificates, tokens), it holds none of the flag rules' secret words ('flag+' of ADD_RULES) and no part has a class in
// lib/redact_words.ts. Harmless = a short number (an integer or decimal of at most 5 digits in all; a longer one may be a code or a seed), a short
// duration (at most 5 digits), a date or date-time, a plain lower-case word (true / false too), or a path as pathLike reads one (as a bare path
// that does not follow the key word directly stays readable). Anything else stays hidden; a flag NAMED by a secret word is the flag rules' (and
// still this rule's). Linear: no nested quantifiers, the name and the value are checked by separate flat patterns.
const FLAG_TOKEN = /^--?([a-z][a-z0-9-]*)=(.+)$/s
const FLAG_WORDS = new RegExp((ADD_RULES.find(r => r[0] === 'flag+')![1] as [RegExp, RegExp])[1].source, 'i')
const FLAG_ABBR = new Set(['p', 'pw', 'pwd', 'psw', 'pass', 'passcode', 'pin', 'k', 'key', 'auth', 'tok', 'cred', 'creds',
  'otp', 'totp', 'seed', 'salt', 'code', 'sig', 'hash', 'cert', 'jwt', 'bearer', 'nonce'])
const FLAG_NUMBER_DIGITS = 5
const FLAG_VALUE = [(v: string) => /^[0-9]+(?:\.[0-9]+)?$/.test(v) && v.replace('.', '').length <= FLAG_NUMBER_DIGITS,
  (v: string) => /^[0-9]{1,5}(?:ms|s|m|h|d|w)$/.test(v), (v: string) => /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(v),
  (v: string) => /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?(?:\.[0-9]{1,9})?(?:Z|[+-][0-9]{2}:?[0-9]{2})?$/.test(v),
  (v: string) => /^[a-z]+$/.test(v), (v: string) => pathLike(v)]
const plainFlag = (v: string) => {
  const m = FLAG_TOKEN.exec(v)
  if (!m) return false
  const name = m[1]!, value = m[2]!, parts = name.split('-')
  if (name.length < 2 || parts.some(x => !x || FLAG_ABBR.has(x) || keyClass(x, 0, x.length) !== null) || FLAG_WORDS.test(name)) return false
  return FLAG_VALUE.some(f => f(value))
}
const proseQualifies = (raw: string) => (shapeOf(raw) || shapeOf(raw.replace(PROSE_WRAPPING, ''))) && !PROSE_KEEP.test(raw) && !plainFlag(raw.replace(PROSE_WRAPPING, ''))
// a path-like token: a root or relative prefix, every segment a plain word or file name, none of the secret shape
const pathLike = (v: string) => PROSE_PATH.test(v) && v.replace(/^[A-Za-z]:/, '').split(/[\/\\]/).every(x => (x === '~' || PROSE_SEGMENT.test(x)) && !shapeOf(x))
// the value spans of layer 8's php-define row (its value group) and of its escaped reading (ESC_DEFINE, pass 2's escapedSpans)
const PHP_DEFINE = new RegExp(FORMAT_RULES.find(r => r[0] === 'php-define')![1].source, 'gid')
const defineSpans = (t: string): [number, number][] => /define\(/i.test(t)
  ? [...[...t.matchAll(PHP_DEFINE)].filter(m => m[4] && !m[4].startsWith('[redacted')).map(m => m.indices![4]! as [number, number]), ...escapedSpans(t)] : []  // as redactFormats: an empty or already hidden value is not this layer's
const PROSE_RUNS = /[\p{L}\p{M}\p{Nd}_.-]+/gu
const PROSE_JOINED = /^(?:[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]+[\p{L}\p{M}\p{Nd}]*)+/u  // the listed invisible characters (lib/redact_words.ts INVIS)
export function sentenceSpans(t: string): [number, number][] {
  const out: [number, number][] = []
  if (!/[0-9]/.test(t)) return out
  let stop = -1, stopAt = 0, run = 0, keyA = -1, keyB = -1, defines: [number, number][] | undefined
  const finders: [RegExp, RegExpExecArray | null | undefined][] = [[new RegExp(PROSE_EN.source, 'giu'), undefined], [new RegExp(PROSE_EN_COPULA.source, 'giu'), undefined]]
  if (OPEN_SECRET.source !== '(?:)' && /[^\x00-\x7f]/.test(t)) finders.push([new RegExp(OPEN_SECRET.source, 'giu'), undefined])
  const key = (a: number, b: number) => { if (b > keyB) { keyA = a; keyB = b } }
  for (const m of t.matchAll(PROSE_TOKEN)) {
    const a = m.index, b = a + m[0].length
    if (b - a > 256 || !proseQualifies(m[0])) continue
    for (; stopAt < a; stopAt++) if (isProseStop(t, stopAt)) stop = stopAt
    const ws = Math.max(stop + 1, a - PROSE_GAP - 64)
    // the runs of letters inside the window, each read once and never past the token start (a run cut by the window start is read from its start,
    // at most 64 back): the scan reads a slice of the window only
    if (run < ws) { let r = ws; while (r > run && r > stop + 1 && r > ws - 64 && /[\p{L}\p{M}\p{Nd}_.-]/u.test(t[r - 1]!)) r--; run = r }
    if (run < a) {
      for (const r of t.slice(run, a).matchAll(PROSE_RUNS)) if (keyClass(t, run + r.index, run + r.index + r[0].length) === 'secret') key(run + r.index, run + r.index + r[0].length)
      run = a
    }
    // the English words and the words of the scripts without blanks: the next match kept, searched again from the window once passed
    for (const f of finders) {
      let x = f[1]
      if (x === undefined || (x !== null && x.index < ws)) { f[0].lastIndex = ws; x = f[0].exec(t) }
      while (x && x.index + x[0].length <= a) { key(x.index, x.index + x[0].length); f[0].lastIndex = x.index + 1; x = f[0].exec(t) }
      f[1] = x
    }
    if (!(keyA > stop && keyB <= a && a - keyB <= PROSE_GAP)) continue
    // a ':' or '=' attached to the word is the separator form (the key-word rules'; a word joined over a listed invisible character, 'گذرواژه‌ها', is one
    // word: its rest is skipped first); a path-like token, a version or a lone UUID is exempt unless it follows the word or a copula
    const gap = t.slice(keyB, a + 1).replace(PROSE_JOINED, '')
    // the PHP define('…KEY…', '…') form is layer 8's where its own span covers the value (php-define, or its escaped reading in pass 2): there exactly
    // the value goes; anywhere else the prose rule applies
    if (defines === undefined) defines = defineSpans(t)
    const core = m[0].replace(/^["'`*_()[\]{}<>\\.,;:!?]+/, ''), ca = a + m[0].length - core.length, cb = ca + core.replace(/["'`*_()[\]{}<>\\.,;:!?]+$/, '').length
    if (defines.some(([x, y]) => x <= ca && cb <= y)) continue
    if (PROSE_ATTACHED.test(gap) || ((pathLike(m[0].replace(/[.,?]$/, '')) || PROSE_UUID.test(m[0]) || PROSE_VERSION.test(m[0])) && !PROSE_DIRECT.test(t.slice(keyB, a)))) continue
    out.push([a, b])
  }
  return out
}
// 8.4.22: the inflected forms the key words miss (the umlaut plural, 'PINs'): the value goes to the end of its line. A span of its own in
// pass 2, so it only ADDS to what is hidden: as a key word of pass 1 an earlier match would move that rule's 500-character block window.
const INFLECTED = [/(?:passw|kennw)örter[A-Za-z0-9_ÄÖÜäöüß-]{0,64}/giu, /(?<!\p{L})P(?:IN|in)s(?!\p{L})/gu]
  .map(w => new RegExp(w.source + /[*_]{0,3}(?:\\{1,7})?["']?[*_]{0,3}[ \t]*[:=][ \t]*/.source + /([^\n]+)/.source, w.flags))
const inflectedSpans = (t: string): [number, number][] => INFLECTED.flatMap(rx => [...t.matchAll(rx)].map(m => [m.index + m[0].length - m[1]!.length, m.index + m[0].length] as [number, number]))
// 8.4.22: a secret key word (any word secretKey knows, German too) whose value stands on a LATER line ('Passwort lautet:\n\nX', 'password:\n\nX'): the first
// non-empty line after it is hidden, nothing beyond that line. A listed phrase ('mot de passe:') is read with up to three words before the key (BREAK_PRE). The word starts at a word boundary (one try per word: linear); a filler (lautet, ist, is ...)
// may stand before the ':' / '=', which is always required (hard-wrapped prose 'The secret was\n...' keeps its next line). The value is read in a lookahead, so a key word on the value's line is matched too.
// Two readings, spans of both: the released key run (letters, digits, '_', '.', '-'; a combining mark ends it, as in v8.4.30) and a run that also takes
// marks (a key word of a script written with marks: 'पासवर्ड:'). BREAK_PRE likewise.
const BREAK_READINGS: [RegExp, RegExp][] = [
  [/(?<![\p{L}\p{N}_.-])([\p{L}\p{N}_.-]{1,64})[*_"'`]{0,3}(?:[ \t]{1,4}(?:lautet|ist|is)(?![\p{L}])[*_"'`]{0,3})?[ \t]*[:=][*_"'`]{0,3}[ \t]*(?=(?:\r?\n[ \t]*)+([^\s][^\n]*))/dgu,  // v8.4.30's BREAK_KEY
   /(?<![\p{L}\p{N}_.-])(?:[\p{L}\p{N}_.-]{1,64}[ \t]){1,3}$/u],
  [/(?<![\p{L}\p{M}\p{N}_.-])([\p{L}\p{M}\p{N}_.-]{1,64})[*_"'`]{0,3}(?:[ \t]{1,4}(?:lautet|ist|is)(?![\p{L}])[*_"'`]{0,3})?[ \t]*[:=][*_"'`]{0,3}[ \t]*(?=(?:\r?\n[ \t]*)+([^\s][^\n]*))/dgu,
   /(?<![\p{L}\p{M}\p{N}_.-])(?:[\p{L}\p{M}\p{N}_.-]{1,64}[ \t]){1,3}$/u],
]
function breakSpans(t: string, view = false): [number, number][] {
  if (!t.includes('\n')) return []
  const out: [number, number][] = []
  for (const [key, before] of BREAK_READINGS) for (const m of t.matchAll(key)) {
    // a listed phrase ('mot de passe:'): the key with the up to three words before it on its line
    const pre = view ? undefined : before.exec(t.slice(Math.max(0, m.index - 200), m.index))?.[0]
    if (secretKey(m[1]!) || (pre && secretKey(pre + m[1]!))) out.push(m.indices![2]! as [number, number])  // the value in a lookahead: the next key word is found too
  }
  return mergeSpans(out)
}
// view = t is the match reading of a text: a listed phrase is not read on it (a phrase counts only in its plain form)
// pass 1's 'key' row alone with the overlap scan: an earlier match of another pass-1 row (a flag naming a secret word, '--cheie-secreta a') ended pass 1's
// scan at its line end and swallowed a later 'password:' with its block window; here each key keeps its window (pass 1's output stays 8.4.8's)
const KEY_ROW = [SPAN_RULES[0]!]
const keyWindows = (t: string): [number, number][] => ruleSpans(t, KEY_ROW, {}, true).map(([s, e]) => [s, e])
// orig = t is the original text (or its match reading), not pass 1's output: the windows of the overlap scan are read on the original only; on pass 1's
// output a window would be counted over text whose hidden stretch is already shortened to a label, and reach as far again past it. The sentence rule
// likewise counts its 40 characters on the original only (a label shortens the gap); on pass 1's output it runs only when the original's spans
// cannot be placed (union: sentenceW, fail closed)
const pass2 = (t: string, view = false, prose = true, orig = true) => mergeSpans(addSpans(t), orig ? keyWindows(t) : [], startSpans(t, view), netrcSpans(t), attrSpans(t), psEnvSpans(t), subscriptSpans(t), pathLabelSpans(t), queryLabelSpans(t), gluedNameSpans(t), urlAtSpans(t), escapedSpans(t), keySpans(t), proseSpans(t), pemSpans(t), inflectedSpans(t), breakSpans(t, view), phoneSpans(t), emailSpans(t), prose && orig ? sentenceSpans(t) : [])
// On the match reading of t (lib/redact_words.ts norm), mapped back to t: the key words of other languages (WORD_SPAN_RULES as pass 1 runs its rows,
// WORD_ADD_RULES as pass 2's 'key+'), and where the reading differs from t, pass 1's key / flag rows and pass 2 once more (the English and German words
// behind an invisible character, a full-width colon, a Unicode space, a look-alike letter or an escape). Spans only add to what is hidden.
const WORD_PRE = /[:=]|--/
const TR_I = /[ıİ]/g
function langSpans(t: string, prose = true, orig = true): [number, number][] {
  const v = norm(t), n = v.n, out: [number, number][] = []
  const add = (list: [number, number][]) => { for (const [a, b] of list) if (b > a) out.push(back(v, a, b)) }
  // pass 1's rows on the reading: only a match whose key and separator the reading changed (else pass 1 found it on t already; its block window,
  // counted on the reading, would end elsewhere)
  if (n !== t) { add(ruleSpans(n, SPAN_RULES).filter(([s, , k]) => { const [a, b] = back(v, k, s); return t.slice(a, b) !== n.slice(k, s) }).map(([s, e]) => [s, e])); add(pass2(n, true, prose, orig)) }
  // a listed phrase counts only where the reading left it unchanged (plain): no escape, invisible or mapped character inside it
  // (the Turkish dotless ı and dotted İ count as written: the reading maps exactly them to i and I, so they are put back before comparing)
  const init: ScanCache = n === t ? {} : { plain: (a, b) => { const [x, y] = back(v, a, b); return t.slice(x, y).replace(TR_I, c => c === 'ı' ? 'i' : 'I') === n.slice(a, b) } }
  if (WORD_PRE.test(n)) { add(ruleSpans(n, WORD_SPAN_RULES, init, orig).map(([s, e]) => [s, e])); add(addSpans(n, WORD_ADD_RULES, init)) }
  return out
}
const pass2w = (t: string, prose = true, orig = true) => mergeSpans(pass2(t, false, prose, orig), langSpans(t, prose, orig))
// the sentence rule alone on t and on its match reading (mapped back): for pass 1's output when the original's spans cannot be placed
function sentenceW(t: string): [number, number][] {
  const out = sentenceSpans(t), v = norm(t)
  if (v.n !== t) for (const [a, b] of sentenceSpans(v.n)) if (b > a) out.push(back(v, a, b))
  return mergeSpans(out)
}

// ---------- final: the character-level union of pass 1 (8.4.8's output) and pass 2 ----------
// Pass 1's output o1 is the original text with stretches replaced by labels ('[redacted…]', and the echo rule's ' [redacted] |', whose
// space and pipe a rule inserted). Two sets of pass-2 spans hide characters of o1's literal text: (a) spans on the ORIGINAL text, placed
// through the literal pieces, found left to right in the original with a forward-only anchor (each search starts where the previous
// piece ended, so the scans add up to the text length: linear; a piece that is not found at all drops set (a) for this text: fail closed
// to (b)); (b) pass 2 run over o1 itself, so an addition on visible text is hidden whatever the placement. One '[redacted]' per hidden
// run; a run touching a label merges into it, and a row of adjacent '[redacted]' markers becomes one (no visible character between).
// Labels are never changed otherwise, so nothing 8.4.8 hides can come back.
const LABEL = /\[redacted(?::[A-Za-z0-9_.:-]*)?\]| \[redacted\] \|/g
function union(orig: string, o1: string, spans: [number, number][], spans1: [number, number][], unplaced?: () => [number, number][]): string {
  const hide = new Uint8Array(o1.length), isLabel = new Uint8Array(o1.length)
  const pieces: [number, number][] = []
  let last = 0
  LABEL.lastIndex = 0
  for (let m; (m = LABEL.exec(o1)); ) { if (m.index > last) pieces.push([last, m.index]); isLabel.fill(1, m.index, m.index + m[0].length); last = m.index + m[0].length }
  if (last < o1.length) pieces.push([last, o1.length])
  if (spans.length) {
    const at: number[] = []
    let op = 0, ok = false  // true only after every piece is placed
    for (const [a, b] of pieces) {
      const k = orig.indexOf(o1.slice(a, b), op)
      if (k < 0) break
      at.push(k); op = k + b - a
    }
    ok = at.length === pieces.length
    if (!ok && unplaced) spans1 = mergeSpans(spans1, unplaced())  // set (a) dropped: what only set (a) read (the sentence rule) is read on o1
    if (ok) {
      let si = 0
      pieces.forEach(([a, b], i) => {
        const k = at[i]!, len = b - a
        while (si < spans.length && spans[si]![1] <= k) si++
        for (let j = si; j < spans.length && spans[j]![0] < k + len; j++) hide.fill(1, a + Math.max(spans[j]![0], k) - k, a + Math.min(spans[j]![1], k + len) - k)
      })
    }
  }
  for (const [s, e] of spans1) hide.fill(1, s, e)
  let out = '', p = 0
  for (let i = 0; i < o1.length; ) {
    if (!hide[i] || isLabel[i]) { i++; continue }
    let j = i + 1
    while (j < o1.length && hide[j] && !isLabel[j]) j++
    out += o1.slice(p, i)
    if (!(i > 0 && isLabel[i - 1]) && !(j < o1.length && isLabel[j])) out += '[redacted]'
    p = i = j
  }
  return (out + o1.slice(p)).replace(MARKER_ROW, '[redacted]')
}
const MARKER_ROW = /(?:\[redacted\]){2,}/g

// ---------- public API ----------
// 8.4.38: the one rule this version adds: after the secret rules the home folder becomes <HOME> (lib/home.ts maskHome). redactCore = the rules alone,
// exactly 8.4.37's redact (the key-name test and the control-text readings use it: a home is no secret)
export function redact<T>(text: T): T {
  if (typeof text !== 'string' || !text) return text
  return maskHome(redactWith(text, true)) as any
}
const redactCore = (text: string) => text ? redactWith(text, true) : text
function redactWith(text: string, prose: boolean): string {
  const o1 = redactPass1(text)
  const spans = pass2w(text, prose), spans1 = o1 === text ? spans : pass2w(o1, prose, false)  // o1 === text: the same spans
  return spans.length || spans1.length ? union(text, o1, spans, spans1, prose && o1 !== text ? () => sentenceW(o1) : undefined) : o1
}
// For the count of the prose rule (mod/tests/fixtures/prose_rule_probe.mjs): the number of its spans (U2, sentenceSpans) whose token the other rules
// leave readable; 0 when the prose rule changes nothing. No caller in the plugin.
export function proseRuleAdds(text: string): number {
  if (!text) return 0
  const without = redactWith(text, false)
  if (redactWith(text, true) === without) return 0
  return Math.max(1, sentenceSpans(text).filter(([a, b]) => without.includes(text.slice(a, b))).length)
}
// Pass 1: 8.4.8's redaction (the layers of the header, in order).
export function redactPass1(text: string): string {
  let s: string = redactSpans(redactStdin(text))
  // Round 10 / L3 + Round 11 / W2: the echo/printf rule only on lines that hold the stdin flag, and there linear (echoStdin)
  for (const [name, rx, rep] of SECRET_RULES)
    s = name === 'stdin-echo' ? (STDIN_FLAG.test(s) ? s.split('\n').map(l => STDIN_FLAG.test(l) ? echoStdin(l) : l).join('\n') : s) : name === 'url-userinfo' ? urlUserinfo(s) : s.replace(rx, rep)
  s = redactPem(s)
  for (const [name, rx] of PREFIX_RULES) s = s.replace(rx, `[redacted:prefix:${name}]`)
  s = s.replace(ENV_LINE, envLine)
  // Round 13: 'mailto:local@domain' is an e-mail (layer 10), not user:password@host
  s = s.replace(URL_CRED, (_m, a: string, u: string, _p: string, h: string) => u.toLowerCase() === 'mailto' ? _m : `${a}${u}:[redacted:url-cred]@${h}`)
  s = redactFormats(s)
  s = redactNameValue(s)  // Round 10 / M3
  s = redactPii(s)  // Round 13
  return redactEntropy(s)
}

// A secret-named key ('password', 'API_KEY', 'token', ...): its whole value goes (the value alone has no key context).
// round 8 I4: memoised (tool inputs repeat the same few keys); ponytail: a cap of 10k keys, then no more caching
export const secretKeyCache = new Map<string, boolean>()
export const secretKey = (k: string) => {
  let v = secretKeyCache.get(k)
  if (v === undefined) { v = redactCore(`${k}=x`) !== `${k}=x`; if (secretKeyCache.size < 10_000 && gluedOn) secretKeyCache.set(k, v) }
  return v
}
// Pass 1 (8.4.8's behaviour): a secret name by 8.4.8's vocabulary only (8.4.8's redact = pass 1); name / value pairs and deepRedactPass1 use it.
const secretKey848Cache = new Map<string, boolean>()
export const secretKey848 = (k: string) => {
  let v = secretKey848Cache.get(k)
  if (v === undefined) { v = redactPass1(`${k}=x`) !== `${k}=x`; if (secretKey848Cache.size < 10_000) secretKey848Cache.set(k, v) }
  return v
}
// deepRedact: every string at any depth through redact(); the whole value under a secret-named key and the value of a
// {name|key: <secret name>, value: x} object become '[redacted]'. deepRedactPass1 = 8.4.8's deepRedact (pass-1 strings, 8.4.8 key
// vocabulary); deepRedact = its union with the additions inside strings and the added key words (a value under a key that is a secret only for the
// additions, e.g. sort-key or tls.key, is dropped too: a false positive of the additions, never below 8.4.8).
type Deep = { str: (s: string) => string, key: (k: string) => boolean }
const DEEP_FINAL: Deep = { str: s => redactSafe(s), key: k => keyForms(k).some(secretKey) }  // secretKey (full redact) covers secretKey848 (pass 1 is inside redact)
const DEEP_PASS1: Deep = { str: s => redactPass1(s), key: k => secretKey848(k) }
export function deepRedact(v: any, depth = 0): any { return deepWalk(v, depth, DEEP_FINAL) }
export function deepRedactPass1(v: any, depth = 0): any { return deepWalk(v, depth, DEEP_PASS1) }
function deepWalk(v: any, depth: number, f: Deep): any {
  if (typeof v === 'string') return f.str(v)
  if (v === null || typeof v !== 'object' || v instanceof PyFloat) return v  // 8.4.38: a parsed fraction (a stored record) stays a number
  if (depth > 50) return '[redacted]'  // ponytail: absurd nesting is dropped, never sent unchecked
  if (Array.isArray(v)) return v.map(x => deepWalk(x, depth + 1, f))
  // Round 10 / M3: {name|key: <secret name>, value: x} (MCP HTTP headers, env arrays): the value goes
  const nm = typeof v.name === 'string' ? v.name : typeof v.key === 'string' ? v.key : undefined
  const nv = nm !== undefined && 'value' in v && f.key(nm)
  return deepObject(v, depth, undefined, nv, f)
}
// The entries of an object: secret keys and name/value pairs drop their value; a PII key (email, mail, iban, phone, tel, telefon, ...)
// gives its value a kind (Round 13), which also holds for every element and nested value below it (Round 15: arrays, objects).
// keys repeat (the same few names in every tool result): memoised per reading, ponytail: a cap of 10k keys, then no more caching
const keyStrCache = new Map<string, string>()
const keyStr = (f: Deep, k: string): string => {
  const c = (f === DEEP_FINAL ? 'F' : 'P') + k
  let r = keyStrCache.get(c)
  if (r === undefined) { r = f.str(k); if (keyStrCache.size < 10_000) keyStrCache.set(c, r) }
  return r
}
// A KEY is redacted like a string value (an e-mail address or a token used as a key); a redacted key that collides with another gets _2, _3 ...
function deepObject(v: any, depth: number, inherited: string | undefined, nv: boolean, f: Deep): any {
  const used = new Set<string>()
  const outKey = (k: string) => {
    let r = keyStr(f, k)
    if (r !== k) for (let i = 2, b = r; used.has(r) || (r !== k && Object.prototype.hasOwnProperty.call(v, r)); i++) r = `${b}_${i}`
    used.add(r)
    return r
  }
  return Object.fromEntries(Object.entries(v).map(([k, x]) => {
    if (f.key(k) || (nv && k === 'value')) return [outKey(k), '[redacted]']
    const kind = keyForms(k).map(x => piiKind(x)).find(Boolean) ?? inherited
    return [outKey(k), kind ? kindValue(x, kind, depth + 1, f) : deepWalk(x, depth + 1, f)]
  }))
}
function kindValue(x: any, kind: string, depth: number, f: Deep): any {
  if (typeof x === 'string' || typeof x === 'number') return piiValue(kind, String(x)) ? `[redacted:${kind}]` : deepWalk(x, depth, f)
  if (x === null || typeof x !== 'object') return x
  if (depth > 50) return '[redacted]'
  if (Array.isArray(x)) return x.map(e => kindValue(e, kind, depth + 1, f))
  const nm = typeof x.name === 'string' ? x.name : typeof x.key === 'string' ? x.key : undefined
  return deepObject(x, depth, kind, nm !== undefined && 'value' in x && f.key(nm), f)
}

// A redaction happened (red !== raw) and left nothing but markers (and punctuation / whitespace): a search for it would send
// only markers, so the callers skip it (reason redacted_empty). An emoji- or punctuation-only text that redaction did not touch is
// searched as before (the skip is a privacy rule, not a content filter).
// Every mark `[redacted]` / `[redacted:label]` (label: no ']', no whitespace) becomes one space, with `pasted` also `[pasted block, N chars]`; left
// to right, as a global replace of those marks. The label's end is searched once and reused by every later mark before it: a label class up
// to ']' scanned to the end again from every '[redacted:' (1.75 s at 100k). A '[' that starts no mark stays.
const MARK_STOP = /[\]\s]/g
export function dropMarks(s: string, pasted = false): string {
  let out = '', at = 0, i = 0, stop = -1
  for (;;) {
    i = s.indexOf('[', i)
    if (i < 0) break
    let end = -1
    if (s.startsWith('redacted', i + 1)) {
      const c = s[i + 9]
      if (c === ']') end = i + 10
      else if (c === ':') {
        if (stop < i + 10) { MARK_STOP.lastIndex = i + 10; stop = MARK_STOP.exec(s)?.index ?? s.length }
        if (s[stop] === ']') end = stop + 1
      }
    } else if (pasted && s.startsWith('pasted block, ', i + 1)) {
      let k = i + 15
      while (k < s.length && s[k]! >= '0' && s[k]! <= '9') k++
      if (k > i + 15 && s.startsWith(' chars]', k)) end = k + 7
    }
    if (end < 0) { i++; continue }
    out += s.slice(at, i) + ' '
    at = i = end
  }
  return out + s.slice(at)
}
export const redactedEmpty = (raw: unknown, red: unknown): boolean => red !== raw
  && !/[\p{L}\p{N}]/u.test(dropMarks(String(red ?? '')))

// redactSafe: redact() for any text from outside (tool output, prompts, answers) before it leaves the machine or reaches a model.
// A control character or a terminal escape sequence inside a secret (a colour code in a key, a NUL, a lone CR, between a
// `password` cue and its colon) would hide it from the rules. controlReadings is the ONE reading of such text (lib/text.ts re-exports it
// for the sub-agent search text, lib/search_text.ts):
//  1. CRLF and a lone CR become newline (a carriage return is a line break: redaction sees what follows it at a line start);
//  2. no control and no escape sequence: the text as it is, `controls` false (redactSafe: redact(text), unchanged);
//  3. else four readings of the WHOLE text: the text itself (n), RAW = only the control BYTES removed (a sequence's printable characters stay: a
//     window title or a malformed `ESC [` can carry a cue or a value), G = every control and whole sequence deleted, S = each replaced by one space;
//     redaction changes none of them -> S (readable); it changes any -> blocked (redactSafe: CONTROL_MARK for the WHOLE text, fail closed).
// Sequences: CSI (ESC [ or 0x9b ... final byte), the string sequences OSC / DCS / SOS / PM / APC (7-bit ESC ] P X ^ _ or 8-bit 0x9d 0x90 0x98 0x9e 0x9f)
// up to BEL or ST (ESC \ or 0x9c), bounded to the line, and the short escapes (ESC, intermediates, final byte). Controls: every C0 / C1 character but
// newline and tab (NUL, CR, VT, FF, NEL included), and DEL.
export const CONTROL_MARK = '[redacted:control-text]'
const ESC_SEQ = /(?:\x1b\[|\x9b)[0-?]*[ -\/]*[@-~]|(?:\x1b[\]PX^_]|[\x90\x98\x9d\x9e\x9f])[^\x07\x1b\x9c\n]*(?:\x07|\x1b\\|\x9c)?|\x1b[ -\/]*[0-~]/
const CONTROL = new RegExp(ESC_SEQ.source + '|[\\x00-\\x08\\x0b-\\x1f\\x7f-\\x9f]', 'g')
const HAS_CONTROL = new RegExp(CONTROL.source)
const CONTROL_BYTE = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g
export function controlReadings(t: unknown): { text: string; blocked: boolean; controls: boolean } {
  const n = String(t ?? '').replace(/\r\n?/g, '\n')
  if (!HAS_CONTROL.test(n)) return { text: n, blocked: false, controls: false }
  const RAW = n.replace(CONTROL_BYTE, ''), G = n.replace(CONTROL, ''), S = n.replace(CONTROL, ' ')
  if ([n, RAW, G, S].some(x => redactCore(x) !== x)) return { text: '', blocked: true, controls: true }
  return homeTouched(n) ? { text: '', blocked: true, controls: true } : { text: S, blocked: false, controls: true }  // 8.4.38
}
// 8.4.38: a control character or sequence inside a home, or right next to it, in any reading (S: each a space, RAW: control bytes deleted, G: each
// deleted) refuses the text; only a plain colour code (ESC [ digits ; m) right before a home is an ordinary boundary there (a coloured path listing);
// right after a home the reading with the control bytes deleted leaves its bare ESC next to the home, so the text is refused (fails safe). Each reading keeps the place in n of every character; one sorted merge of home spans and controls (linear).
const SGR = /^\x1b\[[0-9;]*m$/
function homeTouched(n: string): boolean {
  const reading = (rx: RegExp, rep: string) => {
    let t = '', last = 0
    const at: number[] = [], ctl: [number, number, number][] = []
    for (const m of n.matchAll(new RegExp(rx.source, 'g'))) {
      for (let i = last; i < m.index!; i++) { t += n[i]; at.push(i) }
      if (rep) { t += rep; at.push(m.index!) }
      ctl.push([m.index!, m.index! + m[0].length, SGR.test(m[0]) ? 1 : 0]); last = m.index! + m[0].length
    }
    for (let i = last; i < n.length; i++) { t += n[i]; at.push(i) }
    return { t, at, ctl }
  }
  for (const { t, at, ctl } of [reading(CONTROL, ' '), reading(CONTROL_BYTE, ''), reading(CONTROL, '')]) {
    const spans = homeSpans(t).map(([a, b]): [number, number] => [at[a]!, at[b - 1]! + 1]).sort((x, y) => x[0] - y[0])
    let k = 0
    for (const [na, nb] of spans) {
      while (k < ctl.length && ctl[k]![1] < na) k++
      for (let j = k; j < ctl.length && ctl[j]![0] <= nb; j++) { const [ca, cb, sgr] = ctl[j]!; if (!(sgr && (cb === na || ca === nb))) return true }
    }
  }
  return false
}
// a KEY (deepRedact's key classifier, a {name, value} pair's name, the personal-data key kinds) with a control character: each reading of it is classified
const keyForms = (k: string): string[] => {
  const n = String(k).replace(/\r\n?/g, '\n')
  return HAS_CONTROL.test(n) ? [n, n.replace(CONTROL_BYTE, ''), n.replace(CONTROL, ''), n.replace(CONTROL, ' ')] : [k]
}
export function redactSafe<T>(text: T): T {
  if (typeof text !== 'string' || !text) return text
  return maskHome(redactSafeCore(text))  as any  // 8.4.38: then the home folder as <HOME>
}
// 8.4.37's redactSafe (the rules alone; a control at a home still refuses): lib/clean.ts cleanName cleans a path part by part with it, then masks once
// redactSafeCore without the 8.4.39 glued-name rule (gluedNameSpans): lib/clean.ts cleanName decides with it which parts of a path are cleaned alone
export function redactSafeCore37(text: string): string {
  gluedOn = false
  try { return redactSafeCore(text) } finally { gluedOn = true }
}
export function redactSafeCore(text: string): string {
  if (!text) return text
  const c = controlReadings(text)
  return !c.controls ? redactCore(c.text) : c.blocked ? CONTROL_MARK : c.text
}
