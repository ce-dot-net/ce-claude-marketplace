// io/reaction.ts: the ONE intake of a reaction to the previous main task (band key, /ace-up /ace-down, phrase, model, model_weak) and the
// ONE writer / reader of its target record (last-main-applied.json). Golden: the pending vote file of every path is byte-identical to the
// code before the module (values taken from that code). New: a target in the background window (learn_deferred), vote_cast.path,
// one text-free vote_refused row per refused attempt, a refused band press toasts why, the band row names /ace-up /ace-down.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { APPLIED_EVIDENCE_FILE, UNRESOLVED_FILE, VOTE_SCOPE_FILE, WEAK_REJECTION_FILE } from '../lib/cohort.ts'
import { APPROVAL_SYSTEM } from '../lib/rejection.ts'
import { CWD, SDIR, SID, SW, cmd, done, host as baseHost, mainTask, submit } from './helpers.ts'
import { flushRejections } from '../handlers/prompt.ts'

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
const seed = (hh: any, o: any = {}) => hh.put(REC, JSON.stringify({ task_session_id: TSID, applied_log_ids: [11, 12], at: hh.now() / 1000 - 60, answer_tail: 'it is fixed', retrieval_id: RID, applied_evidence: { 11: 'declared', 12: 'token' }, ...o }))
const base = (o: any = {}) => ({ defaultArm: true, noDedupe: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1', ...(o.env ?? {}) }, ...o, files: { ...(o.files ?? {}) } })
const model = (reject: [string, number], approve?: number) => (r: any) => r.system === APPROVAL_SYSTEM
  ? { isAnswered: true, text: JSON.stringify({ label: approve !== undefined ? 'approve' : 'not_approval', confidence: approve ?? 0.9 }) }
  : { isAnswered: true, text: JSON.stringify({ label: reject[0], confidence: reject[1] }) }
const run = async ($: any, name: string) => (await $.command.run({ command: name, args: '' })).text as string
const press = async ($: any, key: 'vote-up' | 'vote-down') => { const ui = await $.ui.mount(BAND); await ui.press({ key }); await tick(); await ui.unmount() }
const rows = (hh: any, ev: string) => hh.rows().filter((x: any) => x.event === ev)

// ---------- golden: the pending file of every path, bytes as written by the code before io/reaction.ts ----------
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
  ['model_weak', () => base({ model: model(['reject', 0.65]), files: { ...cap(WEAK_REJECTION_FILE), ...cap(APPLIED_EVIDENCE_FILE) } }), ($) => submit($, NEUTRAL), DOWN,
    '{"applied_log_ids":[11],"vote_scope":"shown","at":1800000000.001,"task_session_id":"task-1","retrieval_id":"11111111-2222-4333-8444-555555555555","detect_source":"model_weak","model_conf":0.65}'],
  ['phrase, shown scope', () => base({ files: cap(VOTE_SCOPE_FILE) }), ($) => submit($, 'das ist falsch'), DOWN,
    '{"applied_log_ids":[21,22],"vote_scope":"shown","at":1800000000,"task_session_id":"task-1","retrieval_id":"11111111-2222-4333-8444-555555555555","detect_source":"phrase"}'],
  ['phrase, unresolved with a target', () => base({ files: cap(UNRESOLVED_FILE) }), ($) => submit($, 'das ist falsch'), DOWN,
    '{"applied_log_ids":[],"at":1800000000,"task_session_id":"task-1","retrieval_id":"11111111-2222-4333-8444-555555555555","detect_source":"phrase","unresolved":true,"target_retrieval_id":"11111111-2222-4333-8444-555555555555"}'],
]
for (const [name, opts, act, file, golden] of GOLDEN) test(`golden pending file: ${name}`, async ($, on) => {
  const hh = host(on, opts(null)); await start($); await tick()
  const shownOnly = /shown|unresolved/.test(name)
  seed(hh, shownOnly ? { applied_log_ids: [], ...(/shown/.test(name) ? { shown_ids: [21, 22] } : {}) } : {})
    await act($, hh); await settle(hh)
  expect(hh.files.get(file)).toBe(golden)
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
  const hh = host(on, base({ model: model(['reject', 0.65]), files: { ...cap(WEAK_REJECTION_FILE), ...cap(APPLIED_EVIDENCE_FILE) } })); await start($); await tick(); seed(hh)
  await submit($, NEUTRAL); await settle(hh)
  expect(rows(hh, 'vote_cast').map((r: any) => [r.path, r.detect_source])).toEqual([['model_weak', 'model_weak']])
})

const REFUSALS: [string, string, string, string, (hh: any) => void, ($: any) => Promise<unknown>, any?][] = [
  ['key, already voted', 'key', 'upvote', 'voted', hh => hh.put(LOCK, TSID), $ => press($, 'vote-up')],
  ['command, already voted', 'command', 'downvote', 'voted', hh => hh.put(LOCK, TSID), $ => run($, 'ace-down')],
  ['command, nothing to vote on', 'command', 'upvote', 'none', hh => hh.files.delete(REC), $ => run($, 'ace-up')],
  ['command, claim held by another producer', 'command', 'upvote', 'claim_failed', hh => hh.put(`${SDIR}/vote-claim-${TSID}`, ''), $ => run($, 'ace-up')],
  ['command, control arm', 'command', 'upvote', 'control', hh => hh.put(`${SDIR}/render-arm.json`, JSON.stringify({ arm: 'control', controlPct: 100 })), $ => run($, 'ace-up')],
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
  expect(r.every(textFree)).toBe(true)
  expect(rows(hh, 'vote_cast').length).toBe(0)
  expect(rows(hh, 'vote_dropped').filter((x: any) => x.reason === 'no_target').length).toBe(0)  // never two rows for one refusal
})
test('vote_refused: key, stale (the record moved on after the row was drawn)', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  const ui = await $.ui.mount(BAND)
  seed(hh, { task_session_id: 'task-2' })
  await ui.press({ key: 'vote-down' }); await tick(); await ui.unmount()
  expect(rows(hh, 'vote_refused').map((x: any) => [x.kind, x.path, x.reason])).toEqual([['downvote', 'key', 'stale']])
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
  ['key', {}, $ => press($, 'vote-up'), 'upvote', 'ui'],
  ['command', {}, $ => run($, 'ace-down'), 'downvote', 'ui'],
  ['phrase downvote', {}, $ => submit($, 'falsch!'), 'downvote', 'phrase'],
  ['model upvote', { model: model(['neutral', 0.9], 0.99) }, $ => submit($, 'läuft schon'), 'upvote', 'model'],
]
for (const [name, o, react, kind, src] of DEFER) test(`background window: a ${name} reaction finds the deferred task and casts; its deferred learn carries it once`, async ($, on) => {
  const hh = host(on, base({ ...o, files: cap(VOTE_SCOPE_FILE) })); await start($); await tick()
  const tsid = await deferTask($, hh)
  expect(rows(hh, 'learn_deferred').length).toBe(1)
  const rec = JSON.parse(hh.files.get(REC)!)
  expect([rec.task_session_id, rec.applied_log_ids, Array.isArray(rec.shown_ids) && rec.shown_ids.length > 0, rec.answer_tail.includes('it is fixed')]).toEqual([tsid, [], true, true])
  await react($); await settle(hh)
  const cast = rows(hh, 'vote_cast')
  expect(cast.map((r: any) => [r.kind, r.detect_source])).toEqual([[kind, src]])
  expect(JSON.parse(hh.files.get(kind === 'upvote' ? UP : DOWN)!).task_session_id).toBe(tsid)
  await notify($); await settle(hh)
  expect(hh.learns().length).toBe(1)  // the deferred task's own learn, nothing else
  expect(hh.learns().map((r: any) => hh.trace(r).feedback?.kind ?? null)).toEqual([kind])
  expect(rows(hh, 'vote_consumed').length).toBe(1)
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
test('background window: a second deferral of the same task does not rewrite the record', async ($, on) => {
  const hh = host(on, base({ files: cap(VOTE_SCOPE_FILE) })); await start($); await tick()
  const tsid = await deferTask($, hh)
  const first = hh.files.get(REC)
  await hh.clock.advance(5000)
  const text = '<task-notification>agent finished</task-notification>'
  await submit($, text, 'task-notification'); await $.turn.start({ text, turnId: 't2' } as any)
  await bg($); await $.turn.complete({ answer: 'started another agent', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' } as any)
  expect(rows(hh, 'learn_deferred').map((r: any) => r.task_session_id)).toEqual([tsid, tsid])
  expect(hh.files.get(REC)).toBe(first)
})
