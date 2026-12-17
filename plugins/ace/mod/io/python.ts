// The ONE Python interpreter of every Python spawn (the queue --enqueue / --auth-held / --session-start, the learn launcher and child, the CLI installer,
// the analyzers, the update launcher). Resolved by the kept selector scripts/ace-python (>= 3.10: the cached path, python3.15 ... python3.10, python3),
// cached in the plugin data dir (`python_path`, which the selector itself reads and validates) so a session pays the discovery once. 8.4.12: the deleted
// ace_install_cli.py was the only writer of that file; without this a bare `python3` ran the helpers and failed where only python3.12 is on PATH.
import { readText, run, rm, writePrivate } from './fs'

export const NO_PYTHON = 'ACE ▼ no Python >= 3.10 found (the learn queue helper, the analyzers and the installer need it): install python3.10 or newer'
export const pythonFile = (root: string) => `${root}/python_path`

// null = none >= 3.10. root = the plugin data root (s.root). A cached path is validated before EVERY use (it exists; its `--version` is >= 3.10, asked once per
// path and load): a removed or downgraded interpreter is re-resolved through the selector, for every spawn kind. (A missing binary makes $.process.run THROW
// ENOENT, never exit 127, so the check has to come first.)
const OK = new Map<string, true>()
async function usable($: any, py: string): Promise<boolean> {
  if (py.startsWith('/') && !(await $.fs.exists(py).catch(() => false))) return false
  if (OK.has(py)) return true
  const r = await run($, [py, '--version'], { timeoutMs: 5000 })
  const m = /Python (\d+)\.(\d+)/.exec(`${r?.stdout ?? ''}${r?.stderr ?? ''}`)
  if (!r || (r.exitCode !== 0 && !m)) return false
  if (m && (Number(m[1]) < 3 || (Number(m[1]) === 3 && Number(m[2]) < 10))) return false
  OK.set(py, true)
  return true
}
export async function interpreter($: any, root: string): Promise<string | null> {
  const hit = (await readText($, pythonFile(root)))?.trim()
  if (hit && await usable($, hit)) return hit
  return refreshInterpreter($, root)
}
// Runs the selector (it validates the cached path and falls back to discovery, reading the SAME cache: CLAUDE_PLUGIN_DATA = root) and rewrites the cache.
// Doctor calls this: it also repairs a stale cache.
export async function refreshInterpreter($: any, root: string): Promise<string | null> {
  const r = await run($, [`${$.plugin.root}/scripts/ace-python`], { timeoutMs: 5000, env: { CLAUDE_PLUGIN_DATA: root } })
  const py = r && r.exitCode === 0 ? String(r.stdout ?? '').trim() : ''
  if (!py) { await rm($, pythonFile(root)).catch(() => undefined); return null }
  await writePrivate($, pythonFile(root), py + '\n').catch(() => undefined)
  OK.set(py, true)
  return py
}
