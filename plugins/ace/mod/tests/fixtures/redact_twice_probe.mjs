// node --experimental-strip-types --no-warnings plugins/ace/mod/tests/fixtures/redact_twice_probe.mjs < texts.jsonl
// Redacting twice against redacting once (lib/redact.ts redact): reads texts as JSON lines {"id": .., "text": ..} on stdin and prints one JSON
// line per id: {"id": .., "differs": true|false, "once": n, "twice": m}, n and m = the lengths of the two outputs (never the text, never a token).
// A line that is no JSON object with a string text prints {"id": .., "error": "no text"}. Last line: {"texts": n, "differs": k}.
// The mod test runner loads code files only and the mod imports have no file extension, so this runs outside it with a resolve hook that adds '.ts'.
import { register } from 'node:module'
import { createInterface } from 'node:readline'
register('data:text/javascript,' + encodeURIComponent(
  "export async function resolve(s, c, next) { try { return await next(s, c) } catch (e) { if (s.startsWith('.') && !/\\.[cm]?[jt]s$/.test(s)) return next(s + '.ts', c); throw e } }"))
const { redact } = await import(new URL('../../lib/redact.ts', import.meta.url).href)
let texts = 0, differs = 0
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (!line.trim()) continue
  let row
  try { row = JSON.parse(line) } catch { row = null }
  const id = row && typeof row === 'object' ? row.id ?? null : null
  if (!row || typeof row.text !== 'string') { console.log(JSON.stringify({ id, error: 'no text' })); continue }
  const once = redact(row.text), twice = redact(once)
  texts++
  if (once !== twice) differs++
  console.log(JSON.stringify({ id, differs: once !== twice, once: once.length, twice: twice.length }))
}
console.log(JSON.stringify({ texts, differs }))
