// Text the person or the project supplies, cleaned before ace-cli sees it: redactSafe (the trace text's redaction), deepRedact for JSON
// (key-aware: a value under a secret-named key, a {name|key, value} pair, a secret used as a key), and the number of values hidden.
// Any change by the cleaning counts at least one hidden value (the stop never depends on a marker difference).
import { CONTROL_MARK, deepRedact, redactSafe } from './redact'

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
