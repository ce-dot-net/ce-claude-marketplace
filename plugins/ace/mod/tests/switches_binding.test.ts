// Every server switch file is per binding (org, project): a search of project B never changes project A's switches.
// The pre-fix global file (<root>/<name>.json) migrates ONCE to the first binding that reads it and is then deleted.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { CLIENT_POLICY_FILE, FEEDBACK_DOWNVOTE_FILE, FEEDBACK_UPVOTE_FILE, FULL_STEPS_FILE, RENDER_CONTROL_PCT_FILE,
  FOLLOWUP_FILE as FJ, UNRESOLVED_FILE as UJ, USER_MESSAGES_FILE as UMF, PARTIAL_TRACES_FILE as PTF, serverPartialTraces, serverUserMessages, sha256Hex, storedClientPolicy, switchFileFor } from '../lib/cohort.ts'
import { cohortEnv, downvoteEnabled, followupMode, fullStepsEnabled, partialTracesAnnounced, readSwitch, storeFullPct, unresolvedEnabled, upvoteEnabled, userMessagesAnnounced } from '../io/state.ts'
import { PRIVATE_WRITE_SH } from '../lib/sh.ts'
import { CWD, HOME, PROOT, ROOT } from './helpers.ts'

// a minimal $ over an in-memory fs (the readers/writers under test take $ directly): private writes, rm, env, a fixed clock
function fake(o: { env?: Record<string, string>, files?: Record<string, string>, failWrite?: boolean } = {}) {
  const files = new Map(Object.entries(o.files ?? {})), env: Record<string, string | undefined> = { HOME, ...(o.env ?? {}) }
  const $: any = { env: { get: async (k: string) => env[k] }, plugin: { root: PROOT, name: 'ace' }, clock: { now: async () => T0S * 1000 },
    fs: { read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT: ' + p); return files.get(p) }, exists: async (p: string) => files.has(p) },
    process: { run: async (argv: string[], init: any = {}) => {
      if (argv[0] === '/bin/sh' && argv[2] === PRIVATE_WRITE_SH) { if (o.failWrite) return { exitCode: 1, stdout: '', stderr: 'disk full' }; files.set(argv[4]!, init.stdin ?? '') }
      else if (argv[0] === 'rm') for (const a of argv.slice(2)) files.delete(a)
      return { exitCode: 0, stdout: '', stderr: '' } } } }
  return { $, files }
}

const T0S = 1_800_000_000
const sess = (org: string | undefined, project: string): any => ({ sessionId: 's', cwd: CWD, project, org, root: ROOT, pdir: `${ROOT}/projects/${project}`,
  sdir: `${ROOT}/projects/${project}/sessions/s`, logs: `${CWD}/.claude/data/logs`, logRoot: CWD, minChars: 12, extraPrefixes: [], clientId: 'claude-code-plugin/8.4.4' })
const A = sess('org_a', 'prj_a'), B = sess('org_b', 'prj_b')
const ALL = [RENDER_CONTROL_PCT_FILE, FEEDBACK_DOWNVOTE_FILE, FEEDBACK_UPVOTE_FILE, FULL_STEPS_FILE, CLIENT_POLICY_FILE]
const OFF = { render_full_pct: 0, render_control_pct: 0, feedback_downvote: false, feedback_upvote: false, full_steps: false,
  client_policy: { min_plugin_version: '1.0.0' } }
const ON = { render_full_pct: 100, render_control_pct: 100, feedback_downvote: true, feedback_upvote: true, full_steps: true,
  client_policy: { min_plugin_version: '99.0.0' } }
// everything a binding reads, through the real readers
async function view($: any, s: any) {
  const e = await cohortEnv($, s)
  const pol = await readSwitch($, s.root, s.org, s.project, CLIENT_POLICY_FILE)
  return { control: e.ACE_AB_CONTROL_PCT, down: await downvoteEnabled($, s), up: await upvoteEnabled($, s),
    steps: await fullStepsEnabled($, s), policy: storedClientPolicy(pol, T0S * 1000)?.min_plugin_version }
}
const VIEW_OFF = { control: '0', down: false, up: false, steps: false, policy: '1.0.0' }
const VIEW_ON = { control: '100', down: true, up: true, steps: true, policy: '99.0.0' }
const VIEW_DEFAULT = { control: undefined, down: false, up: false, steps: true, policy: undefined }

test('two bindings, interleaved: each reads only its own switches, for every switch file; nothing global is written', async () => {
  const { $, files: hf } = fake({ })
  await storeFullPct($, A, OFF, true)
  expect(await view($, A)).toEqual(VIEW_OFF)
  expect(await view($, B)).toEqual(VIEW_DEFAULT)
  await storeFullPct($, B, ON, true)
  expect(await view($, A)).toEqual(VIEW_OFF)
  expect(await view($, B)).toEqual(VIEW_ON)
  await storeFullPct($, A, OFF, true)
  expect(await view($, B)).toEqual(VIEW_ON)
  for (const f of ALL) {
    expect(hf.has(`${ROOT}/${f}`)).toBe(false)
    expect(JSON.parse(hf.get(`${ROOT}/${switchFileFor(f, 'org_a', 'prj_a')}`)!)).toMatchObject({ org: 'org_a', project: 'prj_a', at: expect.any(Number) })
    expect(JSON.parse(hf.get(`${ROOT}/${switchFileFor(f, 'org_b', 'prj_b')}`)!)).toMatchObject({ org: 'org_b', project: 'prj_b' })
  }
})

test('a kill switch off for A stays off after B\'s search turned it on for B', async () => {
  const { $ } = fake({ })
  await storeFullPct($, A, { render_control_pct: 0, feedback_downvote: false })
  await storeFullPct($, B, { render_control_pct: 100, feedback_downvote: true })
  expect([(await cohortEnv($, A)).ACE_AB_CONTROL_PCT, await downvoteEnabled($, A)]).toEqual(['0', false])
  expect([(await cohortEnv($, B)).ACE_AB_CONTROL_PCT, await downvoteEnabled($, B)]).toEqual(['100', true])
})

test('env overrides keep precedence over a binding\'s stored switch', async () => {
  const { $ } = fake({ env: { ACE_AB_CONTROL_PCT: '5', ACE_FEEDBACK_DOWNVOTE: '1', ACE_TRACE_FULL_STEPS: '0' } })
  await storeFullPct($, A, OFF, true)
  const e = await cohortEnv($, A)
  expect([e.ACE_AB_CONTROL_PCT, await downvoteEnabled($, A), await fullStepsEnabled($, A)]).toEqual(['5', true, false])
})

// old global files as 8.4.4 wrote them
const OLD = (at: number) => ({
  [`${ROOT}/${RENDER_CONTROL_PCT_FILE}`]: JSON.stringify({ pct: 0, at }),
  [`${ROOT}/${FEEDBACK_DOWNVOTE_FILE}`]: JSON.stringify({ on: true, at }),
  [`${ROOT}/${FEEDBACK_UPVOTE_FILE}`]: JSON.stringify({ on: false, at }), [`${ROOT}/${FULL_STEPS_FILE}`]: JSON.stringify({ on: false, at }),
  [`${ROOT}/${CLIENT_POLICY_FILE}`]: JSON.stringify({ policy: { min_plugin_version: '1.0.0' }, at }) })

test('migration is one-shot: the first binding to read inherits the old global value (same at), the old file is gone, the second gets the default', async () => {
  const at = T0S - 3600
  const { $, files: hf } = fake({ files: OLD(at) })
  expect(await view($, A)).toEqual({ control: '0', down: true, up: false, steps: false, policy: '1.0.0' })
  for (const f of ALL) {
    expect(hf.has(`${ROOT}/${f}`)).toBe(false)
    const d = JSON.parse(hf.get(`${ROOT}/${switchFileFor(f, 'org_a', 'prj_a')}`)!)
    expect([d.at, d.org, d.project]).toEqual([at, 'org_a', 'prj_a'])
  }
  expect(await view($, B)).toEqual(VIEW_DEFAULT)
  expect(await view($, A)).toEqual({ control: '0', down: true, up: false, steps: false, policy: '1.0.0' })  // A keeps it
})

test('a stale (> 7 days) old global file migrates as stale: ignored, keyed file keeps the old at, old file gone', async () => {
  const at = T0S - 8 * 86400
  const { $, files: hf } = fake({ files: OLD(at) })
  expect(await view($, A)).toEqual(VIEW_DEFAULT)
  for (const f of ALL) {
    expect(hf.has(`${ROOT}/${f}`)).toBe(false)
    expect(JSON.parse(hf.get(`${ROOT}/${switchFileFor(f, 'org_a', 'prj_a')}`)!).at).toBe(at)
  }
})

test('a keyed file whose stored binding is another one (collision, copied file) is ignored', async () => {
  const files: Record<string, string> = {}
  for (const f of ALL) files[`${ROOT}/${switchFileFor(f, 'org_a', 'prj_a')}`] = JSON.stringify({ ...JSON.parse(OLD(T0S)[`${ROOT}/${f}`]!), org: 'org_b', project: 'prj_b' })
  files[`${ROOT}/${switchFileFor(FEEDBACK_UPVOTE_FILE, 'org_a', 'prj_a')}`] = JSON.stringify({ on: true, at: T0S, project: 'prj_a' })  // no org field: not org_a
  const { $ } = fake({ files })
  expect(await view($, A)).toEqual(VIEW_DEFAULT)
})

test('a binding without org: own file (stored org null), never read by the same project under an org', async () => {
  const N = sess(undefined, 'prj_a')
  const { $, files: hf } = fake({ })
  await storeFullPct($, N, OFF, true)
  expect(await view($, N)).toEqual(VIEW_OFF)
  expect(JSON.parse(hf.get(`${ROOT}/${switchFileFor(RENDER_CONTROL_PCT_FILE, undefined, 'prj_a')}`)!)).toMatchObject({ pct: 0, org: null, project: 'prj_a' })
  expect(await view($, A)).toEqual(VIEW_DEFAULT)
})

test('migration: a failed keyed write keeps the old global file (retried at the next read); an unusable old file is dropped', async () => {
  const at = T0S - 3600, old = `${ROOT}/${RENDER_CONTROL_PCT_FILE}`
  const { $, files: hf } = fake({ files: { [old]: JSON.stringify({ pct: 0, at }), [`${ROOT}/${FULL_STEPS_FILE}`]: '[1]' }, failWrite: true })
  expect((await cohortEnv($, A)).ACE_AB_CONTROL_PCT).toBe(undefined)
  expect([hf.get(old), hf.has(`${ROOT}/${switchFileFor(RENDER_CONTROL_PCT_FILE, 'org_a', 'prj_a')}`)]).toEqual([JSON.stringify({ pct: 0, at }), false])
  expect(await fullStepsEnabled($, A)).toBe(true)
  expect(hf.has(`${ROOT}/${FULL_STEPS_FILE}`)).toBe(false)
})

test('followup / unresolved keep their 8.4.3 file names and bodies through the shared switch helpers', async () => {
  const h = sha256Hex('org_a\0prj_a').slice(0, 16)
  expect([switchFileFor(FJ, 'org_a', 'prj_a'), switchFileFor(UJ, 'org_a', 'prj_a')]).toEqual([`followup-judging-${h}.json`, `feedback-unresolved-${h}.json`])
  const { $, files: hf } = fake({})
  await storeFullPct($, A, { followup_judging: 'shadow', feedback_unresolved: true }, true)
  expect(JSON.parse(hf.get(`${ROOT}/followup-judging-${h}.json`)!)).toEqual({ mode: 'shadow', at: T0S, org: 'org_a', project: 'prj_a' })
  expect(JSON.parse(hf.get(`${ROOT}/feedback-unresolved-${h}.json`)!)).toEqual({ on: true, at: T0S, org: 'org_a', project: 'prj_a' })
})

test('followup / unresolved through the shared reader: own file on; a foreign bind, another binding\'s file and the pre-hash global file are off and untouched', async () => {
  const live = (org: string, project: string) => ({ [`${ROOT}/${switchFileFor(FJ, 'org_a', 'prj_a')}`]: JSON.stringify({ mode: 'live', at: T0S, org, project }),
    [`${ROOT}/${switchFileFor(UJ, 'org_a', 'prj_a')}`]: JSON.stringify({ on: true, at: T0S, org, project }) })
  expect([await followupMode(fake({ files: live('org_a', 'prj_a') }).$, A), await unresolvedEnabled(fake({ files: live('org_a', 'prj_a') }).$, A)]).toEqual(['live', true])
  expect([await followupMode(fake({ files: live('org_b', 'prj_b') }).$, A), await unresolvedEnabled(fake({ files: live('org_b', 'prj_b') }).$, A)]).toEqual(['off', false])
  expect([await followupMode(fake({ files: live('org_a', 'prj_a') }).$, B), await unresolvedEnabled(fake({ files: live('org_a', 'prj_a') }).$, B)]).toEqual(['off', false])
  const g = { [`${ROOT}/followup-judging.json`]: JSON.stringify({ mode: 'live', at: T0S }), [`${ROOT}/feedback-unresolved.json`]: JSON.stringify({ on: true, at: T0S }) }
  const { $, files: hf } = fake({ files: g })
  expect([await followupMode($, A), await unresolvedEnabled($, A)]).toEqual(['off', false])
  expect([...hf.keys()].sort()).toEqual(Object.keys(g).sort())  // never migrated, never deleted
})

// ---------- 8.4.21 C515: the server's `supports` announcement "user_messages" (same rules as vote_scope: per binding, engine absent = off, ace-cli absent keeps) ----------
test('serverUserMessages: supports contains exactly "user_messages" -> true; a supports list without it -> false; no supports key -> undefined', () => {
  expect(serverUserMessages({ supports: ['vote_scope', 'user_messages'] })).toBe(true)
  for (const s of [[], ['vote_scope'], ['User_Messages'], 'user_messages', null, {}, [1]]) expect(serverUserMessages({ supports: s })).toBe(false)
  for (const r of [{}, null, undefined, 'x']) expect(serverUserMessages(r)).toBe(undefined)
})
test('user_messages: stored per binding {on, at, org, project}; project B\'s announcement never switches project A; the pre-hash global file is never read', async () => {
  const { $, files: hf } = fake({ files: { [`${ROOT}/user-messages.json`]: JSON.stringify({ on: true, at: T0S }) } })
  await storeFullPct($, B, { supports: ['user_messages'] }, true)
  expect([await userMessagesAnnounced($, A), await userMessagesAnnounced($, B)]).toEqual([false, true])
  expect(JSON.parse(hf.get(`${ROOT}/${switchFileFor(UMF, 'org_b', 'prj_b')}`)!)).toEqual({ on: true, at: T0S, org: 'org_b', project: 'prj_b' })
  await storeFullPct($, A, { supports: ['vote_scope'] }, true)
  expect([await userMessagesAnnounced($, A), await userMessagesAnnounced($, B)]).toEqual([false, true])
  expect(hf.has(`${ROOT}/user-messages.json`)).toBe(true)   // never migrated, never deleted
})
test('user_messages: an engine answer without `supports` withdraws it; an ace-cli answer without it keeps the stored value; a stale (> 7 days) value is off', async () => {
  const { $ } = fake({})
  await storeFullPct($, A, { supports: ['user_messages'] }, true)
  await storeFullPct($, A, {}, false)
  expect(await userMessagesAnnounced($, A)).toBe(true)
  await storeFullPct($, A, {}, true)
  expect(await userMessagesAnnounced($, A)).toBe(false)
  const old = fake({ files: { [`${ROOT}/${switchFileFor(UMF, 'org_a', 'prj_a')}`]: JSON.stringify({ on: true, at: T0S - 8 * 86400, org: 'org_a', project: 'prj_a' }) } })
  expect(await userMessagesAnnounced(old.$, A)).toBe(false)
})

test('partial_traces: exactly "partial_traces" in supports; stored per binding; an engine answer without supports withdraws it, an ace-cli answer keeps it', async () => {
  expect([serverPartialTraces({ supports: ['partial_traces'] }), serverPartialTraces({ supports: ['user_messages'] }), serverPartialTraces({})]).toEqual([true, false, undefined])
  const { $, files: hf } = fake({})
  await storeFullPct($, B, { supports: ['partial_traces', 'user_messages'] }, true)
  expect([await partialTracesAnnounced($, A), await partialTracesAnnounced($, B), await userMessagesAnnounced($, B)]).toEqual([false, true, true])
  expect(JSON.parse(hf.get(`${ROOT}/${switchFileFor(PTF, 'org_b', 'prj_b')}`)!)).toEqual({ on: true, at: T0S, org: 'org_b', project: 'prj_b' })
  await storeFullPct($, B, {}, false)
  expect(await partialTracesAnnounced($, B)).toBe(true)
  await storeFullPct($, B, {}, true)
  expect(await partialTracesAnnounced($, B)).toBe(false)
})

// The upvote switch's precedence (upvoteEnabled has no caller while no typed praise exists; the server's feedback_upvote is still read and stored, so the
// reader is kept and pinned): env ACE_FEEDBACK_UPVOTE 1/0 > the stored server feedback_upvote > the downvote switch. `server` = the search answer stored.
const UPVOTE_PRECEDENCE: [string, Record<string, string>, Record<string, unknown> | null, boolean][] = [
  ['env ACE_FEEDBACK_UPVOTE=0 turns it off although the downvote is on', { ACE_FEEDBACK_UPVOTE: '0', ACE_FEEDBACK_DOWNVOTE: '1' }, null, false],
  ['no server feedback_upvote: it follows the downvote switch (off -> off)', { ACE_FEEDBACK_DOWNVOTE: '0' }, null, false],
  ['no server feedback_upvote: it follows the downvote switch (on -> on)', { ACE_FEEDBACK_DOWNVOTE: '1' }, null, true],
  ['a stored server feedback_upvote true wins over the downvote switch off', { ACE_FEEDBACK_DOWNVOTE: '0' }, { feedback_upvote: true }, true],
  ['a stored server feedback_upvote false turns it off although the downvote is on', { ACE_FEEDBACK_DOWNVOTE: '1' }, { feedback_upvote: false }, false],
]
for (const [name, env, server, up] of UPVOTE_PRECEDENCE) test(`upvote switch: ${name}`, async () => {
  const { $ } = fake({ env })
  if (server) await storeFullPct($, A, server, true)
  expect([await downvoteEnabled($, A), await upvoteEnabled($, A)]).toEqual([env.ACE_FEEDBACK_DOWNVOTE === '1', up])
})
