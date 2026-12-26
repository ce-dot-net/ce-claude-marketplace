// Every session end writes one text-free row with the host's reason (a known word, else 'unknown') and whether the folder is kept. The folder goes only on
// a reason that ends the conversation for good or moves it to another id (clear, logout, prompt_input_exit, resume) and on a HEADLESS `other` (a finished
// -p run: thousands a day would otherwise pile up for the 7-day sweep); it is kept on unload, on an interactive `other` (a restart keeps the id) and on an
// unknown word. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, HUMAN, PDIR, ROOT, SDIR, SID, done, host, settle, submit } from './helpers.ts'
import { sessionEnd } from '../handlers/session.ts'
import { newLoad } from '../io/state.ts'

const REC = `${SDIR}/last-main-applied.json`, DOWN = `${SDIR}/pending-downvote.json`
const rowsOf = (h: any, ev: string) => h.rows().filter((r: any) => r.event === ev)
const end = ($: any, reason: string) => $.session.end({ reason, sessionId: SID, resume: {} } as any)
const folderKept = (h: any) => h.files.has(`${SDIR}/patterns-used-main.json`)

for (const [reason, word, kept, why] of [['clear', 'clear', false, undefined], ['resume', 'resume', false, undefined], ['logout', 'logout', false, undefined], ['prompt_input_exit', 'prompt_input_exit', false, undefined],
  ['other', 'other', true, 'reason'], ['unload', 'unload', true, 'reason'], ['frobnicate', 'unknown', true, 'reason']] as const)
  test(`session end ${reason}: one session_end row first (reason ${word}, will_remove ${!kept}, kept_why ${why}); the folder ${kept ? 'stays' : 'goes'}`, async ($, on) => {
    const h = host(on, { search: () => ({ stdout: S8 }) })
    await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
    await submit($)  // a task state on disk, no learn (no learn lock keeps the folder)
    await end($, reason)
    const r = rowsOf(h, 'session_end')
    expect(r.map((x: any) => [x.reason, x.will_remove, x.kept_why, 'kept' in x, x.session_id])).toEqual([[word, !kept, why, false, SID]])
    expect(Object.keys(r[0]).every(k => ['timestamp', 'event', 'reason', 'will_remove', 'kept_why', 'had_folder', 'interactive', 'created_here', 'session_id', 'source', 'plugin_version'].includes(k))).toBe(true)
    expect(folderKept(h)).toBe(kept)
  })

test('a HEADLESS session end other (a finished -p run): kept false, the folder goes (pinned)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
  await submit($)
  await end($, 'other')
  expect(rowsOf(h, 'session_end').map((x: any) => [x.reason, x.will_remove, 'kept_why' in x])).toEqual([['other', true, false]])
  expect(folderKept(h)).toBe(false)
})

let kept: Record<string, string> = {}
test('an interactive other part 1: the vote target survives the end (the session steps ran as before)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1' } })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await submit($); await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($, 'done, following ctx-3000000000-ab00'); await settle(h)
  for (const k of [...h.files.keys()]) if (/learn-inflight-.*\.lock$/.test(k)) h.files.delete(k)  // the detached learn child is done (it releases its lock)
  await end($, 'other')
  expect(h.files.has(REC)).toBe(true)
  kept = Object.fromEntries(h.files)
})
test('an interactive other part 2: the process restarted under the same id; a typed reaction casts on the surviving target', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), files: kept, env: { ACE_FEEDBACK_DOWNVOTE: '1' } })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  expect((await $.command.run({ command: 'ace-down', args: '' })).text).toMatch(/Vote noted/)
  expect(JSON.parse(h.wrote.get(DOWN)!).task_session_id).toBe(JSON.parse(kept[REC]!).task_session_id)  // as written (it was sent at once)
})

// ---------- the folder's life leaves rows: who created it, whether it existed, whether this end removed it ----------
const SEEN = `${PDIR}/seen-${SID}`
test('a fresh session creates its folder: session_folder_created first true, and the seen marker (outside the folder) is written', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  expect(rowsOf(h, 'session_folder_created').map((r: any) => [r.session_id, r.first])).toEqual([[SID, true]])
  expect([h.files.get(SEEN), [...h.files.keys()].some(k => k.startsWith(SDIR + '/'))]).toEqual(['', true])
})
test('a folder removed under a LIVE session: the next hook writes session_folder_created first false (the event we are hunting)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await submit($)
  for (const k of [...h.files.keys()]) if (k.startsWith(SDIR + '/')) h.files.delete(k)  // removed by something while the conversation goes on
  await submit($, 'ok')
  expect(rowsOf(h, 'session_folder_created').map((r: any) => r.first)).toEqual([true, false])
})
test('the session_end row says whether the folder existed, whether this end removed it, and what tells the process apart (interactive, created here)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await submit($)
  await end($, 'prompt_input_exit')
  expect(rowsOf(h, 'session_end').map((r: any) => [r.reason, r.will_remove, r.had_folder, r.interactive, r.created_here])).toEqual([['prompt_input_exit', true, true, true, true]])
  expect(rowsOf(h, 'session_folder_removed').map((r: any) => [r.session_id, r.reason])).toEqual([[SID, 'prompt_input_exit']])
  expect(rowsOf(h, 'session_folder_kept').length).toBe(0)
  const ev = h.rows().map((r: any) => r.event)
  expect(ev.indexOf('session_end') < ev.indexOf('session_folder_removed')).toBe(true)  // the end row first: it survives a host that cuts the handler short
})
test('a HEADLESS other in a process that did NOT create the folder (a -p child resuming a live id) keeps it', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), files: { [`${SDIR}/mod-registered`]: '{}', [SEEN]: '' } })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
  await submit($)
  await end($, 'other')
  expect(rowsOf(h, 'session_end').map((r: any) => [r.reason, r.will_remove, r.kept_why, r.created_here])).toEqual([['other', false, 'not_created_here', false]])
  expect(rowsOf(h, 'session_folder_removed').length + rowsOf(h, 'session_folder_kept').length).toBe(0)  // no outcome row when nothing was to be removed
  expect(folderKept(h)).toBe(true)
})
// the session_end row is the intent (first, before any step the host can cut short); a final end's outcome is its own row, exactly one:
// session_folder_removed (rm exit 0) or session_folder_kept with why busy (fresh learn lock), error (exception before the removal), rm_failed
const outcome = (h: any) => [rowsOf(h, 'session_end').map((r: any) => [r.reason, r.will_remove, 'kept_why' in r]), rowsOf(h, 'session_folder_kept').map((r: any) => r.why), rowsOf(h, 'session_folder_removed').length]
test('a final end while a learn lock is fresh: session_end will_remove true, then session_folder_kept busy; the folder stays', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await submit($)
  h.put(`${SDIR}/learn-inflight-x.lock`, '')  // a detached learn still runs
  await end($, 'prompt_input_exit')
  expect(outcome(h)).toEqual([[['prompt_input_exit', true, false]], ['busy'], 0])
  expect(folderKept(h)).toBe(true)
})
test('a final end that runs into an exception before the removal: session_end will_remove true, then session_folder_kept error; the folder stays', async ($, on) => {
  let armed = false, boom = false
  const h = host(on, { search: () => ({ stdout: S8 }), clockThrow: () => boom && !(boom = false),  // one clock failure, right after the queued-prompt read
    afterRead: (p: string) => { if (armed && p === `${SDIR}/mod-pending-main.v2.json`) { armed = false; boom = true } } })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await submit($)
  h.put(`${SDIR}/mod-pending-main.v2.json`, '{}')
  armed = true
  await end($, 'prompt_input_exit')
  expect(outcome(h)).toEqual([[['prompt_input_exit', true, false]], ['error'], 0])
  expect(folderKept(h)).toBe(true)
})
test('a final end whose rm fails: session_end will_remove true, then session_folder_kept rm_failed, no session_folder_removed', async ($, on) => {
  const pyThrow: string[] = []
  const h = host(on, { search: () => ({ stdout: S8 }), pyThrow })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await submit($)
  pyThrow.push('rm')  // from here every rm spawn fails
  await end($, 'prompt_input_exit')
  expect(outcome(h)).toEqual([[['prompt_input_exit', true, false]], ['rm_failed'], 0])
  expect(folderKept(h)).toBe(true)
})
test('the start-up sweep removes a seen marker with the same 7-day rule as the folders', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  h.put(`${PDIR}/seen-old-session`, '')
  h.advance(8 * 86_400_000)
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  expect([h.files.has(`${PDIR}/seen-old-session`), h.files.has(SEEN)]).toEqual([false, true])
})

// a pending vote in a folder a final end removes: its vote_dropped folder_removed row is written only once the rm exited 0
const VOTE = JSON.stringify({ applied_log_ids: [7], at: 1_800_000_000, task_session_id: 'task-0', reaction_id: 'r-1', path: 'phrase', detect_source: 'phrase' })
test('a final end whose rm fails: session_folder_kept rm_failed and NO vote_dropped folder_removed; the pending vote file stays', async ($, on) => {
  const pyThrow: string[] = []
  const h = host(on, { search: () => ({ stdout: S8 }), pyThrow, queueExit: 1, mvFail: (argv: string[]) => String(argv[3]).includes('/unsent-vote-') })  // the flush cannot hand it over and the project dir refuses it: it is left in the folder
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await submit($)
  h.put(`${SDIR}/pending-downvote.json`, VOTE)
  pyThrow.push('rm')
  await end($, 'prompt_input_exit')
  expect([rowsOf(h, 'session_folder_kept').map((r: any) => r.why), rowsOf(h, 'vote_dropped').length, rowsOf(h, 'vote_parked').map((r: any) => r.where), h.files.has(`${SDIR}/pending-downvote.json`)]).toEqual([['rm_failed'], 0, ['slot'], true])
})
test('a final end whose rm succeeds: vote_dropped folder_removed after session_end and before session_folder_removed', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), queueExit: 1, mvFail: (argv: string[]) => String(argv[3]).includes('/unsent-vote-') })  // left in the folder (see above)
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await submit($)
  h.put(`${SDIR}/pending-downvote.json`, VOTE)
  await end($, 'prompt_input_exit')
  const ev = h.rows().map((r: any) => r.event === 'vote_dropped' ? `vote_dropped:${r.reason}` : r.event).filter((x: string) => ['session_end', 'vote_dropped:folder_removed', 'session_folder_removed'].includes(x))
  expect(ev).toEqual(['session_end', 'vote_dropped:folder_removed', 'session_folder_removed'])
})
// the handler called directly with a lenient fake `$` (every call resolves; rows are the shell appends' stdin) and a pending learn whose abort throws
test('a throwing abort of a pending learn: the outcome row (session_folder_kept error) is still written and next(e) still runs', async () => {
  const rows: any[] = []
  const deep: any = new Proxy(async () => undefined, { get: () => deep, apply: async () => undefined })
  const $: any = new Proxy({}, { get: (_t, k) => k === 'clock' ? { now: async () => 1_800_000_000_000, after: (_ms: number, cb: () => void) => { cb(); return { cancel() {} } } }
    : k === 'process' ? { run: async (argv: string[], init: any = {}) => { if (argv[0] === '/bin/sh' && init.stdin) for (const l of String(init.stdin).split('\n')) if (l.trim()) rows.push(JSON.parse(l)); return { exitCode: 0, stdout: '', stderr: '' } } }
    : k === 'fs' ? { exists: async () => true, read: async (p: string) => { throw new Error('ENOENT: ' + p) }, list: async () => [], stat: async () => { throw new Error('ENOENT') }, write: async () => undefined }
    : k === 'env' ? { get: async () => undefined } : deep })
  const L = newLoad()
  L.sess = { sessionId: SID, root: ROOT, pdir: PDIR, sdir: SDIR, logs: `${CWD}/.claude/data/logs`, logRoot: CWD, clientId: 'claude-code-plugin/8.4.29', extraPrefixes: [], minChars: 12 } as any
  L.pendingLearns.add({ ctl: { abort() { throw new Error('abort failed') } }, flush: async () => true } as any)
  const r = await sessionEnd($, L, { reason: 'prompt_input_exit', sessionId: SID, resume: {} } as any, (async () => 'next-ran') as any)
  expect(r).toBe('next-ran')
  expect(rows.filter(x => x.event === 'session_folder_kept').map(x => x.why)).toEqual(['error'])
})
