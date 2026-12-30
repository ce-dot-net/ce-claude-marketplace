// 8.4.3: the human-written part of a follow-up prompt, sent as trace.followup.text for server-side judging (followup_judging).
// Pure. Order: redact FIRST (lib/redact.ts: secrets and the personal-data layer), then extract, then cut.
// Extract: drop fenced code blocks, stack frames, JSON and diff headers; drop log / error / shell-prefixed lines unless prose
// (>= 3 letter-words) follows the prefix; drop tokens of 40+ code points (hashes, base64, long paths) and path-list lines; keep prose.
// Cut: head 300 + ' […] ' + tail 300 code points, only when longer than 600.
// Linear time: every line regex is anchored and sees at most the first LINE_HEAD code units of a line, so no backtracking blow-up.
// Scripts written without blanks (lib/script.ts): a sentence is one blank-free run. A long run is kept only when it is really dense-script text (DENSE_SHARE of
// its code points are dense letters, their marks or dense-script punctuation, and it holds none of / \ = @ % nor their full-width forms); inside it a stretch of 20+ other characters
// still goes. After a prefix such a run counts one word per two of its letters. A mark directly after a letter of a script other than Latin, Greek and
// Cyrillic (Hindi, Thai, Arabic) counts as part of the word and of the letter share; Latin, Greek and Cyrillic text, composed or decomposed, as before.
// ponytail: line heuristics, not a parser; a machine error that reads like a sentence survives. The server judges what it gets.
import { redactSafe } from './redact'
import { cpSlice, cps } from './text'
import { USER_PROMPT_MAX } from './state'
import { denseCount, denseMask, hasDense } from './script'

export const HUMAN_HEAD = 300, HUMAN_TAIL = 300, HUMAN_MARK = ' […] '
const LONG_TOKEN = 40   // code points
const LINE_HEAD = 300   // the regexes look at this much of a line
// always machine: stack frames, Python traces, JSON, diff headers
const MACHINE = [
  /^at [^\s(]+ ?\(/, /^at \S*:\d/,                          // JS stack frame: "at fn (file:1:2)" / "at file:1:2"
  /^File "[^"]*", line \d/, /^Traceback \(most recent call last\)/,
  /^[[\]{}],?$/, /^"[^"]*"\s*:/, /^[[{].*[\]},]$/,         // JSON
  /^(---|\+\+\+) \S/, /^@@ /,
]
// a log / error / shell prefix: the line is machine unless prose follows it. {1,4} chains at most four prefixes (timestamp, level,
// error name, '$'); an odd prefix it does not know just stays in the text, which only costs a few characters of the sent part.
const PREFIX = /^(?:\[?\d{4}-\d{2}-\d{2}[T ][\d:.,]{5,15}Z?\]?\s*|\[?\d{2}:\d{2}:\d{2}\]?\s*|\[?(?:TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL|CRITICAL)\]?[\s:|\]-]*|[\w.$]{0,60}(?:Error|Exception|Warning):\s*|\$ ){1,4}/
// the old \p{L}{2,} start, or a letter of another script than Latin / Greek / Cyrillic with its marks then a letter (Hindi को, Thai ไม่)
const LETTER_WORD = /^\(?(?:\p{L}{2}|[^\P{L}\p{sc=Latin}\p{sc=Greek}\p{sc=Cyrillic}]\p{M}+\p{L})[\p{L}\p{M}'’-]*[.,!?;:)]*$/u
const MARKS_AFTER = /[^\P{L}\p{sc=Latin}\p{sc=Greek}\p{sc=Cyrillic}](\p{M}+)/gu  // marks directly after such a letter: counted as letters
const proseWords = (t: string) => { let n = 0; for (const w of t.split(/\s+/)) { n += hasDense(w) ? Math.floor(denseCount(w) / 2) : LETTER_WORD.test(w) ? 1 : 0; if (n >= 3) break } return n }
const DENSE_SHARE = 0.8, INNER_RUN = 20, NOT_WORDS = /[/\\=@%／＼＝＠％]/  // `://` holds a '/'; the full-width forms too (a full-width e-mail or URL)
// a token of 40+ code points: dropped, unless it is dense-script text; then only its stretches of INNER_RUN+ other characters go
function shortOrWords(x: string): string {
  if (x.length < LONG_TOKEN || cps(x).length < LONG_TOKEN) return x
  if (!hasDense(x) || NOT_WORDS.test(x)) return ''
  const a = cps(x), m = denseMask(a)
  if (m.filter(Boolean).length < DENSE_SHARE * a.length) return ''
  let out = ''
  for (let i = 0; i < a.length;) {
    if (m[i]) { out += a[i++]; continue }
    let j = i; while (j < a.length && !m[j]) j++
    if (j - i < INNER_RUN) out += a.slice(i, j).join('')
    i = j
  }
  return out
}

// orig: the trimmed line (stack frames / JSON are judged on it); t: the same line without its long tokens
function keepLine(orig: string, t: string): boolean {
  if (MACHINE.some(r => r.test(orig.slice(0, LINE_HEAD)))) return false
  const p = PREFIX.exec(t.slice(0, LINE_HEAD))
  if (p && p[0].length && proseWords(t.slice(p[0].length)) < 3) return false
  const toks = t.split(/\s+/)
  if (toks.length >= 2 && toks.every(x => x.includes('/') || x.includes('\\'))) return false  // a list of paths
  if (t.length < 20) return true
  let letters = t.replace(/\P{L}+/gu, '').length
  for (const mk of t.matchAll(MARKS_AFTER)) letters += mk[1]!.length
  const all = t.replace(/\s+/g, '').length
  return letters >= 0.4 * all  // mostly digits / symbols: a table, a dump, a hash list
}

// the text without its trailing run of non-whitespace (\S, code units), scanned from the end once: a trailing-token pattern scanned from every start
// of a long token that whitespace follows to that whitespace and failed (quadratic: bun 5.65 s at 100k, 22.5 s at 200k; node 16.7 s at 100k)
export function dropLastWord(s: string): string {
  let i = s.length
  while (i > 0 && !/\s/.test(s[i - 1]!)) i--
  return s.slice(0, i)
}
// the uncut human part (already redacted)
export function extractHuman(text: unknown): string {
  if (typeof text !== 'string' || !text.trim()) return ''
  const out: string[] = []
  let fence = false
  // capped before the redactor (the same 200k code points the task state keeps): a huge paste costs a bounded amount. A cut drops the
  // last word at the cut too, so no half of a secret that straddles it is left for the rules to miss
  const capped = cpSlice(text.slice(0, 2 * USER_PROMPT_MAX), USER_PROMPT_MAX)
  for (const raw of redactSafe(capped.length < text.length ? dropLastWord(capped) : capped).split('\n')) {
    const t = raw.trim()
    if (t.startsWith('```') || t.startsWith('~~~')) { fence = !fence; continue }
    if (fence) continue
    const kept = t.split(/\s+/).map(shortOrWords).filter(Boolean).join(' ')  // a long token drops only itself
    if (kept && !keepLine(t, kept)) continue
    if (!kept && out.length && out[out.length - 1] === '') continue  // blank-line runs collapse
    if (!kept && t) continue  // the line was only long tokens
    out.push(kept)
  }
  return out.join('\n').trim()
}
// head 300 + marker + tail 300 code points when longer than 600
export function humanPart(text: unknown): string {
  const c = cps(extractHuman(text))
  return c.length <= HUMAN_HEAD + HUMAN_TAIL ? c.join('') : c.slice(0, HUMAN_HEAD).join('') + HUMAN_MARK + c.slice(c.length - HUMAN_TAIL).join('')
}
