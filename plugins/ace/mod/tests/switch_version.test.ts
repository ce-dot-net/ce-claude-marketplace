// A stored capability whose MEANING depends on the reader's plugin version (action_trigger: 8.4.24-8.4.26 run a blocking action search, 8.4.27+ a
// non-blocking one; applied_evidence: 8.4.26/27 send the class `declared`, 8.4.28 three declared classes) is written under a name that carries the
// WRITER's version and read only under the reader's own: an older session of the same binding never sees a newer one's on, and vice versa.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { ACTION_TRIGGER_FILE, APPLIED_EVIDENCE_FILE, USER_MESSAGES_FILE, switchFileFor } from '../lib/cohort.ts'
import { actionTriggerAnnounced, appliedEvidenceAnnounced, storeFullPct, userMessagesAnnounced } from '../io/state.ts'
import { PRIVATE_WRITE_SH } from '../lib/sh.ts'
import { CWD, HOME, PROOT, ROOT } from './helpers.ts'

const T0S = 1_800_000_000
function fake(files0: Record<string, string> = {}) {
  const files = new Map(Object.entries(files0))
  const $: any = { env: { get: async (k: string) => (k === 'HOME' ? HOME : undefined) }, plugin: { root: PROOT, name: 'ace' }, clock: { now: async () => T0S * 1000 },
    fs: { read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT: ' + p); return files.get(p) }, exists: async (p: string) => files.has(p) },
    process: { run: async (argv: string[], init: any = {}) => { if (argv[0] === '/bin/sh' && argv[2] === PRIVATE_WRITE_SH) files.set(argv[4]!, init.stdin ?? ''); return { exitCode: 0, stdout: '', stderr: '' } } } }
  return { $, files }
}
const sess = (version: string): any => ({ sessionId: 's', cwd: CWD, project: 'prj_a', org: 'org_a', root: ROOT, pdir: `${ROOT}/projects/prj_a`, sdir: `${ROOT}/projects/prj_a/sessions/s`,
  logs: `${CWD}/.claude/data/logs`, logRoot: CWD, minChars: 12, extraPrefixes: [], clientId: `claude-code-plugin/${version}`, pluginVersion: version })
const OLD = (f: string) => `${ROOT}/${switchFileFor(f, 'org_a', 'prj_a')}`                                     // the name 8.4.24-8.4.28 read and write
const NEW = (f: string, v: string) => `${ROOT}/${switchFileFor(f.replace(/\.json$/, `-v${v}.json`), 'org_a', 'prj_a')}`
const on = (x = true) => JSON.stringify({ on: x, at: T0S, org: 'org_a', project: 'prj_a' })
const ANSWER = { similar_patterns: [], supports: ['action_trigger', 'applied_evidence', 'user_messages'] }

test('a reader shaped like 8.4.26 (the old name) never sees on from a new writer of the same binding', async () => {
  const { $, files } = fake()
  await storeFullPct($, sess('8.4.29'), ANSWER, true)
  for (const f of [ACTION_TRIGGER_FILE, APPLIED_EVIDENCE_FILE]) {
    expect([f, files.has(OLD(f))]).toEqual([f, false])
    expect(JSON.parse(files.get(NEW(f, '8.4.29'))!)).toMatchObject({ on: true, org: 'org_a', project: 'prj_a' })
  }
  expect(JSON.parse(files.get(OLD(USER_MESSAGES_FILE))!).on).toBe(true)  // a version-independent capability keeps its one name
})

test('the new version next to an old writer that wrote on under the old name reads off until its own answer', async () => {
  const { $ } = fake({ [OLD(ACTION_TRIGGER_FILE)]: on(), [OLD(APPLIED_EVIDENCE_FILE)]: on() })
  const s = sess('8.4.29')
  expect([await actionTriggerAnnounced($, s), await appliedEvidenceAnnounced($, s)]).toEqual([false, false])
  await storeFullPct($, s, ANSWER, true)
  expect([await actionTriggerAnnounced($, s), await appliedEvidenceAnnounced($, s)]).toEqual([true, true])
})

test('two new versions side by side each read only their own file', async () => {
  const { $ } = fake()
  const a = sess('8.4.29'), b = sess('8.4.30')
  await storeFullPct($, a, ANSWER, true)
  await storeFullPct($, b, { similar_patterns: [], supports: [] }, true)
  expect([await actionTriggerAnnounced($, a), await actionTriggerAnnounced($, b), await appliedEvidenceAnnounced($, a), await appliedEvidenceAnnounced($, b)]).toEqual([true, false, true, false])
})

test('an engine answer without the word writes off under the new name', async () => {
  const { $, files } = fake({ [NEW(ACTION_TRIGGER_FILE, '8.4.29')]: on() })
  await storeFullPct($, sess('8.4.29'), { similar_patterns: [] }, true)
  expect(JSON.parse(files.get(NEW(ACTION_TRIGGER_FILE, '8.4.29'))!).on).toBe(false)
  expect(files.has(OLD(ACTION_TRIGGER_FILE))).toBe(false)
})

test('a version-independent capability is unchanged: one name for every version', async () => {
  const { $ } = fake({ [OLD(USER_MESSAGES_FILE)]: on() })
  expect([await userMessagesAnnounced($, sess('8.4.29')), await userMessagesAnnounced($, sess('8.4.30'))]).toEqual([true, true])
})
