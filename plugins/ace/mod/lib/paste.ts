// 8.4.21: the ONE shaping of text a person sent that may hold pastes: the task text (lib/state.ts, lib/trace.ts) and every typed text, follow-up and queue
// entry (io/usermsg.ts). Claude Code writes a paste as <pasted_content id="N">…</pasted_content id="N">. Server rule: a paste never arrives unmarked.
// Order: redact the full raw text once (final: no later step reads raw text) -> one strict scan -> shape each part -> cut by whole parts from the end.
import { dropMarks, redactSafe } from './redact'  // dropMarks: the marks of hasWords, linear (a label class rescanned per mark)
import { cps } from './text'
import { DENSE_G, denseCount } from './script'

const STRICT = /<(\/?)pasted_content id="([^"'<>]{1,64})">/g
// every other tag-like start is made harmless: no reader can take `‹pasted_content` as a tag
// every strict tag inside one taken block pairs up inside it (no close before its open, no open left over)
function balanced(block: string): boolean {
  const open = new Map<string, number>()
  for (const [, slash, id] of block.matchAll(STRICT)) {
    const n = (open.get(id!) ?? 0) + (slash ? -1 : 1)
    if (n < 0) return false
    open.set(id!, n)
  }
  return [...open.values()].every(n => n === 0)
}
const neutral = (s: string) => s.replace(/<(?=[\s/]*pasted_content)/gi, '‹')
// looks like a REAL tag: an opening one with an attribute, or a closing one. A bare mention (<pasted_content>) is plain text.
const REAL_TAG = /<pasted_content\s+[^\s>/]|<\s*\/\s*pasted_content/i
// TYPED texts fail closed: a real-looking tag that is not exactly the known shape (STRICT) makes the whole message damaged
export const unknownPasteShape = (s: string) => REAL_TAG.test(s.replace(STRICT, ' '))

// prose test (THE threshold): at least 5 words and fewer than 8 % of the characters are symbols or digits (code, paths, brackets, operators, numbers); a ``` block is never prose.
// False positives (read as prose, kept): a log or output made of plain words ("Starting server ... done"), a pasted chat message. False negatives (replaced): his own
// pasted sentences with many URLs / paths / version numbers (>= 8 % symbols and digits), and very short pastes (< 5 words).
// Words: runs of letters; a letter of a script written without blanks (lib/script.ts: the scripts of the prompt-length rule in lib/text.ts) counts on its own,
// but only when such letters are at least PROSE_MIN_DENSE_SHARE of the block's letters (a few of them in a long Latin blob do not make it prose).
export const PROSE_MAX_SYMBOL_SHARE = 0.08, PROSE_MIN_WORDS = 5, PROSE_MIN_DENSE_SHARE = 0.3
export function isProse(block: string): boolean {
  if (block.includes('```')) return false
  const n = [...block].length, dense = denseCount(block), letters = block.match(/\p{L}/gu)?.length ?? 0
  const words = dense && dense >= PROSE_MIN_DENSE_SHARE * letters ? (block.replace(DENSE_G, ' ').match(/\p{L}+/gu) ?? []).length + dense : (block.match(/\p{L}+/gu) ?? []).length
  const sym = (block.match(/[\d{}[\]()<>=;/\\|_*#$@~^&%+`"']/g) ?? []).length
  return words >= PROSE_MIN_WORDS && n > 0 && sym / n < PROSE_MAX_SYMBOL_SHARE
}

type Piece = { id?: string; text: string; whole?: true }  // id = inside a paste; whole = the whole message, always the marker
// null = the whole message counts as pasted: a tag shape other than the known one, redaction damaged a tag, an open tag has no close, or an id's opens and
// closes do not alternate (a forged tag inside a paste ended it early)
function split(red: string, raw: string): Piece[] | null {
  if (unknownPasteShape(raw)) return null
  const tags = [...red.matchAll(STRICT)]
  if (tags.map(t => t[0]).join('') !== (raw.match(STRICT) ?? []).join('')) return null
  // per id the tags must alternate open, close, open, close (Claude Code gives two pastes of one message the SAME id). A nested open of the same id, a
  // close without its open or an open left over marks that id as forged. A block whose own tags do not pair up inside it is damaged too (ids are short and
  // pasted text can guess many). ponytail: a paste holding ONE exact guess of its own close AND open, everything else paired, still reads as two pastes.
  const isOpen = new Set<string>(), forged = new Set<string>()
  for (const [, slash, id] of tags) {
    if (isOpen.has(id!) !== !!slash) forged.add(id!)
    if (slash) isOpen.delete(id!); else isOpen.add(id!)
  }
  const out: Piece[] = []
  let at = 0
  for (const t of tags) {
    if (t.index! < at) continue  // a tag inside the block just taken
    if (t[1]) {  // a stray close is harmless only when nothing opened that id: else its opening tag was swallowed by another block (crossing pairs)
      if (tags.some(o => !o[1] && o[2] === t[2])) return null
      continue
    }
    const id = t[2]!, close = `</pasted_content id="${id}">`, start = t.index! + t[0].length, end = red.indexOf(close, start)
    if (end < 0 || forged.has(id) || isOpen.has(id) || !balanced(red.slice(start, end))) return null
    out.push({ text: red.slice(at, t.index) }, { id, text: red.slice(start, end) })
    at = end + close.length
  }
  out.push({ text: red.slice(at) })
  return out
}

const MARK_AT = /^\[(?:redacted(?::[^\]\s]*)?|pasted block, \d+ chars)\]/
const hasWords = (s: string) => /[\p{L}\p{N}]/u.test(dropMarks(s, true).replace(/‹[\s/]*pasted_content[^<>‹]*>?/gi, ' '))

export type Shaped = { text: string; truncated: boolean; truncated_chars: number; pasted: number; prose: number; own: boolean }  // own: words of his are in the text
// `red`: the redacted text. A STORED shaped text (the task text at learn time) is passed as its own `red`: cut only, never redacted a second time (a second
// pass can eat the close tag behind `password:[redacted]`).
export function shapeText(raw: string, max: number, red: string = redactSafe(raw)): Shaped {
  return shapeParts(split(red, raw) ?? [{ text: red, whole: true }], max)
}
function shapeParts(pieces: Piece[], max: number): Shaped {
  let pasted = 0, prose = 0
  const parts = pieces.map(p => {
    if (p.id === undefined && !p.whole) return { open: '', body: neutral(p.text), close: '', atom: false }
    const n = cps(p.text).length
    // never a kept paste for the whole message: the server counts a message that is exactly one paste as the person's words
    if (p.whole || !isProse(p.text)) { pasted += n; return { open: '', body: `[pasted block, ${n} chars]`, close: '', atom: true } }
    prose += n
    return { open: `<pasted_content id="${p.id}">`, body: neutral(p.text), close: `</pasted_content id="${p.id}">`, atom: false }
  })
  // cut from the end by whole parts: the first one that does not fit is shortened (a paste: its inner text, the close tag re-added) or dropped, and all after it
  let text = '', used = 0, kept = 0, total = 0, full = false, own = false
  for (const p of parts) {
    const body = cps(p.body), tags = p.open.length ? cps(p.open + p.close).length : 0, len = tags + body.length
    total += len
    if (full) continue
    let take = p.body
    if (used + len > max) {
      full = true
      const room = max - used - tags
      if (p.atom || room <= 0) continue
      take = body.slice(0, room).join('')
      const b = take.lastIndexOf('[')  // never half a marker
      if (b >= 0 && !take.includes(']', b) && MARK_AT.test(p.body.slice(b))) take = take.slice(0, b)
      if (!take) continue
    }
    const n = tags + cps(take).length
    text += p.open + take + p.close
    used += n
    kept += full ? n - cps(p.close).length : n  // the re-added close tag is not counted as kept
    own ||= !p.atom && hasWords(take)
  }
  return { text, truncated: full, truncated_chars: total - kept, pasted, prose, own }
}

// the TASK text never carries raw tags: a well-formed paste is shaped as usual; where the tags do not parse, everything from the first opening to the last closing
// tag is ONE paste (inner tags neutralised), the words outside stay his; where redaction took a tag, the whole message is the marker. null = no real tag: the
// caller stores the text as before.
// `red` as in shapeText: at learn time the stored text is its own.
export function shapeTask(raw: string, max: number, red?: string): Shaped | null {
  if (!REAL_TAG.test(raw)) return null
  const r = red ?? redactSafe(raw), parts = split(r, raw)
  if (parts && !parts.some(p => p.id === undefined && p.text.match(STRICT))) return parts.length > 1 ? shapeParts(parts, max) : null
  return shapeParts(oneBlock(r, raw), max)
}
// (?!\s): the whitespace run after the name is taken whole and never given back; giving it back could never make a match (the tag's end search
// sees the same text, the lookahead sees whitespace), only retry that search per split: an unclosed tag before a long run took seconds
const OPEN = /<pasted_content\s+(?!\s)(?:[^<>]*>|(?=[^\s>/]))/gi, CLOSE = /<\s*\/\s*pasted_content(?:[^<>]*>)?/gi
// the opening tags of a text (matchAll: OPEN is global, so no caller shares its lastIndex)
export const pasteOpens = (s: string) => [...s.matchAll(OPEN)]
function oneBlock(r: string, raw: string): Piece[] {
  const opens = [...r.matchAll(OPEN)], closes = [...r.matchAll(CLOSE)]
  // redaction took ANY tag: no surviving tag says where a paste begins or ends, so the whole message is the marker
  if ((raw.match(OPEN)?.length ?? 0) > opens.length || (raw.match(CLOSE)?.length ?? 0) > closes.length) return [{ text: r, whole: true }]
  const open = opens[0], close = closes.at(-1)
  // a closing tag with no opening before it: pasted from the start; an opening tag with no closing after it: pasted to the end
  const head = open && !(closes[0] && closes[0].index! < open.index!) ? open : undefined
  const tail = close && !(opens.length && opens.at(-1)!.index! > close.index!) ? close : undefined
  const before = r.slice(0, head?.index ?? 0), after = tail ? r.slice(tail.index! + tail[0].length) : ''
  const text = r.slice(head ? head.index! + head[0].length : 0, tail ? tail.index : r.length)
  const id = /<\/?pasted_content id="([^"'<>]{1,64})"/.exec(r.slice(before.length))?.[1]
  // nothing of his outside: a lone paste would count as his words (server rule), so the marker only
  if (!/[\p{L}\p{N}]/u.test(before + after)) return [{ text, whole: true }]
  return [{ text: before }, id ? { id, text } : { text, whole: true }, { text: after }]
}
