// Review round (feat/show-receipt). A1 session end: the receipt drain runs LAST, at most 2 sends, raced against a ~4 s deadline (a hung transport never holds the exit).
// A2 only PENDING entries count toward the 200 bound (sent / dead tombstones do not block). A3 one bad id (0, -1, 2**60, 1.5, '7') is dropped, not the whole receipt.
// A5 a fractional number read back (PyFloat) in next_at / attempts / created_at is a number. A6 the drain is throttled (once per 60 s per load). A7 /ace-test falls back to the
// unmarked ace-cli search when the engine gate exits 3. B1 a re-deferral never overwrites the stored ORIGINAL answer. B2 a partial trace whose delayed dispatch fails gives the typed
// follow-up back to the queue. B3 token evidence sees the whole later answer (the 4000 cut is the self-eval's). B4 the session-end store (storeDeferred) clears the stored answer also when the gate is closed.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { PER_RUN } from '../io/receipt_queue.ts'
import * as C from '../lib/cohort.ts'
import { pyDumps } from '../lib/pyjson.ts'
import { CWD, HUMAN, PRJ, PROOT, ROOT, SDIR, SID, done, execRow, host, mainTask, quiet, settle, submit, until } from './helpers.ts'

const T0S = 1_800_000_000
const SWF = `${ROOT}/${C.switchFileFor('show-receipt.json', 'org_t', PRJ)}`
const ON = { [SWF]: JSON.stringify({ on: true, at: T0S, org: 'org_t', project: PRJ }) }
const DIR = `${ROOT}/show-receipts-v2`, SCRIPT = `${PROOT}/engine/show_receipt.js`
const R = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const sends = (h: any) => h.runs.filter((r: any) => r.argv[0] === 'node' && r.argv[1] === SCRIPT)
const entries = (h: any) => [...h.files.entries()].filter(([k]) => k.startsWith(DIR + '/') && /\.(json|sent|dead)$/.test(k)).map(([k, v]: any) => ({ k, e: JSON.parse(v) }))
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
const end = ($: any) => $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)
const seed = (n: number, o: any = {}) => ({ v: 1, retrieval_id: R(n), shown_log_ids: [n + 1], nothing_shown: false, origin: 'prompt', org: 'org_t', project: PRJ, state: 'pending', attempts: 0, next_at: 0, created_at: 1_800_000_000_000, ...o })
const put = (n: number, o: any = {}) => ({ [`${DIR}/${R(n)}.json`]: pyDumps(seed(n, o)) })
const mk = (o: any = {}) => host(o.on, { search: () => ({ stdout: S8 }), ...o.opts, files: { ...ON, ...(o.files ?? {}) } })
const withRid = (rid: string, n = 8) => { const d = JSON.parse(S8); return JSON.stringify({ ...d, retrieval_id: rid, similar_patterns: d.similar_patterns.slice(0, n) }) }

test('A1 session end: a hung transport does not hold the exit (deadline), and at most 2 receipts are sent', async ($, on) => {
  let hang = false
  const h = mk({ on, opts: { mockClock: true, receipt: () => hang ? new Promise<any>(() => {}) : { exitCode: 0 } } }); await start($)
  await quiet(h)  // the start's own detached work is done before the entries are seeded
  for (let n = 1; n <= 5; n++) h.put(`${DIR}/${R(n)}.json`, pyDumps(seed(n)))
  const before = sends(h).length
  await end($)
  expect(sends(h).length - before).toBeLessThanOrEqual(2)
  for (let n = 6; n <= 8; n++) h.put(`${DIR}/${R(n)}.json`, pyDumps(seed(n)))
  hang = true
  let ended = false
  const p = end($).then(() => { ended = true })
  await until('the hung session end returns once the mock clock passes its deadline', () => { void h.clock.advance(1000); return ended })
  expect(ended).toBe(true)
})
test('A2 sent markers do not count toward the 200 bound', async ($, on) => {
  const files: any = {}
  for (let n = 1; n <= 250; n++) files[`${DIR}/${R(n)}.sent`] = pyDumps(seed(n, { state: 'sent', sent_at: 1_800_000_000_000 }))  // 8.4.34: a sent entry is a .sent name
  const h = mk({ on, files }); await start($); await submit($)
  await until('a receipt send', () => sends(h).length >= 1)
  await quiet(h)
  expect(entries(h).some(x => x.e.retrieval_id === JSON.parse(S8).retrieval_id)).toBe(true)
})
test('A3 one bad id is dropped, the receipt keeps the good ones', async ($, on) => {
  const d = JSON.parse(S8), bad: any[] = [0, -1, 2 ** 60, 1.5, '7']
  const pats = d.similar_patterns.slice(0, 6).map((p: any, i: number) => ({ ...p, match_factors: { ...p.match_factors, retrieval_log_id: i < 5 ? bad[i] : 1234 } }))
  const h = mk({ on, opts: { search: () => ({ stdout: JSON.stringify({ ...d, similar_patterns: pats }) }) } }); await start($)
  await $.command.run({ command: 'ace-search', args: 'jq quoting in the statusline script', origin: { kind: 'composer' } } as any)
  await until('a receipt send', () => sends(h).length >= 1)
  expect(entries(h)[0]!.e.shown_log_ids).toEqual([1234])
})
test('A5 a fractional number read back (PyFloat) in next_at is a number: the entry is due and sent', async ($, on) => {
  const h = mk({ on, files: put(1, { next_at: 1000.5, attempts: 0, created_at: 1_800_000_000_000.5 }) }); await start($)
  await until('a receipt send', () => sends(h).length >= 1)
  await quiet(h)
  expect(sends(h).length).toBe(1)
})
test('A6 a burst of 50 deliveries causes one drain (exactly one send: the throttle holds the other 49)', async ($, on) => {
  let i = 0
  const h = mk({ on, opts: { search: () => ({ stdout: withRid(R(100 + i++), 3) }) } }); await start($)
  for (let k = 0; k < 50; k++) await submit($, `prompt number ${k} with a long enough text for a search`)
  await until('50 queued receipts', () => entries(h).length >= 50)
  await quiet(h)
  expect(sends(h).length).toBe(1)  // exactly one: the first prompt's drain finds one entry and sets the throttle, the other 49 wait; zero would be red
  expect(sends(h).length).toBeLessThanOrEqual(PER_RUN)  // and never more than one batch (receipt_queue.ts PER_RUN, line 17)
  expect(entries(h).length).toBe(50)
})
test('A7 /ace-test: the engine gate exits 3: the unmarked ace-cli search, named in the line', async ($, on) => {
  const cli = (argv: string[]) => argv.includes('--version') ? { stdout: '4.3.4\n' } : argv.includes('status') ? { stdout: JSON.stringify({ playbook: { total_patterns: 7 } }) } : undefined
  const h = host(on, { files: { [`${PROOT}/engine/search.js`]: '' }, cli, engine: () => ({ exitCode: 3, stderr: 'gate: core_missing' }), search: () => ({ stdout: S8 }) }); await start($)
  const t = (await $.command.run({ command: 'ace-test', args: '', origin: { kind: 'composer' } } as any)).text as string
  expect(t.split('\n')[2]).toMatch(/^\[3\/3\] search ✓ 8 result.*unmarked/)
  expect(h.searches().length).toBe(1)
})

// ---- B: deferred answers ----
const GC = '/home/u/.config/ace/config.json'
const ANN = (f: string) => ({ [`${ROOT}/${C.switchFileFor(f, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: T0S, org: 'org_t', project: PRJ }) })
const mkd = (o: any = {}) => ({ search: () => ({ stdout: S8 }), files: { ...(o.closed ? {} : ANN(C.PARTIAL_TRACES_FILE)), ...ANN(C.USER_MESSAGES_FILE), [GC]: JSON.stringify({ userMessages: true, partialTraces: !o.closed }), ...(o.files ?? {}) }, ...(o.opts ?? {}) })
const FILE = `${SDIR}/learn-deferred-answer.json`
const MARK = 'ORIGMARKER'
const bg = ($: any, running = true) => $.classic.Stop({ session_id: SID, background_tasks: running ? [{ type: 'subagent', status: 'running' }] : [] })
async function delegate($: any, h: any, orig: (ids: string[]) => string) { await mainTask($, h); const i: string[] = h.state()!.pattern_ids; await bg($); await done($, orig(i)); return i }
async function notifyAgain($: any, answer: string, running: boolean, turn = 't2') {
  const text = '<task-notification>agent finished</task-notification>'
  await submit($, text, 'task-notification'); await $.turn.start({ text, turnId: turn } as any)
  await $.tool.call({ tool: 'Bash', command: 'echo checked' } as any); await bg($, running)
  await $.turn.complete({ answer, durationMs: 5, isAborted: false, turnId: turn, reason: 'answer' } as any)
}
const modelSeen = (seen: string[]) => (e: any) => { seen.push(String(e.prompt)); return { isAnswered: true, text: 'ACE_REVIEW: 70% | 1m saved | ok\nACE_USED:' } }
test('B1 a re-deferral does not overwrite the stored ORIGINAL answer; the final self-eval sees it', async ($, on) => {
  const seen: string[] = []
  const h = host(on, mkd({ opts: { selfEval: true, model: modelSeen(seen) } })); await start($)
  await delegate($, h, () => `${MARK} first answer`)
  await notifyAgain($, 'second turn, delegating again', true, 't2')
  expect(h.files.get(FILE)).toContain(MARK)
  await notifyAgain($, 'finished', false, 't3'); await settle(h)
  expect(seen.some(p => p.includes(MARK))).toBe(true)
})
test('B2 a partial trace whose delayed dispatch fails gives the typed follow-up back to the queue', async ($, on) => {
  const h = host(on, mkd({ opts: { selfEval: true, learnExit: 1, queueExit: 1, model: modelSeen([]) } })); await start($)
  await delegate($, h, () => `${MARK} answer`)
  await submit($, 'GitHub CI is no gate for server releases')
  await until('the typed follow-up is back in the queue', () => [...h.files.keys()].some(k => /user-messages-queue/.test(k)))
  await quiet(h)
  expect([...h.files.keys()].some(k => k.endsWith('double-booked.json'))).toBe(false)
  expect([...h.files.keys()].some(k => /user-messages-queue/.test(k))).toBe(true)
})
test('B3 token evidence sees the whole later answer (the 4000 cut is the self-eval\'s)', async ($, on) => {
  const h = host(on, mkd()); await start($)
  const ids = await delegate($, h, () => `${MARK} first`)
  await notifyAgain($, 'x'.repeat(4500) + ' applied ' + ids.join(' '), false); await settle(h)
  expect(h.trace(h.learns()[0]!).applied_log_ids.length).toBeGreaterThan(0)
})
test('B4 session end with the partial gate closed: the stored answer does not linger', async ($, on) => {
  const h = host(on, mkd({ closed: true })); await start($)
  await delegate($, h, () => `${MARK} answer`)
  h.put(`${SDIR}/learn-inflight-main.lock`, '')  // a live learn keeps the session dir
  await end($)
  expect(h.files.has(FILE)).toBe(false)
})
