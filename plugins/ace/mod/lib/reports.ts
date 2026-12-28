// 8.2.0 result lines of a finished pending CLI run, chosen BY NAME (the pending is stored state: a name, never a function).
// Pure. A formatter returns undefined when the stdout is not what it expects; the caller then shows the raw stdout.
const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : undefined

// `ace-cli bootstrap --json`: { success, patternsExtracted, patternsAfterDedup, statistics, processingTime, message }.
export function bootstrapReport(stdout: string): string | undefined {
  let j: any
  try { j = JSON.parse(stdout) } catch { return undefined }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return undefined
  if (j.success === false) return `Bootstrap failed${j.message ? `: ${String(j.message).slice(0, 160)}` : ''}`
  const ext = num(j.patternsExtracted), dd = num(j.patternsAfterDedup), t = num(j.processingTime)
  if (ext === undefined && dd === undefined) return undefined
  if (!ext && !dd) return 'Bootstrap done: no patterns found'
  const parts = [`${ext ?? dd} patterns extracted`]
  if (dd !== undefined && ext !== undefined && dd !== ext) parts.push(`${dd} after dedup`)
  const cp = num(j.statistics?.compression_percentage)
  if (cp !== undefined) parts.push(`compression ${cp}%`)
  if (t !== undefined) parts.push(`${t.toFixed(1)} s`)
  return `Bootstrap done: ${parts.join(', ')}`
}
// The one dispatch (a switch: names, not a table of functions).
export function reportLine(name: string, stdout: string): string | undefined {
  switch (name) {
    case 'bootstrap': return bootstrapReport(stdout)
  }
  return undefined
}
