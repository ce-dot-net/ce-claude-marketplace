// Script-aware text pieces for scripts without Latin sentence habits. Pure: no `$`, no I/O; linear, no word lists.
// DENSE: a letter of a script written without blanks between words. The same eight scripts as the prompt-length rule in lib/text.ts (its `DENSE`, not
// exported there, restated here on purpose: keep the two in step).
const SCRIPTS = '\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Hangul}\\p{sc=Thai}\\p{sc=Lao}\\p{sc=Khmer}\\p{sc=Myanmar}'
export const DENSE_G = new RegExp(`(?=\\p{L})[${SCRIPTS}]`, 'gu')
export const hasDense = (s: string) => { DENSE_G.lastIndex = 0; return DENSE_G.test(s) }
export const denseCount = (s: string) => s.match(DENSE_G)?.length ?? 0
// a char of these scripts, its marks included (Thai vowel and tone marks), and the CJK signs used by both kana scripts (ー 、 。): a dense-script char
export const DENSE_CHARS = SCRIPTS.replace(/sc=/g, 'scx=')  // the inside of a character class
// sentence marks that end a sentence with no blank after them: ideographic and full-width (。！？；：｡), Devanagari danda (। ॥), Arabic question
// mark (؟), Urdu full stop (۔), Myanmar (။), Khmer (។). None of them is ASCII: Latin-habit text splits exactly as before.
export const SENTENCE_MARKS = '。！？；：｡।॥؟۔။។'
export const MARK_G = new RegExp(`[${SENTENCE_MARKS}]`, 'gu')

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
