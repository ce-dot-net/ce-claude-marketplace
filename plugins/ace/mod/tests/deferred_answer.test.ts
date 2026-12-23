// A task that DELEGATES (its main Stop is deferred while a subagent / workflow runs) used to lose its original answer: the learn at the notification turn saw only that turn's answer.
// PLAN: at the deferral the original answer (redacted like the trace, first 4000 code points) is stored locally (learn-deferred-answer.json, 0600, pyDumps) and read back at the
// learn: token evidence uses it (the tool records already stay with the task); the self-eval prompt gets original + notification, ORIGINAL first, the notification part cut first
// to fit 4000. A partial trace (a human prompt before the notification / session end) uses it instead of ''; the self-eval runs for the human-prompt path only (interactive).
// The execution row carries deferred: true (partial: true too for a partial trace); a normal task's row has neither key. Unreadable / corrupt file = the old behaviour.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { PRJ, ROOT, SDIR, SID, done, execRow, host, mainTask, settle, submit } from './helpers.ts'
import { PARTIAL_TRACES_FILE, USER_MESSAGES_FILE, switchFileFor } from '../lib/cohort.ts'
import { PRIVATE_WRITE_SH } from '../lib/sh.ts'

const ANN = (f: string) => ({ [`${ROOT}/${switchFileFor(f, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }) })
const GC = '/home/u/.config/ace/config.json'
const FILE = `${SDIR}/learn-deferred-answer.json`
const MARK = 'ORIGMARKER'
const mk = (o: any = {}) => ({ search: () => ({ stdout: S8 }), files: { ...ANN(PARTIAL_TRACES_FILE), ...ANN(USER_MESSAGES_FILE), [GC]: JSON.stringify({ userMessages: true, partialTraces: true }) }, ...o })
const bg = ($: any, running = true) => $.classic.Stop({ session_id: SID, background_tasks: running ? [{ type: 'subagent', status: 'running' }] : [] })
const ids = (h: any): string[] => h.state()!.pattern_ids
// the delegating task: its first Stop (answer = orig) is deferred
async function delegate($: any, h: any, orig: (ids: string[]) => string) { await mainTask($, h); const i = ids(h); await bg($); await done($, orig(i)); return i }
async function notify($: any, answer = 'all merged') {
  const text = '<task-notification>agent finished</task-notification>'
  await submit($, text, 'task-notification'); await $.turn.start({ text, turnId: 't2' } as any)
  await $.tool.call({ tool: 'Bash', command: 'echo checked' } as any); await bg($, false)
  await $.turn.complete({ answer, durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any)
}
const ORIG = (i: string[]) => `${MARK} applied ${i.join(' ')}`
const end = ($: any) => $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)

test('(a1) full path: the ORIGINAL answer names the lessons, the notification answer is silent: they count as used; row deferred: true, no partial key', async ($, on) => {
  const h = host(on, mk()); await delegate($, h, ORIG); await notify($); await settle(h)
  const t = h.trace(h.learns()[0]!)
  expect(t.applied_log_ids.length).toBeGreaterThan(0)
  const r = execRow(h)
  expect([r.deferred, 'partial' in r]).toEqual([true, false])
  expect(r.used_ids_count).toBeGreaterThan(0)
})
test('(a2) partial path (a human prompt before the notification): the stored original answer gives the token evidence; row partial + deferred', async ($, on) => {
  const h = host(on, mk()); await delegate($, h, ORIG)
  await submit($, 'GitHub CI is no gate for server releases'); await settle(h)
  const t = h.trace(h.learns()[0]!)
  expect([t.partial_deferred, t.applied_log_ids.length > 0]).toEqual([true, true])
  const r = execRow(h)
  expect([r.partial, r.deferred]).toEqual([true, true])
})
test('(a3) partial path at session end: the stored original answer gives the token evidence', async ($, on) => {
  const h = host(on, mk()); await $.session.start({ cwd: '/proj', surface: null, isInteractive: true } as any)
  await delegate($, h, ORIG); await end($); await settle(h)
  expect(h.trace(h.learns()[0]!).applied_log_ids.length).toBeGreaterThan(0)
})
test('(a4) partial path with a self-eval (interactive human prompt): the self-eval prompt carries the original answer', async ($, on) => {
  const seen: string[] = []
  const h = host(on, mk({ selfEval: true, model: (e: any) => { seen.push(String(e.prompt)); return { isAnswered: true, text: 'ACE_REVIEW: 70% | 1m saved | ok\nACE_USED:' } } }))
  await $.session.start({ cwd: '/proj', surface: null, isInteractive: true } as any)
  await delegate($, h, ORIG); await submit($, 'GitHub CI is no gate for server releases'); await settle(h)
  expect(seen.some(p => p.includes(MARK))).toBe(true)
})
const finalAnswer = (p: string) => /<final_answer>\n([\s\S]*)\n<\/final_answer>/.exec(p)![1]!
test('(b) self-eval: original first, the notification part is cut first to fit 4000; an original over 4000 leaves no room for it', async ($, on) => {
  for (const [origLen, wantNotif] of [[3900, true], [5000, false]] as const) {
    const seen: string[] = []
    const h = host(on, mk({ selfEval: true, model: (e: any) => { seen.push(String(e.prompt)); return { isAnswered: true, text: 'ACE_REVIEW: 70% | 1m saved | ok\nACE_USED:' } } }))
    await $.session.start({ cwd: '/proj', surface: null, isInteractive: true } as any)
    await delegate($, h, () => MARK + 'o'.repeat(origLen - MARK.length)); await notify($, 'NOTIF' + 'n'.repeat(600)); await settle(h)
    const fa = finalAnswer(seen.at(-1)!)
    expect([fa.length <= 4000, fa.startsWith(MARK), fa.includes('NOTIF')]).toEqual([true, true, wantNotif])
    if (wantNotif) expect(fa.indexOf(MARK + 'o'.repeat(origLen - MARK.length))).toBe(0)
    break  // one host per test (the harness registers hooks once); the second case is its own test below
  }
})
test('(b2) an original answer over 4000: no room left for the notification part', async ($, on) => {
  const seen: string[] = []
  const h = host(on, mk({ selfEval: true, model: (e: any) => { seen.push(String(e.prompt)); return { isAnswered: true, text: 'ACE_REVIEW: 70% | 1m saved | ok\nACE_USED:' } } }))
  await $.session.start({ cwd: '/proj', surface: null, isInteractive: true } as any)
  await delegate($, h, () => MARK + 'o'.repeat(5000)); await notify($, 'NOTIF' + 'n'.repeat(600)); await settle(h)
  const fa = finalAnswer(seen.at(-1)!)
  expect([fa.length <= 4000, fa.startsWith(MARK), fa.includes('NOTIF')]).toEqual([true, true, false])
})
test('(c) the stored file: redacted, bounded, private write, removed once learned', async ($, on) => {
  const SECRET = 'sk-ant-api03-SECRETSECRET1234567890abcdef'
  const h = host(on, mk()); await delegate($, h, () => `${MARK} ${SECRET} ` + 'x'.repeat(9000))
  const raw = h.files.get(FILE)!
  expect(raw).toBeDefined()
  expect(raw).not.toContain('SECRETSECRET')
  expect(raw).toContain(MARK)
  expect(raw.length).toBeLessThan(4600)
  expect(h.runs.some((r: any) => r.argv[0] === '/bin/sh' && r.argv[2] === PRIVATE_WRITE_SH && r.argv[4] === FILE)).toBe(true)
  await notify($); await settle(h)
  expect(h.files.has(FILE)).toBe(false)
})
test('(d) an unreadable / corrupt stored file: the old behaviour, no crash, still one learn', async ($, on) => {
  const h = host(on, mk()); await delegate($, h, ORIG)
  h.put(FILE, '{not json')
  await notify($); await settle(h)
  expect(h.learns().length).toBe(1)
  expect(h.trace(h.learns()[0]!).applied_log_ids).toEqual([])
  expect(execRow(h).deferred).toBe(true)
})
test('(e) a normal task: no deferred and no partial key on its execution row', async ($, on) => {
  const h = host(on, mk()); await mainTask($, h); await done($); await settle(h)
  const r = execRow(h)
  expect(['deferred' in r, 'partial' in r]).toEqual([false, false])
})
test('(f) the stored answer is in no trace and no log row (the traces carry what they carried before)', async ($, on) => {
  const h = host(on, mk()); await delegate($, h, ORIG); await notify($); await settle(h)
  expect(JSON.stringify(h.trace(h.learns()[0]!))).not.toContain(MARK)
  expect(JSON.stringify(h.rows())).not.toContain(MARK)
  const h2 = host(on, mk())
  void h2
})
