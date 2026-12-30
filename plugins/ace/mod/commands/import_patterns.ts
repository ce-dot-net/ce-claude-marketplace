import { type Cmd, type Kit, confirm } from './kit'
import { cliIds } from '../context/index'
import { insideRoot } from './paths'
import { cleanDeep } from '../lib/clean'
export const importPatterns: Cmd = { name: 'import-patterns', md: 'ace-import-patterns', description: 'Import a playbook JSON (preview + confirm)', argumentHint: '<file>', bound: true }
export async function importPatternsCmd($: any, { c, args }: Kit): Promise<string> {
    const f = args.trim()
    if (!f) return 'Usage: /ace-import-patterns <file>'
    const chk = await insideRoot($, c.root, f)  // never read (and upload) a file outside the repo
    if (!chk.ok) return `ACE ▼ import refused: ${chk.why}`
    const path = chk.abs
    let pb: any
    try { pb = JSON.parse(await $.fs.read(path)) } catch { return `ACE ▼ ${path} is not a readable JSON file` }
    const clean = cleanDeep(pb)  // every entry redacted BEFORE the program sees it: it gets the cleaned playbook on stdin, never the file
    if (!clean) return 'ACE ▼ import refused: the file\'s text could not be cleaned'
    pb = clean.value
    const secs = pb?.playbook ?? pb
    const n = secs && typeof secs === 'object' ? Object.values(secs).reduce((a: number, v: any) => a + (Array.isArray(v) ? v.length : 0), 0) : 0
    return confirm($, { label: 'Start import', kind: 'cli', argv: ['import', '--stdin', ...cliIds(c)], stdin: JSON.stringify(pb),
      preview: `Imports ${n} patterns from ${path} into ${(c as any).projectId}; ${clean.hidden} values hidden` })
}
