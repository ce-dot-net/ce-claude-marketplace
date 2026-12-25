import { type Cmd, type Kit, failLine, json } from './kit'
import { cliRun } from '../io/cli'
import { engineScript, engineSearch } from '../io/spawn'
// Read-only round trip: CLI version, status, one search with --top-k 1.
export const test: Cmd = { name: 'test', md: 'ace-test', description: 'Read-only connectivity test', bound: true }
export async function testCmd($: any, { cli, sess }: Kit): Promise<string> {
    const v = await cliRun($, null, ['--version'], { timeoutMs: 10_000 })
    if (v.exitCode !== 0) return `[1/3] ace-cli ✗\n${failLine(v)}`
    const s = await cli(['status', '--json'], { timeoutMs: 20_000 })
    if (s.exitCode !== 0) return `[1/3] ace-cli ✓ ${v.stdout.trim()}\n[2/3] status ✗\n${failLine(s)}`
    // 8.4.25: through the ENGINE with origin 'test' (the server counts no exposure, no learning, no receipt). No engine script: the old ace-cli search, which stays UNMARKED (a connectivity test must keep working).
    const se = await sess?.(), script = se ? await engineScript($, 'search.js') : null
    let q: any, note = ''
    const e: any = se && script ? await engineSearch($, se, script, 'ace plugin test', undefined, 25_000, { origin: 'test', top_k: 1, root_session_id: se.sessionId }) : null
    if (e && 'resp' in e) q = { exitCode: 0, stdout: JSON.stringify(e.resp) }
    else if (e && !/^exit 3\b/.test(String(e.why ?? ''))) q = { exitCode: 'timeout' in e ? 124 : 1, stdout: '', stderr: String(e.why ?? ''), timeout: 'timeout' in e }
    else {  // no engine script, or its gate exited 3 (an unusable core): the old ace-cli search, UNMARKED (a connectivity test must keep working)
      if (e) note = ' (engine unusable: ace-cli search, unmarked)'
      q = await cli(['search', '--stdin', '--json', '--top-k', '1'], { stdin: 'ace plugin test', timeoutMs: 25_000 })
    }
    return [`[1/3] ace-cli ✓ ${v.stdout.trim()}`, `[2/3] status ✓ ${json(s)?.playbook?.total_patterns ?? '?'} patterns`,
      q.exitCode === 0 ? `[3/3] search ✓ ${json(q)?.similar_patterns?.length ?? 0} result${note}` : `[3/3] search ✗\n${failLine(q)}`].join('\n')
}
