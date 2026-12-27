import { type Cmd, type Kit, cap, failLine, json, patternLines } from './kit'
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
    if (!Array.isArray(ps)) return 'ACE ▼ unerwartete Antwort von ace-cli search'
    await k.shown?.(json(r)?.retrieval_id, ps.map((p: any) => p?.match_factors?.retrieval_log_id), ps.length).catch(() => {})  // the show receipt: what is displayed below
    return ps.length ? cap(`${ps.length} patterns for "${q.slice(0, 80)}"\n\n${patternLines(ps)}`) : `No patterns for "${q.slice(0, 80)}"`
}
