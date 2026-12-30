// What every model-free command gets: the core's binding, an argv-only CLI with the core's ids, the 60 KB cap,
// and the confirm step of the writing commands (a preview + one button in the band; nothing runs before the press).
import { type Ctx, classify, cliIds, problemLine, localState } from '../context/index'
import { cap, cliRun, type CliResult } from '../io/cli'
import { execExport, execPending } from '../io/pending'
import { releaseAuth } from '../io/auth'
import { dataRoot } from '../io/state'
import { cleanText } from '../lib/clean'
import type { AcePending } from '../types/index.d'

const PENDING = { plugin: 'ace', key: 'pending' } as const
export type Kit = { c: Ctx, args: string, cli: (argv: string[], o?: { stdin?: string, timeoutMs?: number }) => Promise<CliResult>, approved?: boolean, sess?: () => Promise<any>, shown?: (rid: unknown, logIds: unknown[], delivered: number) => Promise<void>, parts?: () => string }  // parts: /ace-doctor's line of this load's fired counters (io/parts.ts); 8.4.25: /ace-search reports what it displayed (the show receipt)
export type Cmd = { name: string, md?: string, description: string, argumentHint?: string, bound?: boolean }

export function kitCli($: any, c: Ctx) {
  return async (argv: string[], o: { stdin?: string, timeoutMs?: number } = {}) => {
    const r = await cliRun($, c as any, [...argv, ...cliIds(c)], { ...o, cwd: c.root })
    if (argv[0] === 'status' && r.exitCode === 0) await releaseAuth($, { root: await dataRoot($) })  // 8.4.2: status/doctor/test release a wrong hold by hand
    return r
  }
}
// A failed CLI run as one line: classified by exit code + stderr, never stdout.
export function failLine(r: CliResult): string {
  const st = classify(r.exitCode, r.stderr, !!r.spawnError, !!r.timeout)
  const detail = String(r.stderr ?? '').split('\n').find(l => l.trim())?.slice(0, 200) ?? ''
  return (problemLine(st) ?? `ACE ▼ error (exit ${r.exitCode})`) + (detail && st === 'server_error' ? `\n${detail}` : '')
}
export function unboundLine(c: Ctx) { return problemLine(localState(c) ?? 'unbound', c)! }
export function json(r: CliResult): any {
  try { return JSON.parse(r.stdout) } catch { return undefined }
}
export const CONFIRM_MARK = 'Nothing changed yet.'
export async function confirm($: any, p: NonNullable<AcePending>): Promise<string> {
  await $.state.set(PENDING, p)
  $.ui.log(`ace pending ${JSON.stringify({ label: p.label, kind: p.kind, argv: p.argv, report: p.report })}`, { to: 'debug' })
  return `${p.preview}\n\n${CONFIRM_MARK} Confirm with [${p.label}] above the prompt.`
}
// 8.2.0 `--approved`, the second half of confirm (runCommand calls it after every command, `before` = the pending that
// waited when the command began). A confirm text gets the exact line to type; with the token the action runs at once through the
// same executor as the button (io/pending.ts). clear and cleanup (destructive) run only when the IDENTICAL pending (label + argv) was
// already waiting; clean never runs from a typed line. 8.2.5: login and install run at once like their button
// (`band` = ui/band.ts bandAction, passed in by runCommand: the band owns the Load these rebind).
// 8.2.7 (deviates from the 8.2.0 design, for remote/mobile without a button): bind runs from a typed line too, but like
// clear only when the IDENTICAL bind preview (label + org + project + cwd + target file) was already waiting; never a freshly typed target.
const DESTRUCTIVE = ['clear', 'cleanup'], EXEC_KINDS = ['cli', 'exec', 'export'], BAND_KINDS = ['login', 'install']
const same = (a: any, b: any) => !!a && !!b && a.label === b.label && JSON.stringify(a.argv ?? null) === JSON.stringify(b.argv ?? null)
  && a.kind === b.kind && a.orgId === b.orgId && a.projectId === b.projectId && a.cwd === b.cwd && a.target === b.target
export async function approveOrHint($: any, k: Kit, cmd: Cmd, before: any, text: string, band?: (p: any) => Promise<string>): Promise<string> {
  if (!text.includes(CONFIRM_MARK)) return text
  const p: any = ((await $.state.get(PENDING)) as any).value
  if (!p) return text
  const line = `/${cmd.md} ${cleanText(k.args.trim())?.text ?? '[redacted]'}`.trim() + ' --approved'  // the person's words, cleaned: the hint never echoes a value
  if (!k.approved) return `${text}\nOr type: ${line}`
  if (band && BAND_KINDS.includes(p.kind)) return band(p)
  if (band && p.kind === 'bind') return same(before, p) ? band(p)
    : `${text}\n--approved binds only when exactly this preview is already waiting: check the preview first, then ${line} (or the button).`
  if (!EXEC_KINDS.includes(p.kind)) return `${text}\n--approved does not apply here: use the button [${p.label}] above the prompt.`
  if (DESTRUCTIVE.includes(cmd.name) && !same(before, p))
    return `${text}\n--approved deletes only when exactly this preview is already waiting: check the preview first, then ${line} (or the button).`
  await $.state.set(PENDING, null)
  const d = p.kind === 'export' ? await execExport($, k.c, p.path) : await execPending($, k.c, p)
  return d.out ? `${d.toast}\n${d.out}` : d.toast
}
export { cap }
export const oneLine = (t: unknown, n = 160) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, n)
export const patternLine = (p: any, i: number) => `${i + 1}. ${oneLine(p.content, 400)}\n   ${p.domain ?? '-'} · ${p.section ?? '-'} · reward ${p.cumulative_v15_reward ?? 0}`
    + (p.match_factors?.bandit_rank ?? p.bandit_rank ? ` · rank ${p.match_factors?.bandit_rank ?? p.bandit_rank}` : '')
export function patternLines(ps: any[]): string { return ps.map(patternLine).join('\n') }
