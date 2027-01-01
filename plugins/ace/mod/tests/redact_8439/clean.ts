// Text the person or the project supplies, cleaned before ace-cli sees it: redactSafe (the trace text's redaction), deepRedact for JSON
// (key-aware: a value under a secret-named key, a {name|key, value} pair, a secret used as a key), and the number of values hidden.
// Any change by the cleaning counts at least one hidden value (the stop never depends on a marker difference).
import { CONTROL_MARK, deepRedact, PATH_EXT, pathLabelSpans1, redactSafe, redactSafeCore, redactSafeCore37 } from './redact'
import { maskHome } from './home'

const MARK = /\[redacted/g
const marks = (t: string) => (t.match(MARK) ?? []).length
const hiddenOf = (a: string, b: string) => a === b ? 0 : Math.max(1, marks(b) - marks(a))
// the cleaned text and the values hidden, or null when the redaction fails (throws, or refuses the whole text)
export function cleanText(text: string): { text: string, hidden: number } | null {
  try {
    const out = redactSafe(text)
    if (typeof out !== 'string' || (out === CONTROL_MARK && text !== out)) return null
    return { text: out, hidden: hiddenOf(text, out) }
  } catch { return null }
}
// a JSON value through deepRedact; null when it fails or a text was refused whole (nothing is sent then)
export function cleanDeep(v: any): { value: any, hidden: number } | null {
  try {
    const before = JSON.stringify(v), value = deepRedact(v), after = JSON.stringify(value)
    if (after.includes(CONTROL_MARK) && !before.includes(CONTROL_MARK)) return null
    return { value, hidden: hiddenOf(before, after) }
  } catch { return null }
}
// C744: THE cleaned path, one function for every file name that leaves (the trace's changed files, its steps' action and tool_input paths):
// the label rule (lib/redact.ts pathLabelSpans1) on the WHOLE path (never split into tokens): from a part that is or holds a secret label, the
// rest of that name and every following part not made only of harmless words go as '[redacted]' (extension kept); then the shared cleaning on
// the whole path and on each part alone (a value with no '/' around it, such as a URL's 'user:pass@host'). A changed part keeps its extension
// from the closed list ('password=[redacted].md': the key=value rule takes the tail with the value).
// 8.4.38: the path cleaned exactly as in 8.4.37 (cleanName37), then the home folder as <HOME> once
export const cleanName = (n: string): string => maskHome(cleanName37(n))
function cleanName37(n: string): string {
  let s = n
  for (const [a, b] of pathLabelSpans1(n).reverse()) s = s.slice(0, a) + '[redacted]' + s.slice(b)
  // 8.4.39: a part is cleaned alone when 8.4.37's whole-path cleaning (redactSafeCore37) left it unmarked, so a value glued in a name that the
  // whole-path cleaning now hides never spares the rest of its part from the part's own cleaning ('auth_<v>=<w>': the .env rule on the part alone)
  const orig = n.split('/'), whole = redactSafeCore(s).split('/'), w37 = redactSafeCore37(s).split('/')
  const out = whole.length === w37.length ? w37.map((p, i) => p.includes('[redacted') ? whole[i]! : redactSafeCore(p)) : whole.map(p => p.includes('[redacted') ? p : redactSafeCore(p))
  if (out.length !== orig.length) return out.join('/')
  return out.map((p, i) => { const x = PATH_EXT.exec(orig[i]!)?.[0]; return x && p !== orig[i] && !p.endsWith(x) ? p + x : p }).join('/')
}
// C744: what a log row in the user's repository keeps of an ace-cli / server text: its length, and the class and HTTP status of the structured
// error the program printed ({"error":{"code","status"}}: closed words); never the text (the Python twin: ace_cli._closed)
export function closedText(t: unknown, rawChars?: number): { stderr_chars: number; error_class: string | null; http_status: number | null } {
  const s = typeof t === 'string' ? t : ''
  const c = /"code"\s*:\s*"([a-z0-9_]{1,40})"/.exec(s), st = /"status"\s*:\s*([0-9]{3})\b/.exec(s)
  return { stderr_chars: typeof rawChars === 'number' ? rawChars : s.length, error_class: c ? c[1]! : null, http_status: st ? Number(st[1]) : null }
}
// C744: the search result's error as ONE closed word (a string the server sent is never logged), with its length and the class of its structured error
const ERROR_WORDS = new Set(['timeout', 'not_authenticated', 'nonzero_exit', 'cli_not_found', 'json_parse_failed', 'native_crash'])
export function closedError(e: unknown): { error: string | null; error_chars?: number; error_text_class?: string | null } {
  if (e === undefined || e === null || e === '') return { error: null }
  const s = String(e)
  return ERROR_WORDS.has(s) ? { error: s } : { error: 'server_error', error_chars: s.length, error_text_class: closedText(s).error_class }
}
