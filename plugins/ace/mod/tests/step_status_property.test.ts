// Step status property test (mod chain): the frozen 8.4.8 lib/trace.ts (./frozen_848/trace.ts, the e192dfd6 blob with only its import
// paths rewritten; tests/test_frozen_848_guard.py checks it) and the current code give the SAME ToolRec (minus the `seen` mark), the SAME
// taskOutcome and the SAME trace (tool_input / tool_response included) except the trajectory step's added `status` key. Corpus: the
// shared task-outcome fixture (cases + 400 random) and every 6th of 3000 seeded random sequences (hook denials, interrupts, is_error results that
// start with a denial / interrupt phrase, exit codes, missing results, synthetic backfill steps without a result).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { CASES, RANDOM } from './fixtures/outcome_cases.ts'
import { buildTrace, offStep, recStatus, taskOutcome, toolRec } from '../lib/trace.ts'
import * as F from './frozen_848/trace.ts'

type Step = { args: any[] } | { synth: any }
const DENY = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file)."
const INTR = '[Request interrupted by user for tool use]'
const PERM = (t: string) => `Permission to use ${t} has been denied.`

// = outcome.test.ts rec(): a neutral fixture step -> the toolRec arguments the mod sees
function fixArgs(s: any, i: number): Step {
  const input: any = {}
  if (s.command !== undefined) input.command = s.command
  if (s.file_path !== undefined) input.file_path = s.file_path
  let res: any, isError = false, denied: string | undefined, text: string | undefined
  if (s.interrupted) res = { stdout: '', stderr: '', interrupted: true }
  else if (s.denied) denied = PERM(s.tool)
  else if (s.is_error && s.tool === 'Bash' && s.exit !== undefined) { isError = true; res = { stdout: '', stderr: s.stderr ?? '', interrupted: false }; text = `Exit code ${s.exit}\n${s.stderr ?? ''}` }
  else if (s.is_error) { isError = true; res = s.stderr || 'failed' }
  else if (s.tool === 'Bash') res = { stdout: s.stdout ?? '', stderr: s.stderr ?? '', interrupted: false, ...(s.exit !== undefined ? { exitCode: s.exit } : {}) }
  else if (s.tool === 'Edit' || s.tool === 'Write') res = { filePath: s.file_path }
  else res = { type: 'text' }
  return { args: [s.tool, input, res, isError, denied, i, i + 1, text] }
}

function rng(seed: number) { return () => { seed |= 0; seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 } }
const TOOLS = ['Bash', 'Bash', 'Bash', 'Edit', 'Write', 'Read', 'Grep', 'mcp__gh__create_issue', 'Task']
const CMDS = ['make', 'pytest -q', 'grep -rn x .', 'ls nope', 'rm -rf build', 'git push', 'echo hi', 'cat f | grep -c y', 'npm test', 'export API_KEY=sk-abc123def456 && deploy']
function randStep(r: () => number, i: number): Step {
  const pick = <T>(a: T[]) => a[Math.floor(r() * a.length)]!
  const tool = pick(TOOLS)
  if (r() < 0.08) return { synth: { tool: 'Edit', action: `edit src/f${i}.ts`, result: 'ok', failed: false, start_ms: 5, end_ms: 5 } }  // backfill_send git step
  const input = tool === 'Bash' ? { command: pick(CMDS) } : ['Edit', 'Write', 'Read'].includes(tool) ? { file_path: pick(['/p/a.ts', '/p/b.ts']), content: 'password=hunter2' } : { q: 'x' }
  const code = pick([0, 1, 2, 127])
  const res = pick<any>([undefined, 'ok', DENY, INTR, `Exit code ${code}\nx`, { stdout: 'o', stderr: 'e', interrupted: false }, { stdout: '', stderr: '', interrupted: true },
    { error: 'boom' }, { error: DENY }, { exitCode: code }, { filePath: '/p/a.ts' }, { stdout: 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789', stderr: '', interrupted: false }])
  const text = pick<any>([undefined, undefined, DENY, INTR, `Exit code ${code}\nx`, '<tool_use_error>nope</tool_use_error>', PERM(tool), DENY + '\nExit code 1'])
  const denied = r() < 0.15 ? PERM(tool) : undefined
  return { args: [tool, input, res, r() < 0.5, denied, i, i + 2, text, r() < 0.9] }
}

const corpus = (): Step[][] => {
  const out: Step[][] = [...CASES, ...RANDOM].map((c: any) => c.steps.map(fixArgs))
  const r = rng(848)
  // the whole seeded stream is drawn (so every kept sequence is the same one as before), every 6th of the 3000 is compared: 500 sequences
  // x ~4 steps still hit every tool x result shape x denial / interrupt / exit-code branch many times over (12 result shapes, 9 tools)
  for (let k = 0; k < 3000; k++) { const seq = Array.from({ length: Math.floor(r() * 9) }, (_, i) => randStep(r, i)); if (k % 6 === 0) out.push(seq) }
  return out
}
const recs = (seq: Step[], mk: (...a: any[]) => any) => seq.map(s => 'synth' in s ? { ...s.synth } : (mk as any)(...s.args))
// a step recorded with full steps off (toolRec full = false) holds the off form now (lib/trace.ts offStep, new on purpose): the frozen record is mapped the same way
// a call whose result is an object or a list (and that is not a denied call): its result line and its response come from named fields
// now, on purpose (lib/trace.ts resultView / the line view; mod/tests/result_fields.test.ts compares exactly those against the released
// line logic, cell by cell). Here such a step takes the current line and response, so everything else of it is still compared with 8.4.8.
const viewed = (s: any) => !!s?.args && !s.args[4] && !!s.args[2] && typeof s.args[2] === 'object'
const frozenRecs = (seq: Step[], cur?: any[]) => recs(seq, F.toolRec).map((r: any, i: number) => { const s: any = seq[i]; if (cur && viewed(s)) { r.result = cur[i].result; if ('output' in cur[i]) r.output = cur[i].output; else delete r.output }
  if (s.args?.[8] === false) [r.action, r.result] = offStep(r.tool, recStatus({ ...r, seen: true }), r.action, r.result); return r })
const noSeen = (r: any) => { const { seen, ...rest } = r; return rest }
const noStatus = (t: any) => ({ ...t, trajectory: t.trajectory.map((s: any) => { const { status, ...rest } = s; return rest }) })
const B = (fn: any, tools: any[], extra: any) => fn({ userPrompt: 'fix it', answer: 'done', playbookUsed: [], agentType: 'main', appliedLogIds: [], effort: 'normal', tools, ...extra }).trace

// about 20 s alone (every step is redacted twice); a loaded host needs more than the default 120 s
test('current == frozen 8.4.8 on ToolRec, taskOutcome and the whole trace, except the added status key', { timeoutMs: 600_000 }, () => {
  const seqs = corpus()
  expect([CASES.length + RANDOM.length, seqs.length]).toEqual([522, 1022])
  let steps = 0, withStatus = 0, capDiff = 0, capSame = 0, bad: any[] = []
  for (const seq of seqs) {
    const c = recs(seq, toolRec), f = frozenRecs(seq, c)
    if (JSON.stringify(c.map(noSeen)) !== JSON.stringify(f)) bad.push(['rec', seq])
    for (const rule of ['end-outcome-1', 'end-outcome-2'] as const)
      if (JSON.stringify(taskOutcome(c, rule)) !== JSON.stringify(seq.length ? F.taskOutcome(f, rule) : { ...F.taskOutcome(f, rule), success: undefined })) bad.push(['outcome', rule, seq])  // 8.4.16: no tool data -> no success key (frozen 8.4.8 said true)
    for (const extra of [{}, { fullSteps: false }, { hardCap: 3_000 }, { outcomeRule: 'end-outcome-1' }]) {
      const ct = B(buildTrace, recs(seq, toolRec), extra), ft = B(F.buildTrace, frozenRecs(seq, c), extra)
      for (const k of ['effort_level', 'effort_weight', 'render_path']) delete ft[k]  // the frozen 8.4.8 trace still sends these three; the current one does not (the server reads none of them)
      // full steps off: the off form of every step is new on purpose (lib/trace.ts offStep): the frozen labels are mapped the same way
      if ('fullSteps' in extra) ft.trajectory.forEach((x: any, i: number) => { if (!x._truncation_marker) [x.action, x.result] = offStep(x.tool, ct.trajectory[i]?.status, x.action, x.result) })
      if (!seq.length) delete ft.result.success  // 8.4.16: the frozen 8.4.8 trace says success true without tool data
      if (!ct.trajectory.every((x: any) => x._truncation_marker || typeof x.status === 'string')) bad.push(['step without status', extra, seq])
      const outc = (t: any) => JSON.stringify([t.result.success, t.result.failed_steps, t.result.denied_steps])
      if (outc(ct) !== outc(ft) && seq.length) bad.push(['trace outcome', extra, seq])
      // the hard byte cap counts the status bytes too (the cap is a hard bound), so near the cap the truncation itself may differ
      else if (JSON.stringify(noStatus(ct)) !== JSON.stringify(ft)) { if ('hardCap' in extra && (ct.metadata?.trace_truncated || ft.metadata?.trace_truncated)) capDiff++; else bad.push(['trace', extra, seq]) }
      else if ('hardCap' in extra) capSame++
    }
    seq.forEach((s, i) => {
      steps++
      const st = recStatus(c[i])
      if (st !== 'unknown') withStatus++
      // every toolRec ran after a result event (an empty one included): one of the four; a synthetic step (no result) is unknown
      if ('args' in s ? !(['ok', 'failed', 'interrupted', 'denied'] as any[]).includes(st) : st !== 'unknown') bad.push(['status', s, st])
      // the value is the 8.4.8 class: denied flag, else intr, else failed, else ok
      const r = c[i], want = r.denied ? 'denied' : r.intr ? 'interrupted' : r.failed ? 'failed' : 'ok'
      if (st !== 'unknown' && st !== want) bad.push(['value', s, st, want])
    })
    if (bad.length) break
  }
  expect(bad.slice(0, 2)).toEqual([])
  console.log(`step_status_property: ${seqs.length} sequences, ${steps} steps, ${withStatus} with status, hardCap 3000: ${capSame} identical, ${capDiff} truncated differently`)
  expect(steps > 3_500 && withStatus > 3_000).toBe(true)
})
