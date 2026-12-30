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
//    A SENT entry is renamed <base>.sent so a re-delivery within the hour never sends twice (the server ignores a second identical receipt anyway); dead ones stay 7 days.
//  * receipt_unavailable: the send script exits 3 (gate: no client.request / no engine core): one log row per drain (reason no_request | no_engine), counts only.
//  * Durability: the entry is written (private 0600, atomic, pyDumps) BEFORE any send, in <root>/show-receipts-v2/<id>.<hash>.json (8.4.34; was show-receipts/); a dying process leaves a pending entry the next
//    session.start / delivery / session.end drain sends. Records that are read and rewritten go through pyDumps (PyFloat trap), never JSON.stringify.
//  * Send: drain = up to 5 due entries per run, single-flight, started WITHOUT awaiting after an enqueue (never blocks), awaited at session.end; skipped while the token
//    is held (auth_held: no attempt counted). Retry: attempts+1, next_at = now + BACKOFF[attempts-1] (60, 300, 1800, 7200, 43200 s), dead at 6 attempts or older than 7 days.
//  * Capability: supports "show_receipt" stored like action_trigger (show-receipt.json, io/state.ts showReceiptAnnounced); OFF = nothing enqueued, nothing sent.
//    Also nothing with ACE_TRACE_SINK set or a disabled project.
//  * Privacy: the entry holds the id, integer log ids, a flag, origin, task/session id, org/project ids, counts; no prompt, no pattern text, no path. The send body has only shown_log_ids.
//  * Bound: 200 WAITING names (<base>.json); a new receipt beyond it is refused with a log row (status dropped, reason queue_full). Sent / dead markers never block;
//    sent markers live 1 h, dead ones 7 days, at most 2,000 markers (the drain removes the oldest by the listing's mtime).
//  * Transport: ONE adapter (io/receipt_transport.ts) runs `node engine/show_receipt.js` (stdin {retrieval_id, shown_log_ids, org, project}); exit 0 = ok,
//    exit 4 = permanent (stderr line `ace_receipt_response {"status":404|422}`), anything else = retry.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import S100 from './fixtures/search_100.ts'
import * as C from '../lib/cohort.ts'
import * as H from '../io/health.ts'
import * as S from '../handlers/show_receipt.ts'
import { pyDumps, pyLoads } from '../lib/pyjson.ts'
import { CWD, HUMAN, PRJ, PROOT, REL, ROOT, SDIR, SID, done, host, mainTask, spawn, submit, quiet, until as strictUntil } from './helpers.ts'

const T0S = 1_800_000_000
const SCRIPT = `${PROOT}/engine/show_receipt.js`
const DIR = `${ROOT}/show-receipts-v2`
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
const entries = (h: any) => [...h.files.entries()].filter(([k]) => k.startsWith(DIR + '/') && /\.(json|sent|dead)$/.test(k)).map(([k, v]: any) => ({ k, e: JSON.parse(v) }))
const entryOf = (h: any, rid = RID) => entries(h).find(x => x.e?.retrieval_id === rid)?.e
// strict: running out of rounds is an error naming the condition (it used to return silently)
const until = (f: () => boolean) => strictUntil(f.toString(), f)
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
  await until(() => entries(h).length >= 2)  // both receipts are queued (the first prompt's drain throttles the second's send; the session end sends it)
  await quiet(h)
  expect(sends(h).length).toBe(1)
  expect(entries(h).map(x => x.e.retrieval_id).sort()).toEqual([RID, R2].sort())
  await end($); await quiet(h)  // the session end drains the second (throttled) receipt
  expect(sends(h).map(r => body(r).retrieval_id)).toEqual([RID, R2])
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
  await until(() => entries(h).length >= 2)  // both receipts are queued (the first prompt's drain throttles the second's send; the session end sends it)
  await quiet(h)
  expect(sends(h).length).toBe(1)
  expect([entryOf(h, R2)!.shown_log_ids, entryOf(h, R2)!.nothing_shown]).toEqual([[], true])
  await end($); await quiet(h)  // the session end drains the second (throttled) receipt
  expect(sends(h).map(r => body(r).retrieval_id)).toEqual([RID, R2])
  expect(body(sends(h)[1]!).shown_log_ids).toEqual([])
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
  await until(() => entries(h).length >= 2)  // both receipts are queued (the first prompt's drain throttles the second's send; the session end sends it)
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

// 8.4.34: the queue is <root>/show-receipts-v2: a waiting entry is <rid>.<hash>.json; when sent it is renamed <rid>.<hash>.sent (kept ONE hour, by the
// listing's mtime), a dead one <rid>.<hash>.dead (kept 7 days). The prompt path counts and classifies by ONE listing and opens no queue file (only the earlier
// entries of the same retrieval id). The old folder <root>/show-receipts (measured: 2,000 sent tombstones, every new receipt dropped queue_full) is never touched
// by the prompt path; the session-end drain clears it 50 files per pass, a still-waiting old entry is moved into the new queue (sent, never lost).
const OLD = `${ROOT}/show-receipts`
const NOW = 1_800_000_000_000, DAY = 86_400_000
const rid8 = (i: number) => `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`
const rec = (i: number, state: string, o: any = {}) => pyDumps({ v: 1, retrieval_id: rid8(i), shown_log_ids: [1], nothing_shown: false, origin: 'prompt', org: 'org_t', project: PRJ, state, attempts: 1, next_at: state === 'pending' ? 0 : 0, created_at: NOW - DAY, ...(state === 'sent' ? { sent_at: NOW - DAY } : {}), ...o })
const touched = (h: any, dir: string) => [...h.reads.filter((p: string) => p === dir || p.startsWith(dir + '/')), ...h.runs.filter((r: any) => r.argv.some((a: string) => a === dir || a.startsWith(dir + '/')))]
const oldCount = (h: any) => [...h.files.keys()].filter(k => k.startsWith(OLD + '/')).length
// the prompt path's own queue reads: a FIRST prompt runs the (throttled, once per 60 s) detached drain; once it is done, a SECOND prompt's reads are its own
const nRead = (h: any, p: string) => h.reads.filter((x: string) => x === p).length
const twoPrompts = (on: any, files: any) => { const seq = [withRid(R2), S8]; let i = 0; return mk({ on, files, opts: { search: () => ({ stdout: seq[Math.min(i++, 1)]! }) } }) }
const decided = (h: any) => rowsOf(h).filter((r: any) => r.status === 'enqueued' || r.status === 'dropped').length
test('measured state: 2,000 old sent tombstones; the prompt path neither reads nor deletes any old file, the receipt is enqueued, no dropped row', async ($, on) => {
  const files: any = {}
  for (let i = 0; i < 2000; i++) files[`${OLD}/${rid8(i)}.00000000.json`] = rec(i, 'sent', { sent_at: NOW - DAY - (i % 6) * DAY })
  const h = mk({ on, files }); await start($); await submit($)
  await until(() => rowsOf(h).some((r: any) => r.status === 'enqueued' || r.status === 'dropped'))
  expect(touched(h, OLD)).toEqual([])
  expect(oldCount(h)).toBe(2000)
  expect(rowsOf(h).filter((r: any) => r.status === 'dropped').length).toBe(0)
  expect(rowsOf(h).some((r: any) => r.status === 'enqueued')).toBe(true)
  expect(entryOf(h)).toBeDefined()
})
test('old folder: each session-end drain clears at most 50 old files; a waiting old entry is sent from the new queue; the new queue is not touched otherwise', async ($, on) => {
  const files: any = { [`${DIR}/${rid8(9000)}.00000000.sent`]: rec(9000, 'sent') }
  for (let i = 0; i < 120; i++) files[`${OLD}/${rid8(i)}.00000000.json`] = rec(i, 'sent')
  files[`${OLD}/bad.json`] = '{not json'
  for (const i of [500, 501]) files[`${OLD}/${rid8(i)}.00000000.json`] = rec(i, 'pending', { attempts: 0 })
  const h = mk({ on, files }); h.mtime.set(`${OLD}/bad.json`, NOW - 8 * DAY)  // an unreadable old file goes only after 7 days
  await start($)
  const seen: number[] = []
  for (let k = 0; k < 4; k++) { await end($); seen.push(oldCount(h)) }
  expect(seen).toEqual([73, 23, 0, 0])
  expect(sends(h).map(r => body(r).retrieval_id).sort()).toEqual([rid8(500), rid8(501)])
  expect([entryOf(h, rid8(500))?.state, entryOf(h, rid8(501))?.state]).toEqual(['sent', 'sent'])
  expect(h.files.has(`${DIR}/${rid8(9000)}.00000000.sent`)).toBe(true)
})
test('300 markers younger than an hour + 3 waiting: the prompt path opens none of them, the receipt is written', async ($, on) => {
  const files: any = {}, W = [7001, 7002, 7003].map(i => `${DIR}/${rid8(i)}.00000000.json`)
  for (let i = 0; i < 300; i++) files[`${DIR}/${rid8(i)}.00000000.sent`] = rec(i, 'sent')
  W.forEach((p, k) => { files[p] = rec(7001 + k, 'pending', { next_at: 1_900_000_000_000 }) })
  const h = twoPrompts(on, files); await start($)
  await until(() => W.every(p => nRead(h, p) >= 1))  // the start drain is done (else the first prompt's drain joins it and sets no throttle)
  await submit($)
  await until(() => W.every(p => nRead(h, p) >= 2) && entries(h).some(x => x.e.retrieval_id === R2 && x.k.endsWith('.sent')))  // start drain + the first prompt's drain are done
  const i0 = h.reads.length, d0 = decided(h)
  await submit($, 'a second prompt with a long enough text here')
  await until(() => decided(h) > d0)
  expect(h.reads.slice(i0).filter((p: string) => p.startsWith(DIR + '/'))).toEqual([])
  expect(h.reads.filter((p: string) => p.endsWith('.sent'))).toEqual([])  // a marker is never opened, by anyone
  expect(rowsOf(h).filter((r: any) => r.status === 'enqueued').length).toBe(2)
  expect(entryOf(h)).toBeDefined()
})
test('200 waiting names: queue_full, decided by the listing alone', async ($, on) => {
  const files: any = {}, W: string[] = []
  for (let i = 0; i < 200; i++) { const p = `${DIR}/${rid8(i)}.00000000.json`; W.push(p); files[p] = rec(i, 'pending', { next_at: 1_900_000_000_000 }) }
  for (let i = 300; i < 400; i++) files[`${DIR}/${rid8(i)}.00000000.sent`] = rec(i, 'sent')
  const h = twoPrompts(on, files); await start($)
  await until(() => W.every(p => nRead(h, p) >= 1))  // the start drain is done (else the first prompt's drain joins it and sets no throttle)
  await submit($)
  await until(() => W.every(p => nRead(h, p) >= 2))
  const i0 = h.reads.length, d0 = decided(h)
  await submit($, 'a second prompt with a long enough text here')
  await until(() => decided(h) > d0)
  expect(rowsOf(h).filter((r: any) => r.status === 'dropped').map((r: any) => r.reason)).toEqual(['queue_full', 'queue_full'])
  expect(h.reads.slice(i0).filter((p: string) => p.startsWith(DIR + '/'))).toEqual([])
  expect(entryOf(h)).toBeUndefined()
})
test('drain sweep: a sent marker older than an hour goes, a younger one stays; a dead one stays 7 days; unreadable waiting files never crash', async ($, on) => {
  const files: any = { [`${DIR}/${rid8(1)}.00000000.sent`]: rec(1, 'sent'), [`${DIR}/${rid8(2)}.00000000.sent`]: rec(2, 'sent'), [`${DIR}/${rid8(3)}.00000000.dead`]: rec(3, 'dead'), [`${DIR}/${rid8(4)}.00000000.dead`]: rec(4, 'dead'), [`${DIR}/bad.json`]: '{not json' }
  const h = mk({ on, files })
  h.mtime.set(`${DIR}/${rid8(1)}.00000000.sent`, NOW - 3600_000 - 1); h.mtime.set(`${DIR}/${rid8(2)}.00000000.sent`, NOW - 3500_000)
  h.mtime.set(`${DIR}/${rid8(3)}.00000000.dead`, NOW - 8 * DAY); h.mtime.set(`${DIR}/${rid8(4)}.00000000.dead`, NOW - 6 * DAY)
  await start($); await end($)
  expect([1, 2].map(i => h.files.has(`${DIR}/${rid8(i)}.00000000.sent`))).toEqual([false, true])
  expect([3, 4].map(i => h.files.has(`${DIR}/${rid8(i)}.00000000.dead`))).toEqual([false, true])
  expect(h.files.has(`${DIR}/bad.json`)).toBe(false)  // an unreadable waiting file is set aside (not counted as waiting forever)
})
test('a sent marker is the duplicate guard for its hour: the same pair again within the hour sends nothing; after the sweep it may be sent again', async ($, on) => {
  const h = mk({ on }); await start($); await submit($); await end($)
  expect(entries(h).map(x => x.k.slice(-5))).toEqual([ '.sent' ])
  await submit($, 'a second prompt with a long enough text here'); await end($)
  expect(sends(h).length).toBe(1)
  h.advance(3600_000 + 1); await end($)
  expect(entries(h).length).toBe(0)
})
test('marker bound: more than 2,000 markers, the oldest by the listing mtime go in the drain, never a waiting entry', async ($, on) => {
  const files: any = {}
  for (let i = 0; i < 2010; i++) files[`${DIR}/${rid8(i)}.00000000.dead`] = rec(i, 'dead')
  files[`${DIR}/${rid8(9001)}.00000000.json`] = rec(9001, 'pending', { next_at: 1_900_000_000_000 })
  const h = mk({ on, files })
  for (let i = 0; i < 2010; i++) h.mtime.set(`${DIR}/${rid8(i)}.00000000.dead`, NOW - DAY + i)
  await start($); await end($)
  const left = [...h.files.keys()].filter(k => k.startsWith(DIR + '/') && k.endsWith('.dead'))
  expect(left.length).toBe(2000)
  expect(h.files.has(`${DIR}/${rid8(0)}.00000000.dead`)).toBe(false)
  expect(h.files.has(`${DIR}/${rid8(2009)}.00000000.dead`)).toBe(true)
  expect(h.files.has(`${DIR}/${rid8(9001)}.00000000.json`)).toBe(true)
})

// second review round: no receipt is lost to a transient read, a collision or a long argv; nothing that is not a waiting entry counts as waiting
test('a waiting name whose content is no proper entry (null, [], an unknown state) is set aside: after one drain 200 of them do not make the queue full', async ($, on) => {
  const files: any = {}
  for (let i = 0; i < 200; i++) files[`${DIR}/${rid8(i)}.00000000.json`] = ['null', '[]', pyDumps({ v: 1, state: 'weird' })][i % 3]
  const h = mk({ on, files }); await start($); await end($)
  await submit($)
  await until(() => rowsOf(h).some((r: any) => r.status === 'enqueued' || r.status === 'dropped'))
  expect(rowsOf(h).filter((r: any) => r.status === 'dropped').length).toBe(0)
  expect(entryOf(h)).toBeDefined()
})
test('new folder: one failed read of a waiting entry does not set it aside (two failures do)', async ($, on) => {
  const A = `${DIR}/${rid8(1)}.00000000.json`, B = `${DIR}/${rid8(2)}.00000000.json`
  const h = mk({ on, files: { [A]: rec(1, 'pending', { attempts: 0, next_at: 0 }), [B]: rec(2, 'pending', { attempts: 0, next_at: 0 }) }, opts: { failRead: (p: string, n: number) => (p === A && n === 1) || p === B } })
  await start($); await end($)
  expect(sends(h).map(r => body(r).retrieval_id)).toContain(rid8(1))
  expect([h.files.has(B), h.files.has(B.slice(0, -5) + '.dead')]).toEqual([false, true])
})
test('old folder: an old entry that cannot be read stays (until its listing mtime is 7 days old)', async ($, on) => {
  const F = `${OLD}/${rid8(1)}.00000000.json`, G = `${OLD}/${rid8(2)}.00000000.json`
  const h = mk({ on, files: { [F]: rec(1, 'pending'), [G]: rec(2, 'pending') }, opts: { failRead: (p: string) => p === F || p === G } })
  h.mtime.set(G, NOW - 8 * DAY)
  await start($); await end($); await end($)
  expect([h.files.has(F), h.files.has(G)]).toEqual([true, false])
})
test('old folder: a forced name collision (same name in the new folder, another id list) neither removes nor loses the old waiting entry', async ($, on) => {
  const n = `${rid8(1)}.00000000.json`
  const h = mk({ on, files: { [`${OLD}/${n}`]: rec(1, 'pending', { shown_log_ids: [1] }), [`${DIR}/${n}`]: rec(1, 'pending', { shown_log_ids: [2, 3], next_at: 1_900_000_000_000 }) } })
  await start($); await end($); await end($)
  expect(h.files.has(`${OLD}/${n}`)).toBe(true)
  expect(JSON.parse(h.files.get(`${OLD}/${n}`)!).shown_log_ids).toEqual([1])
})
test('sweep: 1,200 expired markers all go, in chunks (at least 3 rm calls)', async ($, on) => {
  const files: any = {}
  for (let i = 0; i < 1200; i++) files[`${DIR}/${rid8(i)}.00000000.sent`] = rec(i, 'sent')
  const h = mk({ on, files })
  for (let i = 0; i < 1200; i++) h.mtime.set(`${DIR}/${rid8(i)}.00000000.sent`, NOW - 2 * 3600_000)
  await start($); await end($)
  expect(entries(h).length).toBe(0)
  expect(h.runs.filter((r: any) => r.argv[0] === 'rm' && r.argv.some((a: string) => a.endsWith('.sent'))).length).toBeGreaterThanOrEqual(3)
  expect(Math.max(...h.runs.filter((r: any) => r.argv[0] === 'rm').map((r: any) => r.argv.length))).toBeLessThanOrEqual(502)
})
test('the fault at the bound: 2,010 FRESH sent markers; a new receipt is written (enqueued, no dropped); after a drain at most 2,000 markers, the oldest gone, the new one kept', async ($, on) => {
  const files: any = {}
  for (let i = 0; i < 2010; i++) files[`${DIR}/${rid8(i)}.00000000.sent`] = rec(i, 'sent')
  const h = mk({ on, files })
  for (let i = 0; i < 2010; i++) h.mtime.set(`${DIR}/${rid8(i)}.00000000.sent`, NOW - 3000_000 + i * 1000)  // i = 0 oldest, all younger than an hour
  await start($); await submit($)
  await until(() => rowsOf(h).some((r: any) => r.status === 'enqueued' || r.status === 'dropped'))
  expect(rowsOf(h).filter((r: any) => r.status === 'dropped').length).toBe(0)
  expect(rowsOf(h).some((r: any) => r.status === 'enqueued')).toBe(true)
  await end($)
  const marks = [...h.files.keys()].filter(k => k.startsWith(DIR + '/') && /\.(sent|dead)$/.test(k))
  expect(marks.length).toBeLessThanOrEqual(2000)
  expect(h.files.has(`${DIR}/${rid8(0)}.00000000.sent`)).toBe(false)
  expect(entryOf(h)).toBeDefined()
})
test('leftovers: an hour-old dot temp file in the old folder goes, then the old folder itself (rmdir); new folder: an old temp file and an orphan stale claim go', async ($, on) => {
  const T = `${OLD}/.w123.tmp`, NT = `${DIR}/.w9.tmp`, NC = `${DIR}/${rid8(5)}.00000000.claim`
  const h = mk({ on, files: { [T]: 'x', [NT]: 'x', [NC]: '' } })
  h.mtime.set(T, NOW - 3600_000 - 1); h.mtime.set(NT, NOW - 3600_000 - 1); h.mtime.set(NC, NOW - 3600_000)
  await start($); await end($); await end($)
  expect([h.files.has(T), h.files.has(NT), h.files.has(NC)]).toEqual([false, false, false])
  expect(h.runs.some((r: any) => r.argv[0] === 'rmdir' && r.argv[1] === OLD)).toBe(true)
})

// /ace-doctor sign: a kind of work whose rows in the last hour say "dropped" more often than "sent" shows a ✗ and the two counts
const dropLine = async (...a: any[]): Promise<string> => (H as any).dropLine(...a)
const logRow = (ageMs: number, status: string) => pyDumps({ timestamp: new Date(NOW - ageMs).toISOString(), event: 'show_receipt', status, ...(status === 'dropped' ? { reason: 'queue_full' } : {}), origin: 'prompt', session_id: SID, source: 'mod', plugin_version: '8.4.33' })
// the shell prints grep's own status as its last line (a pipe's status is tail's): grep_status 0 = matches, 1 = none, 2+ = unreadable
const grepHost = (text: string, st = text ? 0 : 1): any => ({ fs: { exists: async (p: string) => p.endsWith('/ace-relevance.jsonl') }, process: { run: async () => ({ exitCode: 0, stdout: `${text}grep_status ${st}\n`, stderr: '' }) } })
test('doctor: an unreadable relevance log is ?, never ✓', async () => {
  const l = await dropLine(grepHost('', 2), '/l', NOW, 'show_receipt', 'receipts')
  expect(l).toContain('?'); expect(l).not.toContain('✓')
  const none = await dropLine({ fs: { exists: async () => true }, process: { run: async () => ({ exitCode: 0, stdout: '', stderr: '' }) } }, '/l', NOW, 'show_receipt', 'receipts')
  expect(none).not.toContain('✓')  // no status line at all: unknown
})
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

// A receipt only for a context really handed to the host by its own call (handlers/show_receipt.ts settleCall): every origin that hands its context later
const notShown = (h: any) => rowsOf(h).filter((r: any) => r.status === 'not_shown').map((r: any) => r.origin)
test('sub-agent spawn the core refuses (deny): its lessons never ran, no receipt, one not_shown row', async ($, on) => {
  const h = mk({ on, opts: { spawnDeny: true } }); await start($)
  await spawn($, 'review the domain shift python port for parity bugs')
  await end($)
  expect([entries(h).length, sends(h).length, notShown(h)]).toEqual([0, 0, ['agent']])
})
test('late search whose context is dropped (its state write fails): no receipt, one not_shown row', async ($, on) => {
  let armed = false, n = 0
  const h = mk({ on, opts: { search: () => ({ stdout: ++n === 1 ? S8 : withRid(R2) }), beforeWrite: (p: string) => armed && p.endsWith('/patterns-used-agent-1.json') ? Promise.reject(new Error('disk full')) : undefined } }); await start($)
  await spawn($, 'review the domain shift python port for parity bugs')
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
  await done($, 'first', 'agent-1')
  await spawn($, 'continue with the second half of the parity review please', { resume: { agentId: 'agent-1' } })
  armed = true
  const r: any = await $.tool.call({ tool: 'Read', file_path: '/proj/z.py', agentId: 'agent-1' } as any)
  await end($)
  expect((r?.context ?? []).some((c: string) => c.includes('<ace-patterns-subagent'))).toBe(false)  // the late context did not go out
  expect([n, entries(h).some(x => x.e.retrieval_id === R2), notShown(h)]).toEqual([2, false, ['late']])  // the late search's own id never queued
})
// CHANGED (fix round): a hit that cannot be listed now fails BEFORE the receipt is noted (the hits that fit the cut are measured first): no receipt and no
// row at all (was: one not_shown row). The not-shown decision of the command origin is in the shownBy table below.
test('/ace-search that fails while listing its lessons (the answer is the failure line): no receipt', async ($, on) => {
  const bad = JSON.stringify({ ...JSON.parse(S8), similar_patterns: [JSON.parse(S8).similar_patterns[0], null] })
  const h = mk({ on, opts: { search: () => ({ stdout: bad }) } }); await start($, false)
  const t = (await cmdSearch($, 'jq quoting in the statusline script')).text as string
  expect(t).toContain('failed')
  await end($)
  expect([entries(h).length, notShown(h)]).toEqual([0, []])
})
test('/ace-search with more hits than the output cap: the receipt names only the hits that are whole inside the cut output', async ($, on) => {
  const many = JSON.stringify({ retrieval_id: RID, similar_patterns: Array.from({ length: 300 }, (_, i) => ({ id: `ctx-${1_000_000_000 + i}-aaaa`, content: `lesson ${i} ` + 'x'.repeat(400), domain: 'd', section: 's',
    match_factors: { retrieval_log_id: 10_000 + i } })) })
  const h = mk({ on, opts: { search: () => ({ stdout: many }) } }); await start($, false)
  const t = (await cmdSearch($, 'jq quoting in the statusline script')).text as string
  await end($)
  const whole = [...t.matchAll(/^(\d+)\. .*\n   d · s · reward 0$/gm)].map(m => Number(m[1]))
  expect(t).toContain('characters cut')
  expect(whole.length > 0 && whole.length < 300).toBe(true)
  expect(entryOf(h)!.shown_log_ids).toEqual(whole.map(n => 10_000 + n - 1))
})
// the ONE decision: origin x the host's answer -> shown (receipt) or not (not_shown)
test('shownBy table: origin x host answer', () => {
  const R = (S as any), C = 'ctx-block'
  const rows: [string, string | undefined, unknown, boolean][] = [
    ['prompt', C, { text: 't', context: [C] }, true], ['prompt', C, { text: 't', context: ['x', C] }, true], ['prompt', C, { text: 't', context: ['x'] }, false],
    ['prompt', C, { text: 't' }, false], ['prompt', C, { drop: 'no' }, false], ['prompt', C, R.THROW, false], ['prompt', '', { text: 't' }, true], ['prompt', '', { drop: 'no' }, false],
    ['prompt', undefined, { text: 't', context: [C] }, false], ['prompt', C, R.NO_ANSWER, false],
    ['agent', C, { model: 'm', agentId: 'a1' }, true], ['agent', C, { deny: 'no' }, false], ['agent', C, { model: 'm' }, false], ['agent', C, R.THROW, false], ['agent', undefined, { model: 'm', agentId: 'a1' }, false],
    ['late', C, R.NO_ANSWER, true], ['late', undefined, R.NO_ANSWER, false], ['late', C, R.THROW, false],
    ['command', '', R.NO_ANSWER, true], ['command', '', R.THROW, false], ['command', undefined, R.NO_ANSWER, false],
    ['prompt', C, undefined, false], ['prompt', C, null, false], ['prompt', C, 'a string', false], ['prompt', C, { context: C }, false],
    ['prompt', C, { context: [C], drop: 'x' }, false], ['prompt', '', undefined, false], ['agent', C, { agentId: 'a1', deny: 'no' }, false],
  ]
  for (const [o, ctx, a, want] of rows) expect([o, ctx, a, R.shownBy(o, ctx, a)]).toEqual([o, ctx, a, want])
})
// /ace-doctor: `unwritten N` = search rows of the last hour (older than a minute) that say receipt queued, with no show_receipt row for their retrieval id.
// Fed the mod's own log lines through the same pattern grep -o uses (io/health.ts GAP_RX).
const rawLines = (h: any): string[] => h.runs.filter((r: any) => r.argv.includes(REL) && typeof r.stdin === 'string').flatMap((r: any) => r.stdin.split('\n').filter(Boolean))
const grepOf = (lines: string[]) => { const rx = new RegExp((H as any).GAP_RX, 'g'); const out = lines.flatMap(l => [...l.matchAll(rx)].map(m => m[0])); return grepHost(out.length ? out.join('\n') + '\n' : '') }
const unwritten = (lines: string[], now: number) => (H as any).unwrittenReceipts(grepOf(lines), '/l', now)
const T0MS = T0S * 1000
test('doctor unwritten: a prompt whose receipt was written counts 0; the same log without its show_receipt rows counts 1; not_shown counts as written', async ($, on) => {
  const h = mk({ on }); await start($); await submit($); await end($)
  const lines = rawLines(h)
  expect(lines.some(l => /"receipt": ?"queued"/.test(l))).toBe(true)
  expect(await unwritten(lines, T0MS + 120_000)).toBe(0)
  expect(await unwritten(lines.filter(l => !/"event": ?"show_receipt"/.test(l)), T0MS + 120_000)).toBe(1)
  const ns = lines.filter(l => !/"event": ?"show_receipt"/.test(l)).concat(pyDumps({ timestamp: new Date(T0MS).toISOString(), event: 'show_receipt', status: 'not_shown', retrieval_id: RID, receipt_call: JSON.parse(lines.find(l => /"receipt": ?"queued"/.test(l))!).receipt_call, origin: 'prompt', session_id: SID, source: 'mod' }))  // CHANGED (fix round): rows pair by (retrieval id, call id)
  expect(await unwritten(ns, T0MS + 120_000)).toBe(0)
})
test('doctor unwritten: a queued row younger than a minute or older than an hour is not counted; an unreadable log is ?', async ($, on) => {
  const h = mk({ on }); await start($); await submit($); await end($)
  const gap = rawLines(h).filter(l => !/"event": ?"show_receipt"/.test(l))
  expect([await unwritten(gap, T0MS + 30_000), await unwritten(gap, T0MS + 2 * 3600_000)]).toEqual([0, 0])
  expect(await (H as any).unwrittenReceipts(grepHost('', 2), '/l', T0MS)).toBe(null)
  const t = (await $.command.run({ command: 'ace-doctor', args: '', origin: { kind: 'composer' } } as any)).text as string
  // CHANGED (not-shown share): the line now ends with `not shown J of T` after `unwritten N`
  expect(t).toMatch(/^receipts .* · unwritten (\d+|\?) · not shown (\d+ of \d+|\?)$/m)
})
test('doctor unwritten: two prompts with the same retrieval id, the second call\'s receipt lost -> unwritten 1', async ($, on) => {
  const h = mk({ on }); await start($)
  await submit($); await submit($, 'a second prompt with a long enough text here'); await end($)
  const lines = rawLines(h)
  const calls = lines.filter(l => /"receipt": ?"queued"/.test(l)).map(l => JSON.parse(l).receipt_call)
  expect(calls.length === 2 && calls[0] !== calls[1]).toBe(true)
  expect(await unwritten(lines, T0MS + 120_000)).toBe(0)
  const lost = lines.filter(l => !(/"event": ?"show_receipt"/.test(l) && JSON.parse(l).receipt_call === calls[1]))
  expect(await unwritten(lost, T0MS + 120_000)).toBe(1)
})
test('receipt_call: 1,001 calls of one load give 1,001 different ids, each a safe integer (no wrap)', () => {
  const ids = Array.from({ length: 1001 }, () => (S as any).newReceiptCall('prompt').id)
  expect([new Set(ids).size, ids.every((x: number) => Number.isSafeInteger(x))]).toEqual([1001, true])
})
test('doctor unwritten: two prompts with the same retrieval id, the FIRST call\'s receipt lost and the second\'s written -> unwritten 1', async ($, on) => {
  const h = mk({ on }); await start($)
  await submit($); await submit($, 'a second prompt with a long enough text here'); await end($)
  const lines = rawLines(h)
  const calls = lines.filter(l => /"receipt": ?"queued"/.test(l)).map(l => JSON.parse(l).receipt_call)
  const lost = lines.filter(l => !(/"event": ?"show_receipt"/.test(l) && JSON.parse(l).receipt_call === calls[0]))
  expect(lost.some(l => /"event": ?"show_receipt"/.test(l) && JSON.parse(l).receipt_call === calls[1])).toBe(true)
  expect(await unwritten(lost, T0MS + 120_000)).toBe(1)
})
// /ace-doctor: the share of not_shown among the settled receipt calls of the last hour (a host that rewraps the context would turn every receipt into not_shown)
const settledRow = (i: number, status: string) => pyDumps({ timestamp: new Date(T0MS - 60_000 * (i + 1)).toISOString(), event: 'show_receipt', status, retrieval_id: RID, receipt_call: 1000 + i, origin: 'prompt', session_id: SID, source: 'mod' })
const lineOf = async (statuses: string[]) => {
  const c = await (H as any).receiptCounts(grepOf(statuses.map((st, i) => settledRow(i, st))), '/l', T0MS)
  return (H as any).receiptLine(await dropLine(grepHost(''), '/l', T0MS, 'show_receipt', 'receipts'), c)
}
const E = 'enqueued', N = 'not_shown'
for (const [name, sts, share, cross] of [['0 of 6', [E, E, E, E, E, E], '0 of 6', false], ['1 of 6', [N, E, E, E, E, E], '1 of 6', false],
  ['4 of 6: the cross', [N, N, N, N, E, E], '4 of 6', true], ['4 of 4: no cross (fewer than five)', [N, N, N, N], '4 of 4', false]] as [string, string[], string, boolean][])
  test(`doctor not shown ${name}`, async () => {
    const l = await lineOf(sts)
    expect([l.endsWith(`not shown ${share}`), l.includes('✗')]).toEqual([true, cross])
  })
test('doctor not shown: an unreadable log is ?', async () => {
  const l = (H as any).receiptLine(await dropLine(grepHost(''), '/l', T0MS, 'show_receipt', 'receipts'), await (H as any).receiptCounts(grepHost('', 2), '/l', T0MS))
  expect(l.endsWith('unwritten ? · not shown ?')).toBe(true)
})
test('doctor: the not-shown share adds no process start: /ace-doctor runs 14 before and after on this host', async ($, on) => {
  const h = mk({ on }); await start($); await submit($)
  const r0 = h.runs.length
  await $.command.run({ command: 'ace-doctor', args: '', origin: { kind: 'composer' } } as any)
  expect(h.runs.length - r0).toBe(14)  // measured with the code before the share (the share rides in the receipt counts' existing grep)
})
