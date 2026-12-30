// Script-aware text pieces for scripts without Latin sentence habits. Pure: no `$`, no I/O; linear, no word lists.
// DENSE: a letter of a script written without blanks between words. The same eight scripts as the prompt-length rule in lib/text.ts (its `DENSE`, not
// exported there, restated here on purpose; tests/lang_help_search.test.ts compares the two over every code point).
// Script (sc=) only, never Script_Extensions (scx=): scx also takes signs shared with Latin text (· U+00B7, ʼ U+02BC, combining marks such as U+0303).
const SCRIPTS = '\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Hangul}\\p{sc=Thai}\\p{sc=Lao}\\p{sc=Khmer}\\p{sc=Myanmar}'
export const DENSE_G = new RegExp(`(?=\\p{L})[${SCRIPTS}]`, 'gu')
export const hasDense = (s: string) => { DENSE_G.lastIndex = 0; return DENSE_G.test(s) }
export const denseCount = (s: string) => s.match(DENSE_G)?.length ?? 0
// sentence marks that end a sentence with no blank after them: ideographic and full-width (。！？；：｡), Devanagari danda (। ॥), Arabic question
// mark (؟), Urdu full stop (۔), Myanmar (။), Khmer (។). None of them is ASCII: Latin-habit text splits exactly as before. Arabic and Urdu are not dense
// scripts, but their text now also splits at ؟ and ۔ with no blank after them (on purpose).
export const SENTENCE_MARKS = '。！？；：｡।॥؟۔။។'
export const MARK_G = new RegExp(`[${SENTENCE_MARKS}]`, 'gu')
// the punctuation of dense-script text: CJK symbols and punctuation (U+3000-U+303F: 、。「」), the kana middle dot and prolonged sound mark (・ ー),
// full-width punctuation without ／ ％ ＝ ＠, and the sentence marks
const PUNCT = new RegExp(`^[\\u3000-\\u303f\\u30fb\\u30fc\\uff01-\\uff04\\uff06-\\uff0e\\uff1a-\\uff1c\\uff1e\\uff1f\\uff5b-\\uff65${SENTENCE_MARKS}]$`, 'u')
const LETTER = new RegExp(`^(?=\\p{L})[${SCRIPTS}]$`, 'u'), MARK = /^\p{M}$/u
// per code point: part of dense-script text (a dense letter, a mark directly after one or after such a mark, dense-script punctuation)
export function denseMask(a: string[]): boolean[] {
  const m: boolean[] = []
  let attached = false
  for (const c of a) { const d: boolean = LETTER.test(c) || (attached && MARK.test(c)); attached = d; m.push(d || PUNCT.test(c)) }
  return m
}

// a piece longer than `max` code points cut into pieces of at most `max`: at the last blank in the window's second half, else at a code-point boundary
export function cutByLength(s: string, max: number): string[] {
  const a = Array.from(s), out: string[] = []
  let i = 0
  while (a.length - i > max) {
    let j = i + max
    for (let k = j; k > i + max / 2; k--) if (/\s/.test(a[k]!)) { j = k; break }
    out.push(a.slice(i, j).join('').trim())
    i = j
  }
  out.push(a.slice(i).join('').trim())
  return out.filter(Boolean)
}
