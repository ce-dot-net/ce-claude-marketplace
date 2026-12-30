// Key words of other languages for the key-word rules of lib/redact.ts, and the reading of a text the key-word rules match on.
// The list: lib/redact_key_words.ts (twin of tests-fixtures/redact-keywords/key_words_v3.json). Its classes get the treatment of an English key word:
//   secret  (password, passphrase, secret, PIN): as 'password' (lib/redact.ts wordSearch / wordAddSearch / wordFlagSearch);
//   key     (token words that also have an ordinary meaning): as '.key' (code, literals, a bare number and the key's own name stay).
// A value behind a word that is not on the list stays readable; so does a plain word told in a sentence without a ':' or '=' (a token of the secret
// shape after a secret word in the same sentence goes: lib/redact.ts sentenceSpans).
// MATCH (keyClass): the key is the run of letters, marks, digits, '_', '-', '.' before the separator. Its segments are split at '_', '-', '.', a
// lower-case letter followed by a capital, a capital followed by a capital and a lower-case letter, and a change between letters and digits; a run
// right behind a backslash drops its first letter when that is n, r or t (an escaped line break or tab). A segment matches a listed word when it
// equals it, put in NFC and lower case, as it is or read with the fold table; a word whose last character is Han, Hiragana, Katakana, Thai or
// Hangul also matches at the END of a segment (anything may stand before it in the segment). A phrase matches consecutive segments, also of earlier
// runs, its last word in the key; only in its plain form: the words separated by exactly one blank, '_' or '-', no character of it changed by the
// reading. A listed word glued to other letters is no match.
// READING (norm): the invisible characters of INVIS removed, full-width ASCII U+FF01-U+FF5E read as ASCII, the Unicode spaces of ZS as a blank, the
// look-alike letters U+212A U+017F U+0130 U+0131 as K s I i, a \uXXXX escape (not a control or surrogate; also with up to 8 backslashes) as its character. map / ends give the
// original offsets of every character of the reading: a span found on it maps back to the original text (back).
// Linear: each run is read once; the look-back over earlier runs reads at most KEY_BACK code units per run and PHRASE_MAX - 1 runs.
import WORDS from './redact_key_words'

export const INVIS = new Set([0x00ad, 0x061c, 0x180e, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e,
  0x2060, 0x2061, 0x2062, 0x2063, 0x2064, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff])
export const ZS = new Set([0x00a0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x202f, 0x205f, 0x3000])
const LOOKALIKE: Record<number, string> = { 0x212a: 'K', 0x017f: 's', 0x0130: 'I', 0x0131: 'i' }
const SPECIAL = /[­؜᠎​-‏‪-‮⁠-⁤⁦-⁩﻿！-～   -   　Kſİı]|\\u[0-9a-fA-F]{4}/
const HEX4 = /^[0-9a-fA-F]{4}$/
export type View = { n: string; map: number[]; ends: number[] }
export function norm(t: string): View {
  if (!SPECIAL.test(t)) return { n: t, map: [], ends: [] }
  const out: string[] = [], map: number[] = [], ends: number[] = []
  for (let i = 0; i < t.length; i++) {
    let c = t.charCodeAt(i), w = 1
    if (c === 0x5c) {  // \uXXXX, also behind up to 7 more backslashes (an escape inside an escaped JSON string)
      let j = i + 1
      while (t[j] === '\\' && j - i < 8) j++
      if (t[j] === 'u' && HEX4.test(t.slice(j + 1, j + 5))) {
        const x = parseInt(t.slice(j + 1, j + 5), 16)
        if (x >= 0x20 && !(x >= 0x7f && x <= 0x9f) && (x < 0xd800 || x > 0xdfff)) { c = x; w = j + 5 - i }
      }
    }
    if (!INVIS.has(c)) {
      out.push(c >= 0xff01 && c <= 0xff5e ? String.fromCharCode(c - 0xfee0) : ZS.has(c) ? ' ' : LOOKALIKE[c] ?? (w > 1 ? String.fromCharCode(c) : t[i]!))
      map.push(i); ends.push(i + w)
    }
    i += w - 1
  }
  return { n: out.join(''), map, ends }
}
// a span [a, b) of the reading as a span of the original text
export const back = (v: View, a: number, b: number): [number, number] => v.map.length ? [v.map[a]!, v.ends[b - 1]!] : [a, b]

// ---------- the list ----------
const low = (s: string) => norm(s).n.normalize('NFC').toLowerCase()
const FOLD: Record<string, string> = WORDS.fold
const fold = (s: string) => { let o = ''; for (const ch of s) o += FOLD[ch] ?? ch; return o }
const OPEN_END = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Thai}\p{scx=Hangul}]$/u
export type Cls = 'secret' | 'key'
const ONE = new Map<string, Cls>(), OPEN = new Map<string, Cls>(), PHRASE = new Map<string, [string[], Cls][]>(), OPEN_LENS = new Set<number>()
let PHRASE_MAX = 1
for (const cls of ['key', 'secret'] as Cls[]) for (const e of WORDS[cls]) {  // 'secret' last: it wins a word listed twice
  const words = low(e).split(' ')
  if (words.length === 1) { ONE.set(words[0]!, cls); if (OPEN_END.test(words[0]!)) { OPEN.set(words[0]!, cls); OPEN_LENS.add(words[0]!.length) } }
  else { const l = words[words.length - 1]!; PHRASE.set(l, [...(PHRASE.get(l) ?? []), [words, cls]]); PHRASE_MAX = Math.max(PHRASE_MAX, words.length) }
}
export const KEY_BACK = 64
// the secret-class entries whose last character is Han, Hiragana, Katakana, Thai or Hangul, as one pattern: in a script written without blanks such a
// word may stand inside a longer word, also before a particle ('パスワードは'); the prose rule of lib/redact.ts (sentenceSpans) finds them anywhere
const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export const OPEN_SECRET = new RegExp(WORDS.secret.map(low).filter(w => OPEN_END.test(w)).sort((a, b) => b.length - a.length).map(esc).join('|'), 'giu')

// ---------- segments ----------
const RUN_CH = /^[\p{L}\p{M}\p{Nd}_.-]$/u, LL = /^\p{Ll}$/u, LU = /^[\p{Lu}\p{Lt}]$/u, ND = /^\p{Nd}$/u, LT = /^\p{L}$/u
type Kind = 0 | 1 | 2 | 3 | 4 | 5  // 0 separator (also a blank inside a name), 1 lower, 2 upper, 3 other letter, 4 mark, 5 digit
const kind = (ch: string): Kind => {
  const c = ch.charCodeAt(0)
  if (c < 0x80) return c >= 97 && c <= 122 ? 1 : c >= 65 && c <= 90 ? 2 : c >= 48 && c <= 57 ? 5 : 0  // ASCII: a run holds only letters, digits, _ - . (and a blank in a name)
  return LL.test(ch) ? 1 : LU.test(ch) ? 2 : LT.test(ch) ? 3 : ND.test(ch) ? 5 : 4
}
// a segment: written (NFC, lower case) and folded spelling, and where it stands
type Seg = { w: string; f: string; a: number; b: number }
// the segments of s[a, e); memoised per run text of at most 64 code units (repeated keys), ponytail: a cap of 10k runs
const segCache = new Map<string, Seg[]>()
function segments(s: string, a: number, e: number): Seg[] {
  if (s[a - 1] === '\\' && (s[a] === 'n' || s[a] === 'r' || s[a] === 't')) a++
  const r = s.slice(a, e)
  let v = segCache.get(r)
  if (v === undefined) { v = split(r); if (r.length <= 64 && segCache.size < 10_000) segCache.set(r, v) }
  return a ? v.map(x => ({ ...x, a: x.a + a, b: x.b + a })) : v
}
function split(s: string): Seg[] {
  const cps: string[] = [], at: number[] = [], kinds: Kind[] = []
  for (let i = 0; i < s.length; ) { const ch = String.fromCodePoint(s.codePointAt(i)!); cps.push(ch); at.push(i); kinds.push(kind(ch)); i += ch.length }
  const out: Seg[] = []
  let cur = '', from = 0
  const flush = (to: number) => { if (cur) { const w = cur.normalize('NFC').toLowerCase(); out.push({ w, f: fold(w), a: from, b: to }) } cur = '' }
  for (let i = 0; i < cps.length; i++) {
    const k = kinds[i]!, p = i > 0 ? kinds[i - 1]! : 0, nx = i + 1 < cps.length ? kinds[i + 1]! : 0
    if (k === 0) { flush(at[i]!); continue }
    if ((p === 1 && k === 2) || (p === 2 && k === 2 && nx === 1) || (p === 5 && k !== 5 && k !== 4) || (k === 5 && p !== 5 && p !== 0)) flush(at[i]!)
    if (!cur) from = at[i]!
    cur += cps[i]
  }
  flush(s.length)
  return out
}
const isRunCh = (s: string, i: number) => i >= 0 && i < s.length && RUN_CH.test(s[i]!)
// up to `need` segments of the runs before position a that are separated from it by blanks only (nearest last)
function before(s: string, a: number, need: number): Seg[] {
  let got: Seg[] = []
  for (let p = a; got.length < need; ) {
    let q = p
    while (q > 0 && (s[q - 1] === ' ' || s[q - 1] === '\t')) q--
    if (q === p || !isRunCh(s, q - 1)) break
    let r = q
    while (r > 0 && q - r < KEY_BACK && isRunCh(s, r - 1)) r--
    const cut = isRunCh(s, r - 1), segs = segments(s, r, q)
    got = [...(cut ? segs.slice(1) : segs), ...got]
    if (cut) break
    p = r
  }
  return got.slice(Math.max(0, got.length - need))
}
const has = <V>(m: Map<string, V>, x: Seg) => m.get(x.w) ?? m.get(x.f)
const eq = (x: Seg, w: string) => x.w === w || x.f === w
// between two words of a phrase: exactly one blank, '_' or '-'
const PHRASE_GAP = new Set([' ', '_', '-'])
// The class of the key s[a, e) (a run), or null; look = also read earlier runs for a phrase. A phrase counts only in its plain form: its words
// separated by exactly one blank, '_' or '-', and (plain, when given) its stretch of s read without any change from the original text.
export function keyClass(s: string, a: number, e: number, look = true, plain?: (a: number, b: number) => boolean): Cls | null {
  const run = segments(s, a, e)
  if (!run.length) return null
  // the earlier runs are read only when a segment of this run ends a listed phrase
  const prev = look && run.some(x => PHRASE.has(x.w) || PHRASE.has(x.f)) ? before(s, a, PHRASE_MAX - 1) : [], all = prev.length ? [...prev, ...run] : run
  // every segment of the key is judged; a secret-class match wins over a key-class one
  const hits = new Set<Cls>()
  for (let j = prev.length; j < all.length; j++) {
    const seg = all[j]!, one = has(ONE, seg)
    if (one) hits.add(one)
    for (const L of OPEN_LENS) { const x = OPEN.get(seg.w.slice(-L)) ?? OPEN.get(seg.f.slice(-L)); if (x) hits.add(x) }
    for (const [words, cls] of PHRASE.get(seg.w) ?? PHRASE.get(seg.f) ?? []) {
      const i0 = j - words.length + 1
      let ok = i0 >= 0
      for (let k = 1; ok && k < words.length; k++) ok = eq(all[j - k]!, words[words.length - 1 - k]!) && PHRASE_GAP.has(s.slice(all[j - k]!.b, all[j - k + 1]!.a))
      if (ok && (!plain || plain(all[i0]!.a, seg.b))) hits.add(cls)
    }
  }
  return hits.has('secret') ? 'secret' : hits.has('key') ? 'key' : null
}
// a name (a structured key, a name / value pair's name) that holds a listed word
// (plain = false: the name was read through the match reading, so a phrase in it does not count)
export const listedName = (name: string, plain = true): boolean => keyClass(name, 0, name.length, false, plain ? undefined : () => false) !== null
