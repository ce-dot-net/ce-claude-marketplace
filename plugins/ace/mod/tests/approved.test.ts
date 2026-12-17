// 8.2.0 `--approved` (Moshi/herdr: no button to press): a standalone `--approved` token runs a confirm command at once, like
// the band button; the preview prints the copy-paste line; the destructive pair (clear, cleanup) runs only on an identical waiting pending.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { stripApproved } from '../lib/approved.ts'
import { CWD, cliOf, host } from './helpers.ts'

const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
const run = async ($: any, name: string, args = '') => (await $.command.run({ command: `ace-${name}`, args, origin: { kind: "composer" } } as any)).text as string
const cliRuns = (h: any, sub: string) => h.runs.filter((r: any) => cliOf(r.argv)?.[0] === sub)
const ST = (a: string[]) => a[0] === 'status' ? { stdout: '{"playbook":{"total_patterns":3}}' } : undefined

test('stripApproved: only a standalone token at the end, the start or next to a flag', () => {
  expect(stripApproved('')).toEqual({ args: '', approved: false })
  expect(stripApproved('--approved')).toEqual({ args: '', approved: true })
  expect(stripApproved('always pin the CLI --approved')).toEqual({ args: 'always pin the CLI', approved: true })
  expect(stripApproved('hybrid light --approved')).toEqual({ args: 'hybrid light', approved: true })
  expect(stripApproved('--approved docs-only')).toEqual({ args: 'docs-only', approved: true })
  expect(stripApproved('--mode docs-only --approved --days-back 30')).toEqual({ args: '--mode docs-only --days-back 30', approved: true })
  expect(stripApproved('--mode docs-only --approved')).toEqual({ args: '--mode docs-only', approved: true })
  // prose around it: not a flag position, stays in the text
  expect(stripApproved('say use --approved here')).toEqual({ args: 'say use --approved here', approved: false })
  expect(stripApproved('use "--approved" flag')).toEqual({ args: 'use "--approved" flag', approved: false })
  expect(stripApproved('quote "x --approved"')).toEqual({ args: 'quote "x --approved"', approved: false })
  expect(stripApproved('--approved-not x')).toEqual({ args: '--approved-not x', approved: false })
  expect(stripApproved('a\nb --approved')).toEqual({ args: 'a\nb', approved: true })
})

for (const [name, args, sub] of [['delta', 'add [{"content":"c","section":"s"}]', 'delta'], ['learn', 'always pin the CLI', 'learn'],
  ['bootstrap', 'docs-only light', 'bootstrap'], ['tune', 'constitution-threshold=0.5', 'tune']] as const) {
  test(`${name} --approved: runs the action at once, no pending left, the token never reaches argv`, async ($, on) => {
    const h = host(on, { cli: a => ST(a) ?? (a[0] === sub ? { stdout: '{}' } : undefined) })
    await start($)
    const t = await run($, name, `${args} --approved`)
    expect(cliRuns(h, sub).length).toBe(1)
    expect(cliRuns(h, sub)[0].argv.some((a: string) => a.includes('--approved'))).toBe(false)
    expect(t).toContain('erledigt')
    expect(t).not.toContain('Noch nichts geändert')
  })
}

test('without --approved the preview prints the exact line to copy', async ($, on) => {
  const h = host(on)
  await start($)
  const t = await run($, 'learn', 'always pin the CLI')
  expect(t).toContain('Noch nichts geändert')
  expect(t).toContain('/ace-learn always pin the CLI --approved')
  expect(cliRuns(h, 'learn').length).toBe(0)
})

test('an --approved inside the learn text is lesson text, not the flag', async ($, on) => {
  const h = host(on)
  await start($)
  const t = await run($, 'learn', 'say use --approved here')
  expect(t).toContain('Noch nichts geändert')
  expect(cliRuns(h, 'learn').length).toBe(0)
  expect(h.pending().argv).toContain('--task=say use --approved here')
})

test('clear --approved without an identical pending waiting: preview only, nothing cleared', async ($, on) => {
  const h = host(on, { cli: ST })
  await start($)
  const t = await run($, 'clear', '--approved')
  expect(cliRuns(h, 'clear').length).toBe(0)
  expect(t).toContain('Clears ALL 3 patterns')
  expect(t).toContain('/ace-clear --approved')
  expect(t).toMatch(/erst die Vorschau/)
})

test('clear --approved after the identical preview waits: runs; and only once', async ($, on) => {
  const h = host(on, { cli: a => ST(a) ?? (a[0] === 'clear' ? { stdout: '{}' } : undefined) })
  await start($)
  await run($, 'clear')
  expect(cliRuns(h, 'clear').length).toBe(0)
  const t = await run($, 'clear', '--approved')
  expect(cliRuns(h, 'clear').length).toBe(1)
  expect(t).toContain('erledigt')
  await run($, 'clear', '--approved')  // the pending was consumed, and this run only re-previews
  expect(cliRuns(h, 'clear').length).toBe(1)
})

test('clear --approved when another (different) pending waits: not run', async ($, on) => {
  const h = host(on, { cli: ST })
  await start($)
  await run($, 'learn', 'something else')
  await run($, 'clear', '--approved')
  expect(cliRuns(h, 'clear').length).toBe(0)
  expect(cliRuns(h, 'learn').length).toBe(0)
})

test('cleanup --approved: the same rule (identical waiting pending), then rm runs', async ($, on) => {
  const f = `${CWD}/.claude/data/logs/ace-relevance.1.jsonl`
  const h = host(on, { files: { [f]: 'x\n' } })
  await start($)
  h.advance(8 * 86_400_000)
  const t0 = await run($, 'cleanup', '--approved')
  expect(h.files.has(f)).toBe(true)
  expect(t0).toMatch(/erst die Vorschau/)
  await run($, 'cleanup')
  expect(h.files.has(f)).toBe(true)
  const t = await run($, 'cleanup', '--approved')
  expect(h.files.has(f)).toBe(false)
  expect(t).toContain('erledigt')
})

test('a failed action is told as failed, the pending is gone', async ($, on) => {
  const h = host(on, { cli: a => a[0] === 'learn' ? { exitCode: 1, stderr: 'boom' } : undefined })
  await start($)
  const t = await run($, 'learn', 'lesson --approved')
  expect(t).toContain('fehlgeschlagen (exit 1)')
  expect(t).toContain('boom')
  expect(cliRuns(h, 'learn').length).toBe(1)
})

// 8.2.5: login and install run from --approved (tests/login_nobrowser.test.ts). 8.2.7: bind too, but only on the identical
// waiting preview (tests/rebind.test.ts); without one it is not run
test('--approved bind without a waiting preview is not run; the preview says to check it first', async ($, on) => {
  const h = host(on, { env: { ACE_AUTO_ADOPT: '0' }, files: { [`${CWD}/.git/config`]: '[core]\n' } })
  await start($)
  const t = await run($, 'configure', 'org_a prj_p --approved')
  expect(t).toMatch(/erst die Vorschau/)
  expect(h.files.has(`${CWD}/.ace/config.json`)).toBe(false)
  expect(h.runs.some((r: any) => cliOf(r.argv)?.[0] === 'init')).toBe(false)
})

// 8.4.12: `--approved` is the PERSON's confirmation: only their own Enter (composer) and the SDK host's turn (-p) carry it. Every other origin gets the
// preview / ask step and nothing runs, whatever the line says (a peer, a channel / Slack, the bridge, an observer, another plugin's $.command.run).
const ORIGINS: [string, any, boolean][] = [['composer', { kind: 'composer' }, true], ['sdk', { kind: 'sdk' }, true],
  ...['bridge', 'peer', 'peer-send-message', 'channel', 'slack-ping', 'observer', 'observer-activity', 'coordinator', 'projects-relay', 'task-notification', 'scheduled-trigger',
    'auto-continuation', 'unclassified'].map(k => [k, { kind: k }, false] as [string, any, boolean]),
  ['plugin', { kind: 'plugin', name: 'other' }, false], ['no origin', undefined, false]]
for (const [label, origin, runs] of ORIGINS) test(`--approved from origin ${label}: ${runs ? 'runs the action' : 'is the preview only, nothing runs'}`, async ($, on) => {
  const h = host(on, { cli: a => ST(a) ?? (a[0] === 'learn' ? { stdout: '{}' } : undefined) })
  await start($)
  const t = (await $.command.run({ command: 'ace-learn', args: 'always pin the CLI --approved', ...(origin ? { origin } : {}) } as any)).text as string
  expect(cliRuns(h, 'learn').length).toBe(runs ? 1 : 0)
  if (!runs) expect(t).toContain('Oder tippen: /ace-learn always pin the CLI --approved')
})
