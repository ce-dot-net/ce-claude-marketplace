// The reading of a model's declaration / self-evaluation reply for the parsers of lib/declare.ts and lib/evidence.ts (never for what is stored
// or shown). Exactly four changes, nothing else (no escape decoding, no look-alike letters): the separators of CJK, Arabic and Hebrew text as
// their ASCII form followed by a blank (a full-width sign carries its own spacing: "id：words" reads as "id: words"): ：，；、､﹑،﹐ etc. as
// ': ' ', ' '; ', 。｡ as '. ', the hyphens ‐ ‑ as '-' (no blank: inside an id); the invisible marks of lib/redact_words.ts INVIS (ZWSP, ZWNJ,
// ZWJ, LRM, RLM, ALM, bidi embeddings and isolates, BOM, soft hyphen) removed; full-width ASCII U+FF01-U+FF5E as ASCII; the Unicode spaces of
// lib/redact_words.ts ZS as a blank. Pure ASCII text is returned as it is. Linear.
import { INVIS, ZS } from './redact_words'

const SEP: Record<string, string> = { '：': ': ', '﹕': ': ', '︓': ': ', '∶': ': ', '׃': ': ', '꞉': ': ', '，': ', ', '、': ', ', '､': ', ', '﹑': ', ',
  '،': ', ', '﹐': ', ', '；': '; ', '؛': '; ', '﹔': '; ', '。': '. ', '｡': '. ', '‐': '-', '‑': '-' }
export function readMarks(t: string): string {
  if (!/[^\x00-\x7f]/.test(t)) return t
  let o = ''
  for (let i = 0; i < t.length; i++) {  // code units: every mapped character is in the BMP; surrogate halves pass through unchanged
    const ch = t[i]!, c = t.charCodeAt(i)
    o += SEP[ch] ?? (INVIS.has(c) ? '' : c >= 0xff01 && c <= 0xff5e ? String.fromCharCode(c - 0xfee0) : ZS.has(c) ? ' ' : ch)
  }
  return o
}
