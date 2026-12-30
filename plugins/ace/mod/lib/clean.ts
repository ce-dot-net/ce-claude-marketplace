// Text the person or the project supplies, cleaned before ace-cli sees it: redactSafe (the trace text's redaction) and the number of values it hid.
import { redactSafe } from './redact'

const MARK = /\[redacted/g
const marks = (t: string) => (t.match(MARK) ?? []).length
// the cleaned text and the values hidden, or null when the redaction fails (throws, or refuses the whole text)
export function cleanText(text: string): { text: string, hidden: number } | null {
  try {
    const out = redactSafe(text)
    if (typeof out !== 'string' || (out === '[redacted:control-text]' && text !== out)) return null
    return { text: out, hidden: Math.max(0, marks(out) - marks(text)) }
  } catch { return null }
}
// every string of a JSON value (keys stay); null when any one fails (nothing is sent then)
export function cleanDeep(v: any, depth = 0): { value: any, hidden: number } | null {
  if (typeof v === 'string') { const c = cleanText(v); return c && { value: c.text, hidden: c.hidden } }
  if (!v || typeof v !== 'object') return { value: v, hidden: 0 }
  if (depth > 64) return null
  let hidden = 0
  const out: any = Array.isArray(v) ? [] : {}
  for (const [k, x] of Object.entries(v)) { const c = cleanDeep(x, depth + 1); if (!c) return null; out[k] = c.value; hidden += c.hidden }
  return { value: out, hidden }
}
