// A server switch file is written only when it must be (io/state.ts writeSwitch): its value (every field but `at`) changed, its stored time is a
// day old (SWITCH_REFRESH_S) or not a past time, or the file is missing / cannot be parsed. The readers still count a switch for seven days.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { SHOW_RECEIPT_FILE, UNRESOLVED_FILE, FEEDBACK_DOWNVOTE_FILE, switchFileFor } from '../lib/cohort.ts'
import * as St from '../io/state.ts'
const { downvoteEnabled, showReceiptAnnounced, storeFullPct, unresolvedEnabled } = St
import { PRIVATE_WRITE_SH } from '../lib/sh.ts'
import { CWD, HOME, PROOT, ROOT } from './helpers.ts'

const T0S = 1_800_000_000, H = 3600, D = 86400
function fake(files: Record<string, string> = {}) {
  const fs = new Map(Object.entries(files)), clock = { s: T0S }, runs: string[][] = [], reads: string[] = []
  const $: any = { env: { get: async () => undefined }, plugin: { root: PROOT, name: 'ace' }, clock: { now: async () => clock.s * 1000 },
    fs: { read: async (p: string) => { reads.push(p); if (!fs.has(p)) throw new Error('ENOENT: ' + p); return fs.get(p) }, exists: async (p: string) => fs.has(p) },
    process: { run: async (argv: string[], init: any = {}) => { runs.push(argv); if (argv[0] === '/bin/sh' && argv[2] === PRIVATE_WRITE_SH) fs.set(argv[4]!, init.stdin ?? ''); return { exitCode: 0, stdout: '', stderr: '' } } } }
  return { $, fs, clock, runs, reads }
}
const S: any = { sessionId: 's', cwd: CWD, project: 'prj_a', org: 'org_a', root: ROOT, pdir: `${ROOT}/projects/prj_a`, sdir: `${ROOT}/projects/prj_a/sessions/s`,
  logs: `${CWD}/.claude/data/logs`, logRoot: CWD, minChars: 12, extraPrefixes: [], clientId: 'x' }
const F = `${ROOT}/${switchFileFor(SHOW_RECEIPT_FILE, 'org_a', 'prj_a')}`
const stored = (on: boolean, at: number) => JSON.stringify({ on, at, org: 'org_a', project: 'prj_a' })
const writesTo = (runs: string[][], p: string) => runs.filter(a => a[0] === '/bin/sh' && a[2] === PRIVATE_WRITE_SH && a[4] === p).length
const ON = { similar_patterns: [], supports: ['show_receipt'] }

test('the refresh age is one day', () => { expect((St as any).SWITCH_REFRESH_S).toBe(D) })
test('unchanged value stored two days ago: rewritten with the new time', async () => {
  const f = fake({ [F]: stored(true, T0S - 2 * D) })
  await storeFullPct(f.$, S, ON, true)
  expect(writesTo(f.runs, F)).toBe(1)
  expect(JSON.parse(f.fs.get(F)!)).toEqual({ on: true, at: T0S, org: 'org_a', project: 'prj_a' })
})
test('unchanged value two hours old: not written, decided by one fs read and no process start', async () => {
  const f = fake({ [F]: stored(true, T0S - 2 * H) })
  await storeFullPct(f.$, S, ON, true)
  expect(writesTo(f.runs, F)).toBe(0)
  expect(f.reads.filter(p => p === F).length).toBe(1)
  expect(JSON.parse(f.fs.get(F)!).at).toBe(T0S - 2 * H)
})
test('changed value: always written, also one minute after the last write', async () => {
  const f = fake({ [F]: stored(false, T0S - 60) })
  await storeFullPct(f.$, S, ON, true)
  expect(writesTo(f.runs, F)).toBe(1)
  expect(JSON.parse(f.fs.get(F)!).on).toBe(true)
})
test('another binding stored in the file (a collision, a copy) is a changed value: written', async () => {
  const f = fake({ [F]: JSON.stringify({ on: true, at: T0S - 60, org: 'org_b', project: 'prj_b' }) })
  await storeFullPct(f.$, S, ON, true)
  expect(writesTo(f.runs, F)).toBe(1)
})
for (const [name, text] of [['missing', undefined], ['broken JSON', '{"on": tr'], ['not an object', '[1]'], ['no time', JSON.stringify({ on: true, org: 'org_a', project: 'prj_a' })], ['a future time', stored(true, T0S + H)]] as const)
  test(`${name} file: written`, async () => {
    const f = fake(text === undefined ? {} : { [F]: text })
    await storeFullPct(f.$, S, ON, true)
    expect(writesTo(f.runs, F)).toBe(1)
    expect(JSON.parse(f.fs.get(F)!)).toEqual({ on: true, at: T0S, org: 'org_a', project: 'prj_a' })
  })
test('eight days of daily use, one search a day: the seven-day readers still see a fresh switch', async () => {
  const f = fake()
  const resp = { similar_patterns: [], supports: ['show_receipt'], feedback_unresolved: true, feedback_downvote: true }
  let writes = 0
  for (let day = 0; day <= 8; day++) {
    f.clock.s = T0S + day * D
    const r0 = f.runs.length
    await storeFullPct(f.$, S, resp, true)
    writes += writesTo(f.runs.slice(r0), F)
    expect([await showReceiptAnnounced(f.$, S), await unresolvedEnabled(f.$, S), await downvoteEnabled(f.$, S)]).toEqual([true, true, true])
  }
  expect(writes).toBe(9)  // a day old every time: refreshed every day, never older than one day
  for (const file of [SHOW_RECEIPT_FILE, UNRESOLVED_FILE, FEEDBACK_DOWNVOTE_FILE]) expect(JSON.parse(f.fs.get(`${ROOT}/${switchFileFor(file, 'org_a', 'prj_a')}`)!).at).toBe(T0S + 8 * D)
})
test('several searches within one day: written once', async () => {
  const f = fake()
  for (let i = 0; i < 5; i++) { f.clock.s = T0S + i * 4 * H; await storeFullPct(f.$, S, ON, true) }
  expect(writesTo(f.runs, F)).toBe(1)
})
