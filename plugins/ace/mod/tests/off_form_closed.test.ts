// Full steps OFF: the operation word after `Ran` comes from CLOSED tables only (lib/trace.ts OFF_PROGRAMS / OFF_SUBCOMMANDS): the program's base
// name when it is a known program (else `a command`), and a subcommand only from that program's fixed table, only as the token right after it.
// Never a flag value, a path, a branch, a file or a script name. The full form keeps today's family. Synthetic names only.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { buildTrace, toolRec } from '../lib/trace.ts'
import { pyDumps } from '../lib/pyjson.ts'

// [command, off-form action, words that must not leave]
const EX: [string, string, string[]][] = [
  ['aws --profile acme-prod s3 ls', 'Ran aws', ['acme-prod', 's3']],
  ['git add secret-customer-list.xlsx', 'Ran git add', ['secret-customer-list']],
  ['git checkout feature/acme-merger', 'Ran git checkout', ['acme-merger']],
  ['git grep hunter2', 'Ran git grep', ['hunter2']],
  ['python deploy_acme_prod.py', 'Ran python', ['deploy_acme_prod']],
  ['make deploy-prod', 'Ran make', ['deploy-prod']],
  ['gh --repo org/name pr', 'Ran gh', ['org/name', ' pr']],
  ['./deploy-acme.sh', 'Ran a command', ['deploy-acme']],
  ['cd /srv/acme && git push origin main', 'Ran cd', ['/srv/acme', 'push', 'origin']],
  ['GIT_DIR=/x git status', 'Ran a command', ['GIT_DIR', 'git status']],
]
const T = (tools: any[], fullSteps?: boolean) => buildTrace({ userPrompt: 'fix it', answer: 'a', playbookUsed: [], agentType: 'main', appliedLogIds: [], effort: 'normal', tools, fullSteps } as any).trace
const rec = (c: string, full: boolean) => toolRec('Bash', { command: c }, { stdout: 'ok', stderr: '', interrupted: false }, false, undefined, 0, 1, undefined, full)

for (const [cmd, want, words] of EX)
  for (const full of [true, false])
    test(`off form, records full=${full}: ${cmd} -> ${want}, none of its argument words`, () => {
      const t = T([rec(cmd, full)], false)
      const body = pyDumps(t)
      expect([t.trajectory[0].action, words.filter(w => body.includes(w))]).toEqual([want, []])
    })

test('full steps ON: the full form keeps today\'s family and command', () => {
  const t = T([rec('git add secret-customer-list.xlsx', true), rec('aws --profile acme-prod s3 ls', true)])
  expect(t.trajectory.map((s: any) => s.action)).toEqual(['git add secret-customer-list.xlsx :: git add secret-customer-list.xlsx', 'aws acme-prod s3 :: aws --profile acme-prod s3 ls'])
})
