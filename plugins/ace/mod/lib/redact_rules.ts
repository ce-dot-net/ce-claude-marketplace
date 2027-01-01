// Secret-redaction RULE DATA (the engine is lib/redact.ts). One row per rule; the engine runs the tables in the order of
// lib/redact.ts's header. A new token class (like Shopify) is ONE row here plus ONE case in tests-fixtures/secret-filter/cases.json.
// The Python twin (redact.py) is gone (8.4.12): this is the only redaction; tests-fixtures/secret-filter/cases.json pins it. Every rule is linear: fixed-width or single-class quantifiers, no nested repeats.

// ---- layer 2: key / flag / header spans (8.1.3, write '[redacted]') ----
// [name, rule, block]: the value runs from the match end to the end of the line; block = on to the next blank line (at most
// REDACT_BLOCK code points). Inside a scheme:// token (a URL query) the value ends at '&', '#' or whitespace.
// A rule [keyword, flag] (Round 10 / L3) is a keyword plus a flag on the same line, searched in two linear steps (lazySearch)
// instead of `kw[^\n]*?flag`.
// Additions (tests/redact_matrix.test.ts): the key may end in an escaped quote ({\"password\": ...} inside a JSON string); '-key' /
// '.key' like '_key'; a whole-word 'auth' key (not AUTH_SALT / X_AUTH_TIMEOUT, which the .env layer decides, and not a plain docker
// "auth": "…" value, which docker-auth labels); flags --pwd, --*-key, --auth.
// Flags --*-pass / --pass (whole word: not --bypass / --compass) and --authorization. After a bare 'auth' or a '.key' key a value
// starting with '=', '(', '{' or '[' is code (auth === x, cfg.key = (a, b), auth = {…}), not a secret (40 of 40 such hits on real data),
// NARROWED: only while no string literal comes first: '=' while the rest of the line has no quote, a bracket while it
// closes (also on a later line) before any quote; auth=('u', 'pw'), auth: {pw: 'x'}, auth=[u, "pw"], an unclosed bracket are redacted.
// After a bare 'auth:' a rest of the line of >= 3 lowercase words is prose ('auth: refresh expiry off by one', a conventional commit
// scope of a commit subject 'fix(auth): …'), not a secret (engine AUTH_PROSE).
// Construction: redact = character-level UNION of two passes, both on the ORIGINAL text.
// PASS 1 = 8.4.8 exactly, plus the German key words (DE, 8.4.21): SPAN_RULES below are 8.4.8's rows (the 500-code-point block windows, the URL query rule, every later layer,
// the PEM rule: all 8.4.8's); 'key' and 'flag' are scanned linearly (lib/redact.ts keySearch / flag848Search) instead of 8.4.8's
// O(n^2) regexes, with the same matches. A differential test proves pass-1 output == frozen 8.4.8 on the whole corpus.
// PASS 2 = the ADDITIONS (ADD_RULES: the added words above, '_' in flag names, bare auth / .key with the narrowed code
// exemption, the 'auth:' prose heuristic), LINE-ONLY spans: the value to the end of its line (inside a scheme:// token to '&', '#' or a blank, as 8.4.8's URL rule), never
// a block; pass 2 never reads or moves
// pass 1's windows. FINAL = the union: pass 1's output, plus the characters of its kept text that a pass-2 span covers, one
// '[redacted]' per hidden run (a run touching a pass-1 label merges into it). No exemption of any kind: every character 8.4.8 hides
// stays hidden (property test, no exception list).
export const REDACT_BLOCK = 500
// German credential words: key names exactly like 'password' (8.4.21). 'pin' only at a word boundary (lib/redact.ts pinWord: 'spin' stays).
// exported for the test that every one of them is on the key word list (lib/redact_key_words.ts), so the two cannot drift apart
export const DE = 'passwort|kennwort|zugangsdaten|schl(?:ü|ue)ssel|geheimnis'
const DE_FLAG = `${DE}|(?<![a-z])pin(?:code)?(?![a-z])`
const KEYS = `password|passwd|passphrase|pwd|secret|token|credential|authorization|cookie|api[-_]?key|${DE}|pin(?:code)?`
export const SPAN_RULES: [string, RegExp | [RegExp, RegExp], boolean][] = [
  ['key', [new RegExp(`(?:${KEYS}|_key(?![a-z0-9])|pass(?![a-z]))`, 'gi'), /["']?[ \t]*[:=][ \t]*/y], true],
  ['flag', [/--([A-Za-z0-9üÜ-]*)/g, new RegExp(`token|password|passwd|secret|api[-_]?key|credential|${DE_FLAG}`, 'gi')], false],
  ['mysql-p', [/\b(?:mysql(?:dump|admin|sh)?|sshpass|7z[a-z]?)\b/g, /[ \t]-p[ \t]*/g], false],
  ['zip-P', [/\b(?:unzip|zip)\b/g, /[ \t]-P[ \t]*/g], false],
  ['ssh-keygen-N', [/\bssh-keygen\b/g, /[ \t]-N[ \t]*/g], false],
  ['openssl-pass', [/\bopenssl\b/g, /[ \t]-(?:k|pass|passin|passout)[ \t]+/g], false],
  ['htpasswd', /\bhtpasswd\b[ \t]*/g, false],
  ['curl-user', [/\b(?:curl|wget)\b/g, /[ \t](?:-u|--user)(?:=|[ \t]+)?(?=["']?[^ \t\n\r"']*:)/g], false],
  ['bearer', /\bBearer[ \t]+/gi, false],
]
// ---- pass 2: the additions, line-only ([name, [start, tail] | [name, word], block = always false]) ----
// Documented bound: at ADD_MAX_SPANS (20,000) or more addition spans in one text the remainder of that text is hidden as one run (fail
// closed, never below 8.4.8). A KEY addition covers the VALUE only where its end is clear (quotes, brackets, a ',' / ')' / ']' / '}'), else
// the rest of the line, and never fires on a bare true / false / null / number that is the whole value; a FLAG addition still covers the
// rest of its line (value-only flag spans made token-like secrets after a flag value readable). Every scan stays on the current line and
// reads each character a bounded number of times (quote tokens with one forward pointer, the line end once per line).
// Listed gaps (8.4.8 never hid these either; targeted cells in tests-fixtures/redact-matrix/targeted.json): gap-bare-number (a bare
// number of any length or sign that is the whole value: 'my-key: 007', '{"auth": -1.5}'; 6 cells), gap-key-after-comma (a token-shaped
// KEY after ', ' following a value: '{"auth": "x", "ZqTok": 1}'; 2 cells), gap-name-value-added-word (a name / value pair whose name only
// the additions know: '- name: sort-key\n  value: X'; 3 cells), gap-next-line-new-key (an empty value after a NEW key word with the value
// on the next line: auth:\nX; 150 of 156 such corpus forms readable), gap-bracket-next-line (a bracket / literal continued on later
// lines; 5 of 5). Listed limits: text after a blank and a comment start after a value ('auth: "x" # ...'), values under keys outside the
// vocabulary (token2, pass2, auth_v2, authKey), 8.4.8's own code-value exemption forms. Accepted false positives (8.4.8: 0 / 0):
// 'auth: required', 'tls.key: /etc/ssl/server.key', 'sort-key: name', '"auth": {"type": "oauth"}', 'git commit -m "fix auth: off by one"'.
export const ADD_MAX_SPANS = 20000
export const ADD_RULES: [string, RegExp | [RegExp, RegExp], boolean][] = [
  ['key+', [new RegExp(String.raw`(?:${KEYS}|[-_]key(?![a-z0-9])|pass(?![a-z]))|(\.key(?![a-z0-9])|(?<![a-z0-9])auth(?![a-z0-9_.-])(?!"[ \t]*:[ \t]*"[^"\\\n]{4,}"))`, 'gi'), /[*_]{0,3}(?:\\{1,7})?["']?[*_]{0,3}[ \t]*[:=][ \t]*/y], false],  // [*_]: markdown emphasis around the word
  // a docker config "auth" / "identitytoken" value in any case (8.4.8: lower case only, its FORMAT_RULES row): the span ends at the quote;
  // a value with a backslash is left to 'key+' (to the line end), as 'key+' leaves a backslash-free docker value to this row
  ['docker+', /"(?:auth|identitytoken)"[ \t]*:[ \t]*"(?=[^"\\\n]{4,}")/gi, false],
  ['flag+', [/--([A-Za-z0-9_üÜ-]*)/g, new RegExp(`token|password|passwd|pwd|secret|api[-_]?key|-key(?![a-z0-9])|(?<![a-z])auth(?![a-z])|(?<![a-z])pass(?![a-z])|authorization|credential|${DE_FLAG}`, 'gi')], false],
  // 8.4.40: '-p' (the short form of --password, which 'flag+' hides) of a registry login, as pass 1's 'mysql-p': the rest of the line goes
  // ('docker run -p 8080:80' and 'docker compose -p shop' stay: no login word before the flag). Up to four global options (each with at most one
  // value token) may stand between the tool and 'login'; the flag is looked for on the LOGICAL line (lib/redact.ts loginSearch: a trailing
  // backslash joins the next line), and a backslash line break counts as a blank before and after it. Kept last: other code finds rows by index.
  ['login-p', [/\b(?:docker|podman|nerdctl|buildah|skopeo|oras|helm)(?:[ \t]+-{1,2}[A-Za-z][A-Za-z0-9-]*(?:=[^ \t\n]*|[ \t]+[^- \t\n][^ \t\n]*)?){0,4}(?:[ \t]+registry)?[ \t]+login\b/g,
    /(?:[ \t]|\\\n)-p(?:=|(?:[ \t]|\\\n)*)/g], false],
]

// ---- layer 3: substitutions (8.1.3, write '[redacted]') ----
// [name, rule, replacement]. 'stdin-echo' (the echo/printf stage piped into --password-stdin / --with-token) is applied per line by
// the linear echoStdin (Round 11 / W2), 'url-userinfo' by the linear urlUserinfo (Round 13: the regex is quadratic on a long run of
// scheme chars without '://', e.g. 'a.a.a.…'); both give exactly their regex's result, the regexes stay as their specification.
export const SECRET_RULES: [string, RegExp, string][] = [
  ['stdin-echo', /\b(echo|printf)\b[^\n]*\|(?=[^|\n]*--(?:password-stdin|with-token))/gi, '$1 [redacted] |'],
  ['url-userinfo', /(\b[A-Za-z][A-Za-z0-9+.-]*:\/\/)[^ \t\n\r\x0b\x0c"']*@/g, '$1[redacted]@'],
  ['token-8.1.3', /\b(?:ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|xox[abprs]-|ace_user_|sk-)[A-Za-z0-9_-]{8,}|\bnpm_[A-Za-z0-9]{20,}|\bAKIA[0-9A-Z]{12,}|\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}(?:\.[A-Za-z0-9_-]+)?/g, '[redacted]'],
]

// ---- layer 5: known token prefixes (write '[redacted:prefix:<name>]') ----
export const PREFIX_RULES: [string, RegExp][] = [
  ['aws', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['google', /\bAIza[0-9A-Za-z_-]{35}/g],
  ['gitlab', /\bglpat-[0-9A-Za-z_-]{20,}/g],
  ['stripe', /\b[rs]k_(?:live|test)_[0-9A-Za-z]{16,}/g],
  ['huggingface', /\bhf_[A-Za-z0-9]{30,}/g],
  // Shopify (Round 7): admin / custom-app / partner / shared-secret tokens, >= 32 hex in either case (the whole run, no hex rest)
  ['shopify', /\bshp(?:at|ca|pa|ss)_[0-9a-fA-F]{32,}/g],
]

// ---- pass 2, keys and credential words (8.4.21, line-only spans; lib/redact.ts keySpans / wordSpans) ----
// KEY_SHAPES: no boundary, a key glued to any character goes. Linear: after the fixed head the run is either long enough and consumed
// by the match, or shorter than the minimum. ponytail: a fixed prefix list; a new token class is one alternative here.
export const KEY_SHAPES = new RegExp([
  String.raw`sk-ant-[a-z]{2,8}[0-9]{2}-[A-Za-z0-9_-]{8,}`, String.raw`sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}`, String.raw`sk-[A-Za-z0-9]{32,}`,
  String.raw`pat-[a-z]{2,3}[0-9]-[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}`,
  String.raw`AQ\.[A-Za-z0-9_-]{30,}`, String.raw`AIza[0-9A-Za-z_-]{35}`, String.raw`dop_v1_[0-9a-f]{64}`, String.raw`sbp_[0-9a-f]{40}`,  /* C744: DigitalOcean, Supabase */ String.raw`gh[pousr]_[A-Za-z0-9]{30,}`, String.raw`github_pat_[A-Za-z0-9_]{40,}`,
  String.raw`lin_(?:api|oauth)_[A-Za-z0-9]{32,}`, String.raw`cf(?:ut|at|k)_[A-Za-z0-9]{40,}`, String.raw`xox[abeoprs]-[0-9]{6,}-[A-Za-z0-9-]{8,}`,
  String.raw`xapp-[0-9]-[A-Z0-9]{8,}-[A-Za-z0-9-]{8,}`, String.raw`(?:AKIA|ASIA)(?=[A-Z]{0,15}[0-9])[0-9A-Z]{16}`, String.raw`[rs]k_(?:live|test)_[0-9A-Za-z]{16,}`,
  String.raw`whsec_[0-9A-Za-z]{24,}`, String.raw`pylf_v[0-9]_[a-z]{2,4}_[A-Za-z0-9_-]{20,}`,
].join('|'), 'g')
// A JWT is found from its second part and read back to the first 'eyJ' of the run before the dot (a regex from every 'eyJ' is quadratic).
export const JWT_TAIL = /\.eyJ[A-Za-z0-9_-]{5,}(?:\.[A-Za-z0-9_-]+)?/g
// The prose form of a German (or 'password') credential word: word, 'ist' / 'is' / 'lautet', one token without spaces; it goes only when
// it has a digit, or a lower-case letter and a capital after the first character ('Teamarbeit' is a German noun, not mixed case).
// (':' and '=' are the key rule's business.) ponytail: at most 256 characters of a value are read (bounds the scan).
export const CRED_PROSE = new RegExp(String.raw`(?:passwort|kennwort|password|zugangsdaten|schl(?:ü|ue)ssel|geheimnis|(?<![a-zäöü])pin(?:-?code)?(?![a-zäöü]))[*_]{0,3}[ \t]{1,4}(?:ist|is|lautet)(?![a-zäöü])[ \t]{0,4}:?[ \t]{0,4}[*_"'„“”‚‘${'`'}(]{0,6}`, 'gi')
export const CRED_VALUE = /[^ \t\r\n]{6,256}/y
// U2 (pass 2, lib/redact.ts sentenceSpans, hidden as '[redacted]'): a value told in a sentence without a ':' or '='. After a key word of the secret
// class (the English words below and every secret-class word of lib/redact_words.ts, German included), in the same sentence and at most
// PROSE_GAP characters after the end of the word, an unbroken ASCII token (PROSE_TOKEN, without the quotes and closing punctuation around it) of
// at least 8 characters with a digit, a letter and either both cases or a symbol: only that token goes. A sentence ends at '.', '!' or '?' before a
// blank or the text end, at '。', '！', '？' and at a line break. A ':' or '=' attached to the word (PROSE_ATTACHED, as the key rule's tail) is the separator
// form: the key rules'. The token is the unbroken ASCII run as matched: it qualifies when it, or it without the wrapping at its ends, has the shape,
// and then the WHOLE run is hidden (wrapping included). Stays (PROSE_KEEP, judged on the run itself): a version number, a URL without credentials, a
// lone commit hash or digest (7-64 hex, at most a '.', ',' or '?' after it); a path only when path-like (PROSE_PATH: a root or relative prefix, every segment a
// plain word or file name, none of the secret shape) and not right after the word or a copula (PROSE_DIRECT).
export const PROSE_GAP = 40
export const PROSE_TOKEN = /[!-~]{8,}/g
// pin, pincode and pwd are left out on purpose (a count on ordinary text: 'pin' a version or a file, '$PWD'); they stay key words of the separator rules
export const PROSE_EN = /(?<![\p{L}\p{M}])(?:password|passwd|passphrase|secret|credential)s?(?![\p{L}\p{M}])/giu
// pin, pincode and pwd count only with a copula of the older prose rule (CRED_PROSE: is / ist / lautet) right after them ('my pwd is X'): the word and
// the copula only as a condition after the word (the key word ends with the word: a separator after the copula is no separator form)
export const PROSE_EN_COPULA = /(?<![\p{L}\p{M}])(?:pin(?:-?code)?|pwd)s?(?![\p{L}\p{M}])(?=[*_]{0,3}[ \t]{1,4}(?:ist|is|lautet)(?![\p{L}\p{M}]))/giu
// a URL without
// credentials, a lone hex digest of 7 to 64 characters; each with at most a '.', ',' or '?' after it
export const PROSE_KEEP = /^(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/[^@]*|[0-9a-f]{7,64}[.,?]?)$/
// a version (its suffix only lower-case letters, digits and dots, at most four short parts: '-rc1', '-beta.2', '+build.5', '-alpha.12'; a capital
// or another symbol in it is no version) and a lone UUID: exempt like a path, only where it does not follow the key word or a copula (a client secret is often a UUID)
export const PROSE_VERSION = /^v?[0-9]+(?:\.[0-9]+)+(?:[-+][0-9a-z]{1,12}(?:\.[0-9a-z]{1,12}){0,3})?[.,?]?$/
export const PROSE_UUID = /^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}[.,?]?$/
export const PROSE_PATH = /^(?:\/|~\/|\.{1,2}\/|[A-Za-z]:\\)/
export const PROSE_SEGMENT = /^(?:|\.{1,2}|[A-Za-z0-9_-]+(?:\.[A-Za-z0-9]{1,8})*)$/
export const PROSE_ATTACHED = /^[*_]{0,3}(?:\\{1,7})?["']?[*_]{0,3}[ \t　]*[:=：＝]/u
export const PROSE_DIRECT = /^[\s*_"'`([]*(?:(?:is|was|are|ist|lautet|war|es|era|será|sera|é|est|était|è|är|var|er|jest|je|это|是|为|は|が|는|은|이|가)[\s*_"'`([:]*)?$/iu

// ---- layer 6: .env lines (write '[redacted:env]') ----
// KEY=value whose key has a secret-like SEGMENT (split at '_'; AUTHOR or SESSION_TIMEOUT stay). Optional tool prefix before the key:
// Read / cat -n line numbers ('  12\t', '12→'), grep -n ('file:12:'), grep context ('file-12-'), single-file grep ('12:', '12-'),
// a YAML item ('- '), a diff line ('+', '-').
// round 9 N7: JS's \s written out (the same set redact.py JS_WS spells for Python, whose \s differs: \x1c-\x1f, \x85, no U+FEFF)
export const JS_WS = String.raw`\t\n\v\f\r    -     　﻿`
const ENV_HEAD = String.raw`(?:[ \t]*\d+[\t→]|[^${JS_WS}:]{1,256}:\d+:|[^${JS_WS}:]{1,256}-\d+-|\d+[:-]|[ \t]*-[ \t]+|[+-])?`
export const ENV_LINE = new RegExp(String.raw`^(${ENV_HEAD}[ \t]*(?:export[ \t]+)?[A-Za-z_][A-Za-z0-9_]*[ \t]*=[ \t]*)([^${JS_WS}][^\n]*)$`, 'gm')
export const ENV_STRIP = new RegExp(String.raw`^${ENV_HEAD}[ \t]*(?:export[ \t]+)?`)
export const ENV_SEGS = new Set(['SALT', 'SIGNING', 'DSN', 'PRIVATE', 'AUTH', 'CRED', 'CREDS', 'CERT', 'SEED', 'SIG', 'SIGNATURE', 'HMAC', 'ENCRYPTION', 'OTP', 'PASS', 'PWD', 'ACCESS', 'SESSION'])
export const ENV_HARMLESS = new Set(['TIMEOUT', 'MINUTES', 'SECONDS', 'TTL', 'URL', 'HOST', 'PORT', 'NAME', 'USER', 'ID', 'ENABLED', 'MODE', 'LEVEL', 'PATH', 'DIR', 'FILE', 'COUNT', 'MAX', 'MIN', 'LIMIT'])

// ---- pass 2, starts (8.4.10): the line-start shapes at every START, also line-only spans (lib/redact.ts startSpans / urlAtSpans) ----
// A START is a line start, a '\r', the text behind echo / printf (and their -flags), behind '<<<', after any quote and after a literal
// '\n' / '\r' (an escaped line break inside a JSON / shell string); after it blanks and a YAML '- ', or the line prefixes of ENV_LINE.
// At a START:
//   START_NV / START_NV_JSON  a YAML name / value pair (name: X, next line value: Y) or a {"name": X, "value": Y} object (also with
//                 escaped quotes); X a secret name (8.4.8's vocabulary, START_SEGS or a listed key word of lib/redact_words.ts; X in any script)
//   START_ENV     NAME=value or NAME: value (also a quoted NAME: '"AUTH_SALT": "x"', YAML 'DATABASE_DSN: x'). NAME secret by its '_'
//                 segments (START_SEGS = ENV_SEGS + CONN / CONNSTR / CONNSTRING, or START_NAME_X), last one not ENV_HARMLESS
//   START_PGPASS  host:port:db:user:password
// The value goes to the end of its line whatever it looks like (several words, a long printf argument, '%s' then the value); a YAML block
// scalar indicator (START_BLOCK: '|', '>-', ...) also takes the blank or more indented lines below (not when its body is one closed form).
// No value: empty, one of the closed forms of START_PLACEHOLDER as the WHOLE value (a comment after it is no part of it), already '[redacted'.
// URL_AT: in a scheme:// token the userinfo runs to the LAST '@' before a blank or '/', over a quote that sits between two alnum chars
// (a password with a second '@' or a quote, also behind an earlier '[redacted]').
// 'key+' tail: up to 7 backslashes before the key's closing quote (a key inside JSON inside JSON).
// Linear: each START reads a bounded prefix and a run that ends at the next START char; a hit skips to its line end.
// In doubt remove. Accepted false positives (code loss, measured on the restored traces): code that assigns or annotates a secret-named
// name ('conn = connect(dsn)', 'dsn: str', {"X_DSN": DSN}, "session=" + id), 'AUTH: ok', DB_CONNECTION=mysql, a 5-field colon string
// 'a:1:b:c:d' after a START, the rest of a one-line JSON text after a hit.
export const START_SEGS = new Set([...ENV_SEGS, 'CONN', 'CONNSTR', 'CONNSTRING', 'CONNECTIONSTRING'])
// CONNECTION only as a connection string (CONNECTION_STRING, ConnectionString; not 'Connection: keep-alive', REDIS_CONNECTION)
export const START_NAME_X = /CONNECTION_?STR(?:ING)?(?![A-Z])/
export const START = /[\n\r]|["']|\\[nr]|<<<[ \t]*|(?:(?<![A-Za-z0-9_])|(?<=\\[nrt]))(?:echo|printf|tee)\b(?:[ \t]+-[A-Za-z]+)*[ \t]+/gi
// the line prefixes of ENV_LINE at every START (Read / cat -n numbers, also a JSON-escaped '\t'; grep 'file:12:' / 'file-12-' / '12:'; diff '+' / '-';
// a YAML '- '); the shapes are tried right after the blanks first, then after this prefix (a pgpass host:port: reads like a grep prefix)
export const START_LINE_HEAD = /[ \t]*[+-]*[ \t]*(?:[0-9]+(?:[\t→]|\\t)|[^ \t\r\n:"'\\]{1,256}:[0-9]+:|[^ \t\r\n:"'\\]{1,256}-[0-9]+-|[0-9]+[:-])?[+-]*[ \t]*(?:-[ \t]+)?/y
export const START_HEAD = /[ \t]*(?:-[ \t]+)?/y
// the released (v8.4.30) readings of START_NV / START_NV_JSON, tried first; the readings below take names in any script beside them
export const START_NV_848 = /name:[ \t]*(?:\\?["'])?([A-Za-z_ÄÖÜäöü][A-Za-z0-9_.ÄÖÜäöü-]{0,127})(?:\\?["'])?[ \t]*(?:\r?\n|\\r\\n|\\n)[ \t]*(?:[0-9]+[\t→])?[+-]?[ \t]*(?:-[ \t]+)?value:[ \t]*(?=[^ \t\r\n])/y
export const START_NV_JSON_848 = /(?:name|key)\\?"[ \t]*:[ \t]*\\?"([A-Za-z_ÄÖÜäöü][A-Za-z0-9_.ÄÖÜäöü-]{0,127})\\?"[ \t]*,[ \t]*\\?"value\\?"[ \t]*:[ \t]*(?=\\?")/y
export const START_NV = /(?:name|key):[ \t]*(?:\\?["'])?([\p{L}_][\p{L}\p{M}\p{N}_.-]{0,127})(?:\\?["'])?[ \t]*(?:\r?\n|\\r\\n|\\n)[ \t]*(?:[0-9]+[\t→])?[+-]?[ \t]*(?:-[ \t]+)?value:[ \t]*(?=[^ \t\r\n])/yu
// a JSON name / value object inside a string ({\"name\": \"X\", \"value\": \"Y\"}: escaped quotes), read from the quote before 'name'
export const START_NV_JSON = /(?:name|key)\\?"[ \t]*:[ \t]*\\?"([\p{L}_][\p{L}\p{M}\p{N}_.-]{0,127})\\?"[ \t]*,[ \t]*\\?"value\\?"[ \t]*:[ \t]*(?=\\?")/yu
// a YAML block scalar indicator as the whole value ('|', '>-', '|+2', a comment after it): the value is the lines below that are more indented
// C744 (pass 2 only; pass 1 frozen): the value BEFORE the name. YAML: 'value: Y' at a line start (after the line prefixes of START_LINE_HEAD),
// the name on the line after the value (or after its block scalar), after that line's prefix; JSON (also escaped): "value": "Y", then
// "name"|"key": "X" (the value runs over escaped characters, never over an escaped quote). The same name gate as START_NV.
export const START_VF = /value:[ \t]*(?=[^ \t\r\n])/y
export const START_VF_NAME = /(?:name|key):[ \t]*(?:\\?["'])?([\p{L}_][\p{L}\p{M}\p{N}_.-]{0,127})/yu
export const START_VF_JSON_HEAD = /value\\?"[ \t]*:[ \t]*\\?"/y
export const START_VF_JSON = /value\\?"[ \t]*:[ \t]*\\?"((?:[^"\\\n]|\\[^"\n])*)\\?"[ \t]*,[ \t]*\\?"(?:name|key)\\?"[ \t]*:[ \t]*\\?"([\p{L}_][\p{L}\p{M}\p{N}_.-]{0,127})\\?"/yu
export const START_BLOCK = /[|>][-+0-9]{0,2}[ \t]*(?:#[^\n]*)?(?=\r?\n)/y
export const START_ENV = /(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)(?:\\?["'])?[ \t]*([=:])(?![=:])[ \t]*/y
export const START_PGPASS = /[^ \t\r\n:"'\\]{1,253}:(?:[0-9]{1,5}|\*):[^ \t\r\n:"'\\]{1,128}:[^ \t\r\n:"'\\]{1,128}:(?=[^ \t\r\n])/y
// the closed forms of a value that is no value (a reference), WHOLE: os.environ["NAME"], os.getenv("NAME"), process.env.NAME, ${NAME}, $NAME,
// $(command) without '=', quote or backtick inside and not echo / printf, <PLACEHOLDER>. A quoted reference needs the same quote right after
// it; after it only structure, a blank-separated comment or the line end. Anything else next to a secret name goes. START_EMPTY: a matched
// empty pair or nothing; START_LONE: one quote is empty only when it closes the string opened before the name. START_NUM: a line prefix of a
// tool's output (Read / cat -n, grep), stripped from a block scalar's lines; START_KEY: a line that clearly ends a block.
export const START_EMPTY = /(\\?["'])\1(?=[ \t\r\n,;)}\]|&>]|\\[nr]|$)|(?=\r?\n|$)/y
export const START_LONE = /\\?["'](?=[ \t\r\n,;)}\]|&>]|\\[nr]|$)/y
export const START_PLACEHOLDER = /(?:(\\?["'])(?:os\.environ\[\\?["'][A-Za-z_][A-Za-z0-9_]*\\?["']\]|os\.getenv\(\\?["'][A-Za-z_][A-Za-z0-9_]*\\?["']\)|process\.env\.[A-Za-z_][A-Za-z0-9_]*|\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*|\$\((?![ \t]*(?:echo|printf)\b)[^()\n='"`]*\)|<[A-Za-z_][A-Za-z0-9_ .-]*>)\1|(?:os\.environ\[\\?["'][A-Za-z_][A-Za-z0-9_]*\\?["']\]|os\.getenv\(\\?["'][A-Za-z_][A-Za-z0-9_]*\\?["']\)|process\.env\.[A-Za-z_][A-Za-z0-9_]*|\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*|\$\((?![ \t]*(?:echo|printf)\b)[^()\n='"`]*\)|<[A-Za-z_][A-Za-z0-9_ .-]*>))(?:[ \t]+#|[ \t]*(?:(?:[;>)},\]]|\|(?!\|)|&(?!&))(?=[ \t\r\n;>)},\]"'\\|&#]|$)|\\[nr]|(?=\r?\n|$)))/y
export const START_OPEN_REF = /(?:os\.environ\[\\?["'][A-Za-z_][A-Za-z0-9_]*\\?["']\]|os\.getenv\(\\?["'][A-Za-z_][A-Za-z0-9_]*\\?["']\)|process\.env\.[A-Za-z_][A-Za-z0-9_]*|\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*|\$\((?![ \t]*(?:echo|printf)\b)[^()\n='"`]*\)|<[A-Za-z_][A-Za-z0-9_ .-]*>)/y
export const START_TAIL_RE = /(?:[ \t]+#|[ \t]*(?:(?:[;>)},\]]|\|(?!\|)|&(?!&))(?=[ \t\r\n;>)},\]"'\\|&#]|$)|\\[nr]|(?=\r?\n|$)))/y
// the values of a bare 'auth:' that are prose, code or a closed quoted (docker) value: the 'key+' / docker rules judge those
export const START_AUTH_KEEP = /(?:[A-Za-z]+[,:;]?[ \t]+[A-Za-z(]|(?:true|false|null)(?=[ \t]*(?:[,}\]#"']|\\[nr]|\r?\n|$))|\{[ \t]*[A-Za-z_][A-Za-z0-9_]*[ \t]*(?:,[ \t]*[A-Za-z_][A-Za-z0-9_]*[ \t]*)*\}|(?:\[[ \t]*)?\\?"[^"\\\n]*\\?"\]?(?=[ \t]*(?:[,}\]#"']|\/\/|\\[nr]|\r?\n|$)))/y
// The exemptions of the rules added since 8.4.9, under a lowercase name that is secret only by an AUTH / CONN segment (and a bare
// 'auth', '.key' or '-key' key of pass 2). Each must prove the WHOLE rest of the line (at most 200 chars) harmless; in doubt the value goes.
// Nothing on the line may pipe it (PIPED: echo / printf / tee / '<<<').
// The rest may end in the quote that closes a string opened before the key, with only CLOSE_TAIL behind it; no other quote. Then the rest
// is one of: VALUE_CODE (a call or index over plain names, an open bracket at the line end, a CamelCase type before ';' / ')', a
// keyword), VALUE_FORMAT (a format field inside that string), the key's own name, or VALUE_PROSE (words only, bare 'auth' / 'conn' only).
// A name segment is letters / '_' plus at most two digits. No bare dotted name ('a.b'): a password reads like that.
// ponytail: 'auth: correct horse' in a config file stays readable (as in 8.4.9).
export const VALUE_CODE = /^(?:(?:(?:await|new)[ \t]+)?[A-Za-z_]+[0-9]{0,2}(?![A-Za-z0-9_])(?:\.[A-Za-z_]+[0-9]{0,2}(?![A-Za-z0-9_])){0,16}(?:[(\[{](?=\r?$)|[(\[](?:[A-Za-z_]+[0-9]{0,2}(?![A-Za-z0-9_])(?:\.[A-Za-z_]+[0-9]{0,2}(?![A-Za-z0-9_])){0,16}(?:,[ \t]*[A-Za-z_]+[0-9]{0,2}(?![A-Za-z0-9_])(?:\.[A-Za-z_]+[0-9]{0,2}(?![A-Za-z0-9_])){0,16}){0,8})?[)\]](?:[ \t]*=[ \t]*(?:None|null))?)|(?:[A-Z][a-z]+){2,}(?=[;)])|(?:return[ \t]+)?(?:None|True|False|none|null|true|false|nil|undefined|required)(?:[ \t]+if[ \t]+[A-Za-z_]+[0-9]{0,2}(?![A-Za-z0-9_])[ \t]+else[ \t]+(?:True|False|None))?(?![A-Za-z0-9_-]))[ \t]*[)\]}]*[ \t]*[;,:]?[ \t]*\r?$/
export const VALUE_FORMAT = /^(?:%[sdr]|\{[A-Za-z_]+[0-9]{0,2}(?![A-Za-z0-9_])(?:\.[A-Za-z_]+[0-9]{0,2}(?![A-Za-z0-9_])){0,16}\})(?:[ \t]+[a-z]+){0,8}$/
export const VALUE_PROSE = /^[a-z]+[,:;]?[ \t]+[a-z]+(?![A-Za-z0-9_])(?:[ \t,.:;!?()-]+[A-Za-z]+(?![A-Za-z0-9_])){0,40}[ \t,.:;!?()\]}-]*\r?$/
export const VALUE_TAIL = /^[ \t]*[)\]}]*[ \t]*[;,:]?[ \t]*\r?$/
export const CLOSE_TAIL = /^(?:[ \t]*,[ \t]*[A-Za-z_]+[0-9]{0,2}(?![A-Za-z0-9_])(?:\.[A-Za-z_]+[0-9]{0,2}(?![A-Za-z0-9_])){0,16}){0,8}[ \t]*[)\]}]*[;,:]?[ \t]*\r?$/
export const PIPED = /(?:(?<![A-Za-z0-9_])|(?<=\\[nrt]))(?:echo|printf|tee)\b|<<</i
export const WEAK_SEGS = new Set(['AUTH', 'CONN'])
// a quote that closes the string opened before the name, with a redirect, a pipe or the line end behind it: the assignment is empty
export const START_CLOSED = /\\?["'](?=[ \t]+(?:>|\||&&)|[ \t]*(?:\r?\n|$))/y
// the cookie-jar and define() lines of layer 8 inside a JSON string (escaped tabs / quotes, any depth): the match ends where the value
// starts. A cookie value runs to an unescaped quote, an escaped line break or the line end. A define() value (the two quotes are read
// apart; group 1 = the backslashes of the opening value quote) ends at the same quote with as many backslashes, else at the line end.
export const ESC_COOKIE = /\\{1,8}t(?:TRUE|FALSE)\\{1,8}t[^\\"\n\t]{0,512}\\{1,8}t(?:TRUE|FALSE)\\{1,8}t[0-9]{1,20}\\{1,8}t[^\\"\n\t]{0,256}\\{1,8}t/g
export const ESC_COOKIE_VALUE = /[^"\\\n]*(?:\\+[^\\nr\n][^"\\\n]*)*/y
export const ESC_DEFINE = /define\([ \t]*\\{0,16}["'][A-Za-z0-9_ÄÖÜ]{0,64}(?:KEY|SECRET|PASSWORD|PASS|TOKEN|SALT|AUTH|PASSWORT|KENNWORT|ZUGANGSDATEN|SCHL(?:Ü|UE)SSEL|GEHEIMNIS|(?<![A-Z])PIN(?:CODE)?(?![A-Z]))[A-Za-z0-9_ÄÖÜ]{0,64}\\{0,16}["'][ \t]*,[ \t]*(\\{0,16})(["'])/gi
export const QUOTE_OR_EOL = /["'\n]/g
export const START_NUM = /[ \t]*(?:[0-9]+(?:[\t→]|\\t)|[^ \t\r\n:"'\\]{1,256}:[0-9]+:|[^ \t\r\n:"'\\]{1,256}-[0-9]+-|[0-9]+[:-])/y
export const START_KEY = /---|\.\.\.|(?:- )?["']?[A-Za-z_][A-Za-z0-9_.-]{0,127}["']?:(?=[ \t\r\n]|$)/y

// ---- layer 7: user:password@host without a scheme (write '[redacted:url-cred]'; 'git@github.com' has no ':' before '@') ----
export const URL_CRED = new RegExp(String.raw`(^|[${JS_WS}"'(=,;])([A-Za-z0-9._~%-]{1,64}):([^${JS_WS}@\/:"']{1,128})@([A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})+)`, 'g')

// ---- layer 8: well-known file formats without the usual key word (write '[redacted:<kind>]') ----
// [kind, rule, value group, tail group (0 = none)]: the match becomes group 1 + label + tail group; a value that is empty or already
// starts with '[redacted' stays. .netrc: '[machine M] login L password X' on one line; .pgpass: host:port:db:user:password (no spaces,
// a numeric or * port); docker config.json "auth" / "identitytoken"; Netscape cookie jar (value = the 7th tab field; round 9 N6: the
// fields stop at CR too); PHP define('…KEY|SECRET|PASSWORD|TOKEN|SALT|AUTH…', '…').
const TOOL_PREFIX = String.raw`(?:[ \t]*\d+[\t→]|[^${JS_WS}:]{1,256}:\d+:)?`
// C744 (pass 2): the multi-line .netrc entry with a tool's line prefix (Read number + tab or arrow, grep file:N:) on any line, like pgpass
// and cookie-jar: group 1 = the head, the value after it.
export const NETRC_LINES = new RegExp(String.raw`^(${TOOL_PREFIX}[ \t]*(?:machine[ \t]+[^ \t\n]+|default)(?:[ \t]+(?:login|account|port)[ \t]+[^ \t\n]+){0,2}[ \t]*\r?\n(?:${TOOL_PREFIX}[ \t]*(?:login|account|port)[ \t]+[^ \t\n]+(?:[ \t]+(?:login|account|port)[ \t]+[^ \t\n]+)?[ \t]*\r?\n){0,4}${TOOL_PREFIX}[ \t]*password[ \t]+)([^ \t\n]+)`, 'gm')
export const FORMAT_RULES: [string, RegExp, number, number][] = [
  ['netrc', /\b((?:machine[ \t]+[^ \t\n]+[ \t]+)?login[ \t]+[^ \t\n]+[ \t]+password[ \t]+)([^ \t\n]+)/g, 2, 0],  // exact token order; prose stays
  // C744: an entry over several lines: 'machine M' (or 'default'), at most 4 lines of login / account / port pairs (one or two per line), then
  // 'password X' at a line start. Fixed structure, no nested repeat (linear).
  ['netrc', /^([ \t]*(?:machine[ \t]+[^ \t\n]+|default)(?:[ \t]+(?:login|account|port)[ \t]+[^ \t\n]+){0,2}[ \t]*\r?\n(?:[ \t]*(?:login|account|port)[ \t]+[^ \t\n]+(?:[ \t]+(?:login|account|port)[ \t]+[^ \t\n]+)?[ \t]*\r?\n){0,4}[ \t]*password[ \t]+)([^ \t\n]+)/gm, 2, 0],
  ['pgpass', new RegExp(String.raw`^(${TOOL_PREFIX}[^${JS_WS}:]{1,253}:(?:\d{1,5}|\*):[^${JS_WS}:]{1,128}:[^${JS_WS}:]{1,128}:)([^${JS_WS}]+)$`, 'gm'), 2, 0],
  ['docker-auth', /("(?:auth|identitytoken)"[ \t]*:[ \t]*")([^"\n]{4,})(")/g, 2, 3],
  ['cookie-jar', new RegExp(String.raw`^(${TOOL_PREFIX}(?:#HttpOnly_)?[^\t\n\r]+\t(?:TRUE|FALSE)\t[^\t\n\r]*\t(?:TRUE|FALSE)\t\d+\t[^\t\n\r]*\t)([^\n\r]+)$`, 'gm'), 2, 0],
  ['php-define', /(\bdefine\([ \t]*(['"])[A-Za-z0-9_ÄÖÜ]*(?:KEY|SECRET|PASSWORD|PASS|TOKEN|SALT|AUTH|PASSWORT|KENNWORT|ZUGANGSDATEN|SCHL(?:Ü|UE)SSEL|GEHEIMNIS|(?<![A-Z])PIN(?:CODE)?(?![A-Z]))[A-Za-z0-9_ÄÖÜ]*\2[ \t]*,[ \t]*(['"]))([^'"\n]*)(\3)/gi, 4, 5],
]

// ---- layer 9: a secret split over a name field and the value field right after it (write '[redacted:name-value]') ----
// Round 10 / M3: K8s env YAML 'name: X' + next line 'value: Y'; JSON {"name"|"key": "X", "value": "Y"} (Round 11 / I3.1: the JSON
// value runs over escaped characters; Round 12: as an unrolled loop `[^"\\\n]*(?:\\[^\n][^"\\\n]*)*`, linear in JSC too and without
// the old fail-open above ~540k chars). [kind, rule, tail group]: group 2 = the name, group 4 = the value; when the name is a secret
// name (secretKey, the same test as a KEY=value line) the match becomes groups 1-3 + label + tail group. Linear: bounded name, one line each.
// C744: also 'key:' as the YAML name field, and the value BEFORE the name (YAML 'value: Y' + next line 'name: X'; JSON {"value": "Y",
// "name"|"key": "X"}): [kind, rule, tail group, value first]; a value-first rule has group 2 = the value, group 4 = the name.
export const NV_RULES: [string, RegExp, number, boolean?][] = [
  ['yaml', /^([ \t]*(?:-[ \t]+)?(?:name|key):[ \t]*["']?)([A-Za-z_ÄÖÜäöü][A-Za-z0-9_.ÄÖÜäöü-]{0,127})(["']?[ \t]*\r?\n[ \t]*(?:-[ \t]+)?value:[ \t]*)([^ \t\r\n\u2028\u2029][^\r\n\u2028\u2029]*)/gm, 0],
  ['json', /("(?:name|key)"[ \t]*:[ \t]*")([^"\n]{1,128})("[ \t]*,[ \t]*"value"[ \t]*:[ \t]*")([^"\\\n]*(?:\\[^\n][^"\\\n]*)*)(")/g, 5],
  ['yaml', /^([ \t]*(?:-[ \t]+)?value:[ \t]*)([^ \t\r\n\u2028\u2029][^\r\n\u2028\u2029]*)(\r?\n[ \t]*(?:-[ \t]+)?(?:name|key):[ \t]*["']?)([A-Za-z_ÄÖÜäöü][A-Za-z0-9_.ÄÖÜäöü-]{0,127})/gm, 0, true],
  ['json', /("value"[ \t]*:[ \t]*")([^"\\\n]*(?:\\[^\n][^"\\\n]*)*)("[ \t]*,[ \t]*"(?:name|key)"[ \t]*:[ \t]*")([^"\n]{1,128})(")/g, 5, true],
]

// ---- layer 10: personal data (Round 13, write '[redacted:email]' / '[redacted:phone]' / '[redacted:iban]') ----
// [name, label, prefilter, rule], run in this order; the engine (redact.ts PII_HANDLERS) checks each candidate:
//   iban        a candidate whose length matches its country (IBAN_LEN) and whose mod-97 check is 1 (any case since Round 15, groups of 4
//               may be spaced); Round 17 / C1': the rule is the start candidate only, the engine walks exactly the country length from each start
//               (one optional IBAN_SEP before each group of 4), needs a non-alnum char or the end after it and goes on after a hit
//   email       ASCII local@domain (local <= 64, at most 8 labels + a letters TLD, the whole domain, <= DOMAIN_MAX); not right after a local char
//               or '//' (URL userinfo), not before ':' + a path char (SCP form 'git@github.com:org/repo.git'); reserved example
//               domains stay (EXAMPLE_DOMAINS and their subdomains, EXAMPLE_TLDS); an ssh target without a path is an e-mail
//   phone-intl  '+' + a valid country code (PHONE_CC, ITU E.164) + 8-15 digits in all; without a separator only 11-15 digits
//               (a diff line '+12345678' stays; a '+' + 11-15 digit constant is a known false alarm)
//   phone-kw    a national number (6-15 digits) at most 20 chars (no line break, no digit) after a phone keyword (with a suffix: Telefonnummer,
//               Handynr., phoneNumber; Round 15: a bounded prefix on unique German stems: Mobiltelefon, Diensthandy, Festnetz, Mobilfunknummer;
//               cell / cellphone; 'anrufen', 'call me', 'call us', no bare 'call'; tel / mobil / fax keep their word boundary: Hotel, Automobil)
//   pii-key     the value after an email / mail / iban / phone key (key=value, key: value, JSON "key": "value"), label by PII_KEY_KIND,
//               when it looks like one (email: has '@' and no example domain; phone: >= 6 digits; iban: a digit); deepRedact the same per key;
//               the key may carry a suffix (PII_KEY_SUFFIX); an unquoted value runs over single spaces between digit groups (IBAN, phone),
//               and behind an iban key an IBAN-shaped value runs to its country length even over letter groups (Round 15: 'gb82 west …')
// The phone key words of other languages: PHONE_KW_INTL below (pass 2, '[redacted]'), the same gap and number as phone-kw.
// An address with a letter outside ASCII (local part, domain or both) or a punycode label: EMAIL_LOCAL / EMAIL_DOMAIN below (pass 2, '[redacted]').
// KNOWN LIMITS: names and postal addresses, quoted local parts (outside the key rule), bare national
// numbers without context, '+' diff constants of 11-15 digits (redacted), '00'-prefixed numbers without a keyword, 'user@host:port' (reads as
// the SCP form), IP-literal domains, a matrix product 'a@b.transpose' without '(' (redacted), real '.zip' / '.mov' address domains.
export const DOMAIN_MAX = 253
export const EXAMPLE_DOMAINS = new Set(['example.com', 'example.org', 'example.net'])
export const EXAMPLE_TLDS = new Set(['test', 'example', 'invalid', 'localhost'])
// ITU E.164 assigned country codes (1-3 digits; prefix-free). Not codes: 28x, 35/37/38 alone, 384, 42, 422, 671, 684, 693-699, 854,
// 857-869, 871-877, 879, 884, 885, 887, 889, 969, 978, 990, 997, 999.
export const PHONE_CC = new Set(['1', '7', '20', '27', '30', '31', '32', '33', '34', '36', '39', '40', '41', '43', '44', '45', '46', '47', '48', '49',
  '51', '52', '53', '54', '55', '56', '57', '58', '60', '61', '62', '63', '64', '65', '66', '81', '82', '84', '86', '90', '91', '92', '93', '94', '95', '98',
  '211', '212', '213', '216', '218', '220', '221', '222', '223', '224', '225', '226', '227', '228', '229', '230', '231', '232', '233', '234', '235', '236',
  '237', '238', '239', '240', '241', '242', '243', '244', '245', '246', '247', '248', '249', '250', '251', '252', '253', '254', '255', '256', '257', '258',
  '260', '261', '262', '263', '264', '265', '266', '267', '268', '269', '290', '291', '297', '298', '299', '350', '351', '352', '353', '354', '355', '356',
  '357', '358', '359', '370', '371', '372', '373', '374', '375', '376', '377', '378', '379', '380', '381', '382', '383', '385', '386', '387', '388', '389',
  '420', '421', '423', '500', '501', '502', '503', '504', '505', '506', '507', '508', '509', '590', '591', '592', '593', '594', '595', '596', '597', '598',
  '599', '670', '672', '673', '674', '675', '676', '677', '678', '679', '680', '681', '682', '683', '685', '686', '687', '688', '689', '690', '691', '692',
  '800', '808', '850', '852', '853', '855', '856', '870', '880', '881', '882', '883', '886', '888', '960', '961', '962', '963', '964', '965', '966', '967',
  '968', '970', '971', '972', '973', '974', '975', '976', '977', '979', '991', '992', '993', '994', '995', '996', '998'])
// ISO 13616 IBAN register: total length per country
export const IBAN_LEN: Record<string, number> = { AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BI: 27, BR: 29, BY: 28, CH: 21,
  CR: 22, CY: 28, CZ: 24, DE: 22, DJ: 27, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18, FK: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27,
  GT: 28, HN: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20, LV: 21, LY: 25,
  MC: 27, MD: 24, ME: 22, MK: 19, MN: 20, MR: 27, MT: 31, MU: 30, NI: 28, NL: 18, NO: 15, OM: 23, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22,
  RU: 33, SA: 24, SC: 31, SD: 18, SE: 24, SI: 19, SK: 24, SM: 27, SO: 23, ST: 25, SV: 28, TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20, YE: 30 }
// a PII key may carry a suffix (phone_number, phoneNumber, mobile-no, telNr): the kind is looked up on the stem (own keys only)
export const PII_KEY_SUFFIX = /[_-]?(?:number|nummer|nr|no)$/
// e-mail look-alikes that are file names: an '@2x.' scale suffix ('logo@2x.png', 'img@1.5x.jpg') or a file-extension TLD
export const EMAIL_SCALE = /^\d+(?:\.\d+)?x\./i
export const EMAIL_FILE_TLDS = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico', 'gz', 'tgz', 'zip', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'json', 'css', 'map'])
// '+' + digits that are a date, an IPv4 address or a decimal number in a diff / log line, not a phone number (checked on the digits after '+')
// Round 15: plausible day / month / year ranges ('+49.30.1234567' stays a phone number) and IPv4 octets 0-255 with an optional CIDR suffix
// Round 18c / NB1: a decimal has no leading 0 + digit ('030.1234567' behind 'call' is a phone number)
export const PHONE_REJECT: RegExp[] = [/^\d{4}-\d{2}-\d{2}/, /^(?:0?[1-9]|[12]\d|3[01])\.(?:0?[1-9]|1[0-2])\.(?:19|20)\d{2}(?!\d)/,
  /^(?:19|20)\d{2}[./](?:0?[1-9]|1[0-2])[./](?:0?[1-9]|[12]\d|3[01])(?!\d)/, /^(?:0?[1-9]|1[0-2])\/(?:0?[1-9]|[12]\d|3[01])\/(?:19|20)\d{2}(?!\d)/,
  /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}(?:\/\d{1,2})?$/, /^(?!0\d)\d+[.,]\d+$/,
  /^\d{1,6}\/-\d{1,6}(?!\d)/, /^(?:0?[1-9]|[12]\d|3[01])\.(?:0?[1-9]|1[0-2])\.(?!\d)/]  // a diffstat '+1234/-567', a 'DD.MM.' date prefix
// a version behind a keyword and '/' ('WhatsApp/2.23.20.0') is no phone number
export const KW_VERSION = /^\d{1,4}(?:\.\d{1,4})+$/
// Round 16: a version is at most this many digits ('Tel/089.1234.5678' is a number, 'WhatsApp/2.23.20.0' a version)
export const KW_VERSION_DIGITS_MAX = 7
// Round 18 / B1: behind a bare 'call' only a number that looks like a phone number (a leading 0, 9+ digits, a space, '-', '.' or ')') counts,
// not behind a file name ('x.py:'); code and log numbers (call(123456), 'tool call took 1234567 ns', 'call ratio 123/456', 'x.py:1234-5678') stay
export const KW_CALL_PHONE = /^0|^\d{9}|[    \-.)]/
// Round 16: a key that names a phone field by itself (deepRedact and the PII key rule): the keyword stems as a whole key, English
// '...phone' fields with an optional s / digit / numbers (MobilePhone, home_phone, phoneNumbers, phone2, phones)
export const PII_KEY_PHONE = /^(?:[a-z]{0,10}[_-]?phone(?:s|[_-]?\d{1,2}|[_-]?(?:numbers?|nummer|nr|no))?|(?:[a-z]{0,16}?(?:telefon|handy|festnetz|mobilfunk|rufnummer)|telephone|telefax|tel|mobile|mobil|fax|whatsapp|durchwahl|fon|cell(?:phone)?)(?:[_-]?(?:nummer|nr|number|no))?(?:(?<!cell)[_-]?\d{1,2})?)$/i
// Round 16: an address right before '(' / '[' stays when its TLD is longer than this (a method call 'q@k.transpose(', 'x@y.name(')
export const EMAIL_CALL_TLD_MAX = 3
// Round 16: separators inside an IBAN (as I3 for phone numbers, plus tab)
export const IBAN_SEP = /[ \t\u00a0\u202f\u2009]/
export const PII_KEY_KIND: Record<string, string> = { 'e-mail': 'email', email: 'email', mail: 'email', iban: 'iban', telephone: 'phone', phone: 'phone',
  tel: 'phone', mobile: 'phone', handy: 'phone', fax: 'phone', telefon: 'phone', mobil: 'phone', whatsapp: 'phone', rufnummer: 'phone' }
export const PII_RULES: [string, string, RegExp, RegExp][] = [
  ['iban', 'iban', /[A-Za-z]{2}\d{2}/, /(?<![A-Za-z0-9])[A-Za-z]{2}\d{2}/g],
  ['email', 'email', /@/, /(?<![A-Za-z0-9._%+\-])(?<!\/\/)[A-Za-z0-9._%+-]{1,64}@((?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.){1,8}[A-Za-z]{2,24})(?![A-Za-z0-9-]|\.[A-Za-z0-9])(?!:[A-Za-z0-9._\/~-])/g],
  ['phone-intl', 'phone', /\+/, /(?<![A-Za-z0-9+])\+(\d(?:[ ().\/   -]{0,2}\d){5,16})(?!\d)/g],
  ['phone-kw', 'phone', /tel|phone|mobil|handy|fax|whatsapp|call|rufnummer|anrufen|festnetz|cell|fon|durchwahl/i, /\b((?:[A-Za-z]{0,16}?(?:telefon|handy|festnetz|mobilfunk|rufnummer)|telephone|telefax|tel|phone|mobile|mobil|fax|whatsapp|durchwahl|fon|cellphone|cell(?=[ \t]*(?:[:#]|no\b|nr\b)))(?:nummer|nr\.?|number|no\.?)?|anrufen|call[ \t]+(?:me|us)|call)\b([^\n0-9]{0,20})(\d(?:[ ().\/   -]{0,2}\d){5,14})(?!\d)/gi],
  ['pii-key', '', /mail|iban|phone|tel|mobil|handy|fax|whatsapp|rufnummer|festnetz|cell|fon|durchwahl/i, new RegExp(String.raw`(?<![A-Za-z0-9_.\-])(["']?)((?:e-mail|email|mail|iban|telefon|telefax|tel|mobile|mobil|handy|fax|whatsapp|rufnummer|festnetz|durchwahl|fon|cell)(?:[_-]?(?:number|nummer|nr|no))?(?:(?<!cell)[_-]?[0-9]{1,2})?|[A-Za-z]{0,10}[_-]?phone(?:s|[_-]?[0-9]{1,2}|[_-]?(?:numbers?|nummer|nr|no))?)\1[ \t]*[:=](?!=)[ \t]*(?:"([^"\n]{1,256})"|'([^'\n]{1,256})'|((?=[A-Za-z()./+-]{0,11}[0-9])[A-Za-z0-9()./+-]{1,12}(?:[    ](?=[A-Za-z()./-]{0,11}[0-9])[A-Za-z0-9()./-]{1,12}){1,8})|([A-Za-z]{2}[0-9]{2}(?=((?: ?[A-Za-z0-9]{1,4}){1,8}))\7[^${JS_WS}"',;}\]]{0,256})|([^${JS_WS}"',;}\]]{1,256}))`, 'gi')],
]

// U7 (pass 2, lib/redact.ts phoneSpans, hidden as '[redacted]'): the phone key words of other languages, then the gap and the number of 'phone-kw'.
// Latin, Greek and Cyrillic words start at a word boundary and may carry up to 4 more letters (telefone, telefonu, телефону, τηλέφωνο, móviles, celulares,
// cellulari, portables, мобильного); the Vietnamese điện thoại (also unaccented) at a word boundary; 'тел' only
// as a whole word (not телевизор). The words of scripts written without blanks or with prefixes (Arabic الهاتف, Hebrew בטלפון / בנייד, Devanagari, Thai, CJK,
// Hangul) may stand behind other letters. Words with an ordinary meaning (portable, celular as an adjective, נייד 'mobile') hide only a number of 6 or more digits within the gap.
// Linear: a fixed word list, then bounded runs.
export const PHONE_KW_INTL = new RegExp(String.raw`((?<![\p{L}\p{M}])(?:telef(?:o|oo|ó)n|tel[eé]fon|t[eé]l[eé]phon|telepon|τηλ[εέ]φων|телефон|m[oó]vil|celular|cellular[ei]|portable|мобильн)[\p{L}\p{M}]{0,4}|(?<![\p{L}\p{M}])тел(?![\p{L}\p{M}])|(?<![\p{L}\p{M}])(?:điện|dien)[ \t]+(?:thoại|thoai)|נייד|電話|电话|手机|手機|携帯|ケータイ|전화|휴대폰|핸드폰|هاتف|جوال|טלפון|(?:फ़?|फ़)ोन|दूरभाष|मोबाइल|โทรศัพท์|เบอร์โทร|มือถือ)([^\n0-9]{0,20})(\d(?:[ ().\/   -]{0,2}\d){5,14})(?!\d)`, 'giu')

// U8 (pass 2, lib/redact.ts emailSpans, hidden as '[redacted]'): the 'email' row read with letters, marks and digits of every script, found from
// each '@'. The local part is the run of EMAIL_LOCAL characters right before it, at most its last 64 (a longer run is prose glued to the address:
// the 64 next to the '@' go). The domain (EMAIL_DOMAIN, read from the '@'): up to 8 labels, then a TLD of ASCII letters that ends at the first
// other character (also a letter of another script glued to it), a punycode TLD (xn--), or a TLD of other letters read to its bound of 24 (no end
// is known in a script without blanks; the rest of the bound goes with it). The engine keeps a match with a character outside ASCII or a punycode
// label (an ASCII address is the 'email' row's). The rule only ADDS hidden text, so an exemption of the 'email' row skips a match only when every
// reading of it is exempt: the domain as read and its shortest reading (EMAIL_SHORT: up to the first ASCII TLD right before a letter of another
// script, prose glued to the address); the method call only after a TLD of plain ASCII letters; the SCP form ('user@host:path') is no exemption here.
// Linear: at most 64 code points back and 8 x 63 + 63 forward per '@'.
export const EMAIL_LOCAL = /^[\p{L}\p{M}\p{N}._%+-]$/u
export const EMAIL_SHORT = /^(?:[\p{L}\p{M}\p{N}](?:[\p{L}\p{M}\p{N}-]{0,61}[\p{L}\p{M}\p{N}])?\.){1,8}?[A-Za-z]{2,24}(?=[^\x00-\x7f])/u
export const EMAIL_DOMAIN = /((?:[\p{L}\p{M}\p{N}](?:[\p{L}\p{M}\p{N}-]{0,61}[\p{L}\p{M}\p{N}])?\.){1,8}(?:xn--[A-Za-z0-9-]{1,59}(?![A-Za-z0-9-])|[A-Za-z]{2,24}(?![A-Za-z0-9-]|\.[\p{L}\p{M}\p{N}])|(?=[^\x00-\x7f])[\p{L}\p{M}]{2,24}))/yu

// ---- layer 11: high entropy (write '[redacted:entropy]') ----
// A run of >= 20 base64/base62 chars that has upper AND lower case AND a digit, Shannon entropy >= min(ENTROPY_MIN,
// ENTROPY_LEN_FACTOR * log2(length)) bits/char (round 5: a short random string cannot reach 4.0 bits; the fixed 4.0 missed 37% of
// random 20-char base62, the length-aware bound 5%; ENTROPY_MIN chosen on the fixture + local tool outputs) and a class-switch rate
// >= SWITCH_MIN (random key material switches between upper / lower / digit about every 1.6 chars, rate ~0.6; camelCase identifiers
// ~0.3; round 5: 0.4 -> 0.35).
export const ENTROPY_MIN = 4.0, ENTROPY_LEN_FACTOR = 0.85
export const SWITCH_MIN = 0.35
export const ENTROPY_RUN = /[A-Za-z0-9+\/_=-]{20,}/g
// Object ids with a base62 body, never key material: Claude (toolu_, srvtoolu_, msg_, req_, session_, file_, batch_), ACE (org_, prj_),
// Stripe objects (cus_, pi_, ch_, sub_, price_, prod_, acct_, evt_, in_), call_/run_. ponytail: a fixed prefix list from local data.
export const OBJECT_ID = /^(?:toolu|srvtoolu|msg|req|session|file|batch|org|prj|cus|pi|ch|sub|price|prod|acct|evt|in|call|run)_[A-Za-z0-9]{8,}$/
