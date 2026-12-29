// The reading of a model's declaration / self-evaluation reply for the parsers of lib/declare.ts and lib/evidence.ts (never for what is stored
// or shown). First the separators of CJK, Arabic and Hebrew text as their ASCII form followed by a blank (a full-width sign carries its own
// spacing: "id：words" reads as "id: words"): ：，；、､﹑،﹐ etc. as ': ' ', ' '; ', 。｡ as '. '; the hyphens ‐ ‑ as '-' (no blank: inside an id).
// Then lib/redact_words.ts norm: invisible marks (ZWSP, ZWNJ, ZWJ, LRM, RLM, ALM, bidi embeddings and isolates, BOM) removed, full-width
// ASCII U+FF01-U+FF5E as ASCII, Unicode spaces as a blank. Two linear passes.
import { norm } from './redact_words'

const SEP: Record<string, string> = { '：': ': ', '﹕': ': ', '︓': ': ', '∶': ': ', '׃': ': ', '꞉': ': ', '，': ', ', '、': ', ', '､': ', ', '﹑': ', ',
  '،': ', ', '﹐': ', ', '；': '; ', '؛': '; ', '﹔': '; ', '。': '. ', '｡': '. ', '‐': '-', '‑': '-' }
const SEP_RE = /[：﹕︓∶׃꞉，、､﹑،﹐；؛﹔。｡‐‑]/g
export const readMarks = (t: string): string => norm(t.replace(SEP_RE, c => SEP[c]!)).n
