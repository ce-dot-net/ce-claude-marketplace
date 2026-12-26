// 8.4.5 vote surface, R1: the band row "[1] helpful [2] not helpful" above the prompt. It is another way to write the SAME pending
// vote file the phrase path writes (detect_source 'ui'); it is sent at once on its own feedback-only trace (io/vote.ts flushVote), as every vote.
// The row shows only for a fresh (< 6 h) previous main task that had injected ids, not yet voted, interactive, no survey, no question.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { VOTE_SCOPE_FILE, switchFileFor } from '../lib/cohort.ts'
import { CWD, PRJ, ROOT, SDIR, SID, done, host as baseHost, mainTask, st8a, submit, voteTrace } from './helpers.ts'
import { flushRejections } from '../handlers/prompt.ts'

declare const h: any
const host = (on: any, o: any = {}) => { on('ui.render', async (x: any, e: any, next: any) => { try { return await next(e) } catch (err) { if (!/no implementation for ui\.render/.test(String(err))) throw err; return h(x.ui.resolve(e).Box, null) } }); return baseHost(on, o) }
const BAND = (props: any = {}) => ({ plugin: 'ace', component: 'AbovePrompt', surface: 'terminal', props: { hasSurvey: false, isCollapsed: false, isWorking: false, bodyRows: 10, bodyColumns: 120, ...props } }) as any
const tick = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 2)) }
const start = ($: any, isInteractive = true) => $.session.start({ cwd: CWD, surface: null, isInteractive } as any)
const REC = `${SDIR}/last-main-applied.json`, LOCK = `${SDIR}/last-downvoted-task`, UP = `${SDIR}/pending-upvote.json`, DOWN = `${SDIR}/pending-downvote.json`
const TSID = 'task-1', RID = '11111111-2222-4333-8444-555555555555'
const seed = (hh: any, o: any = {}) => hh.put(REC, JSON.stringify({ task_session_id: TSID, applied_log_ids: [11, 12], at: hh.now() / 1000 - 60, answer_tail: 'it is fixed', retrieval_id: RID, ...o }))
const rowText = async (ui: any) => ((await ui.findAll({ type: 'Text' })) as any[]).map(t => t.text).join(' ')
const shown = async (ui: any) => /patterns used/.test(await rowText(ui))
const sent = async (hh: any) => { await hh.clock.advance(1); await flushRejections() }  // the detached cast-time send runs
const json = (hh: any, p: string) => JSON.parse(hh.wrote.get(p)!)  // the vote as written (it leaves at once: the file is gone after the send)
const CAP = { [`${ROOT}/${switchFileFor(VOTE_SCOPE_FILE, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }) }  // the server advertised vote_scope (8.4.5)
const capSearch = () => ({ stdout: JSON.stringify({ ...JSON.parse(S8), supports: ['vote_scope'] }) })  // a real answer decides the stored capability
const base = (o: any = {}) => ({ defaultArm: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1', ...(o.env ?? {}) }, ...o })

test('shown for a fresh record with ids, unvoted, interactive: the row and its two buttons with LETTER hotkeys u / d (never a bare digit: it would answer a menu typed into the composer)', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  const ui = await $.ui.mount(BAND())
  expect(await shown(ui)).toBe(true)
  const up = await ui.find({ key: 'vote-up' }), down = await ui.find({ key: 'vote-down' })
  expect([(up as any)?.props?.hotkey, (down as any)?.props?.hotkey]).toEqual(['u', 'd'])
  expect([(up as any)?.props?.label, (down as any)?.props?.label]).toEqual(['helpful', 'not helpful'])
  await ui.unmount()
})

const HIDDEN: [string, (hh: any, $: any) => any, any?][] = [
  ['voted already (the task lock)', hh => hh.put(LOCK, TSID)],
  ['stale record (> 6 h)', hh => hh.clock.advance(6 * 3600_000 + 1000)],
  ['no injected ids', hh => seed(hh, { applied_log_ids: [] })],
  ['a turn is running (isWorking): the row would target the previous task', () => {}, { isWorking: true }],
  ['a survey holds the band', () => {}, { hasSurvey: true }],
  ['the band is collapsed', () => {}, { isCollapsed: true }],
  ['the answer ends with a question', hh => seed(hh, { answer_tail: 'which file do you mean?' })],
  ['no record at all', hh => hh.files.delete(REC)],
  ['no task session id', hh => seed(hh, { task_session_id: null })],
]
for (const [name, mutate, props] of HIDDEN) test(`hidden: ${name}`, async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  const ui0 = await $.ui.mount(BAND()); expect(await shown(ui0)).toBe(true); await ui0.unmount()  // the same fixture shows the row: the mutation is what hides it
  await mutate(hh, $)
  const ui = await $.ui.mount(BAND(props))
  expect(await shown(ui)).toBe(false)
  await ui.unmount()
})

test('hidden: non-interactive session', async ($, on) => {
  const hh = host(on, base()); await start($, false); await tick(); seed(hh)
  const ui = await $.ui.mount(BAND())
  expect(await shown(ui)).toBe(false)
  await ui.unmount()
})

test('hidden: control arm (nothing was injected, nothing to vote on)', async ($, on) => {
  const hh = host(on, base({ defaultArm: false, env: { ACE_FEEDBACK_DOWNVOTE: '1', ACE_AB_CONTROL_PCT: '100' } })); await start($); await tick(); seed(hh)
  hh.put(`${SDIR}/render-arm.json`, JSON.stringify({ arm: 'control', controlPct: 100 }))
  const ui = await $.ui.mount(BAND())
  expect(await shown(ui)).toBe(false)
  await ui.unmount()
})

test('press 1: pending-upvote.json with ids + task id, detect_source ui, the task lock, a toast, and the row is gone', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  const ui = await $.ui.mount(BAND())
  await ui.press({ key: 'vote-up' }); await tick()
  const f = json(hh, UP)
  expect([f.applied_log_ids, f.task_session_id, f.detect_source, typeof f.at]).toEqual([[11, 12], TSID, 'ui', 'number'])
  expect(hh.files.get(LOCK)?.trim()).toBe(TSID)
  expect(hh.files.has(DOWN)).toBe(false)
  expect(hh.toasts.some((t: string) => /Vote noted/.test(t))).toBe(true)
  expect(await shown(await $.ui.mount(BAND()))).toBe(false)
  await ui.unmount()
})

test('press 2: pending-downvote.json; a second press is a no-op (one feedback per task)', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  const ui = await $.ui.mount(BAND())
  await ui.press({ key: 'vote-down' }); await tick()
  const f = json(hh, DOWN)
  expect([f.applied_log_ids, f.task_session_id, f.detect_source]).toEqual([[11, 12], TSID, 'ui'])
  const before = hh.wrote.get(DOWN)
  await ui.press({ key: 'vote-up' }).catch(() => undefined); await tick()  // the row is gone: nothing to press, nothing written
  expect(hh.wrote.has(UP)).toBe(false)
  expect(hh.wrote.get(DOWN)).toBe(before)
  await sent(hh)
  expect(hh.enqueued.length).toBe(1)
  await ui.unmount()
})

test('task A with ids -> row; task B without evidenced ids but injected patterns -> the row says "shown", never "used"; /ace-up votes on B (never on A)', async ($, on) => {
  const hh = host(on, base({ files: CAP, search: capSearch, noDedupe: true })); const { a } = st8a()
  await start($); await tick()
  await mainTask($, hh); await done($, 'applied ' + a)
  const ui = await $.ui.mount(BAND())
  expect(await shown(ui)).toBe(true)
  await mainTask($, hh); await done($, 'did something else'); await tick()   // B: no evidenced ids, patterns were injected
  const t = await rowText(ui)
  expect([/patterns shown/.test(t), /patterns used/.test(t)]).toEqual([true, false])
  expect(String((await $.command.run({ command: 'ace-up', args: '' })).text)).toMatch(/Vote noted/)
  expect(JSON.parse(hh.wrote.get(UP)!).task_session_id).toBe(JSON.parse(hh.files.get(REC)!).task_session_id)  // the record is B's
  await ui.unmount()
})

test('without the vote_scope capability: task B (injected, nothing evidenced) has no row and /ace-up votes on nothing (8.4.5 behaviour)', async ($, on) => {
  const hh = host(on, base()); const { a } = st8a()
  await start($); await tick()
  await mainTask($, hh); await done($, 'applied ' + a)
  const ui = await $.ui.mount(BAND())
  await mainTask($, hh); await done($, 'did something else'); await tick()
  expect(await rowText(ui)).not.toMatch(/patterns (shown|used)/)
  expect(String((await $.command.run({ command: 'ace-up', args: '' })).text)).toMatch(/nothing to vote on/i)
  await ui.unmount()
})

test('the real flow: press 1 after a task -> feedback {upvote, ids, detect_source ui} is sent at once; the next main trace carries none', async ($, on) => {
  const hh = host(on, base()); const { a, log } = st8a()
  await start($); await tick()
  await mainTask($, hh); await done($, 'applied ' + a)
  const ui = await $.ui.mount(BAND())
  expect(await shown(ui)).toBe(true)
  await ui.press({ key: 'vote-up' }); await tick(); await sent(hh)
  expect(voteTrace(hh).feedback).toEqual({ kind: 'upvote', applied_log_ids: [log], detect_source: 'ui' })
  await mainTask($, hh); await done($, 'did something else')
  expect(hh.trace(hh.learns()[1]!).feedback).toBeUndefined()
  await ui.unmount()
})

test('a downvote beats a waiting upvote of the same target at the session-end flush; no learn carries either', async ($, on) => {
  const hh = host(on, base()); const { a, log } = st8a()
  await start($); await tick()
  await mainTask($, hh); await done($, 'applied ' + a)
  hh.put(UP, JSON.stringify({ applied_log_ids: [log], at: hh.now() / 1000, task_session_id: null, detect_source: 'ui' }))
  hh.put(DOWN, JSON.stringify({ applied_log_ids: [log], at: hh.now() / 1000, task_session_id: null, detect_source: 'ui' }))
  await mainTask($, hh); await done($, 'next')
  expect(hh.trace(hh.learns()[1]!).feedback).toBeUndefined()
  await $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)
  expect(hh.enqueued.map((q: any) => JSON.parse(q.body).feedback)).toEqual([{ kind: 'downvote', applied_log_ids: [log], detect_source: 'ui' }])
})

test('does not displace the login band: not_logged_in shows its own row, no vote row', async ($, on) => {
  const hh = host(on, base({ cli: (a: string[]) => a[0] === 'status' ? { exitCode: 3, stderr: '' } : undefined })); await start($); await tick(); seed(hh)
  const ui = await $.ui.mount(BAND())
  expect(await ui.find({ key: 'login' })).toBeDefined()
  expect(await shown(ui)).toBe(false)
  await ui.unmount()
})

test('does not displace a pending confirm either', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  await $.command.run({ command: 'ace-clear', args: '', origin: { kind: "composer" } } as any)
  const ui = await $.ui.mount(BAND())
  expect(await ui.find({ key: 'confirm' })).toBeDefined()
  expect(await shown(ui)).toBe(false)
  await ui.unmount()
})

test('text-free: neither the vote files nor the row carry the answer or prompt text', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh, { answer_tail: 'SECRET-ANSWER-TEXT' })
  const ui = await $.ui.mount(BAND())
  expect(await rowText(ui)).not.toContain('SECRET')
  await ui.press({ key: 'vote-down' }); await tick()
  expect(hh.wrote.get(DOWN)).not.toContain('SECRET')
  await sent(hh)
  expect(hh.enqueued[0].body).not.toContain('SECRET')
  expect(hh.files.get(LOCK)).not.toContain('SECRET')
  await ui.unmount()
})

test('no digit hotkey anywhere in the row: a bare 1 / 2 typed into an empty composer is never intercepted', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  const ui = await $.ui.mount(BAND())
  const hot = ((await ui.findAll({ type: 'Button' })) as any[]).map(b => b.props?.hotkey)
  expect(hot.length).toBe(2)
  expect(hot.some(k => /^[0-9]$/.test(String(k)))).toBe(false)
  await ui.unmount()
})

test('same mount: after a press the row redraws away (no remount)', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  const ui = await $.ui.mount(BAND())
  expect(await ui.find({ key: 'vote-up' })).toBeDefined()
  await ui.press({ key: 'vote-up' }); await tick()
  expect(await ui.find({ key: 'vote-up' })).toBeUndefined()
  await ui.unmount()
})

test('stale target: the record changes (next task) after the row was drawn; the old press writes nothing', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  const ui = await $.ui.mount(BAND())
  seed(hh, { task_session_id: 'task-2', applied_log_ids: [21] })  // no redraw: the old closure still holds task-1
  await ui.press({ key: 'vote-up' }); await tick()
  expect(hh.wrote.has(UP) || hh.wrote.has(DOWN) || hh.files.has(LOCK)).toBe(false)
  await ui.unmount()
})

test('two concurrent producers (down + up castVote): exactly one pending file, one claim', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  await Promise.all([$.command.run({ command: 'ace-down', args: '' }), $.command.run({ command: 'ace-up', args: '' })])
  expect([hh.wrote.has(UP), hh.wrote.has(DOWN)].filter(Boolean).length).toBe(1)
})

test('a band press racing a phrase upvote: exactly one pending file', async ($, on) => {
  const hh = host(on, base({ env: { ACE_FEEDBACK_DOWNVOTE: '1', ACE_FEEDBACK_UPVOTE: '1' } })); await start($); await tick(); seed(hh)
  const ui = await $.ui.mount(BAND())
  await Promise.all([ui.press({ key: 'vote-down' }), submit($, 'Perfekt, danke!')]); await tick(); await hh.clock.advance(1); await flushRejections()
  expect([hh.wrote.has(UP), hh.wrote.has(DOWN)].filter(Boolean).length).toBe(1)
  await ui.unmount()
})
