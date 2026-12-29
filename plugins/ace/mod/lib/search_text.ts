// The sub-agent's SEARCH TEXT, built apart from the first 500 code points the skip rules and the learn's trivial gate keep reading (lib/text.ts subagentQuery).
// Pure: no `$`, no I/O. Its own module because the dense rule needs lib/evidence.ts evidenceTokens, and lib/evidence.ts imports lib/text.ts (no cycle).
//   head500  the first 500 code points of the brief REDACTED WHOLE first (cut after redaction: a secret straddling code point 500 is never cut in half
//            and then missed; the raw 500 stays for the local skip rules and the trivial gate only)
//   dense    the parent's short description, then the brief's sentences that carry the most distinctive tokens, picked by score and emitted in their
//            original order, <= 2,000 code points; the rule was measured against the first-500 text on real sub-agent tasks before it shipped
// The caller redacts the text once more (handlers/agent.ts: redaction stays after the build); the reuse key follows the text sent.
import { SUBAGENT_QUERY_MAX, controlReadings, cps, cpSlice, normWs, subagentBrief } from './text'
import { evidenceTokens } from './evidence'
import { redact } from './redact'
import { MARK_G, SENTENCE_MARKS, cutByLength, denseCount, hasDense } from './script'

export type QueryForm = 'head500' | 'dense'
// THE switch: the form every sub-agent search uses. An internal constant (no env flag, no setting). A holder object only so a test can pin the control
// form (and put it back); nothing in the plugin writes it.
export const SEARCH_TEXT: { form: QueryForm } = { form: 'dense' }
export const SEARCH_TEXT_MAX = 2000
// the dense rule reads at most this many code points of the brief: its scoring costs about tokens x brief length (a 200,000-character brief of paths and
// identifiers: ~0.6 s on the awaited agent.spawn hook); every brief up to this size (the largest measured brief had 12,683) gets exactly the measured text
export const DENSE_SCAN_MAX = 50000

// the brief's distinctive tokens: evidenceTokens over 600-code-point windows (its own content cap), each once in first-seen order, strong ones first
export function tokensOf(brief: string): string[] {
  const a = cps(subagentBrief(brief)), strong: string[] = [], weak: string[] = [], seen = new Set<string>()
  for (let i = 0; i < a.length; i += 600) for (const [t, s] of evidenceTokens(a.slice(i, i + 600).join('').replace(MARK_G, ' '))) { if (seen.has(t)) continue; seen.add(t); (s ? strong : weak).push(t) }
  return [...strong, ...weak]
}
// dense, AS MEASURED (same split, scoring, order rule, joins and cuts; the lengths below are UTF-16 where the study used .length / .slice, code points
// where it used cps / cpSlice). The first half of the token list (at least one) weighs 2, the rest 1; a sentence's score is its weight sum over
// sqrt(max(40, length)); sentences under 12 units are dropped; picked best first while they fit, then emitted in brief order.
// Scripts without Latin sentence habits: a sentence also ends at a full-width or Indic mark (lib/script.ts SENTENCE_MARKS) with no blank after it, and a
// token never runs across one; a piece of a script written without blanks (Thai, a Chinese run without marks) longer than PIECE_MAX is cut by length.
// The 12-unit minimum counts a dense letter twice. Text without those marks and letters (English, Cyrillic, every Latin-habit text) is split and picked
// exactly as measured; Arabic and Urdu text also splits at ؟ and ۔ with no blank after them (on purpose).
export const PIECE_MAX = 200
const SPLIT = new RegExp(`(?<=[.!?:;])\\s+|(?<=[${SENTENCE_MARKS}])\\s*|\\n+`)
export function queryDense(brief: string, description: string | undefined, max = SEARCH_TEXT_MAX): string { return denseParts(brief, description, max).text }
// the same rule, also saying how many sentences of the brief it took (0 = the text is the description alone)
export function denseParts(brief: string, description: string | undefined, max = SEARCH_TEXT_MAX): { text: string; taken: number } {
  const b = cpSlice(subagentBrief(brief), DENSE_SCAN_MAX), toks = tokensOf(b), strong = new Set(toks.slice(0, Math.max(1, Math.ceil(toks.length / 2))))
  const sents = b.split(SPLIT).map(x => normWs(x)).flatMap(x => cps(x).length > PIECE_MAX && hasDense(x) ? cutByLength(x, PIECE_MAX) : [x]).filter(x => x.length + denseCount(x) >= 12)  // a dense letter weighs two, as in the prompt-length rule (lib/text.ts)
  const score = (x: string) => { const l = x.toLowerCase(); let n = 0; for (const t of toks) if (l.includes(t)) n += strong.has(t) ? 2 : 1; return n / Math.sqrt(Math.max(40, x.length)) }
  const head = cpSlice(redact(normWs(description ?? '')), 200)  // code points (the measured rule cut UTF-16 units: a lone surrogate could remain)
  const order = sents.map((x, i) => ({ i, x, s: score(x) })).filter(o => o.s > 0).sort((p, q) => q.s - p.s || p.i - q.i)
  const take = new Set<number>(); let n = cps(head).length
  for (const o of order) { const len = cps(o.x).length + 1; if (n + len > max) continue; take.add(o.i); n += len }
  const body = sents.filter((_, i) => take.has(i)).map(x => redact(x)).join(' ')
  return { text: cpSlice([head, body].filter(Boolean).join('. ').replace(/\.\. /g, '. '), max), taken: take.size }
}

// the closed word of the form a search text was built in: head500_fallback = the dense rule took no sentence of the brief (a brief without distinctive
// tokens), so today's text is sent rather than the description alone; description_only = the brief holds control characters or escape sequences and
// a reading of it hides a secret (lib/text.ts controlReadings), so only the parent's description is sent; control_secret = the same, and no usable
// description: no search at all (the caller logs the skip)
export type SentForm = QueryForm | 'head500_fallback' | 'description_only' | 'control_secret'
// THE function: the sub-agent's ONE search text for its prompt and the parent's short description (agent.spawn `description`; none: an empty head),
// and the form it was built in. dense that takes no sentence of the brief falls back to the head500 text. The brief is REDACTED WHOLE before the rule
// (the rule redacts each sentence after its split, and a secret whose cue sits in another sentence would no longer be recognised).
export function subagentSearch(prompt: string, description?: string, form: QueryForm = SEARCH_TEXT.form): { text: string; form: SentForm } {
  const c = controlReadings(prompt)
  const dc = description === undefined ? null : controlReadings(description)
  const desc = dc && !dc.blocked && !dc.controls && redact(dc.text) === dc.text ? dc.text : undefined  // a description usable on its own: no control, nothing to redact
  if (c.blocked) return desc && desc.trim() ? { text: cpSlice(desc, 200), form: 'description_only' } : { text: '', form: 'control_secret' }  // the same 200 code points as the dense head
  const red = redact(c.text)  // the whole prompt, before any cut (the workflow marker survives as plain text)
  const head500 = cpSlice(subagentBrief(red), SUBAGENT_QUERY_MAX)
  if (form !== 'dense') return { text: head500, form: 'head500' }
  const d = denseParts(red, dc && !dc.blocked ? dc.text : undefined)  // the description is sent too (the dense head): a blocked one is left out
  return d.taken ? { text: d.text, form: 'dense' } : { text: head500, form: 'head500_fallback' }
}
export const subagentSearchText = (prompt: string, description?: string, form: QueryForm = SEARCH_TEXT.form): string => subagentSearch(prompt, description, form).text
