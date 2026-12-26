// io/reaction.ts: the ONE intake of a reaction to the previous main task (band key, /ace-up /ace-down, phrase, model, model_weak) and the
// ONE writer / reader of its target record (last-main-applied.json). Golden: the pending vote file of every path is byte-identical to the
// code before the module (values taken from that code). New: a target in the background window (learn_deferred), vote_cast.path,
// one text-free vote_refused row per refused attempt, a refused band press toasts why, the band row names /ace-up /ace-down.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { FOLLOWUP_FILE, UNRESOLVED_FILE, VOTE_SCOPE_FILE, WEAK_REJECTION_FILE, sha256Hex } from '../lib/cohort.ts'
import { APPROVAL_SYSTEM } from '../lib/rejection.ts'
import { CWD, HOME, PDIR, ROOT, SDIR, SID, SW, cmd, done, host as baseHost, mainTask, submit } from './helpers.ts'
import { flushRejections } from '../handlers/prompt.ts'
import { noteTarget } from '../io/reaction.ts'

declare const h: any
const host = (on: any, o: any = {}) => { on('ui.render', async (x: any, e: any, next: any) => { try { return await next(e) } catch (err) { if (!/no implementation for ui\.render/.test(String(err))) throw err; return h(x.ui.resolve(e).Box, null) } }); return baseHost(on, o) }
const BAND = { plugin: 'ace', component: 'AbovePrompt', surface: 'terminal', props: { hasSurvey: false, isCollapsed: false, isWorking: false, bodyRows: 10, bodyColumns: 120 } } as any
const tick = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 2)) }
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
const settle = async (hh: any) => { await hh.clock.advance(1); await flushRejections(); for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 1)) }
const REC = `${SDIR}/last-main-applied.json`, LOCK = `${SDIR}/last-downvoted-task`, UP = `${SDIR}/pending-upvote.json`, DOWN = `${SDIR}/pending-downvote.json`
const TSID = 'task-1', RID = '11111111-2222-4333-8444-555555555555', T0S = 1_800_000_000
const NEUTRAL = 'could you look at the second file again please'
const cap = (f: string) => ({ [SW(f)]: JSON.stringify({ on: true, at: T0S, org: 'org_t', project: 'prj_t' }) })
const seed = (hh: any, o: any = {}) => hh.put(REC, JSON.stringify({ task_session_id: TSID, applied_log_ids: [11, 12], at: hh.now() / 1000 - 60, answer_tail: 'it is fixed', retrieval_id: RID, declared_ids: [11], ...o }))
const base = (o: any = {}) => ({ defaultArm: true, noDedupe: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1', ...(o.env ?? {}) }, ...o, files: { ...(o.files ?? {}) } })
const model = (reject: [string, number], approve?: number) => (r: any) => r.system === APPROVAL_SYSTEM
  ? { isAnswered: true, text: JSON.stringify({ label: approve !== undefined ? 'approve' : 'not_approval', confidence: approve ?? 0.9 }) }
  : { isAnswered: true, text: JSON.stringify({ label: reject[0], confidence: reject[1] }) }
const run = async ($: any, name: string) => (await $.command.run({ command: name, args: '' })).text as string
const press = async ($: any, key: 'vote-up' | 'vote-down') => { const ui = await $.ui.mount(BAND); await ui.press({ key }); await tick(); await ui.unmount() }
const rows = (hh: any, ev: string) => hh.rows().filter((x: any) => x.event === ev)

// ---------- golden: the pending file of every path, bytes as written by the code before io/reaction.ts ----------
// every vote is sent at once now: a failing hand-over (queueExit 1) parks the file unchanged (a plain mv) in the project dir, where it is read
const GOLDEN: [string, (hh: any) => any, ($: any, hh: any) => Promise<unknown>, string, string][] = [
  ['key (band press), evidenced', () => base(), ($) => press($, 'vote-up'), UP,
    '{"applied_log_ids":[11,12],"at":1800000000,"task_session_id":"task-1","retrieval_id":"11111111-2222-4333-8444-555555555555","detect_source":"ui"}'],
  ['command, shown scope', () => base({ files: cap(VOTE_SCOPE_FILE) }), ($) => run($, 'ace-down'), DOWN,
    '{"applied_log_ids":[21,22],"at":1800000000,"task_session_id":"task-1","retrieval_id":"11111111-2222-4333-8444-555555555555","vote_scope":"shown","detect_source":"ui"}'],
  ['phrase downvote', () => base(), ($) => submit($, 'das ist falsch'), DOWN,
    '{"applied_log_ids":[11,12],"at":1800000000,"task_session_id":"task-1","retrieval_id":"11111111-2222-4333-8444-555555555555","detect_source":"phrase"}'],
  ['phrase upvote', () => base(), ($) => submit($, 'Perfekt, danke!'), UP,
    '{"applied_log_ids":[11,12],"at":1800000000,"task_session_id":"task-1","retrieval_id":"11111111-2222-4333-8444-555555555555","detect_source":"phrase"}'],
  ['model downvote', () => base({ model: model(['reject', 0.934]) }), ($) => submit($, NEUTRAL), DOWN,
    '{"applied_log_ids":[11,12],"at":1800000000.001,"task_session_id":"task-1","retrieval_id":"11111111-2222-4333-8444-555555555555","detect_source":"model","model_conf":0.93}'],
  ['model upvote', () => base({ model: model(['neutral', 0.9], 0.991) }), ($) => submit($, NEUTRAL), UP,
    '{"applied_log_ids":[11,12],"at":1800000000.001,"task_session_id":"task-1","retrieval_id":"11111111-2222-4333-8444-555555555555","detect_source":"model","model_conf":0.99}'],
  ['model_weak', () => base({ model: model(['reject', 0.65]), files: { ...cap(WEAK_REJECTION_FILE) } }), ($) => submit($, NEUTRAL), DOWN,
    '{"applied_log_ids":[11],"vote_scope":"shown","at":1800000000.001,"task_session_id":"task-1","retrieval_id":"11111111-2222-4333-8444-555555555555","detect_source":"model_weak","model_conf":0.65}'],
  ['phrase, shown scope', () => base({ files: cap(VOTE_SCOPE_FILE) }), ($) => submit($, 'das ist falsch'), DOWN,
    '{"applied_log_ids":[21,22],"vote_scope":"shown","at":1800000000,"task_session_id":"task-1","retrieval_id":"11111111-2222-4333-8444-555555555555","detect_source":"phrase"}'],
  ['phrase, unresolved with a target', () => base({ files: cap(UNRESOLVED_FILE) }), ($) => submit($, 'das ist falsch'), DOWN,
    '{"applied_log_ids":[],"at":1800000000,"task_session_id":"task-1","retrieval_id":"11111111-2222-4333-8444-555555555555","detect_source":"phrase","unresolved":true,"target_retrieval_id":"11111111-2222-4333-8444-555555555555"}'],
]
// the ruling of 2026-12-25 adds two local join keys at the END of the file (reaction_id, path): every byte before them is today's
const PATH_OF = (name: string) => /^key/.test(name) ? 'key' : /^command/.test(name) ? 'command' : /^model_weak/.test(name) ? 'model_weak' : /^model/.test(name) ? 'model' : 'phrase'
const maskRid = (t: string | undefined) => t?.replace(/"reaction_id":"[0-9a-f-]{36}"/, '"reaction_id":"R"')
for (const [name, opts, act, file, golden] of GOLDEN) test(`golden pending file: ${name}`, async ($, on) => {
  const hh = host(on, { ...opts(null), queueExit: 1 }); await start($); await tick()
  const shownOnly = /shown|unresolved/.test(name)
  seed(hh, shownOnly ? { applied_log_ids: [], ...(/shown/.test(name) ? { shown_ids: [21, 22] } : {}) } : {})
    await act($, hh); await settle(hh)
  expect(maskRid(hh.files.get(`${PDIR}/unsent-vote-${file === UP ? 'upvote' : 'downvote'}.json`))).toBe(golden.slice(0, -1) + `,"reaction_id":"R","path":"${PATH_OF(name)}"}`)
})

// ---------- vote_cast.path and vote_refused ----------
const textFree = (r: any) => Object.values(r).every((v: any) => typeof v !== 'string' || v.length <= 64 && !/\s/.test(v))
test('vote_cast carries path: key, command, phrase, model, model_weak', async ($, on) => {
  const cases: [string, any, ($: any) => Promise<unknown>][] = [
    ['key', base(), $ => press($, 'vote-up')],
    ['command', base(), $ => run($, 'ace-down')],
    ['phrase', base(), $ => submit($, 'das ist falsch')],
    ['model', base({ model: model(['reject', 0.95]) }), $ => submit($, NEUTRAL)],
  ]
  const hh = host(on, base({ model: (r: any) => cur?.(r) }))
  let cur: any
  await start($); await tick()
  for (const [path, o, act] of cases) {
    cur = o.model
    for (const f of [UP, DOWN, LOCK, `${SDIR}/vote-claim-${TSID}`]) hh.files.delete(f)
    seed(hh)
    await act($); await settle(hh)
    const r = rows(hh, 'vote_cast').pop()
    expect([r?.path, textFree(r)]).toEqual([path, true])
  }
})
test('vote_cast path model_weak', async ($, on) => {
  const hh = host(on, base({ model: model(['reject', 0.65]), files: { ...cap(WEAK_REJECTION_FILE) } })); await start($); await tick(); seed(hh)
  await submit($, NEUTRAL); await settle(hh)
  expect(rows(hh, 'vote_cast').map((r: any) => [r.path, r.detect_source])).toEqual([['model_weak', 'model_weak']])
})

const REFUSALS: [string, string, string, string, (hh: any) => void, ($: any) => Promise<unknown>, any?][] = [
  ['key, already voted', 'key', 'upvote', 'voted', hh => hh.put(LOCK, TSID), $ => press($, 'vote-up')],
  ['command, already voted', 'command', 'downvote', 'voted', hh => hh.put(LOCK, TSID), $ => run($, 'ace-down')],
  ['command, no record', 'command', 'upvote', 'no_record', hh => hh.files.delete(REC), $ => run($, 'ace-up')],
  ['command, claim held by another producer', 'command', 'upvote', 'claim_failed', hh => hh.put(`${SDIR}/vote-claim-${TSID}`, ''), $ => run($, 'ace-up')],
  ['command, control arm', 'command', 'upvote', 'control', hh => hh.put(`${SDIR}/render-arm.json`, JSON.stringify({ arm: 'control', controlPct: 100 })), $ => run($, 'ace-up')],
  ['command, stale record', 'command', 'upvote', 'stale_record', hh => seed(hh, { at: hh.now() / 1000 - 7 * 3600 }), $ => run($, 'ace-up')],
  ['command, no ids', 'command', 'upvote', 'no_ids', hh => seed(hh, { applied_log_ids: [] }), $ => run($, 'ace-up')],
  ['command, no task id', 'command', 'upvote', 'no_task_id', hh => seed(hh, { task_session_id: null }), $ => run($, 'ace-up')],
  ['phrase downvote stopped by the switch', 'phrase', 'downvote', 'switch_off', () => {}, $ => submit($, 'das ist falsch'), { env: { ACE_FEEDBACK_DOWNVOTE: '0' } }],
  ['phrase downvote on a stale record', 'phrase', 'downvote', 'stale_record', hh => seed(hh, { at: hh.now() / 1000 - 7 * 3600 }), $ => submit($, 'das ist falsch')],
  ['phrase upvote with no ids', 'phrase', 'upvote', 'no_ids', hh => seed(hh, { applied_log_ids: [] }), $ => submit($, 'Perfekt, danke!')],
  ['model reject under the floor', 'model', 'downvote', 'below_floor', () => {}, $ => submit($, NEUTRAL), { model: model(['reject', 0.7]) }],
  ['model approve under the floor', 'model', 'upvote', 'below_floor', () => {}, $ => submit($, NEUTRAL), { model: model(['neutral', 0.9], 0.85) }],
  ['phrase, already voted', 'phrase', 'downvote', 'voted', hh => hh.put(LOCK, TSID), $ => submit($, 'das ist falsch')],
  ['phrase, unresolved without a target', 'phrase', 'downvote', 'no_target', hh => seed(hh, { applied_log_ids: [], retrieval_id: null }), $ => submit($, 'das ist falsch'), { files: cap(UNRESOLVED_FILE) }],
  ['model upvote, already voted', 'model', 'upvote', 'voted', hh => hh.put(LOCK, TSID), $ => submit($, NEUTRAL), { model: model(['neutral', 0.9], 0.99) }],
]
for (const [name, path, kind, reason, prep, act, o] of REFUSALS) test(`vote_refused: ${name} -> exactly one row {kind, path, reason}`, async ($, on) => {
  const hh = host(on, base(o ?? {})); await start($); await tick(); seed(hh)
  const ui = path === 'key' ? await $.ui.mount(BAND) : undefined  // a key press needs the drawn row: the refusal comes after it was drawn
  prep(hh)
  if (ui) { await ui.press({ key: kind === 'upvote' ? 'vote-up' : 'vote-down' }); await tick(); await ui.unmount() } else await act($)
  await settle(hh)
  const r = rows(hh, 'vote_refused')
  expect(r.map((x: any) => [x.kind, x.path, x.reason, x.session_id])).toEqual([[kind, path, reason, SID]])
  expect(r.every((x: any) => typeof x.reaction_id === 'string' && 'target_kind' in x && 'target_state' in x && 'task_session_id' in x)).toBe(true)
  expect(r.every(textFree)).toBe(true)
  expect(rows(hh, 'vote_cast').length).toBe(0)
  expect(rows(hh, 'vote_dropped').filter((x: any) => x.reason === 'no_target').length).toBe(0)  // never two rows for one refusal
})
test('vote_refused: key, stale (the record moved on after the row was drawn)', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  const ui = await $.ui.mount(BAND)
  seed(hh, { task_session_id: 'task-2' })
  await ui.press({ key: 'vote-down' }); await tick(); await ui.unmount()
  expect(rows(hh, 'vote_refused').map((x: any) => [x.kind, x.path, x.reason])).toEqual([['downvote', 'key', 'stale_row']])
})
test('vote_refused: session_gone (the session dir went while the model answered)', async ($, on) => {
  let release = () => {}
  const gate = new Promise<void>(r => { release = r })
  const hh = host(on, base({ model: (r: any) => gate.then(() => model(['reject', 0.95])(r)) })); await start($); await tick(); seed(hh)
  await submit($, NEUTRAL); await hh.clock.advance(1)
  for (const k of [...hh.files.keys()]) if (k.startsWith(SDIR)) hh.files.delete(k)
  release(); await settle(hh)
  expect(rows(hh, 'vote_refused').map((x: any) => [x.kind, x.path, x.reason])).toEqual([['downvote', 'model', 'session_gone']])
})

// ---------- the band row and its refused press ----------
test('the band row names /ace-up /ace-down on one line', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  const ui = await $.ui.mount(BAND)
  const text = ((await ui.findAll({ type: 'Text' })) as any[]).map(t => t.text).join('')
  expect(text).toContain('/ace-up /ace-down')
  expect(text.includes('\n')).toBe(false)
  await ui.unmount()
})
const TOASTS: [string, (hh: any) => void, RegExp][] = [
  ['already voted', hh => hh.put(`${SDIR}/vote-claim-${TSID}`, ''), /already voted/i],
  ['no longer the latest', hh => seed(hh, { task_session_id: 'task-2' }), /no longer the latest/i],
  ['nothing to vote on', hh => hh.files.delete(REC), /nothing to vote on/i],
]
for (const [name, mutate, re] of TOASTS) test(`a refused band press toasts why: ${name}`, async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  const ui = await $.ui.mount(BAND)
  mutate(hh)
  await ui.press({ key: 'vote-up' }); await tick(); await ui.unmount()
  expect(hh.toasts.some((t: string) => re.test(t))).toBe(true)
  expect(hh.toasts.some((t: string) => /Vote noted/.test(t))).toBe(false)
})

// ---------- the target in the background window (learn_deferred) ----------
const bg = ($: any, running = true) => $.classic.Stop({ session_id: SID, background_tasks: running ? [{ type: 'subagent', status: 'running' }] : [] })
async function deferTask($: any, hh: any) { await mainTask($, hh); const tsid = hh.state()!.task_session_id; await bg($); await done($, 'started the agent, it is fixed'); return tsid as string }
async function notify($: any) {
  const text = '<task-notification>agent finished</task-notification>'
  await submit($, text, 'task-notification'); await $.turn.start({ text, turnId: 't2' } as any)
  await $.tool.call({ tool: 'Bash', command: 'echo checked' } as any); await bg($, false)
  await $.turn.complete({ answer: 'all merged', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any)
}
const DEFER: [string, any, ($: any) => Promise<unknown>, 'upvote' | 'downvote', string][] = [
  ['command', {}, $ => run($, 'ace-down'), 'downvote', 'ui'],
  ['phrase downvote', {}, $ => submit($, 'falsch!'), 'downvote', 'phrase'],
  ['model upvote', { model: model(['neutral', 0.9], 0.99) }, $ => submit($, 'läuft schon'), 'upvote', 'model'],
]
for (const [name, o, react, kind, src] of DEFER) test(`background window: a ${name} reaction finds the deferred task and casts; it is sent at once, the deferred learn carries none`, async ($, on) => {
  const hh = host(on, base({ ...o, files: cap(VOTE_SCOPE_FILE) })); await start($); await tick()
  const tsid = await deferTask($, hh)
  expect(rows(hh, 'learn_deferred').length).toBe(1)
  const rec = JSON.parse(hh.files.get(REC)!)
  expect([rec.task_session_id, rec.applied_log_ids, Array.isArray(rec.shown_ids) && rec.shown_ids.length > 0, rec.answer_tail.includes('it is fixed')]).toEqual([tsid, [], true, true])
  await react($); await settle(hh)
  const cast = rows(hh, 'vote_cast')
  expect(cast.map((r: any) => [r.kind, r.detect_source])).toEqual([[kind, src]])
  expect(rows(hh, 'vote_flushed').map((r: any) => [r.kind, r.task_session_id, r.when])).toEqual([[kind, tsid, 'cast']])
  await notify($); await settle(hh)
  expect(hh.learns().length).toBe(1)  // the deferred task's own learn, nothing else
  expect(hh.learns().map((r: any) => hh.trace(r).feedback?.kind ?? null)).toEqual([null])
  expect(rows(hh, 'vote_flushed').length).toBe(1)
  expect(hh.files.has(UP) || hh.files.has(DOWN)).toBe(false)
})
test('background window: no record for a machine task (task_origin)', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  const before = hh.files.get(REC)
  const text = 'a scheduled job: please handle the failing build in the trace builder now'
  await submit($, text, 'scheduled-trigger'); await $.turn.start({ text, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  expect(typeof hh.state()?.task_origin).toBe('string')
  await bg($); await done($, 'waiting')
  expect(rows(hh, 'learn_deferred').length).toBe(1)
  expect(hh.files.get(REC)).toBe(before)
})


// ---------- the ruling of 2026-12-25: one resolver, record state, abort, re-deferral, counters ----------
const rec = (hh: any) => JSON.parse(hh.files.get(REC)!)
const abort = ($: any) => $.turn.complete({ answer: 'half done', durationMs: 5, isAborted: true, turnId: 't1', reason: 'answer' } as any)
test('an old record without state reads as final', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  await run($, 'ace-up')
  const c = rows(hh, 'vote_cast')
  expect(c.map((r: any) => [r.target_kind, r.target_state, r.task_session_id, r.ids])).toEqual([['evidenced', 'final', TSID, 2]])
})
test('the record carries state: final after a learn, kept after a task-less answer', async ($, on) => {
  const hh = host(on, base()); await start($); await tick()
  await mainTask($, hh); await done($, 'done')
  expect(rec(hh).state).toBe('final')
  await submit($, 'warum?'); await $.turn.start({ text: 'warum?', turnId: 't3' } as any)
  await $.turn.complete({ answer: 'because', durationMs: 5, isAborted: false, turnId: 't3', reason: 'answer' } as any)
  expect([rec(hh).state, rec(hh).kept_past_taskless]).toEqual(['kept', true])
})
test('an aborted main turn writes the record (state aborted): a reaction then targets the aborted task, not the older one', async ($, on) => {
  const hh = host(on, base({ files: cap(VOTE_SCOPE_FILE) })); await start($); await tick(); seed(hh)
  await mainTask($, hh); const tsid = hh.state()!.task_session_id
  await abort($)
  const r = rec(hh)
  expect([r.task_session_id, r.applied_log_ids, r.shown_ids.length > 0, r.state, r.answer_tail]).toEqual([tsid, [], true, 'aborted', 'half done'])
  expect(await run($, 'ace-down')).toMatch(/Vote noted/); await settle(hh)
  expect(rows(hh, 'vote_flushed').map((x: any) => x.task_session_id)).toEqual([tsid])
  expect(rows(hh, 'vote_cast').map((x: any) => x.target_state)).toEqual(['aborted'])
})
test('an aborted machine task writes no record', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  const before = hh.files.get(REC)
  const text = 'a scheduled job: please handle the failing build in the trace builder now'
  await submit($, text, 'scheduled-trigger'); await $.turn.start({ text, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await abort($)
  expect(hh.files.get(REC)).toBe(before)
})
test('a re-deferral of the same task changes only the answer tail', async ($, on) => {
  const hh = host(on, base({ files: cap(VOTE_SCOPE_FILE) })); await start($); await tick()
  await deferTask($, hh)
  const first = rec(hh)
  expect(first.state).toBe('deferred')
  await hh.clock.advance(5000)
  const text = '<task-notification>agent finished</task-notification>'
  await submit($, text, 'task-notification'); await $.turn.start({ text, turnId: 't2' } as any)
  await bg($); await $.turn.complete({ answer: 'started another agent', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any)
  const second = rec(hh)
  expect({ ...second, answer_tail: first.answer_tail }).toEqual(first)
  expect(second.answer_tail).toContain('started another agent')
})
test('no band row while the record is deferred; /ace-up still works', async ($, on) => {
  const hh = host(on, base({ files: cap(VOTE_SCOPE_FILE) })); await start($); await tick()
  await deferTask($, hh)
  const ui = await $.ui.mount(BAND)
  expect((await ui.findAll({ type: 'Text' }) as any[]).map(t => t.text).join('')).not.toMatch(/patterns/)
  await ui.unmount()
  expect(rows(hh, 'vote_row_shown').length).toBe(0)
  expect(await run($, 'ace-up')).toMatch(/Vote noted/)
  expect(rows(hh, 'vote_cast').map((x: any) => [x.path, x.target_kind, x.target_state])).toEqual([['command', 'shown', 'deferred']])
})
test('vote_row_shown: once per task per load, not per render', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  for (let i = 0; i < 3; i++) { const ui = await $.ui.mount(BAND); await ui.unmount() }
  expect(rows(hh, 'vote_row_shown').map((r: any) => [r.task_session_id, r.target_kind, r.target_state])).toEqual([[TSID, 'evidenced', 'final']])
})
test('reaction_seen: one row per typed chance, written also in follow-up mode live (which returns early)', async ($, on) => {
  const live = { [SW(FOLLOWUP_FILE)]: JSON.stringify({ mode: 'live', at: T0S, org: 'org_t', project: 'prj_t' }) }
  const hh = host(on, base({ files: live })); await start($); await tick(); seed(hh)
  await submit($, 'das ist falsch'); await settle(hh)
  const seen = rows(hh, 'reaction_seen')
  expect(seen.map((r: any) => [r.path, r.target_kind, r.target_state, r.task_session_id, r.followup_mode, typeof r.reaction_id, typeof r.target_age_s])).toEqual([['typed', 'evidenced', 'final', TSID, 'live', 'string', 'number']])
  expect(rows(hh, 'rejection_check').length).toBe(0)
})
test('reaction_seen for key and command; the typed rows share one reaction_id (seen, check, cast)', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  await submit($, 'das ist falsch'); await settle(hh)
  const id = rows(hh, 'reaction_seen')[0].reaction_id
  const chk = rows(hh, 'rejection_check')[0]
  expect([chk.reaction_id, chk.target_kind, chk.target_state, rows(hh, 'vote_cast')[0].reaction_id, rows(hh, 'vote_flushed')[0].reaction_id]).toEqual([id, 'evidenced', 'final', id, id])
  for (const f of [DOWN, LOCK, `${SDIR}/vote-claim-${TSID}`]) hh.files.delete(f)
  await press($, 'vote-up')  // the row is drawn: the downvote was removed with its lock
  await run($, 'ace-up')     // refused (voted), still a chance
  expect(rows(hh, 'reaction_seen').map((r: any) => r.path)).toEqual(['typed', 'key', 'command'])
  expect(rows(hh, 'vote_refused').map((r: any) => [r.path, r.reason])).toEqual([['command', 'voted']])
})
test('the sent feedback carries no reaction_id; vote_flushed has reaction_id, path, task_session_id', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  await submit($, 'das ist falsch'); await settle(hh)
  const id = rows(hh, 'vote_cast')[0].reaction_id
  const body = hh.enqueued[0].body as string, t = JSON.parse(body)
  expect(t.feedback.kind).toBe('downvote')
  expect(body.includes(id) || 'reaction_id' in t.feedback || 'path' in t.feedback).toBe(false)
  expect(rows(hh, 'vote_flushed').map((r: any) => [r.reaction_id, r.path, r.task_session_id, r.when])).toEqual([[id, 'phrase', TSID, 'cast']])
})


// ---------- review fixes ----------
const end = ($: any) => $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)
const parked = (hh: any, kind: string) => [...hh.files.keys()].filter((k: string) => k.startsWith(`${PDIR}/unsent-vote-${kind}-`))
const B_TEXT = 'a completely different job for you now, thanks a lot'
const pendingOf = (tsid: string, o: any = {}) => JSON.stringify({ applied_log_ids: [7, 8], at: T0S - 30, task_session_id: tsid, retrieval_id: RID, detect_source: 'phrase', reaction_id: '99999999-2222-4333-8444-555555555555', path: 'phrase', ...o })
test('the opposite kind across tasks: a pending upvote for A stays untouched, the new downvote for B is sent at once', async ($, on) => {
  const hh = host(on, base()); await start($); await tick()
  hh.put(UP, pendingOf('task-A')); hh.put(LOCK, 'task-A')
  seed(hh, { task_session_id: 'task-B' })
  await run($, 'ace-down'); await settle(hh)
  expect([JSON.parse(hh.files.get(UP)!).task_session_id, hh.files.has(DOWN), parked(hh, 'upvote').length]).toEqual(['task-A', false, 0])
  expect(rows(hh, 'vote_flushed').map((r: any) => [r.kind, r.task_session_id])).toEqual([['downvote', 'task-B']])
})
// a vote put back in the slot (a hand-over that fell back there) holds no lock: a re-vote of the OTHER kind on that task replaces it (one feedback per task)
test('opposite-kind re-vote on a task whose vote is back in the slot replaces it, and only the new vote is sent', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  hh.put(UP, pendingOf(TSID))
  expect(await run($, 'ace-down')).toMatch(/Vote noted/); await settle(hh)
  expect([hh.files.has(UP), hh.files.has(DOWN)]).toEqual([false, false])
  expect(hh.enqueued.map((q: any) => JSON.parse(q.body).feedback.kind)).toEqual(['downvote'])
})
test('deferred record, then a task-less answer: the record stays deferred (no kept flag), no band row, the model judge still runs; a re-deferral keeps deferred', async ($, on) => {
  const hh = host(on, base({ files: cap(VOTE_SCOPE_FILE), model: model(['neutral', 0.9]) })); await start($); await tick()
  await deferTask($, hh)
  await submit($, 'warum?'); await $.turn.start({ text: 'warum?', turnId: 't3' } as any)
  await $.turn.complete({ answer: 'weil der agent noch läuft', durationMs: 5, isAborted: false, turnId: 't3', reason: 'answer' } as any)
  const r = rec(hh)
  expect([r.state, 'kept_past_taskless' in r, r.answer_tail]).toEqual(['deferred', false, 'weil der agent noch läuft'])
  const ui = await $.ui.mount(BAND)
  expect((await ui.findAll({ type: 'Text' }) as any[]).map(t => t.text).join('')).not.toMatch(/patterns/)
  await ui.unmount()
  const calls = hh.modelCalls.length
  await submit($, NEUTRAL); await settle(hh)
  expect(hh.modelCalls.length).toBeGreaterThan(calls)  // this reply was judged by the model
  expect(rows(hh, 'rejection_check').pop().failed).not.toBe('kept_phrase_only')
  const text = '<task-notification>agent finished</task-notification>'
  await submit($, text, 'task-notification'); await $.turn.start({ text, turnId: 't2' } as any)
  await bg($); await $.turn.complete({ answer: 'started another agent', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any)
  expect(rec(hh).state).toBe('deferred')
})
for (const st of ['provisional', 'aborted', 'unknown_x']) test(`no band row for a ${st} record (vote_scope on); /ace-up still works`, async ($, on) => {
  const hh = host(on, base({ files: cap(VOTE_SCOPE_FILE) })); await start($); await tick(); seed(hh, { applied_log_ids: [], shown_ids: [21, 22], state: st })
  const ui = await $.ui.mount(BAND)
  expect((await ui.findAll({ type: 'Text' }) as any[]).map(t => t.text).join('')).not.toMatch(/patterns/)
  await ui.unmount()
  expect(await run($, 'ace-up')).toMatch(/Vote noted/)
  expect(rows(hh, 'vote_cast')[0].target_state).toBe(st === 'unknown_x' ? 'none' : st)
})
test('a record that is not an object reads as no record', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); hh.put(REC, '[1, 2]')
  await run($, 'ace-up')
  expect(rows(hh, 'vote_refused').map((r: any) => [r.reason, r.target_state])).toEqual([['no_record', 'none']])
})
test('{tail} (a re-deferral) without a record writes nothing', async ($, on) => {
  const hh = host(on, base()); await start($); await tick()
  hh.files.delete(REC)
  await noteTarget($, { sdir: SDIR } as any, { tail: 'started another agent' })
  expect(hh.files.has(REC)).toBe(false)
})
test('a throw while building the target (abort) does not skip abstain', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  await mainTask($, hh)
  const SF = `${SDIR}/patterns-used-main.json`
  hh.put(SF, JSON.stringify({ ...JSON.parse(hh.files.get(SF)!), pattern_ids: 7 }))  // shownField throws on it
  await abort($)
  expect(rows(hh, 'learn_skipped').map((r: any) => r.reason)).toEqual(['turn_answer'])
  expect(hh.files.has(SF)).toBe(false)  // reaped
})
test('a throw while building the target (deferral) does not skip the learn_deferred row', async ($, on) => {
  const hh = host(on, base()); await start($); await tick()
  await mainTask($, hh)
  const SF = `${SDIR}/patterns-used-main.json`
  hh.put(SF, JSON.stringify({ ...JSON.parse(hh.files.get(SF)!), pattern_ids: 7 }))
  await bg($); await done($, 'waiting')
  expect(rows(hh, 'learn_deferred').length).toBe(1)
})
test('the pending write throws after the claim: the claim is released, one vote_refused write_failed, a second attempt votes', async ($, on) => {
  let fail = true
  const hh = host(on, base({ beforeWrite: (p: string) => { if (fail && p === DOWN) { fail = false; throw new Error('disk full') } } })); await start($); await tick(); seed(hh)
  expect(await run($, 'ace-down')).toMatch(/could not be saved/)
  expect(rows(hh, 'vote_refused').map((r: any) => r.reason)).toEqual(['write_failed'])
  expect([hh.files.has(`${SDIR}/vote-claim-${TSID}`), hh.files.has(DOWN), hh.files.get(LOCK)]).toEqual([false, false, undefined])
  expect(await run($, 'ace-down')).toMatch(/Vote noted/)
})

// ---------- second review: refuse instead of parking, stale held records, provisional only while the learn runs ----------
const nextLearn = async ($: any, hh: any) => { await submit($, B_TEXT); await $.turn.start({ text: B_TEXT, turnId: 't9' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/y.py', old_string: 'a', new_string: 'b' } as any)
  await $.turn.complete({ answer: 'did something else', durationMs: 5, isAborted: false, turnId: 't9', reason: 'answer' } as any); await settle(hh)
  return hh.trace(hh.learns()[hh.learns().length - 1]!) }
test('a pending vote for task A (a hand-over that fell back to the slot) blocks a same-kind vote for task B (pending_other, no claim, no lock); the session-end flush sends A; then B can be voted on', async ($, on) => {
  const hh = host(on, base()); await start($); await tick()
  hh.put(DOWN, pendingOf('task-A')); hh.put(LOCK, 'task-A')
  seed(hh, { task_session_id: 'task-B' })
  expect(await run($, 'ace-down')).toBe('ACE: A vote for the previous answer is still waiting to be sent.')
  expect(rows(hh, 'vote_refused').map((r: any) => [r.reason, r.path, r.task_session_id])).toEqual([['pending_other', 'command', 'task-B']])
  expect([hh.files.get(DOWN), hh.files.has(`${SDIR}/vote-claim-task-B`), hh.files.get(LOCK)]).toEqual([pendingOf('task-A'), false, 'task-A'])
  expect(parked(hh, 'downvote').length + rows(hh, 'vote_parked').length).toBe(0)
  expect((await nextLearn($, hh)).feedback).toBeUndefined()  // no learn carries it
  await end($); await start($); await tick()
  expect(JSON.parse(hh.enqueued[0].body).feedback.applied_log_ids).toEqual([7, 8])
  seed(hh, { task_session_id: 'task-B' })
  expect(await run($, 'ace-down')).toMatch(/Vote noted/)
})
test('a late model verdict for A after the vote for B was sent at once is cast and sent too (no pending_other)', async ($, on) => {
  let release = () => {}
  const gate = new Promise<void>(r => { release = r })
  const hh = host(on, base({ model: (r: any) => gate.then(() => model(['reject', 0.95])(r)) })); await start($); await tick(); seed(hh, { task_session_id: 'task-A' })
  await submit($, NEUTRAL); await hh.clock.advance(1)
  seed(hh, { task_session_id: 'task-B' })
  await run($, 'ace-down'); await settle(hh)  // B's detached send runs
  release(); await settle(hh)
  expect(rows(hh, 'vote_refused').length).toBe(0)
  expect(rows(hh, 'vote_flushed').map((r: any) => [r.path, r.task_session_id])).toEqual([['command', 'task-B'], ['model', 'task-A']])
  expect((await nextLearn($, hh)).feedback).toBeUndefined()
})
test('two votes without a task id are the same target only with the same lock key', async ($, on) => {
  const hh = host(on, base({ files: cap(UNRESOLVED_FILE), queueExit: 1 })); await start($); await tick()  // the hand-over fails: the cast file is parked as written
  seed(hh, { task_session_id: null, applied_log_ids: [] })
  const key = `none:${hh.now() / 1000 - 60}`
  hh.put(DOWN, pendingOf('', { task_session_id: null, applied_log_ids: [], unresolved: true, target_retrieval_id: RID, lock_key: 'none:1799990000' }))
  await submit($, 'das ist falsch'); await settle(hh)
  expect(rows(hh, 'vote_refused').map((r: any) => r.reason)).toEqual(['pending_other'])
  hh.put(DOWN, pendingOf('', { task_session_id: null, applied_log_ids: [], unresolved: true, target_retrieval_id: RID, lock_key: key }))
  await submit($, 'stimmt nicht'); await settle(hh)
  const f = JSON.parse(hh.files.get(`${PDIR}/unsent-vote-downvote.json`)!)
  expect([rows(hh, 'vote_cast').length, f.lock_key, f.reaction_id !== '99999999-2222-4333-8444-555555555555']).toEqual([1, key, true])
  expect(hh.enqueued.map((q: any) => 'lock_key' in (JSON.parse(q.body).feedback ?? {}))).toEqual([false])  // the local join key never reaches the trace
})
test('a stale aborted record (> 6 h) is replaced by the empty task-less record; a typed rejection then writes no vote', async ($, on) => {
  const hh = host(on, base({ files: cap(UNRESOLVED_FILE) })); await start($); await tick()
  seed(hh, { applied_log_ids: [], shown_ids: [21, 22], state: 'aborted', at: hh.now() / 1000 - 7 * 3600 })
  await submit($, 'warum?'); await $.turn.start({ text: 'warum?', turnId: 't3' } as any)
  await $.turn.complete({ answer: 'because', durationMs: 5, isAborted: false, turnId: 't3', reason: 'answer' } as any)
  const r = rec(hh)
  expect([r.task_session_id, r.applied_log_ids, r.retrieval_id, r.state, 'kept_past_taskless' in r]).toEqual([null, [], null, 'final', false])
  await submit($, 'das ist falsch'); await settle(hh)
  expect(hh.files.has(DOWN)).toBe(false)
  expect(rows(hh, 'rejection_check').filter((r: any) => r.chars === 14).map((r: any) => r.failed)).toEqual(['no_target'])  // this reply's row: the empty record gives an unresolved vote without a target
})
const shownRow = async ($: any) => { const ui = await $.ui.mount(BAND); const t = (await ui.findAll({ type: 'Text' }) as any[]).map(x => x.text).join(''); await ui.unmount(); return /patterns/.test(t) }
test('a no_substantial_work task (shown ids, vote_scope on) ends final and gets its band row', async ($, on) => {
  const hh = host(on, base({ files: cap(VOTE_SCOPE_FILE) })); await start($); await tick()
  await mainTask($, hh, []); await done($, 'nothing to change')
  expect(rows(hh, 'learn_skipped').map((r: any) => r.reason)).toEqual(['no_substantial_work'])
  expect(rec(hh).state).toBe('final')
  expect(await shownRow($)).toBe(true)
})
test('a parked learn (auth held) ends final and gets its band row', async ($, on) => {
  const hh = host(on, base({ files: { ...cap(VOTE_SCOPE_FILE), [`${HOME}/.config/ace/config.json`]: '{}' } })); await start($); await tick()
  await mainTask($, hh)
  hh.put(`${ROOT}/auth-rejected`, sha256Hex('{}'))  // the token is held from now on (the search before proved it good)
  await done($, 'done')
  expect(rows(hh, 'learn_parked').length).toBe(1)
  expect(rec(hh).state).toBe('final')
  expect(await shownRow($)).toBe(true)
})
test('no row during the self-eval window (provisional); the row comes back with the final record', async ($, on) => {
  let release = () => {}
  const gate = new Promise<void>(r => { release = r })
  const hh = host(on, base({ files: cap(VOTE_SCOPE_FILE), selfEval: true, model: (req: any) => req.system ? model(['neutral', 0.9])(req) : gate.then(() => ({ isAnswered: true, text: '{"used": []}' })) })); await start($); await tick()
  await mainTask($, hh); await done($, 'done')
  expect(rec(hh).state).toBe('provisional')
  expect(await shownRow($)).toBe(false)
  release(); await settle(hh)
  expect(rec(hh).state).toBe('final')
  expect(await shownRow($)).toBe(true)
})
test('a failed final-record write ends final through the same step', async ($, on) => {
  let n = 0
  const hh = host(on, base({ files: cap(VOTE_SCOPE_FILE), beforeWrite: (p: string) => { if (p === REC && ++n === 2) throw new Error('disk full') } })); await start($); await tick()
  await mainTask($, hh); await done($, 'done')  // write 1: provisional, write 2 (final) fails, write 3: the finalise step
  expect([n, rec(hh).state]).toEqual([3, 'final'])
})
test('a failed lock write keeps the same task\'s opposite pending vote', async ($, on) => {
  const hh = host(on, base({ beforeWrite: (p: string) => { if (p === LOCK) throw new Error('disk full') } })); await start($); await tick(); seed(hh)
  hh.put(UP, pendingOf(TSID))
  expect(await run($, 'ace-down')).toMatch(/could not be saved/)
  expect([JSON.parse(hh.files.get(UP)!).task_session_id, hh.files.has(DOWN), hh.files.has(`${SDIR}/vote-claim-${TSID}`)]).toEqual([TSID, false, false])
})

// ---------- third review ----------
const taskless = async ($: any) => { await submit($, 'warum?'); await $.turn.start({ text: 'warum?', turnId: 't3' } as any)
  await $.turn.complete({ answer: 'because', durationMs: 5, isAborted: false, turnId: 't3', reason: 'answer' } as any) }
test('write_failed catch, taken by a flush: pending write ok, lock write fails, the file is gone -> ok, claim kept, one vote_cast, no vote_refused', async ($, on) => {
  let hhRef: any
  const hh = host(on, base({ beforeWrite: (p: string) => { if (p === LOCK) { hhRef.files.delete(DOWN); throw new Error('disk full') } } })); hhRef = hh
  await start($); await tick(); seed(hh)
  expect(await run($, 'ace-down')).toMatch(/Vote noted/)
  expect([hh.files.has(`${SDIR}/vote-claim-${TSID}`), rows(hh, 'vote_cast').length, rows(hh, 'vote_refused').length]).toEqual([true, 1, 0])
})
test('an older null-task-id pending file without lock_key is another target: refused pending_other', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  hh.put(DOWN, pendingOf('', { task_session_id: null, applied_log_ids: [], unresolved: true, target_retrieval_id: RID }))
  await run($, 'ace-down')
  expect(rows(hh, 'vote_refused').map((r: any) => r.reason)).toEqual(['pending_other'])
})
test('a typed reaction refused this way: rejection_check failed pending_other', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh, { task_session_id: 'task-B' })
  hh.put(DOWN, pendingOf('task-A'))
  await submit($, 'das ist falsch'); await settle(hh)
  expect(rows(hh, 'rejection_check').pop().failed).toBe('pending_other')
})
const DISPLACE: [string, string, any, any][] = [
  ['expired (at >= 6 h)', 'expired', { at: T0S - 6 * 3600 }, {}],
  ['expired, no task id and no lock_key', 'expired', { at: T0S - 7 * 3600, task_session_id: null }, {}],
  ['model_weak while weak_rejection is off', 'weak_rejection_off', { detect_source: 'model_weak', vote_scope: 'shown' }, {}],
]
for (const [name, reason, o, files] of DISPLACE) test(`a held vote takeVote would drop (${name}) is replaced; one vote_dropped ${reason} displaced_by_reaction`, async ($, on) => {
  const hh = host(on, base({ files })); await start($); await tick(); seed(hh, { task_session_id: 'task-B' })
  hh.put(DOWN, pendingOf('task-A', o))
  expect(await run($, 'ace-down')).toMatch(/Vote noted/); await settle(hh)
  expect(rows(hh, 'vote_flushed').map((r: any) => r.task_session_id)).toEqual(['task-B'])
  const d = rows(hh, 'vote_dropped')
  expect(d.map((r: any) => [r.kind, r.reason, r.displaced_by_reaction, r.reaction_id])).toEqual([['downvote', reason, true, '99999999-2222-4333-8444-555555555555']])
  expect(rows(hh, 'vote_refused').length).toBe(0)
})
test('a throw after noteMain (before dispatch) still leaves the record final', async ($, on) => {
  const hh = host(on, base({ files: cap(VOTE_SCOPE_FILE) })); await start($); await tick()
  await mainTask($, hh)
  const SF = `${SDIR}/patterns-used-main.json`
  hh.put(SF, JSON.stringify({ ...JSON.parse(hh.files.get(SF)!), user_prompt: 12345 }))  // the trivial-task gate throws on it, after noteMain
  await done($, 'done')
  expect(rows(hh, 'error').length).toBeGreaterThan(0)
  expect(rec(hh).state).toBe('final')
})
test('a provisional record kept past a task-less answer stays provisional (fresh); a stale one is replaced', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh, { state: 'provisional' })
  await taskless($)
  expect([rec(hh).state, rec(hh).task_session_id, 'kept_past_taskless' in rec(hh), rec(hh).answer_tail]).toEqual(['provisional', TSID, false, 'because'])
  seed(hh, { state: 'provisional', at: hh.now() / 1000 - 7 * 3600 })
  await taskless($)
  expect([rec(hh).state, rec(hh).task_session_id]).toEqual(['final', null])
})
