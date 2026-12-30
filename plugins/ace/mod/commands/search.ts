import { type Cmd, type Kit, cap, failLine, json, patternLine } from './kit'
import { OUT_CAP } from '../io/cli'
import { CONTROL_MARK, redactSafe } from '../lib/redact'
export const search: Cmd = { name: 'search', md: 'ace-search', description: 'Semantic search in the ACE playbook', argumentHint: '<query>', bound: true }
export async function searchCmd($: any, k: Kit): Promise<string> {
    const { args, cli } = k
    const q = redactSafe(args.trim())  // the typed query is redacted like every other search query (a normal one is unchanged; through control characters)
    if (!q) return 'Usage: /ace-search <query>'
    if (q === CONTROL_MARK) return 'ACE ▼ no search: the query hides a secret behind control characters'  // never sent as a query
    const r = await cli(['search', '--stdin', '--json'], { stdin: q })  // the query on stdin: never an argv the CLI could parse
    if (r.exitCode !== 0) return failLine(r)
    const ps = json(r)?.similar_patterns
    if (!Array.isArray(ps)) return 'ACE ▼ unexpected answer from ace-cli search'
    if (!ps.length) return `No patterns for "${q.slice(0, 80)}"`
    const head = `${ps.length} patterns for "${q.slice(0, 80)}"\n\n`, lines = ps.map(patternLine)
    let len = head.length, fit = 0  // the hits that are WHOLE inside the cut output (OUT_CAP): only they are displayed, only they go on the receipt
    for (const l of lines) { const add = (fit ? 1 : 0) + l.length; if (len + add > OUT_CAP) break; len += add; fit++ }
    await k.shown?.(json(r)?.retrieval_id, ps.slice(0, fit).map((p: any) => p?.match_factors?.retrieval_log_id), fit).catch(() => {})  // the show receipt: what is displayed below
    return cap(head + lines.join('\n'))
}
