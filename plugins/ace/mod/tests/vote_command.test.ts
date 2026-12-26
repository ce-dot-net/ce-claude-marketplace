// 8.4.5 vote surface, R2: /ace-up and /ace-down. The same castVote as the band (io/vote.ts): the same pending vote file with detect_source 'ui'.
// Registered immediate (they run while Claude works), model-free, no task: the prompt hook neither searches nor injects for them.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { VOTE_SCOPE_FILE, switchFileFor } from '../lib/cohort.ts'
import { CWD, PRJ, ROOT, SDIR, cmd, done, host as baseHost, floorHost, isFloorLoadError, probeSessionInfo, mainTask, st8a, submit, voteTrace } from './helpers.ts'
import { flushRejections } from '../handlers/prompt.ts'
import { isNoTaskCommand } from '../lib/text.ts'

declare const h: any
const host = (on: any, o: any = {}) => { on('ui.render', async (x: any, e: any, next: any) => { try { return await next(e) } catch (err) { if (!/no implementation for ui\.render/.test(String(err))) throw err; return h(x.ui.resolve(e).Box, null) } }); return baseHost(on, o) }
const BAND = { plugin: 'ace', component: 'AbovePrompt', surface: 'terminal', props: { hasSurvey: false, isCollapsed: false, isWorking: false, bodyRows: 10, bodyColumns: 120 } } as any
const tick = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 2)) }
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
const REC = `${SDIR}/last-main-applied.json`, LOCK = `${SDIR}/last-downvoted-task`, UP = `${SDIR}/pending-upvote.json`, DOWN = `${SDIR}/pending-downvote.json`
const TSID = 'task-1'
const seed = (hh: any, o: any = {}) => hh.put(REC, JSON.stringify({ task_session_id: TSID, applied_log_ids: [11, 12], at: hh.now() / 1000 - 60, answer_tail: 'SECRET-ANSWER', retrieval_id: null, ...o }))
const CAPF = `${ROOT}/${switchFileFor(VOTE_SCOPE_FILE, 'org_t', PRJ)}`  // the server advertised vote_scope (8.4.5)
const CAP = { [CAPF]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }) }
const capSearch = () => ({ stdout: JSON.stringify({ ...JSON.parse(S8), supports: ['vote_scope'] }) })  // a real answer decides the stored capability
const base = (o: any = {}) => ({ defaultArm: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1' }, ...o })
const run = async ($: any, name: string) => (await $.command.run({ command: name, args: '' })).text as string

test('the floor probe matches only the exact floor load error', async () => {
  const L = 'test: hooks module did not load: /t/test/hooks/register.js:3: "session.info" is not an event; $ is always spelled $.noun.event(...) at the call site, on is always on("<event>", hook), and next.to always next.to(e, "<tier>")'
  expect([isFloorLoadError(''), isFloorLoadError('  \n '), isFloorLoadError(L), isFloorLoadError('HooksError: ' + L + '\n' + L)]).toEqual([false, false, true, true])
  expect([isFloorLoadError(L + ' extra'), isFloorLoadError(L + '\nother'), isFloorLoadError(L.replace('session.info', 'session.usage')), isFloorLoadError('boom')]).toEqual([false, false, false, false])
})

test('host probe: does Claude Code have session.info (2.1.311 does not)', async ($, on) => { await probeSessionInfo($, on) })

test('both commands are registered, immediate, with short aliases', async ($, on) => {
  const hh = host(on, base()); await start($); await tick()
  expect(hh.registered.filter((n: string) => ['ace', 'ace-up', 'ace-down'].includes(n))).toEqual(['ace', 'ace-up', 'ace-down'])
  const spec = (n: string) => hh.regSpecs.find((s: any) => s.name === n)
  expect([spec('ace-up').immediate, spec('ace-down').immediate]).toEqual([true, true])
  // Claude Code 2.1.311 (the floor, see helpers.ts) drops spec aliases: there they come back undefined; everywhere else they must arrive
  expect([spec('ace-up').aliases, spec('ace-down').aliases]).toEqual(floorHost() ? [undefined, undefined] : [['aup'], ['adown']])
})

test('an alias the engine refuses: the primary name is still registered (no alias)', async ($, on) => {
  const hh = host(on, base({ refuseAliases: true })); await start($); await tick()
  expect(hh.registered.filter((n: string) => ['ace', 'ace-up', 'ace-down'].includes(n))).toEqual(['ace', 'ace-up', 'ace-down'])
  expect(hh.regSpecs.filter((s: any) => ['ace-up', 'ace-down'].includes(s.name)).every((s: any) => !s.aliases && s.immediate === true)).toBe(true)
})

test('/ace-up writes the pending upvote like the band: ids, task id, detect_source ui, the lock; a one-line answer', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  const t = await run($, 'ace-up')
  expect(t).toMatch(/Vote noted.*last (completed )?answer/)  // the rule: a command acts on the last COMPLETED answer (the record changes at Stop)
  const f = JSON.parse(hh.wrote.get(UP)!)
  expect([f.applied_log_ids, f.task_session_id, f.detect_source]).toEqual([[11, 12], TSID, 'ui'])
  expect(hh.files.get(LOCK)?.trim()).toBe(TSID)
  expect(hh.wrote.has(DOWN)).toBe(false)
})

test('/ace-down writes the pending downvote; a second vote on the task is refused', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  expect(await run($, 'ace-down')).toMatch(/Vote noted/)
  expect(JSON.parse(hh.wrote.get(DOWN)!).detect_source).toBe('ui')
  const again = await run($, 'ace-up')
  expect(again).toMatch(/already/i)
  expect(hh.wrote.has(UP)).toBe(false)
})

test('the command and the band press write the SAME file (one castVote)', async ($, on) => {
  const a = host(on, base()); await start($); await tick(); seed(a)
  await run($, 'ace-down')
  const viaCommand = a.wrote.get(DOWN)
  a.files.delete(LOCK); a.files.delete(`${SDIR}/vote-claim-${TSID}`)
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'vote-down' }); await tick()
  const local = (t: string | undefined) => t?.replace(/,"reaction_id":"[0-9a-f-]{36}","path":"[a-z_]+"/, '')  // the local join keys differ by path and chance (never sent)
  expect(local(a.wrote.get(DOWN))).toBe(local(viaCommand))
  await ui.unmount()
})

const NOTHING: [string, (hh: any) => unknown][] = [
  ['no record', hh => hh.files.delete(REC)],
  ['stale record (> 6 h)', hh => hh.clock.advance(6 * 3600_000 + 1000)],
  ['no injected ids', hh => seed(hh, { applied_log_ids: [] })],
  ['no task id', hh => seed(hh, { task_session_id: null })],
]
for (const [name, mutate] of NOTHING) test(`nothing to vote on: ${name} -> a neutral message, no file`, async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh); await mutate(hh)
  const t = await run($, 'ace-up')
  expect(t).toMatch(/nothing to vote on/i)
  expect(hh.wrote.has(UP) || hh.wrote.has(DOWN) || hh.files.has(LOCK)).toBe(false)
  expect(t).not.toContain('SECRET')
})

test('control arm: a one-line answer says why there is no vote (also when nothing was injected, so the record has no ids)', async ($, on) => {
  const hh = host(on, base({ defaultArm: false })); await start($); await tick(); seed(hh, { applied_log_ids: [] })
  hh.put(`${SDIR}/render-arm.json`, JSON.stringify({ arm: 'control', controlPct: 100 }))
  for (const c of ['ace-up', 'ace-down']) expect(await run($, c)).toBe('ACE: no vote in this session (control group)')
  expect([hh.wrote.has(UP), hh.wrote.has(DOWN)]).toEqual([false, false])
})
test('control arm with ids in the record: same answer, no vote', async ($, on) => {
  const hh = host(on, base({ defaultArm: false })); await start($); await tick(); seed(hh)
  hh.put(`${SDIR}/render-arm.json`, JSON.stringify({ arm: 'control', controlPct: 100 }))
  expect(await run($, 'ace-up')).toBe('ACE: no vote in this session (control group)')
  expect(hh.wrote.has(UP)).toBe(false)
})

test('no-task commands: the prompt hook neither searches nor injects for them', async ($, on) => {
  const hh = host(on, base()); await start($); await tick()
  expect([isNoTaskCommand('ace-up'), isNoTaskCommand('ace-down'), isNoTaskCommand('aup'), isNoTaskCommand('adown')]).toEqual([true, true, false, false])
  for (const n of ['ace-up', 'ace-down']) {
    const r: any = await cmd($, n, '')
    expect(r?.context ?? undefined).toBe(undefined)
  }
  expect(hh.searches().length).toBe(0)
})

test('an alias typed (command name aup) answers like ace-up', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  expect(await run($, 'aup')).toMatch(/Vote noted/)
  expect(hh.wrote.has(UP)).toBe(true)
})

test('the overview lists both commands', async ($, on) => {
  host(on, base()); await start($); await tick()
  const t = (await $.command.run({ command: 'ace', args: '' })).text as string
  expect(t).toContain('/ace-up')
  expect(t).toContain('/ace-down')
})

// 8.4.5: an EXPLICIT vote falls back to the injected set of the last answer when nothing was evidenced; evidenced ids stay primary
test('capability on, no evidenced ids, a fresh shown set -> /ace-down votes on the shown ids', async ($, on) => {
  const hh = host(on, base({ files: CAP, search: capSearch })); await start($); await tick(); seed(hh, { applied_log_ids: [], shown_ids: [21, 22] })
  expect(await run($, 'ace-down')).toMatch(/Vote noted/)
  const f = JSON.parse(hh.wrote.get(DOWN)!)
  expect([f.applied_log_ids, f.task_session_id, f.detect_source]).toEqual([[21, 22], TSID, 'ui'])
  expect(hh.files.get(LOCK)?.trim()).toBe(TSID)
})

test('explicit fallback: evidenced ids stay primary (the shown set is ignored)', async ($, on) => {
  const hh = host(on, base({ files: CAP, search: capSearch })); await start($); await tick(); seed(hh, { shown_ids: [21, 22] })
  await run($, 'ace-up')
  expect(JSON.parse(hh.wrote.get(UP)!).applied_log_ids).toEqual([11, 12])
})

test('explicit fallback: a stale shown set (> 6 h) or one without a task id -> nothing to vote on', async ($, on) => {
  const hh = host(on, base({ files: CAP, search: capSearch })); await start($); await tick(); seed(hh, { applied_log_ids: [], shown_ids: [21] }); await hh.clock.advance(6 * 3600_000 + 1000)
  expect(await run($, 'ace-up')).toMatch(/nothing to vote on/i)
  seed(hh, { applied_log_ids: [], shown_ids: [21], task_session_id: null })
  expect(await run($, 'ace-up')).toMatch(/nothing to vote on/i)
  expect(hh.wrote.has(UP) || hh.files.has(LOCK)).toBe(false)
})

test('no capability: a shown set alone is never voted on (today\'s server would book every id as applied)', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh, { applied_log_ids: [], shown_ids: [21, 22] })
  expect(await run($, 'ace-down')).toMatch(/nothing to vote on/i)
  expect(hh.wrote.has(DOWN) || hh.files.has(LOCK)).toBe(false)
})

test('real flow: a task that evidenced nothing records the injected ids as shown_ids, applied_log_ids stays []', async ($, on) => {
  const hh = host(on, base({ files: CAP, search: capSearch })); const { log } = st8a(); await start($); await tick()
  await mainTask($, hh); await done($, 'did something else'); await tick()
  const rec = JSON.parse(hh.files.get(REC)!)
  expect(rec.applied_log_ids).toEqual([])
  expect(rec.shown_ids).toContain(log)
  expect(await run($, 'ace-up')).toMatch(/Vote noted/); await hh.clock.advance(1); await flushRejections()  // the detached send runs
  expect(JSON.parse(hh.wrote.get(UP)!).applied_log_ids).toEqual(rec.shown_ids)
  await mainTask($, hh); await done($, 'next'); await tick()
  expect(hh.trace(hh.learns()[1]!).feedback).toBeUndefined()  // no learn trace carries a vote
  expect(voteTrace(hh).feedback.applied_log_ids).toEqual(rec.shown_ids)  // sent at once on its own trace
  expect(hh.trace(hh.learns()[0]!).applied_log_ids ?? []).toEqual([])  // the top-level trace ids are never filled from the shown set
})

test('real flow: a task that evidenced ids writes no shown_ids (record byte-identical to 8.4.5)', async ($, on) => {
  const hh = host(on, base({ files: CAP, search: capSearch })); const { a } = st8a(); await start($); await tick()
  await mainTask($, hh); await done($, 'applied ' + a); await tick()
  expect(JSON.parse(hh.files.get(REC)!).shown_ids).toBe(undefined)
})

// 8.4.5: the funnel is countable per detect_source: one text-free vote_cast row per written vote (cast -> consumed | flushed | dropped)
test('vote_cast: /ace-up logs kind, detect_source ui, scope evidenced, id count (text-free)', async ($, on) => {
  const hh = host(on, base({ files: CAP, search: capSearch })); await start($); await tick(); seed(hh)
  await run($, 'ace-up')
  const r = hh.rows().filter((x: any) => x.event === 'vote_cast')
  expect(r.map((x: any) => [x.kind, x.detect_source, x.scope, x.ids, x.source])).toEqual([['upvote', 'ui', 'evidenced', 2, 'mod']])
  expect(JSON.stringify(r)).not.toContain('SECRET')
})

// 8.4.6 F-P2: the command / band producer stores the judged record's retrieval_id (a UUID only) in the pending vote, so a crash-recovered
// vote keeps its link after the next task overwrote the record (io/vote.ts flushVote: the stored value wins)
test('/ace-down stores the judged record\'s retrieval_id in the pending vote (a UUID only)', async ($, on) => {
  const RID = '11111111-2222-4333-8444-555555555555'
  const hh = host(on, base()); await start($); await tick(); seed(hh, { retrieval_id: RID })
  await run($, 'ace-down')
  expect(JSON.parse(hh.wrote.get(DOWN)!).retrieval_id).toBe(RID)
})
test('/ace-up with a non-UUID record retrieval_id stores none (the vote file shape is unchanged)', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh, { retrieval_id: 'not-a-uuid' })
  await run($, 'ace-up')
  expect(Object.keys(JSON.parse(hh.wrote.get(UP)!))).toEqual(['applied_log_ids', 'at', 'task_session_id', 'detect_source', 'reaction_id', 'path'])  // + the local join keys (io/reaction.ts)
})
