// node --experimental-strip-types --no-warnings plugins/ace/mod/tests/fixtures/prose_rule_probe.mjs < texts.jsonl
// The count for the prose rule (U2, lib/redact.ts sentenceSpans): reads texts as JSON lines {"id": .., "text": ..} on stdin and prints one JSON line per
// id: {"id": .., "added": true|false, "spans": n}, added = the prose rule alone hides a character the other rules leave readable, spans = the number
// of its spans that do (never the text, never a token). A line that is no JSON object with a string text prints {"id": .., "error": "no text"}.
// The mod test runner loads code files only and the mod imports have no file extension, so this runs outside it with a resolve hook that adds '.ts'.
import { register } from 'node:module'
import { createInterface } from 'node:readline'
register('data:text/javascript,' + encodeURIComponent(
  "export async function resolve(s, c, next) { try { return await next(s, c) } catch (e) { if (s.startsWith('.') && !/\\.[cm]?[jt]s$/.test(s)) return next(s + '.ts', c); throw e } }"))
const { proseRuleAdds } = await import(new URL('../../lib/redact.ts', import.meta.url).href)
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (!line.trim()) continue
  let row
  try { row = JSON.parse(line) } catch { row = null }
  const id = row && typeof row === 'object' ? row.id ?? null : null
  if (!row || typeof row.text !== 'string') { console.log(JSON.stringify({ id, error: 'no text' })); continue }
  const n = proseRuleAdds(row.text)
  console.log(JSON.stringify({ id, added: n > 0, spans: n }))
}
