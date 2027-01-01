// 8.4.39: a deferred task stored at session end carries ONE idempotency key, made when it is stored. The learn right after the store and a resend by the next
// start's recovery (the session was cut after the send, before the stored file was removed) use that same key: queue id = temp file name = --idempotency-key,
// so the server drops the duplicate. A stored file of an older version without a key gets a key derived from the record (task and file name), the same on
// every recovery of it.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, PRJ, PROOT, ROOT, SID, UUID4, done, host, mainTask } from './helpers.ts'
import { PARTIAL_TRACES_FILE, switchFileFor } from '../lib/cohort.ts'
import * as turn from '../handlers/turn.ts'

const T0S = 1_800_000_000
const SW = { [`${ROOT}/${switchFileFor(PARTIAL_TRACES_FILE, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: T0S, org: 'org_t', project: PRJ }) }
const GC = { '/home/u/.config/ace/config.json': JSON.stringify({ partialTraces: true }) }
const ENGINE = { [`${PROOT}/engine/learn.js`]: '' }
const PEND = `${ROOT}/projects/${PRJ}/deferred-partial`
const stored = (h: any) => [...h.files.keys()].filter((k: string) => k.startsWith(PEND + '/'))
const job = (argv: string[]) => argv.flatMap(a => { try { const o = JSON.parse(a); return o && o.meta && o.id ? [o] : [] } catch { return [] } })[0]
const keyOf = (argv: string[]) => argv[argv.indexOf('--idempotency-key') + 1]
const bg = ($: any) => $.classic.Stop({ session_id: SID, background_tasks: [{ type: 'subagent', status: 'running' }] })
const end = ($: any) => $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)

test('sent at session end, cut before the stored file is removed: the next start resends the task with the SAME idempotency key', async ($, on) => {
  let sid = SID
  const h = host(on, { search: () => ({ stdout: S8 }), sid: () => sid, files: { ...SW, ...GC, ...ENGINE } })
  await mainTask($, h); await bg($); await done($, 'waiting for the agent')
  const tsid = h.state()!.task_session_id
  await end($)
  expect(h.learns().length).toBe(1)
  const first = h.learns()[0]!.argv
  // the host skipped the hook right after the send: the stored file was never removed (its last written content is put back, as the cut leaves it)
  const file = [...h.wrote.keys()].find((k: string) => k.startsWith(PEND + '/'))!
  expect(stored(h)).toEqual([])
  h.put(file, h.wrote.get(file)!)
  expect(UUID4.test(JSON.parse(h.wrote.get(file)!).idempotency_key)).toBe(true)
  sid = 'sess-2'; await start($)
  expect(h.learns().length).toBe(2)
  const again = h.learns()[1]!.argv
  expect(h.trace(h.learns()[1]!).session_id).toBe(tsid)
  expect(job(again).id).toBe(job(first).id)
  expect(keyOf(again)).toBe(keyOf(first))
  expect(keyOf(first)).toBe(job(first).id)
  expect(JSON.parse(h.wrote.get(file)!).idempotency_key).toBe(job(first).id)
  expect(stored(h)).toEqual([])
})

// the stored file of a real session end, rewritten: `key` undefined = an older version's file (no key), else that value
async function recoverWith($: any, on: any, key?: string) {
  let sid = SID
  const h = host(on, { search: () => ({ stdout: S8 }), sid: () => sid, files: { ...SW, ...GC, ...ENGINE } })
  await mainTask($, h); await bg($); await done($, 'waiting for the agent')
  await end($)
  const first = h.learns()[0]!.argv
  const file = [...h.wrote.keys()].find((k: string) => k.startsWith(PEND + '/'))!
  const d = JSON.parse(h.wrote.get(file)!)
  delete d.idempotency_key
  h.put(file, JSON.stringify(key === undefined ? d : { ...d, idempotency_key: key }))
  sid = 'sess-2'; await start($)
  expect(h.learns().length).toBe(2)
  return { h, first, again: h.learns()[1]!.argv }
}
test('a stored file of an older version without a key recovers with a key derived from the record: a second recovery of it carries the same key', async ($, on) => {
  const { h, first, again } = await recoverWith($, on)
  expect(UUID4.test(job(again).id)).toBe(true)
  expect(keyOf(again)).toBe(job(again).id)
  expect(job(again).id).not.toBe(job(first).id)
  expect(stored(h)).toEqual([])
  // the start was cut after the send, before the claim was removed: the record is back under its name and a later start resends it
  const file = [...h.wrote.keys()].find((k: string) => k.startsWith(PEND + '/') && k.endsWith('.json'))!
  const d = JSON.parse(h.wrote.get(file)!)
  delete d.idempotency_key
  h.put(file, JSON.stringify(d))
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  expect(h.learns().length).toBe(3)
  expect(job(h.learns()[2]!.argv).id).toBe(job(again).id)
  expect(keyOf(h.learns()[2]!.argv)).toBe(job(again).id)
})
test('a key that is not a uuid in a stored file is not used: a derived key', async ($, on) => {
  const { again } = await recoverWith($, on, '../../x')
  expect(UUID4.test(job(again).id)).toBe(true)
})

test('the derived key includes org and project: two projects with the same task and file name never share one', () => {
  const k = (turn as any).recordKey
  expect(typeof k).toBe('function')
  const a = k('org_t', 'prj-one', 'task-1', 'task-1.json'), b = k('org_t', 'prj-two', 'task-1', 'task-1.json'), c = k('org_u', 'prj-one', 'task-1', 'task-1.json')
  expect([UUID4.test(a), a === k('org_t', 'prj-one', 'task-1', 'task-1.json'), a !== b, a !== c, k(null, 'prj-one', 'task-1', 'task-1.json') !== a]).toEqual([true, true, true, true, true])
})
