// A server switch file is written only when it must be (io/state.ts writeSwitch): its value (every field but `at`) changed, its stored time is its refresh
// age old (lib/cohort.ts switchRefreshS: a quarter of its reader's window, at most a day) or not a past time, or the file is missing / cannot be parsed.
// Every reader counts a switch for its window in lib/cohort.ts SWITCH_WINDOW_S (seven days; weak_rejection six hours).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import * as C from '../lib/cohort.ts'
const { SHOW_RECEIPT_FILE, UNRESOLVED_FILE, FEEDBACK_DOWNVOTE_FILE, switchFileFor } = C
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

// CHANGED (fix round): was `SWITCH_REFRESH_S === 86400` for every switch; the refresh age is now per switch, tied to its reader's window
test('the refresh age: one day for a seven-day switch, 1.5 h for the six-hour weak_rejection switch', () => {
  expect([(C as any).switchRefreshS?.(SHOW_RECEIPT_FILE), (C as any).switchRefreshS?.(C.WEAK_REJECTION_FILE)]).toEqual([D, 1.5 * H])
})
// every switch file the mod writes, the stored value that means "on", and the mod's own reader of it (io/state.ts): true = the stored value is seen
const POL = { min_plugin_version: '1.0.0' }
const PIN: Record<string, [object, ($: any) => Promise<boolean>]> = {
  [C.RENDER_CONTROL_PCT_FILE]: [{ pct: 50 }, async $ => (await St.cohortEnv($, S)).ACE_AB_CONTROL_PCT === '50'],
  [C.FEEDBACK_DOWNVOTE_FILE]: [{ on: true }, $ => St.downvoteEnabled($, S)],
  [C.FEEDBACK_UPVOTE_FILE]: [{ on: true }, $ => St.upvoteEnabled($, S)],
  [C.FULL_STEPS_FILE]: [{ on: false }, async $ => !(await St.fullStepsEnabled($, S))],
  [C.CLIENT_POLICY_FILE]: [{ policy: POL }, async $ => C.storedClientPolicy(await St.readSwitch($, S.root, S.org, S.project, C.CLIENT_POLICY_FILE), await $.clock.now())?.min_plugin_version === '1.0.0'],
  [C.FOLLOWUP_FILE]: [{ mode: 'shadow' }, async $ => (await St.followupMode($, S)) === 'shadow'],
  [C.UNRESOLVED_FILE]: [{ on: true }, $ => St.unresolvedEnabled($, S)],
  [C.VOTE_SCOPE_FILE]: [{ on: true }, $ => St.voteScopeEnabled($, S)],
  [C.USER_MESSAGES_FILE]: [{ on: true }, $ => St.userMessagesAnnounced($, S)],
  [C.PARTIAL_TRACES_FILE]: [{ on: true }, $ => St.partialTracesAnnounced($, S)],
  [C.TASK_ANSWER_END_FILE]: [{ on: true }, $ => St.taskAnswerEndAnnounced($, S)],
  [C.ACTION_TRIGGER_ASYNC_FILE]: [{ on: true }, $ => St.actionTriggerAnnounced($, S)],
  [C.SHOW_RECEIPT_FILE]: [{ on: true }, $ => St.showReceiptAnnounced($, S)],
  [C.WEAK_REJECTION_FILE]: [{ on: true }, $ => St.weakRejectionAnnounced($, S)],
  [C.REFUSED_BY_FILE]: [{ on: true }, $ => St.refusedByAnnounced($, S)],
  [C.HIDDEN_FAILURE_FILE]: [{ on: true }, $ => St.hiddenFailureAnnounced($, S)],
}
test('the window table names every switch file, each refresh age is below half its window', () => {
  const W = (C as any).SWITCH_WINDOW_S ?? {}
  expect(Object.keys(W).sort()).toEqual(Object.keys(PIN).sort())
  for (const f of Object.keys(PIN)) expect((C as any).switchRefreshS(f) < W[f] / 2).toBe(true)
})
test('every reader counts its switch exactly for the window of the table: on one second before it, off at it', async () => {
  const W = (C as any).SWITCH_WINDOW_S ?? {}
  for (const [f, [body, seen]] of Object.entries(PIN)) {
    const at = (age: number) => fake({ [`${ROOT}/${switchFileFor(f, 'org_a', 'prj_a')}`]: JSON.stringify({ ...body, at: T0S - age, org: 'org_a', project: 'prj_a' }) }).$
    expect([f, await seen(at(W[f] - 1)), await seen(at(W[f]))]).toEqual([f, true, false])
  }
})
test('weak_rejection announced on every search, a search every ten minutes for 24 hours: announced at every search', async () => {
  const f = fake(), off: number[] = []
  for (let m = 0; m <= 24 * 60; m += 10) {
    f.clock.s = T0S + m * 60
    await storeFullPct(f.$, S, { similar_patterns: [], supports: ['weak_rejection'] }, true)
    if (!(await St.weakRejectionAnnounced(f.$, S))) off.push(m)
  }
  expect(off).toEqual([])
})
test('no search after a write: a seven-day switch is still announced after six days, not after seven; worst case lapses window minus refresh age after the last search', async () => {
  const f = fake()
  await storeFullPct(f.$, S, ON, true)
  f.clock.s = T0S + 6 * D; expect(await showReceiptAnnounced(f.$, S)).toBe(true)
  f.clock.s = T0S + 7 * D; expect(await showReceiptAnnounced(f.$, S)).toBe(false)
  const g = fake()
  await storeFullPct(g.$, S, ON, true)
  g.clock.s = T0S + D - 1; await storeFullPct(g.$, S, ON, true)  // just under the refresh age: not rewritten, the last search
  expect(JSON.parse(g.fs.get(F)!).at).toBe(T0S)
  g.clock.s = T0S + 7 * D - 1; expect(await showReceiptAnnounced(g.$, S)).toBe(true)  // 6 d + 1 s after the last search
  g.clock.s = T0S + 7 * D; expect(await showReceiptAnnounced(g.$, S)).toBe(false)
})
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
