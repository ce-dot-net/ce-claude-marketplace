// Only the person's own words can vote: a reaction (a phrase, the model judge, the weak / unresolved votes, the follow-up, /ace-up /ace-down) is read ONLY
// from origin composer or bridge (lib/text.ts voterOrigin, one allow list). sdk, channel, slack-ping and any unknown word: no reaction check at all, one
// text-free reaction_skipped row. The kinds skipped before the check (learned machine origins, the machine-origin list) keep their behaviour and rows:
// no reaction row of any kind (at f930f872 they never reach the check). No origin object (a host that stamps none): as before. The band key has no origin.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, SDIR, host as baseHost } from './helpers.ts'
import { flushRejections } from '../handlers/prompt.ts'
import { APPROVAL_SYSTEM, REJECTION_SYSTEM } from '../lib/rejection.ts'
import { PROMPT_ORIGIN_KINDS, originKindWord, voterOrigin } from '../lib/text.ts'
import { NOT_VOTER_TEXT } from '../commands/vote.ts'

declare const h: any
const host = (on: any, o: any = {}) => { on('ui.render', async (x: any, e: any, next: any) => { try { return await next(e) } catch (err) { if (!/no implementation for ui\.render/.test(String(err))) throw err; return h(x.ui.resolve(e).Box, null) } }); return baseHost(on, o) }
const BAND = { plugin: 'ace', component: 'AbovePrompt', surface: 'terminal', props: { hasSurvey: false, isCollapsed: false, isWorking: false, bodyRows: 10, bodyColumns: 120 } } as any
const tick = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 2)) }
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
const settle = async (hh: any) => { await hh.clock.advance(1); await flushRejections(); for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 1)) }
const REC = `${SDIR}/last-main-applied.json`
const RID = '11111111-2222-4333-8444-555555555555'
const seed = (hh: any) => hh.put(REC, JSON.stringify({ task_session_id: 'task-1', applied_log_ids: [11, 12], at: hh.now() / 1000 - 60, answer_tail: 'it is fixed', retrieval_id: RID, declared_ids: [11] }))
const base = (o: any = {}) => ({ defaultArm: true, noDedupe: true, mockClock: true, search: () => ({ stdout: S8 }), ...o, env: { ACE_FEEDBACK_DOWNVOTE: '1', ...(o.env ?? {}) } })
// the stubbed judge: the rejection call answers `reject` (conf), the approval call answers `approve` (conf)
const judge = (reject: [string, number], approve?: number) => (r: any) => r.system === APPROVAL_SYSTEM
  ? { isAnswered: true, text: JSON.stringify({ label: approve !== undefined ? 'approve' : 'not_approval', confidence: approve ?? 0.9 }) }
  : { isAnswered: true, text: JSON.stringify({ label: reject[0], confidence: reject[1] }) }
const PHRASE = 'das ist falsch'                                       // a rejection phrase
const NEUTRAL = 'could you look at the second file again please'     // no phrase: the judge decides
const POSITIVE = 'the second file looks like what i had in mind'     // no phrase: the approval judge decides
const REACTION = new Set(['reaction_seen', 'rejection_check', 'upvote_check', 'followup_check', 'rejection_detected', 'vote_cast', 'vote_queued', 'vote_refused', 'vote_dropped', 'vote_pending'])
const originOf = (kind: string | undefined): any => kind === undefined ? undefined : kind === 'channel' ? { kind, server: 'chat' } : kind === 'plugin' ? { kind, name: 'other' } : { kind }
const send = ($: any, text: string, kind: string | undefined) => $.prompt.submit({ text, wait: false, ...(kind === undefined ? {} : { origin: originOf(kind) }) } as any)
const votes = (hh: any) => hh.enqueued.map((q: any) => JSON.parse(q.body)).filter((t: any) => t.feedback).map((t: any) => t.feedback)
const judged = (hh: any, n0: number) => hh.modelCalls.slice(n0).filter((c: any) => c.system === REJECTION_SYSTEM || c.system === APPROVAL_SYSTEM).length
// one reply to a fresh record; what it wrote: its rows, its votes, its judge calls
async function reply($: any, on: any, text: string, kind: string | undefined, model?: any) {
  const hh = host(on, base(model ? { model } : {})); await start($); await tick(); seed(hh)
  const r0 = hh.rows().length, m0 = hh.modelCalls.length
  await send($, text, kind); await settle(hh)
  const rows = hh.rows().slice(r0)
  return { hh, rows, reaction: rows.filter((r: any) => REACTION.has(r.event)).map((r: any) => r.event), skipped: rows.filter((r: any) => r.event === 'reaction_skipped'), votes: votes(hh), judged: judged(hh, m0) }
}

const ALL = ['composer', 'bridge', 'sdk', 'task-notification', 'scheduled-trigger', 'peer', 'peer-send-message', 'projects-relay', 'channel', 'coordinator',
  'observer', 'observer-activity', 'auto-continuation', 'unclassified', 'slack-ping', 'plugin']

// ---------- the helper ----------
test('voterOrigin / originKindWord over the closed PromptOrigin set and junk', () => {
  expect([...PROMPT_ORIGIN_KINDS].sort()).toEqual([...ALL].sort())
  for (const k of ALL) expect([k, voterOrigin(originOf(k)), originKindWord(originOf(k))]).toEqual([k, k === 'composer' || k === 'bridge', k])
  expect(voterOrigin(undefined)).toBe(true)  // no origin object: a host that stamps none
  for (const junk of [null, 5, {}, '', 'composer', { kind: '' }, { kind: 'COMPOSER' }, { kind: 'nope' }, { kind: 7 }, [], { kind: ['composer'] }])
    expect([junk, voterOrigin(junk), originKindWord(junk)]).toEqual([junk, false, 'other'])
  expect(originKindWord(undefined)).toBe('other')
})

// ---------- the voters: as today ----------
for (const kind of ['composer', 'bridge', undefined]) {
  const name = kind ?? 'no origin object'
  test(`${name}: a rejection phrase downvotes (phrase)`, async ($, on) => {
    const x = await reply($, on, PHRASE, kind)
    expect([x.votes.map((f: any) => [f.kind, f.detect_source]), x.reaction.includes('reaction_seen'), x.reaction.includes('rejection_check'), x.skipped.length]).toEqual([[['downvote', 'phrase']], true, true, 0])
  })
  test(`${name}: a judge reject downvotes (model)`, async ($, on) => {
    const x = await reply($, on, NEUTRAL, kind, judge(['reject', 0.934]))
    expect([x.votes.map((f: any) => [f.kind, f.detect_source]), x.judged > 0, x.skipped.length]).toEqual([[['downvote', 'model']], true, 0])
  })
}

// ---------- not the person: no reaction check at all, one reaction_skipped row ----------
for (const kind of ['sdk', 'channel', 'slack-ping', 'some-new-kind']) {
  const word = kind === 'some-new-kind' ? 'other' : kind
  for (const [what, text, model] of [['a rejection phrase', PHRASE, undefined], ['a judge reject', NEUTRAL, judge(['reject', 0.934])], ['a judge approve', POSITIVE, judge(['neutral', 0.9], 0.95)]] as const)
    test(`origin ${kind}: ${what} is no reaction (no reaction_seen, no rejection_check, no judge, no vote, one reaction_skipped)`, async ($, on) => {
      const x = await reply($, on, text, kind, model)
      expect([x.reaction, x.votes, x.judged]).toEqual([[], [], 0])
      expect(x.skipped.map((r: any) => [r.reason, r.origin_kind, r.path, r.interactive])).toEqual([['origin', word, 'typed', true]])
      expect(Object.keys(x.skipped[0]).filter(k => k !== 'plugin_version').sort()).toEqual(['event', 'interactive', 'origin_kind', 'path', 'reason', 'session_id', 'source', 'timestamp'])  // text-free
    })
}
test('an origin object without a kind: no reaction, one reaction_skipped (other)', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  const r0 = hh.rows().length
  await $.prompt.submit({ text: PHRASE, wait: false, origin: {} } as any); await settle(hh)
  const rows = hh.rows().slice(r0)
  expect([rows.filter((r: any) => REACTION.has(r.event)).length, votes(hh), rows.filter((r: any) => r.event === 'reaction_skipped').map((r: any) => r.origin_kind)]).toEqual([0, [], ['other']])
})

// ---------- skipped before the check (machine kinds): exactly today's rows, no reaction_skipped ----------
// at f930f872 these never reach the reaction check (reason machine_prompt, or a learned machine task): no reaction row, no judge call, no vote
for (const kind of ['peer', 'peer-send-message', 'task-notification', 'scheduled-trigger', 'coordinator', 'observer', 'observer-activity', 'projects-relay', 'plugin', 'auto-continuation', 'unclassified'])
  for (const [what, text, model] of [['a rejection phrase', PHRASE, undefined], ['a judge reject', NEUTRAL, judge(['reject', 0.934])]] as const)
    test(`origin ${kind}: ${what}: as today (no reaction rows, no vote, no reaction_skipped)`, async ($, on) => {
      const x = await reply($, on, text, kind, model)
      expect([x.reaction, x.votes, x.judged, x.skipped.length]).toEqual([[], [], 0, 0])
    })

// ---------- the model upvote: the same allow list ----------
for (const [kind, up] of [['composer', true], ['bridge', true], ['sdk', false]] as const)
  test(`model upvote, origin ${kind}: ${up ? 'judged and booked' : 'never judged'}`, async ($, on) => {
    const x = await reply($, on, POSITIVE, kind, judge(['neutral', 0.9], 0.95))
    expect(x.votes.map((f: any) => [f.kind, f.detect_source])).toEqual(up ? [['upvote', 'model']] : [])
    expect(x.hh.modelCalls.filter((c: any) => c.system === APPROVAL_SYSTEM).length).toBe(up ? 1 : 0)
  })
test('model upvote, no origin object: as today (the rejection judge runs, no approval call, no vote)', async ($, on) => {
  const x = await reply($, on, POSITIVE, undefined, judge(['neutral', 0.9], 0.95))
  expect([x.votes, x.hh.modelCalls.filter((c: any) => c.system === APPROVAL_SYSTEM).length, x.judged, x.skipped.length]).toEqual([[], 0, 1, 0])
})

// ---------- /ace-up /ace-down: command.run carries the origin ----------
const run = async ($: any, name: string, origin: any) => (await $.command.run({ command: name, args: '', ...(origin === undefined ? {} : { origin }) } as any)).text as string
for (const kind of ['composer', 'bridge', undefined])
  test(`/ace-down from ${kind ?? 'no origin object'}: votes as today`, async ($, on) => {
    const hh = host(on, base()); await start($); await tick(); seed(hh)
    expect(await run($, 'ace-down', originOf(kind))).toMatch(/Vote noted/)
    expect([votes(hh).map((f: any) => f.kind), hh.rows().filter((r: any) => r.event === 'reaction_skipped').length]).toEqual([['downvote'], 0])
  })
for (const kind of ['sdk', 'plugin', 'channel', 'peer', 'unclassified', 'some-new-kind'])
  test(`/ace-up from ${kind}: no vote, the refusal text, one reaction_skipped (command)`, async ($, on) => {
    const hh = host(on, base()); await start($); await tick(); seed(hh)
    const r0 = hh.rows().length
    expect(await run($, 'ace-up', originOf(kind))).toBe(NOT_VOTER_TEXT)
    const rows = hh.rows().slice(r0)
    expect([votes(hh), rows.filter((r: any) => REACTION.has(r.event)).length]).toEqual([[], 0])
    expect(rows.filter((r: any) => r.event === 'reaction_skipped').map((r: any) => [r.reason, r.origin_kind, r.path])).toEqual([['origin', kind === 'some-new-kind' ? 'other' : kind, 'command']])
  })

// ---------- the band key: drawn in the terminal, no origin: as today ----------
test('band key: votes as today, no reaction_skipped', async ($, on) => {
  const hh = host(on, base()); await start($); await tick(); seed(hh)
  const ui = await $.ui.mount(BAND); await ui.press({ key: 'vote-up' }); await tick(); await ui.unmount()
  expect([votes(hh).map((f: any) => f.kind), hh.rows().filter((r: any) => r.event === 'reaction_skipped').length]).toEqual([['upvote'], 0])
})
