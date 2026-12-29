// ACE mod suite: the SHOW RECEIPT (8.4.25 candidate): plugins/ace/mod/handlers/show_receipt.ts + io/receipt_queue.ts + engine/show_receipt.js.
// DESIGN PLAN (step 1; server contract rc187):
//  * Why: the display report (shown ids) travels only inside the learn trace; a skipped learn (trivial, < 3 tools, abort, replaced task, early session end, full
//    trace queue, state > 3 MiB) loses a real display, and /ace-search never reports. The receipt is separate from learning and never reads the task state.
//  * Contract: POST /retrieval/{retrieval_id}/shown, headers as /traces (the engine script reuses the AceClient: Authorization, X-ACE-Org, X-ACE-Project, X-ACE-Client),
//    body EXACTLY {"shown_log_ids":[int,...]}; [] = nothing shown; org/project only from the token (never in the body). retrieval_id must be a UUID (else nothing is sent).
//    200 = done. 404 / 422 = no retry (dead, 422 logged as a bug). 503 and every other failure = retry with a wait (idempotent: the server unions ids).
//    <= 200 reports per window per project; never more ids than were delivered (list capped at the delivered count, integers only, deduped).
//  * Where it is enqueued (ONE helper, handlers/show_receipt.ts noteReceipt, called right where the delivery is recorded; never throws, never delays the tool/prompt beyond one small file write):
//    prompt-time context (origin prompt, main prompt + machine prompts), subagent spawn (agent), late inject of a resumed run (late), domain shift (domain),
//    trigger at action (action), /ace-search (command). Each also on the control arm (arm does not inject) and when dedupe/filter leaves no row: shown_log_ids [] .
//    Interactive and headless alike. The post-compaction re-inject re-shows an earlier search: no new receipt (same retrieval_id).
//  * Dedupe: one entry per PAIR (retrieval_id, delivered id set): file <id>.<8 hex of sha256 of the sorted ids>.json. The same set again enqueues nothing; a later delivery of the same
//    retrieval_id whose ids are not all covered by its earlier entries is a SECOND receipt with that delivery's full id set (the server unions); an empty set after an earlier entry adds nothing.
//    A SENT entry stays as a tombstone (state 'sent') so a re-delivery after success never sends twice; tombstones/dead entries go after 7 days.
//  * receipt_unavailable: the send script exits 3 (gate: no client.request / no engine core): one log row per drain (reason no_request | no_engine), counts only.
//  * Durability: the entry is written (private 0600, atomic, pyDumps) BEFORE any send, in <root>/show-receipts/<id>.json; a dying process leaves a pending entry the next
//    session.start / delivery / session.end drain sends. Records that are read and rewritten go through pyDumps (PyFloat trap), never JSON.stringify.
//  * Send: drain = up to 5 due entries per run, single-flight, started WITHOUT awaiting after an enqueue (never blocks), awaited at session.end; skipped while the token
//    is held (auth_held: no attempt counted). Retry: attempts+1, next_at = now + BACKOFF[attempts-1] (60, 300, 1800, 7200, 43200 s), dead at 6 attempts or older than 7 days.
//  * Capability: supports "show_receipt" stored like action_trigger (show-receipt.json, io/state.ts showReceiptAnnounced); OFF = nothing enqueued, nothing sent.
//    Also nothing with ACE_TRACE_SINK set or a disabled project.
//  * Privacy: the entry holds the id, integer log ids, a flag, origin, task/session id, org/project ids, counts; no prompt, no pattern text, no path. The send body has only shown_log_ids.
//  * Bound: 200 PENDING entries; a new receipt beyond it is refused with a log row (status dropped, reason queue_full). 2,000 files is the hard stop: there the oldest
//    sent / dead tombstones make room (never a pending entry), so a folder of finished work never blocks a receipt.
//  * Transport: ONE adapter (io/receipt_transport.ts) runs `node engine/show_receipt.js` (stdin {retrieval_id, shown_log_ids, org, project}); exit 0 = ok,
//    exit 4 = permanent (stderr line `ace_receipt_response {"status":404|422}`), anything else = retry.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import S100 from './fixtures/search_100.ts'
import * as C from '../lib/cohort.ts'
import * as H from '../io/health.ts'
import { pyDumps, pyLoads } from '../lib/pyjson.ts'
import { CWD, HUMAN, PRJ, PROOT, ROOT, SDIR, SID, done, host, mainTask, spawn, submit } from './helpers.ts'

const T0S = 1_800_000_000
const SCRIPT = `${PROOT}/engine/show_receipt.js`
const DIR = `${ROOT}/show-receipts`
const SWF = `${ROOT}/${C.switchFileFor('show-receipt.json', 'org_t', PRJ)}`
const ON = { [SWF]: JSON.stringify({ on: true, at: T0S, org: 'org_t', project: PRJ }) }
const RID: string = JSON.parse(S8).retrieval_id
const IDS8: number[] = JSON.parse(S8).similar_patterns.map((p: any) => p.match_factors?.retrieval_log_id).filter(Number.isInteger)
const withRid = (rid: string, base = S8) => JSON.stringify({ ...JSON.parse(base), retrieval_id: rid })
const R2 = '22222222-2222-4222-8222-222222222222', R3 = '33333333-3333-4333-8333-333333333333'
const DOMAINS = { [`${ROOT}/projects/${PRJ}/domains.json`]: JSON.stringify({ 'ace-cli': 3 }) }
const mk = (o: any = {}) => host(o.on, { search: () => ({ stdout: S8 }), ...o.opts, files: { ...(o.off ? {} : ON), ...(o.files ?? {}) } })
const sends = (h: any) => h.runs.filter((r: any) => r.argv[0] === 'node' && r.argv[1] === SCRIPT)
const body = (r: any) => JSON.parse(r.stdin)
const entries = (h: any) => [...h.files.entries()].filter(([k]) => k.startsWith(DIR + '/') && k.endsWith('.json')).map(([k, v]: any) => ({ k, e: JSON.parse(v) }))
const entryOf = (h: any, rid = RID) => entries(h).find(x => x.e.retrieval_id === rid)?.e
const until = async (f: () => boolean) => { for (let i = 0; i < 400 && !f(); i++) await new Promise(r => setTimeout(r, 5)) }
const start = ($: any, interactive = true) => $.session.start({ cwd: CWD, surface: null, isInteractive: interactive } as any)
const end = ($: any) => $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)
const rowsOf = (h: any) => h.rows().filter((r: any) => r.event === 'show_receipt')
const cmdSearch = ($: any, q: string) => $.command.run({ command: 'ace-search', args: q, origin: { kind: 'composer' } } as any)

test('capability: serverShowReceipt reads supports', () => {
  const f = (C as any).serverShowReceipt
  expect([f?.({ supports: ['show_receipt'] }), f?.({ supports: ['user_messages'] }), f?.({})]).toEqual([true, false, undefined])
})
test('prompt-time delivery: one entry with the exact shown ids, sent once with the exact body contract', async ($, on) => {
  const h = mk({ on }); await start($); await submit($)
  await until(() => sends(h).length >= 1)
  const e = entryOf(h)!, shown = h.state()!.shown_searches[0].log_ids
  expect([e.retrieval_id, e.shown_log_ids, e.nothing_shown, e.origin]).toEqual([RID, shown, false, 'prompt'])
  expect(shown.length).toBeGreaterThan(0)
  expect(sends(h).length).toBe(1)
  expect(Object.keys(body(sends(h)[0])).sort()).toEqual(['org', 'project', 'retrieval_id', 'shown_log_ids'])
  expect([body(sends(h)[0]).retrieval_id, body(sends(h)[0]).shown_log_ids]).toEqual([RID, shown])
})
test('headless: the receipt is enqueued and sent too', async ($, on) => {
  const h = mk({ on }); await start($, false); await submit($)
  await until(() => sends(h).length >= 1)
  expect(sends(h).length).toBe(1)
})
test('switch off (no announcement): nothing enqueued, nothing sent, no dir', async ($, on) => {
  const h = mk({ on, off: true }); await start($); await submit($); await end($)
  expect([entries(h).length, sends(h).length]).toEqual([0, 0])
})
test('independent of learn: no tools (learn skipped), early session end', async ($, on) => {
  const h = mk({ on }); await start($); await submit($); await end($)
  expect(h.learns().length).toBe(0)
  expect(sends(h).length).toBe(1)
  expect(entryOf(h)!.state).toBe('sent')
})
test('independent of learn: aborted turn and a replaced task each keep their receipt', async ($, on) => {
  const n = [S8, withRid(R2), withRid(R3)]; let i = 0
  const h = mk({ on, opts: { search: () => ({ stdout: n[Math.min(i++, 2)]! }) } }); await start($)
  await submit($); await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.turn.complete({ answer: '', durationMs: 5, isAborted: true, turnId: 't1', reason: 'abort' } as any)
  await submit($, 'a second and different task text for the replaced task')
  await until(() => sends(h).length >= 2)
  expect(entries(h).map(x => x.e.retrieval_id).sort()).toEqual([RID, R2].sort())
})
test('independent of learn: full trace queue, failing queue, state over 3 MiB', async ($, on) => {
  const files: any = { [`${SDIR}/patterns-used-main.json`]: JSON.stringify({ task_session_id: 'old', user_prompt: 'x'.repeat(3.2 * 1024 * 1024) }) }
  for (let i = 0; i < 200; i++) files[`${ROOT}/trace-queue/q${i}.json`] = '{}'
  const h = mk({ on, files, opts: { queueExit: 1 } }); await start($); await mainTask($, h); await done($)
  await until(() => sends(h).length >= 1)
  expect(entryOf(h)!.retrieval_id).toBe(RID)
  expect(sends(h).length).toBe(1)
})
test('/ace-search enqueues (origin command) with the ids it displayed, integers only, capped at the delivered count', async ($, on) => {
  const odd = JSON.stringify({ ...JSON.parse(S8), similar_patterns: JSON.parse(S8).similar_patterns.map((p: any, k: number) => k === 0 ? { ...p, match_factors: { ...p.match_factors, retrieval_log_id: 'x' } } : p) })
  const h = mk({ on, opts: { search: () => ({ stdout: odd }) } }); await start($, false); await cmdSearch($, 'jq quoting in the statusline script')
  await until(() => sends(h).length >= 1)
  const e = entryOf(h)!
  expect([e.origin, e.nothing_shown, e.shown_log_ids.every(Number.isInteger), e.shown_log_ids.length <= JSON.parse(S8).similar_patterns.length]).toEqual(['command', false, true, true])
  expect(new Set(e.shown_log_ids).size).toBe(e.shown_log_ids.length)
  expect(e.shown_log_ids).not.toContain('x')
})
test('control arm: shown_log_ids [] and nothing_shown true, sent', async ($, on) => {
  const h = mk({ on, opts: { env: { ACE_AB_CONTROL_PCT: '100' } } }); await start($); await submit($)
  await until(() => sends(h).length >= 1)
  expect([entryOf(h)!.shown_log_ids, entryOf(h)!.nothing_shown, body(sends(h)[0]).shown_log_ids]).toEqual([[], true, []])
})
test('fully filtered result (everything already visible): nothing shown, sent', async ($, on) => {
  const seq = [S8, withRid(R2)]; let i = 0
  const h = mk({ on, opts: { search: () => ({ stdout: seq[Math.min(i++, 1)]! }) } }); await start($)
  await submit($); await submit($, 'another different task text to search again please')
  await until(() => sends(h).length >= 2)
  expect([entryOf(h, R2)!.shown_log_ids, entryOf(h, R2)!.nothing_shown]).toEqual([[], true])
})
test('trigger at action: receipt origin action, also on the control arm (nothing shown)', async ($, on) => {
  const ACT = `${ROOT}/${C.switchFileFor('action-trigger-async.json', 'org_t', PRJ)}`
  const eng = (stdin?: string) => { const b = JSON.parse(stdin ?? '{}'); const d = JSON.parse(b.origin === 'action' ? withRid(R2) : S100); return { stdout: JSON.stringify({ ...d, supports: ['action_trigger_async', 'show_receipt'] }) } }
  const h = host(on, { engine: eng, env: { ACE_AB_CONTROL_PCT: '100' }, files: { ...ON, [ACT]: JSON.stringify({ on: true, at: T0S, org: 'org_t', project: PRJ }), [`${PROOT}/engine/search.js`]: '' } })
  await start($); await submit($); await $.turn.start({ text: HUMAN, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Read', file_path: `${CWD}/src/deep/foo.py` } as any)
  await until(() => entries(h).some(x => x.e.origin === 'action'))
  expect(entries(h).find(x => x.e.origin === 'action')!.e).toMatchObject({ retrieval_id: R2, shown_log_ids: [], nothing_shown: true })
})
test('one receipt per retrieval_id: the same id delivered twice is one entry, one send', async ($, on) => {
  const h = mk({ on }); await start($); await submit($); await submit($, 'a second prompt with a long enough text here'); await until(() => sends(h).length >= 1)
  await end($)
  expect([entries(h).length, sends(h).length]).toEqual([1, 1])
})
test('no duplicate after success: a re-delivery of a sent id sends nothing, the tombstone stays', async ($, on) => {
  const h = mk({ on }); await start($); await submit($); await end($)
  expect(entryOf(h)!.state).toBe('sent')
  await submit($, 'a second prompt with a long enough text here'); await end($)
  expect([entries(h).length, sends(h).length]).toEqual([1, 1])
})
test('a retrieval id that is no UUID is never sent or queued', async ($, on) => {
  const h = mk({ on, opts: { search: () => ({ stdout: withRid('ret-tiny') }) } }); await start($); await submit($); await end($)
  expect([entries(h).length, sends(h).length]).toEqual([0, 0])
  expect(rowsOf(h).some((r: any) => r.status === 'skipped' && r.reason === 'no_uuid')).toBe(true)
})
test('failure: retried only after the backoff (60 s), then sent; 503 and unknown errors retry', async ($, on) => {
  let n = 0
  const h = mk({ on, opts: { receipt: () => ({ exitCode: n++ === 0 ? 1 : 0, stderr: 'ace_receipt_response {"status":503}' }) } }); await start($); await submit($)
  await until(() => sends(h).length >= 1)
  const e1 = entryOf(h)!
  expect([e1.state, e1.attempts, e1.next_at]).toEqual(['pending', 1, h.now() + 60_000])
  h.advance(30_000); await end($); expect(sends(h).length).toBe(1)
  h.advance(31_000); await end($); expect(sends(h).length).toBe(2)
  expect(entryOf(h)!.state).toBe('sent')
})
for (const [st, why] of [[404, 'not_found'], [422, 'bad_shape']] as const)
  test(`${st}: no retry, dead at once${st === 422 ? ', logged as a bug' : ''}`, async ($, on) => {
    const h = mk({ on, opts: { receipt: () => ({ exitCode: 4, stderr: `ace_receipt_response {"status":${st}}` }) } }); await start($); await submit($)
    await until(() => entryOf(h)?.state === 'dead')
    h.advance(86_400_000); await end($)
    expect([sends(h).length, entryOf(h)!.attempts, entryOf(h)!.last_error]).toEqual([1, 1, why])
    if (st === 422) expect(rowsOf(h).some((r: any) => r.status === 'dead' && r.reason === 'bad_shape')).toBe(true)
  })
test('dead after 6 failed attempts, never sent again', async ($, on) => {
  const h = mk({ on, opts: { receipt: () => ({ exitCode: 1 }) } }); await start($); await submit($)
  await until(() => sends(h).length >= 1)
  for (let i = 0; i < 8; i++) { h.advance(13 * 3600_000); await end($) }
  expect([sends(h).length, entryOf(h)!.state, entryOf(h)!.attempts]).toEqual([6, 'dead', 6])
})
test('a killed (timed out) transport counts as a failure, never throws into the prompt', async ($, on) => {
  const h = mk({ on, opts: { receipt: () => ({ killed: true }) } }); await start($); const r: any = await submit($)
  expect(r).toBeDefined()
  await until(() => entryOf(h)?.attempts === 1)
  expect(entryOf(h)!.state).toBe('pending')
})
test('queue bound: 200 entries in the dir, a new receipt is refused with a row', async ($, on) => {
  const files: any = {}
  for (let i = 0; i < 200; i++) files[`${DIR}/${String(i).padStart(8, '0')}-0000-4000-8000-000000000000.json`] = pyDumps({ v: 1, retrieval_id: `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`, shown_log_ids: [1], nothing_shown: false, origin: 'prompt', state: 'pending', attempts: 1, next_at: 1_900_000_000_000, created_at: 1_800_000_000_000 })
  const h = mk({ on, files }); await start($); await submit($)
  await until(() => rowsOf(h).some((r: any) => r.status === 'dropped'))
  expect([entries(h).length, entryOf(h)]).toEqual([200, undefined])
  expect(rowsOf(h).find((r: any) => r.status === 'dropped').reason).toBe('queue_full')
})
test('PyFloat trap: a rewritten entry keeps a fractional number and is pyDumps text (no {"v":..})', async ($, on) => {
  const rid = '44444444-4444-4444-8444-444444444444'
  const files = { [`${DIR}/${rid}.json`]: pyDumps({ v: 1, retrieval_id: rid, shown_log_ids: [7], nothing_shown: false, origin: 'prompt', state: 'pending', attempts: 0, next_at: 0, created_at: 1_800_000_000_000.5 }) }
  const h = mk({ on, files, opts: { receipt: () => ({ exitCode: 1 }) } }); await start($); await end($)
  const t = h.files.get(`${DIR}/${rid}.json`)!
  expect(t).not.toMatch(/\{"v":\s*[\d.]+\}/)
  expect(t).toBe(pyDumps(pyLoads(t)))
  expect(JSON.parse(t).attempts).toBe(1)
  expect(t).toContain('1800000000000.5')
})
test('privacy: entries and the send hold ids and counts only (no prompt text, no path, no pattern text)', async ($, on) => {
  const h = mk({ on }); await start($); await submit($); await end($)
  const allowed = ['attempts', 'created_at', 'last_error', 'nothing_shown', 'next_at', 'org', 'origin', 'project', 'retrieval_id', 'session_id', 'sent_at', 'shown_log_ids', 'state', 'v']
  const e = entryOf(h)!
  expect(Object.keys(e).filter(k => !allowed.includes(k))).toEqual([])
  for (const t of [JSON.stringify(e), sends(h)[0].stdin]) for (const bad of [HUMAN.slice(0, 20), CWD + '/', '/home/u', 'ace-cli search', 'Second line']) expect(t).not.toContain(bad)
})

const slice = (rid: string, n: number) => { const d = JSON.parse(S8); return JSON.stringify({ ...d, retrieval_id: rid, similar_patterns: d.similar_patterns.slice(0, n) }) }
test('pair tombstone: the same retrieval id with NEW ids is a second receipt with the new delivery\'s full set; the same set never again', async ($, on) => {
  const seq = [slice(RID, 3), slice(RID, 6), slice(RID, 6)]; let i = 0
  const h = mk({ on, opts: { search: () => ({ stdout: seq[Math.min(i++, 2)]! }) } }); await start($)
  await submit($); await submit($, 'a second prompt with a long enough text here'); await submit($, 'a third prompt with yet another long enough text')
  await until(() => sends(h).length >= 2)
  await end($)
  const got = sends(h).map(r => body(r).shown_log_ids)
  expect(got.length).toBe(2)
  expect(got[0].length).toBe(3)
  expect(got[1].every((x: number) => !got[0].includes(x))).toBe(true)  // the second delivery showed only rows not yet visible: its full set
  expect(entries(h).filter(x => x.e.retrieval_id === RID).length).toBe(2)
})
test('pair tombstone: an empty set after an earlier receipt of the same id adds nothing', async ($, on) => {
  const seq = [slice(RID, 3), slice(RID, 3)]; let i = 0
  const h = mk({ on, opts: { search: () => ({ stdout: seq[Math.min(i++, 1)]! }) } }); await start($)
  await submit($); await submit($, 'a second prompt with a long enough text here'); await end($)
  expect([entries(h).length, sends(h).length]).toEqual([1, 1])
})
for (const [err, reason] of [['gate: no client.request', 'no_request'], ['gate: no_cli', 'no_engine']] as const)
  test(`receipt_unavailable (${reason}): exit 3 gives one counts-only row per drain, entries stay pending`, async ($, on) => {
    const files: any = {}
    for (const r of [R2, R3]) files[`${DIR}/${r}.json`] = pyDumps({ v: 1, retrieval_id: r, shown_log_ids: [1], nothing_shown: false, origin: 'prompt', state: 'pending', attempts: 0, next_at: 0, created_at: 1_800_000_000_000, project: PRJ, org: 'org_t' })
    const h = mk({ on, files, opts: { receipt: () => ({ exitCode: 3, stderr: err }) } }); await start($); await end($)
    const rows = h.rows().filter((r: any) => r.event === 'receipt_unavailable')
    expect(rows.length).toBe(1)
    expect([rows[0].reason, Object.keys(rows[0]).filter(k => !['timestamp', 'event', 'reason', 'retrieval_id', 'session_id', 'source', 'count'].includes(k))]).toEqual([reason, []])
    expect(entries(h).every(x => x.e.state === 'pending')).toBe(true)
  })

// 8.4.34 fix: a folder full of sent / dead tombstones never blocks a new receipt (measured: 2,000 sent tombstones, 0 pending, every new receipt dropped queue_full)
const NOW = 1_800_000_000_000, DAY = 86_400_000
const rid8 = (i: number) => `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`
const tomb = (i: number, state = 'sent', ageMs = DAY + (i % 6) * DAY + i * 1000) => [`${DIR}/${rid8(i)}.00000000.json`, pyDumps({ v: 1, retrieval_id: rid8(i), shown_log_ids: [1], nothing_shown: false, origin: 'prompt', state, attempts: 1, next_at: 0, created_at: NOW - ageMs - 5000, ...(state === 'sent' ? { sent_at: NOW - ageMs } : {}) })] as const
const pend = (i: number) => [`${DIR}/${rid8(i)}.00000000.json`, pyDumps({ v: 1, retrieval_id: rid8(i), shown_log_ids: [1], nothing_shown: false, origin: 'prompt', state: 'pending', attempts: 1, next_at: 1_900_000_000_000, created_at: NOW })] as const
const ageOf = (i: number) => DAY + (i % 6) * DAY + i * 1000
test('self-repair: 2,000 sent tombstones (ages 1-7 d), 0 pending: the new receipt is enqueued, the oldest tombstones go, the folder stays at the hard stop', async ($, on) => {
  const files: any = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => tomb(i)))
  const h = mk({ on, files }); await start($); await submit($)
  await until(() => rowsOf(h).some((r: any) => r.status === 'enqueued' || r.status === 'dropped'))
  expect(rowsOf(h).filter((r: any) => r.status === 'dropped').length).toBe(0)
  expect(rowsOf(h).some((r: any) => r.status === 'enqueued')).toBe(true)
  expect(entryOf(h)).toBeDefined()
  expect(entries(h).length).toBeLessThanOrEqual(2000)
  const kept = new Set(entries(h).map(x => x.e.retrieval_id))
  const byAge = Array.from({ length: 2000 }, (_, i) => i).sort((a, b) => ageOf(b) - ageOf(a))
  expect(kept.has(rid8(byAge[0]!))).toBe(false)  // the oldest tombstone is gone
  expect(byAge.slice(-1000).every(i => kept.has(rid8(i)))).toBe(true)  // the newest are kept
})
test('hard stop with dead tombstones and unreadable files: room is made from tombstones only, unreadable files stay and are not pending', async ($, on) => {
  const files: any = Object.fromEntries([...Array.from({ length: 1000 }, (_, i) => tomb(i, 'dead')), ...Array.from({ length: 990 }, (_, i) => tomb(1000 + i))])
  for (let i = 0; i < 10; i++) files[`${DIR}/bad${i}.json`] = '{not json'
  const h = mk({ on, files }); await start($); await submit($)
  await until(() => rowsOf(h).some((r: any) => r.status === 'enqueued' || r.status === 'dropped'))
  expect(rowsOf(h).some((r: any) => r.status === 'enqueued')).toBe(true)
  expect(Array.from({ length: 10 }, (_, i) => h.files.has(`${DIR}/bad${i}.json`)).every(Boolean)).toBe(true)
  expect([...h.files.keys()].filter(k => k.startsWith(DIR + '/') && k.endsWith('.json')).length).toBeLessThanOrEqual(2000)
})
test('hard stop with 200 pending among 1,800 tombstones: still queue_full, nothing removed', async ($, on) => {
  const files: any = Object.fromEntries([...Array.from({ length: 200 }, (_, i) => pend(i)), ...Array.from({ length: 1800 }, (_, i) => tomb(200 + i))])
  const h = mk({ on, files }); await start($); await submit($)
  await until(() => rowsOf(h).some((r: any) => r.status === 'dropped'))
  expect(rowsOf(h).find((r: any) => r.status === 'dropped').reason).toBe('queue_full')
  expect([entries(h).length, entryOf(h)]).toEqual([2000, undefined])
})
test('drain sweep: a tombstone older than 7 days goes, a younger one stays', async ($, on) => {
  const files: any = Object.fromEntries([tomb(1, 'sent', 8 * DAY), tomb(2, 'sent', 6 * DAY)])
  const h = mk({ on, files }); await start($); await end($)
  expect([h.files.has(tomb(1)[0]), h.files.has(tomb(2)[0])]).toEqual([false, true])
})

// /ace-doctor sign: a kind of work whose rows in the last hour say "dropped" more often than "sent" shows a ✗ and the two counts
const dropLine = async (...a: any[]): Promise<string> => (H as any).dropLine(...a)
const logRow = (ageMs: number, status: string) => pyDumps({ timestamp: new Date(NOW - ageMs).toISOString(), event: 'show_receipt', status, ...(status === 'dropped' ? { reason: 'queue_full' } : {}), origin: 'prompt', session_id: SID, source: 'mod', plugin_version: '8.4.33' })
const grepHost = (text: string): any => ({ fs: { exists: async (p: string) => p.endsWith('/ace-relevance.jsonl') }, process: { run: async () => ({ exitCode: text ? 0 : 1, stdout: text, stderr: '' }) } })
test('doctor: the measured state (dropped queue_full in the last hour, 0 sent) prints a ✗ with both counts', async () => {
  const text = Array.from({ length: 7 }, (_, i) => logRow(i * 60_000, 'dropped')).join('\n') + '\n' + logRow(2 * 3600_000, 'sent') + '\n'
  const l = await dropLine(grepHost(text), '/l', NOW, 'show_receipt', 'receipts')
  expect(l).toContain('✗'); expect(l).toContain('dropped 7'); expect(l).toContain('sent 0')
})
test('doctor: more sent than dropped in the last hour is no ✗', async () => {
  const text = [logRow(60_000, 'sent'), logRow(120_000, 'sent'), logRow(180_000, 'dropped'), logRow(4 * 3600_000, 'dropped'), logRow(5 * 3600_000, 'dropped')].join('\n') + '\n'
  const l = await dropLine(grepHost(text), '/l', NOW, 'show_receipt', 'receipts')
  expect(l).not.toContain('✗'); expect(l).toContain('sent 2'); expect(l).toContain('dropped 1')
  expect(await dropLine(grepHost(''), '/l', NOW, 'show_receipt', 'receipts')).not.toContain('✗')
})
test('doctor: /ace-doctor has the receipts line', async ($, on) => {
  mk({ on }); await start($)
  const t = (await $.command.run({ command: 'ace-doctor', args: '', origin: { kind: 'composer' } } as any)).text as string
  expect(t).toMatch(/^receipts /m)
})
