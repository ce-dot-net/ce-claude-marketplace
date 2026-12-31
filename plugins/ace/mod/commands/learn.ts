import { type Cmd, type Kit, confirm } from './kit'
import { cliIds } from '../context/index'
import { cleanText } from '../lib/clean'
export const learn: Cmd = { name: 'learn', md: 'ace-learn', description: 'Send one lesson (preview + confirm)', argumentHint: '<lesson>', bound: true }
export async function learnCmd($: any, { c, args }: Kit): Promise<string> {
    const raw = args.trim()
    if (!raw) return 'Usage: /ace-learn <what was learned>'
    const clean = cleanText(raw)  // the typed lesson is redacted BEFORE anything is stored or sent
    if (!clean) return 'ACE ▼ lesson not sent: its text could not be cleaned'
    const t = clean.text
    return confirm($, { label: 'Send learning', kind: 'cli', argv: ['learn', `--task=${t.slice(0, 500)}`, `--output=${t}`, '--success', '--no-stream', '--no-git-context', '--json', ...cliIds(c)],
      preview: `Sends to ${(c as any).projectId} (${clean.hidden} values hidden):\n${t.slice(0, 2000)}` })
}
