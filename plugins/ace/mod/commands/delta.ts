import { type Cmd, type Kit, confirm } from './kit'
import { cliIds } from '../context/index'
import { cleanDeep } from '../lib/clean'
export const delta: Cmd = { name: 'delta', md: 'ace-delta', description: 'Add, update or remove patterns (preview + confirm)', argumentHint: '<add|update|remove> <json>', bound: true }
export async function deltaCmd($: any, { c, args }: Kit): Promise<string> {
    const m = /^\s*(add|update|remove)\s+([\s\S]+)$/.exec(args)
    if (!m) return 'Usage: /ace-delta <add|update|remove> <bullets JSON>'
    let bullets: any
    try { bullets = JSON.parse(m[2]!) } catch { return 'ACE ▼ the bullets are not valid JSON' }
    const clean = cleanDeep(Array.isArray(bullets) ? bullets : [bullets])  // the typed text is redacted BEFORE anything is stored or sent
    if (!clean) return 'ACE ▼ delta not sent: its text could not be cleaned'
    const list = clean.value
    return confirm($, { label: `Send delta ${m[1]}`, kind: 'cli', argv: ['delta', m[1]!, '--stdin', '--json', ...cliIds(c)], stdin: JSON.stringify(list),
      preview: `delta ${m[1]}: ${list.length} bullet(s) for ${(c as any).projectId}; ${clean.hidden} values hidden\n${JSON.stringify(list, null, 2).slice(0, 4000)}` })
}
