// The plugin's Python helpers as argv-only spawns (the interpreter io/python.ts resolves: scripts/ace-python, cached).
import { noteProcFailure } from '../io/life'
import { interpreter, refreshInterpreter, NO_PYTHON } from '../io/python'
import { dataRoot } from '../io/state'
import { cap } from '../io/cli'

export async function python($: any, script: string, args: string[], cwd: string, timeoutMs = 60_000): Promise<string> {
  const root = await dataRoot($)
  let py = await interpreter($, root)
  if (!py) return NO_PYTHON
  const argv = (p: string) => [p, `${$.plugin.root}/shared-hooks/${script}`, ...args]
  try {
    let r: any
    try { r = await $.process.run(argv(py), { cwd, timeoutMs }) } catch (err) {
      // a removed interpreter makes the spawn THROW (ENOENT); a pyenv shim without its version answers 127: re-resolve once either way
      if (!/ENOENT|no such file|not found|posix_spawn/i.test(String(err)) || !(py = (await refreshInterpreter($, root)) ?? '')) throw err
      r = await $.process.run(argv(py), { cwd, timeoutMs })
    }
    if (r.exitCode === 127 && (py = (await refreshInterpreter($, root)) ?? '')) r = await $.process.run(argv(py), { cwd, timeoutMs })
    const out = String(r.stdout ?? '').trim()
    return cap(r.exitCode === 0 ? out || '(no output)' : `exit ${r.exitCode}\n${out}\n${String(r.stderr ?? '').trim().slice(0, 500)}`)
  } catch (err) { noteProcFailure($, err); return `ACE ▼ python failed: ${String(err).slice(0, 200)}` }
}
