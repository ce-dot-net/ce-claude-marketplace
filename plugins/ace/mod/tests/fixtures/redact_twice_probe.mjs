// node --experimental-strip-types --no-warnings plugins/ace/mod/tests/fixtures/redact_twice_probe.mjs < texts.jsonl
// Redacting twice against redacting once (lib/redact.ts redact): reads texts as JSON lines {"id": .., "text": ..} on stdin and prints one JSON
// line per id: {"id": .., "differs": true|false, "monotone": true|false, "once": n, "twice": m}, n and m = the lengths of the two outputs (never the
// text, never a token). monotone = every character of the text hidden after one pass is hidden after two and the second output places in the text
// (labels mark the hidden places); false also when an output cannot be placed.
// A line that is no JSON object with a string text prints {"id": .., "error": "no text"}. Last line: {"texts": n, "differs": k, "not_monotone": j}.
// The mod test runner loads code files only and the mod imports have no file extension, so this runs outside it with a resolve hook that adds '.ts'.
import { register } from 'node:module'
import { createInterface } from 'node:readline'
register('data:text/javascript,' + encodeURIComponent(
  "export async function resolve(s, c, next) { try { return await next(s, c) } catch (e) { if (s.startsWith('.') && !/\\.[cm]?[jt]s$/.test(s)) return next(s + '.ts', c); throw e } }"))
const { redact } = await import(new URL('../../lib/redact.ts', import.meta.url).href)
const LABEL = /\[redacted(?::[A-Za-z0-9_.:-]*)?\]| \[redacted\] \|/g
// the characters of t an output o hides; null when o cannot be placed in t
function hidden(t, o) {
  const m = new Uint8Array(t.length)
  if (o === t) { for (const x of t.matchAll(LABEL)) m.fill(1, x.index, x.index + x[0].length); return m }
  if (o === '[redacted:control-text]') return m.fill(1)
  m.fill(1)
  let last = 0, op = 0
  for (const x of o.matchAll(LABEL)) { const p = o.slice(last, x.index); last = x.index + x[0].length; if (!p) continue; const k = t.indexOf(p, op); if (k < 0) return null; m.fill(0, k, k + p.length); op = k + p.length }
  const p = o.slice(last)
  if (p) { const k = t.indexOf(p, op); if (k < 0) return null; m.fill(0, k, k + p.length) }
  return m
}
const monotone = (t, a, b) => { if (a === b) return true; const m1 = hidden(t, a), m2 = hidden(t, b); if (!m1 || !m2) return false; for (let i = 0; i < t.length; i++) if (m1[i] && !m2[i]) return false; return true }
let texts = 0, differs = 0, notMonotone = 0
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (!line.trim()) continue
  let row
  try { row = JSON.parse(line) } catch { row = null }
  const id = row && typeof row === 'object' ? row.id ?? null : null
  if (!row || typeof row.text !== 'string') { console.log(JSON.stringify({ id, error: 'no text' })); continue }
  const once = redact(row.text), twice = redact(once)
  texts++
  const mono = monotone(row.text, once, twice)
  if (once !== twice) differs++
  if (!mono) notMonotone++
  console.log(JSON.stringify({ id, differs: once !== twice, monotone: mono, once: once.length, twice: twice.length }))
}
console.log(JSON.stringify({ texts, differs, not_monotone: notMonotone }))
