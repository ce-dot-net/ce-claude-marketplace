// The prompt hook's process starts, COUNTED on the test host (never timed): every $.process.run between the start of the prompt hook and its
// return. A switch file (lib/cohort.ts) is written only when its value changed, its stored time is a day old or it is missing / broken
// (io/state.ts writeSwitch); the show receipt is noted in memory and written / drained after the hook returned (handlers/show_receipt.ts).
// Production shape: the engine answers (engine/search.js) and announces its capability words, show_receipt among them.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CAPABILITY_CONTRACTS, switchFileFor } from '../lib/cohort.ts'
import { PRIVATE_WRITE_SH } from '../lib/sh.ts'
import { CWD, HUMAN, PRJ, PROOT, ROOT, SDIR, host, submit } from './helpers.ts'

const WORDS = Object.keys(CAPABILITY_CONTRACTS)
const TURN_END_STARTS = 7  // the turn-end hook of a skipped task with shown lessons, before the pointed ids were added (measured on this host): must not rise
const uuid = (n: number) => `0000000${n % 10}-0000-4000-8000-${String(n).padStart(12, '0')}`
// each answer its own retrieval id (a new receipt per prompt), the same announced words every time (unchanged switches)
const answer = (n: number) => { const o = JSON.parse(S8 as string); o.retrieval_id = uuid(n); o.supports = WORDS; return JSON.stringify(o) }
const SWITCHES = [...WORDS.map(w => (CAPABILITY_CONTRACTS as any)[w].file), 'followup-judging.json', 'feedback-unresolved.json'].map(f => `${ROOT}/${switchFileFor(f, 'org_t', PRJ)}`)
const isSwitchWrite = (r: any) => r.argv[0] === '/bin/sh' && r.argv[2] === PRIVATE_WRITE_SH && SWITCHES.includes(r.argv[4])
const isReceipt = (r: any) => r.argv.some((a: string) => /show-receipts|show_receipt\.js/.test(a)) || /"event": ?"show_receipt"/.test(String(r.stdin ?? ''))
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
const mk = (on: any, files: Record<string, string> = {}, n = 0, o: any = {}) =>  // n: the retrieval ids start after it (a later load searches anew)
  host(on, { engine: () => ({ stdout: answer(++n) }), ...o, files: { [`${PROOT}/engine/search.js`]: '', ...files } })
// the runs a prompt hook started before it returned
async function during(h: any, $: any, text: string) { const r0 = h.runs.length; await submit($, text); return h.runs.slice(r0) }
const summary = (runs: any[]) => ({ all: runs.length, switches: runs.filter(isSwitchWrite).length, receipt: runs.filter(isReceipt).length })

// the data folder a first load leaves behind (switch files, project and session folders): the second load starts on it
let firstLoad: Record<string, string> | undefined
test('first prompt of a load, empty data folder: every switch written once, no receipt start before the return', async ($, on) => {
  const h = mk(on); await start($)
  const s = summary(await during(h, $, HUMAN))
  console.log('first prompt, empty data folder:', JSON.stringify(s))
  firstLoad = Object.fromEntries([...h.files.entries()].filter(([k]) => k.startsWith(ROOT + '/')))
  expect(s.switches).toBe(SWITCHES.length)  // nothing stored yet: every switch is written
  expect(s.receipt).toBe(0)
})
test('first prompt of a second load of the same binding, switches unchanged: no switch write, no receipt start', async ($, on) => {
  expect(firstLoad).toBeDefined()
  const h = mk(on, firstLoad, 100); await start($)
  const runs = await during(h, $, HUMAN + ' second load')
  const s = summary(runs)
  console.log('first prompt, second load:', JSON.stringify(s))
  expect([s.switches, s.receipt]).toEqual([0, 0])
  expect(s.all).toBeLessThanOrEqual(24 - 10)  // the end fixed beforehand: at least ten fewer than the 24 of 8.4.34 on this host
})
test('31st prompt of a session: no switch write, no receipt start of its own', async ($, on) => {
  const h = mk(on); await start($)
  for (let i = 0; i < 30; i++) await submit($, `${HUMAN} prior ${i}`)
  const runs = await during(h, $, HUMAN + ' measured')
  // the 30th prompt's receipt flush starts after ITS hook returned and may still run while this hook runs (not awaited by it): its write names uuid(30)
  const mine = (r: any) => isReceipt(r) && (String(r.argv[4] ?? '').includes(uuid(31)) || String(r.stdin ?? '').includes(uuid(31)))
  const s = { ...summary(runs), own: runs.filter((r: any) => !isReceipt(r) || mine(r)).length }
  console.log('31st prompt:', JSON.stringify(s))
  // the measured prompt is the 31st search: its own search row names uuid(31) (else the check by id above would be vacuous)
  expect(h.rows().filter((r: any) => r.event === 'search').map((r: any) => r.retrieval_id).slice(-2)).toEqual([uuid(30), uuid(31)])
  expect(s.switches).toBe(0)
  expect(runs.filter(mine).length).toBe(0)  // nothing of its own receipt
  expect(s.own).toBe(9)  // the hook's own starts (the 30th prompt's background settle excluded)
  expect(s.receipt).toBeLessThanOrEqual(2)  // at most the 30th prompt's write and row
})
const DIR = `${ROOT}/show-receipts-v2`
const end = ($: any) => $.session.end({ reason: 'other', sessionId: 'sess-1', resume: {} } as any)
const receiptFiles = (h: any) => [...h.files.keys()].filter((k: string) => k.startsWith(DIR + '/') && /\.(json|sent)$/.test(k))
test('order of host calls: the hook returns, then the receipt is written, then the drain sends it', async ($, on) => {
  const h = mk(on); await start($)
  const r0 = h.runs.length
  await submit($)
  const ret = h.runs.length  // every run recorded before this index happened before the hook returned
  expect(h.runs.slice(r0, ret).filter(isReceipt).length).toBe(0)
  await end($)  // session.end awaits the noted receipt's flush and the drain
  const after = h.runs.slice(ret)
  const write = after.findIndex((r: any) => r.argv[0] === '/bin/sh' && r.argv[2] === PRIVATE_WRITE_SH && String(r.argv[4]).startsWith(DIR + '/'))
  const send = after.findIndex((r: any) => r.argv[0] === 'node' && String(r.argv[1]).endsWith('/engine/show_receipt.js'))
  expect(write).toBeGreaterThanOrEqual(0)
  expect(send).toBeGreaterThan(write)  // on disk before its drain can claim it
  expect(after.filter((r: any) => r.argv[0] === 'node' && String(r.argv[1]).endsWith('/engine/show_receipt.js')).length).toBe(1)  // sent once
})
// CHANGED ON PURPOSE (fix round): this test pinned the WRONG behaviour ("the receipt is still written to disk" after the hook failed, although the
// original prompt went on without the context). A receipt is written only for lessons really handed to the host with this prompt.
test('a receipt noted, then the hook fails: NO receipt on disk, one not_shown row', async ($, on) => {
  // the clock fails ONCE, at its second call after this task's state (with its retrieval id) is saved: the first is the receipt's gate (the switch's
  // age), the second the search row's hook_ms, after the note
  const STATE = `${SDIR}/patterns-used-main.json`
  let h: any, n = 0, failed = false
  h = mk(on, {}, 0, { clockThrow: () => !failed && !!h?.files.get(STATE)?.includes(uuid(1)) && ++n === 2 && (failed = true) })
  await start($)
  await submit($)
  expect(failed).toBe(true)
  expect(h.rows().some((r: any) => r.event === 'error' && r.location === 'mod.prompt.submit')).toBe(true)  // the hook failed after its note
  expect(h.rows().some((r: any) => r.event === 'search')).toBe(false)  // before its search row
  await end($)
  expect(receiptFiles(h)).toEqual([])
  const rows = h.rows().filter((r: any) => r.event === 'show_receipt')
  expect(rows.map((r: any) => [r.status, r.retrieval_id, r.origin])).toEqual([['not_shown', uuid(1), 'prompt']])
  expect(Object.keys(rows[0]).some(k => /ids|log/.test(k))).toBe(false)  // no lesson ids, no text
})
test('next(out) rejects: no receipt on disk, one not_shown row', async ($, on) => {
  const h = mk(on, {}, 0, { submitThrow: () => true }); await start($)
  let threw = false
  await submit($).catch(() => { threw = true })
  expect(threw).toBe(true)
  await end($)
  expect(receiptFiles(h)).toEqual([])
  expect(h.rows().filter((r: any) => r.event === 'show_receipt').map((r: any) => r.status)).toEqual(['not_shown'])
})
test('the search row says receipt queued with its retrieval id; the settle writes the enqueued row for the same id', async ($, on) => {
  const h = mk(on); await start($)
  await submit($); await end($)
  const s = h.rows().find((r: any) => r.event === 'search')
  expect([s.receipt, s.retrieval_id, Number.isSafeInteger(s.receipt_call)]).toEqual(['queued', uuid(1), true])
  expect(h.rows().filter((r: any) => r.event === 'show_receipt' && r.retrieval_id === uuid(1)).map((r: any) => [r.status, r.receipt_call])).toEqual([['enqueued', s.receipt_call]])
})
test('two prompts interleaved: each receipt carries only its own lessons', async ($, on) => {
  // two answers with disjoint lessons and log ids (1000s for uuid(1), 2000s for uuid(2))
  const ans = (n: number) => { const o = JSON.parse(answer(n)); o.similar_patterns.forEach((p: any, i: number) => { p.id = `ctx-${n}00000000${i}-ab0${n}`; p.match_factors = { ...p.match_factors, retrieval_log_id: n * 1000 + i } }); return JSON.stringify(o) }
  let k = 0
  const h = host(on, { engine: () => ({ stdout: ans(++k) }), files: { [`${PROOT}/engine/search.js`]: '' } })
  await start($)
  await Promise.all([submit($, HUMAN + ' first of two'), submit($, HUMAN + ' second of two')])
  await end($)
  const byRid = Object.fromEntries(receiptFiles(h).map((f: string) => JSON.parse(h.files.get(f)!)).map((e: any) => [e.retrieval_id, e.shown_log_ids]))
  expect(Object.keys(byRid).sort()).toEqual([uuid(1), uuid(2)].sort())
  expect(byRid[uuid(1)].length > 0 && byRid[uuid(1)].every((x: number) => x >= 1000 && x < 2000)).toBe(true)
  expect(byRid[uuid(2)].length > 0 && byRid[uuid(2)].every((x: number) => x >= 2000 && x < 3000)).toBe(true)
})
test('session end while a settled receipt is still unwritten: one not_written row with its count', async ($, on) => {
  const h = mk(on, {}, 0, { mockClock: true, beforeWrite: (p: string) => p.startsWith(DIR + '/') ? new Promise(() => {}) : undefined })
  await start($)
  await submit($)
  let ended = false
  const e = end($).then(() => { ended = true })
  for (let i = 0; i < 200 && !ended; i++) await h.clock.advance(4000)  // the 4 s bound, on the mock clock only
  await e
  expect(receiptFiles(h)).toEqual([])
  // CHANGED (fix round): the field is count_up_to (was count): a settle that lost the race may still finish, so the row never under-counts
  expect(h.rows().filter((r: any) => r.event === 'show_receipt').map((r: any) => [r.status, r.count_up_to])).toEqual([['not_written', 1]])
})

// the HOST'S answer decides (handlers/show_receipt.ts shownBy): next(out) resolves to the prompt that entered, or { drop }
const statuses = (h: any) => h.rows().filter((r: any) => r.event === 'show_receipt').map((r: any) => r.status)
test('next(out) resolves { drop } (a later hook or a settings hook blocked the prompt): no receipt, one not_shown row', async ($, on) => {
  const h = mk(on, {}, 0, { submitAnswer: () => ({ drop: 'blocked by a settings hook' }) }); await start($)
  await submit($); await end($)
  expect([receiptFiles(h), statuses(h)]).toEqual([[], ['not_shown']])
})
test('next(out) resolves with a context that no longer holds ours (stripped by a lower hook): no receipt, one not_shown row', async ($, on) => {
  const h = mk(on, {}, 0, { submitAnswer: (e: any) => ({ text: e.text, context: ['another plugin\'s block'] }) }); await start($)
  await submit($); await end($)
  expect([receiptFiles(h), statuses(h)]).toEqual([[], ['not_shown']])
})
test('next(out) resolves with ours among other blocks: the receipt is written', async ($, on) => {
  const h = mk(on, {}, 0, { submitAnswer: (e: any) => ({ text: e.text, context: ['another plugin\'s block', ...(e.context ?? [])] }) }); await start($)
  await submit($); await end($)
  expect([receiptFiles(h).length, statuses(h)]).toEqual([1, ['enqueued', 'sent']])
})

// the turn-end hook of a skipped task (no tools: no_substantial_work), with shown lessons: its process starts between the start of turn.complete and its return
test('turn end of a skipped task: counted process starts', async ($, on) => {
  // without the show_receipt word: no receipt send of the prompt runs beside the measured hook
  const noRc = () => { const o = JSON.parse(answer(1)); o.supports = WORDS.filter(w => w !== 'show_receipt'); return { stdout: JSON.stringify(o) } }
  const h = host(on, { engine: noRc, files: { [`${PROOT}/engine/search.js`]: '' } }); await start($)
  await submit($); await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  const r0 = h.runs.length
  await $.turn.complete({ answer: 'done', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' } as any)
  const runs = h.runs.slice(r0)
  console.log('turn end, skipped task:', runs.length, JSON.stringify(runs.map((r: any) => r.argv[0] === '/bin/sh' ? 'sh:' + String(r.argv[4] ?? '').split('/').pop() : r.argv[0])))
  expect(h.rows().find((r: any) => r.event === 'learn_skipped')?.reason).toBe('no_substantial_work')
  expect(runs.length).toBeLessThanOrEqual(TURN_END_STARTS)
})
