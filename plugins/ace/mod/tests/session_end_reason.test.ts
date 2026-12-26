// Every session end writes one text-free row with the host's reason (a known word, else 'unknown') and whether the folder is kept. The folder goes only on
// a reason that ends the conversation for good or moves it to another id (clear, logout, prompt_input_exit, resume) and on a HEADLESS `other` (a finished
// -p run: thousands a day would otherwise pile up for the 7-day sweep); it is kept on unload, on an interactive `other` (a restart keeps the id) and on an
// unknown word. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, HUMAN, PDIR, SDIR, SID, done, host, settle, submit } from './helpers.ts'

const REC = `${SDIR}/last-main-applied.json`, DOWN = `${SDIR}/pending-downvote.json`
const rowsOf = (h: any, ev: string) => h.rows().filter((r: any) => r.event === ev)
const end = ($: any, reason: string) => $.session.end({ reason, sessionId: SID, resume: {} } as any)
const folderKept = (h: any) => h.files.has(`${SDIR}/patterns-used-main.json`)

for (const [reason, word, kept, why] of [['clear', 'clear', false, undefined], ['resume', 'resume', false, undefined], ['logout', 'logout', false, undefined], ['prompt_input_exit', 'prompt_input_exit', false, undefined],
  ['other', 'other', true, 'reason'], ['unload', 'unload', true, 'reason'], ['frobnicate', 'unknown', true, 'reason']] as const)
  test(`session end ${reason}: one session_end row (reason ${word}, kept ${kept}, kept_why ${why}); the folder ${kept ? 'stays' : 'goes'}`, async ($, on) => {
    const h = host(on, { search: () => ({ stdout: S8 }) })
    await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
    await submit($)  // a task state on disk, no learn (no learn lock keeps the folder)
    await end($, reason)
    const r = rowsOf(h, 'session_end')
    expect(r.map((x: any) => [x.reason, x.kept, x.kept_why, x.session_id])).toEqual([[word, kept, why, SID]])
    expect(Object.keys(r[0]).every(k => ['timestamp', 'event', 'reason', 'kept', 'kept_why', 'had_folder', 'interactive', 'created_here', 'session_id', 'source', 'plugin_version'].includes(k))).toBe(true)
    expect(folderKept(h)).toBe(kept)
  })

test('a HEADLESS session end other (a finished -p run): kept false, the folder goes (pinned)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
  await submit($)
  await end($, 'other')
  expect(rowsOf(h, 'session_end').map((x: any) => [x.reason, x.kept, 'kept_why' in x])).toEqual([['other', false, false]])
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
  expect(JSON.parse(h.files.get(DOWN)!).task_session_id).toBe(JSON.parse(kept[REC]!).task_session_id)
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
  expect(rowsOf(h, 'session_end').map((r: any) => [r.reason, r.kept, r.had_folder, r.interactive, r.created_here])).toEqual([['prompt_input_exit', false, true, true, true]])
  expect(rowsOf(h, 'session_folder_removed').map((r: any) => [r.session_id, r.reason])).toEqual([[SID, 'prompt_input_exit']])
})
test('a HEADLESS other in a process that did NOT create the folder (a -p child resuming a live id) keeps it', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), files: { [`${SDIR}/mod-registered`]: '{}', [SEEN]: '' } })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
  await submit($)
  await end($, 'other')
  expect(rowsOf(h, 'session_end').map((r: any) => [r.reason, r.kept, r.kept_why, r.created_here])).toEqual([['other', true, 'not_created_here', false]])
  expect(folderKept(h)).toBe(true)
})
// round 11: the row says what happened, not the intent: a final end whose folder a fresh learn lock or an exception keeps says kept true and why
test('a final end while a learn lock is fresh: one session_end row kept true, kept_why busy; the folder stays, no session_folder_removed', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await submit($)
  h.put(`${SDIR}/learn-inflight-x.lock`, '')  // a detached learn still runs
  await end($, 'prompt_input_exit')
  expect(rowsOf(h, 'session_end').map((r: any) => [r.reason, r.kept, r.kept_why])).toEqual([['prompt_input_exit', true, 'busy']])
  expect([rowsOf(h, 'session_folder_removed').length, folderKept(h)]).toEqual([0, true])
})
test('a final end that runs into an exception before the removal: one session_end row kept true, kept_why error; the folder stays', async ($, on) => {
  let armed = false, boom = false
  const h = host(on, { search: () => ({ stdout: S8 }), clockThrow: () => boom && !(boom = false),  // one clock failure, right after the queued-prompt read
    afterRead: (p: string) => { if (armed && p === `${SDIR}/mod-pending-main.v2.json`) { armed = false; boom = true } } })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await submit($)
  h.put(`${SDIR}/mod-pending-main.v2.json`, '{}')
  armed = true
  await end($, 'prompt_input_exit')
  expect(rowsOf(h, 'session_end').map((r: any) => [r.reason, r.kept, r.kept_why])).toEqual([['prompt_input_exit', true, 'error']])
  expect([rowsOf(h, 'session_folder_removed').length, folderKept(h)]).toEqual([0, true])
})
test('the start-up sweep removes a seen marker with the same 7-day rule as the folders', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  h.put(`${PDIR}/seen-old-session`, '')
  h.advance(8 * 86_400_000)
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  expect([h.files.has(`${PDIR}/seen-old-session`), h.files.has(SEEN)]).toEqual([false, true])
})
