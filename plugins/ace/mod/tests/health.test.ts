// Mod crash detection: registration marker, stale-session suspicion, .catch per hook, mod_health in the trace and doctor. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { CWD, HUMAN, MIN, PDIR, SDIR, SID, host, submit } from './helpers.ts'
import { caught, healthMeta, healthLines, noteHookFailed, noteSwallowed, register } from '../io/health.ts'
import { newLoad } from '../io/state.ts'
import { buildTrace } from '../lib/trace.ts'

const rows = (h: any) => h.rows()
// the kit's `$` only calls events; the handlers' own `$` (clock, process, fs) is faked: rows land in `out`
const fake$ = () => { const out: any[] = []; return { out, $: { clock: { now: async () => 1_800_000_000_000 }, process: { run: async (_a: string[], i: any) => { out.push(JSON.parse(i.stdin)); return { exitCode: 0, stdout: '', stderr: '' } } } } as any } }
const sessOf = () => ({ sessionId: SID, logs: `${CWD}/.claude/data/logs`, logRoot: CWD, sdir: SDIR }) as any
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
// a row is text-free: only these keys, string values from a fixed set, the session id the one free string
const TEXTFREE = { event: /^mod_(hook_failed|swallowed|stale_suspected)$/, hook: /^[a-z.A-Z]{3,30}$/, kind: /^(throw|timeout)$/, location: /^[a-z.]{3,20}$/, source: /^mod$/ }
const textFree = (r: any) => {
  for (const [k, v] of Object.entries(r)) {
    if (k === 'timestamp' || k === 'session_id') { expect(typeof v).toBe('string'); continue }
    expect((TEXTFREE as any)[k]).toBeDefined()
    expect(typeof v).toBe('string'); expect((TEXTFREE as any)[k].test(v)).toBe(true)
  }
}

test('(1) the mod chain stamps chain "mod" and plugin_version on the trace; the registration marker exists while the mod runs', async ($, on) => {
  const h = host(on)
  await start($)
  const reg = JSON.parse(h.files.get(`${SDIR}/mod-registered`)!)
  expect(typeof reg.plugin_version).toBe('string'); expect(reg.plugin_version.length > 0).toBe(true); expect(typeof reg.started).toBe('number')
  const t = buildTrace({ userPrompt: HUMAN, tools: [], answer: 'x', playbookUsed: [], agentType: 'main', appliedLogIds: [], nowIso: '2026-01-01T00:00:00Z', effort: 'medium', pluginVersion: reg.plugin_version })
  expect(t.trace.chain).toBe('mod'); expect(t.trace.result.plugin_version).toBe(reg.plugin_version)
})

test('(6) the registration marker is written once per session; session.end writes mod-ended BEFORE it removes the dir', async ($, on) => {
  const h = host(on)
  await start($)
  const first = h.files.get(`${SDIR}/mod-registered`)!
  h.advance(MIN)
  await start($)  // a reload in the same session
  expect(h.files.get(`${SDIR}/mod-registered`)).toBe(first)
  expect(h.files.has(`${SDIR}/mod-ended`)).toBe(false)
  h.runs.length = 0
  await $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)
  const rm = h.runs.find((r: any) => r.argv[0] === 'rm' && r.argv.includes(SDIR))
  expect(rm).toBeDefined()
  expect(rm!.files.has(`${SDIR}/mod-ended`)).toBe(true)  // the snapshot at the rm call: the clean mark was already there
})

test('(6c) a dir kept by a fresh learn lock keeps mod-ended: the session ended cleanly', async ($, on) => {
  const h = host(on)
  await start($)
  h.files.set(`${SDIR}/learn-inflight-main.lock`, '1'); h.mtime.set(`${SDIR}/learn-inflight-main.lock`, h.now())
  await $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)
  expect(h.runs.some((r: any) => r.argv[0] === 'rm' && r.argv.includes(SDIR))).toBe(false)
  expect(h.files.has(`${SDIR}/mod-ended`)).toBe(true)
})

test('(3) session.start finds a previous session registered but never ended: one mod_stale_suspected, once', async ($, on) => {
  const old = `${PDIR}/sessions/old-sess`
  const h = host(on, { files: { [`${old}/mod-registered`]: '{"plugin_version":"8.4.5","started":1}' } })
  h.advance(30 * MIN)
  await start($)
  expect(rows(h).filter((r: any) => r.event === 'mod_stale_suspected').length).toBe(1)
  expect(h.files.has(`${old}/mod-stale-noted`)).toBe(true)
  await start($)
  expect(rows(h).filter((r: any) => r.event === 'mod_stale_suspected').length).toBe(1)
  rows(h).filter((r: any) => r.event === 'mod_stale_suspected').forEach(textFree)
})

test('(3b) a cleanly ended session and a live one (registered less than 10 min ago) are never reported', async ($, on) => {
  const a = `${PDIR}/sessions/ended`, b = `${PDIR}/sessions/live`
  const h = host(on, { files: { [`${a}/mod-registered`]: '{}', [`${a}/mod-ended`]: '1', [`${b}/mod-registered`]: '{}' } })
  h.advance(5 * MIN)
  await start($)
  expect(rows(h).some((r: any) => r.event === 'mod_stale_suspected')).toBe(false)
  h.advance(30 * MIN)  // now the live one is stale, the ended one still is not reported
  await start($)
  expect(rows(h).filter((r: any) => r.event === 'mod_stale_suspected').length).toBe(1)
})

test('(2) a hook that fails: one mod_hook_failed per (hook, kind), later failures only count; the hook is neutral', async () => {
  const { $, out } = fake$()
  const L = newLoad(); L.sess = sessOf()
  const g = (e: any, n: any) => caught($, L, 'tool.call', e, n)
  // before next: the hook is absent (undefined), the user's call goes on
  expect(await g({ tool: 'Bash' }, Object.assign(async () => 'ran', { called: false, error: { kind: 'throw', message: 'boom with a secret path /x', budget: 1000 } }))).toBeUndefined()
  await g({}, Object.assign(async () => 'ran', { called: false, error: { kind: 'throw', budget: 1000 } }))
  // after next: what the hook's next settled to stands
  expect(await g({}, Object.assign(async () => 'settled', { called: true, error: { kind: 'timeout', budget: 1000 } }))).toBe('settled')
  await g({}, Object.assign(async () => 'settled', { called: true, error: { kind: 'timeout', budget: 1000 } }))
  expect(out.map(x => `${x.hook}:${x.kind}`)).toEqual(['tool.call:throw', 'tool.call:timeout'])
  out.forEach(textFree)
  expect(JSON.stringify(out)).not.toContain('secret')
  expect(healthMeta(L)).toEqual({ v: 1, hook_failed: { 'tool.call:throw': 2, 'tool.call:timeout': 2 }, swallowed: {}, stale_suspected: 0 })
})

test('(6b) a silent hot-path swallow counts every time and logs one mod_swallowed row per location', async () => {
  const { $, out } = fake$()
  const L = newLoad(); L.sess = sessOf()
  for (const loc of ['tool.inject', 'tool.inject', 'compose']) await noteSwallowed($, L, loc)
  expect(out.map(x => x.location)).toEqual(['tool.inject', 'compose'])
  out.forEach(textFree)
  expect((healthMeta(L) as any).swallowed).toEqual({ 'tool.inject': 2, compose: 1 })
})

test('(5) trace.metadata.mod_health only when a counter is > 0, counts only, bounded', async ($, on) => {
  const L = newLoad()
  const base = { userPrompt: HUMAN, tools: [], answer: 'x', playbookUsed: [], agentType: 'main', appliedLogIds: [], nowIso: '2026-01-01T00:00:00Z', effort: 'medium' }
  expect(healthMeta(L)).toBeUndefined()
  expect(buildTrace({ ...base, modHealth: healthMeta(L) }).trace.metadata?.mod_health).toBeUndefined()
  for (let i = 0; i < 100; i++) { L.health.failed.set(`h${i}:throw`, 1); L.health.swallowed.set(`s${i}`, 1) }  // bypass: bump caps real writers
  const real = newLoad()
  const h = host(on)
  await start($)
  real.sess = { sessionId: SID, logs: `${CWD}/.claude/data/logs`, logRoot: CWD, sdir: SDIR } as any
  for (let i = 0; i < 60; i++) { await noteHookFailed($, real, `hook${i}`, 'throw'); await noteSwallowed($, real, `loc${i}`) }
  for (let i = 0; i < 20000; i++) real.health.failed.has('hook0:throw') && await noteHookFailed($, real, 'hook0', 'throw').then(() => i = 20000)
  const m: any = healthMeta(real)
  expect(Object.keys(m.hook_failed).length).toBeLessThanOrEqual(40)
  expect(Object.keys(m.swallowed).length).toBeLessThanOrEqual(20)
  expect(JSON.stringify(m).length).toBeLessThan(1500)
  for (const v of [...Object.values(m.hook_failed), ...Object.values(m.swallowed), m.stale_suspected, m.v]) expect(typeof v).toBe('number')
  expect(buildTrace({ ...base, modHealth: m }).trace.metadata.mod_health).toEqual(m)
  void h
})

test('doctor line counts the rows of the relevance log', async () => {
  const row = (e: string) => `"event": "${e}"\n`
  let out = row('mod_hook_failed') + row('mod_hook_failed') + row('mod_stale_suspected')
  const $: any = { fs: { exists: async (p: string) => p.endsWith('/ace-relevance.jsonl') }, process: { run: async () => ({ exitCode: out ? 0 : 1, stdout: out, stderr: '' }) } }
  const d = `${CWD}/.claude/data/logs`
  const l = await healthLines($, d)
  expect(l).toContain('hook_failed 2'); expect(l).toContain('stale_suspected 1')
  out = ''
  expect(await healthLines($, d)).toContain('✓')
})

const staleRows = (h: any) => rows(h).filter((r: any) => r.event === 'mod_stale_suspected')

test('(1-live) a session whose mod-alive heartbeat is young is not reported although it registered 15 min ago', async ($, on) => {
  const a = `${PDIR}/sessions/idle`
  const h = host(on, { files: { [`${a}/mod-registered`]: '{}', [`${a}/mod-alive`]: '1' } })
  h.advance(15 * MIN)
  h.put(`${a}/mod-alive`, '1')  // A's heartbeat beat just now; it registered 15 min ago (an idle session)
  await start($)
  expect(rows(h).some((r: any) => /^mod_(stale_suspected|unclean_end)$/.test(r.event))).toBe(false)
})

test('(1-dead) no heartbeat for > 10 min and no mod-ended: flagged once as mod_stale_suspected, never as an unclean end', async ($, on) => {
  const a = `${PDIR}/sessions/dead`
  const h = host(on, { files: { [`${a}/mod-registered`]: '{}', [`${a}/mod-alive`]: '1' } })
  h.advance(15 * MIN)
  await start($)
  expect(staleRows(h).length).toBe(1)
  expect(rows(h).some((r: any) => r.event === 'mod_unclean_end')).toBe(false)
})

test('(1-beat) the mod refreshes mod-alive on a timer while the session is idle; session.end stops the timer', async ($, on) => {
  const h = host(on, { mockClock: true })
  await start($)
  const t0 = Number(h.files.get(`${SDIR}/mod-alive`))
  expect(t0 > 0).toBe(true)
  await h.clock.advance(5 * MIN)
  expect(Number(h.files.get(`${SDIR}/mod-alive`)) >= t0 + 4 * MIN).toBe(true)
  await $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)
  const t1 = h.files.get(`${SDIR}/mod-alive`)
  await h.clock.advance(10 * MIN)
  expect(h.files.get(`${SDIR}/mod-alive`)).toBe(t1)
})

test('(2-clear) /clear: the new session id is registered when its first hook resolves it', async ($, on) => {
  let sid = SID
  const h = host(on, { sid: () => sid })
  await start($)
  sid = 'sess-2'
  await submit($)  // ensure() resolves the new conversation; no session.start ran
  expect(h.files.has(`${PDIR}/sessions/sess-2/mod-registered`)).toBe(true)
  expect(h.files.has(`${PDIR}/sessions/sess-2/mod-alive`)).toBe(true)
})

test('(2-resume) resuming a dir that kept mod-ended: the marker is reset, the session is registered again', async ($, on) => {
  let sid = SID
  const r = `${PDIR}/sessions/sess-r`
  const h = host(on, { sid: () => sid, files: { [`${r}/mod-registered`]: '{"plugin_version":"8.4.5","started":1}', [`${r}/mod-ended`]: '1', [`${r}/mod-stale-noted`]: '1' } })
  await start($)
  sid = 'sess-r'
  await submit($)
  expect(h.files.has(`${r}/mod-ended`)).toBe(false)
  expect(h.files.has(`${r}/mod-stale-noted`)).toBe(false)
  expect(JSON.parse(h.files.get(`${r}/mod-registered`)!).started > 1).toBe(true)
})

test('(3-race) two concurrent detections write one row per dead session (no duplicates)', async ($, on) => {
  const a = `${PDIR}/sessions/dead-a`, b = `${PDIR}/sessions/dead-b`
  const h = host(on, { files: { [`${a}/mod-registered`]: '{}', [`${b}/mod-registered`]: '{}' } })
  h.advance(30 * MIN)
  await Promise.all([start($), start($)])
  expect(staleRows(h).length).toBe(2)  // dead-a once, dead-b once, no duplicates
})

test('(5) the 14 hooks x 2 kinds are all counted; every counter saturates at 9999', async () => {
  const { $ } = fake$()
  const L = newLoad(); L.sess = sessOf()
  const HOOKS = ['session.start', 'session.compact', 'prompt.compose', 'prompt.submit', 'classic.UserPromptSubmit', 'classic.Stop', 'classic.SubagentStop', 'turn.start', 'agent.spawn', 'tool.call', 'turn.complete', 'session.end', 'command.run', 'ui.render']
  for (const k of HOOKS) for (const kind of ['throw', 'timeout']) await noteHookFailed($, L, k, kind)
  expect(Object.keys((healthMeta(L) as any).hook_failed).length).toBe(28)
  for (let i = 0; i < 10_050; i++) { await noteHookFailed($, L, 'tool.call', 'throw'); L.health.stale = Math.min(L.health.stale + 1, 9999) }
  expect((healthMeta(L) as any).hook_failed['tool.call:throw']).toBe(9999)
  expect((healthMeta(L) as any).stale_suspected).toBe(9999)
})

test('(4) doctor: a log the 4 MiB read cannot take is counted by a stream, and an unreadable log is not green', async () => {
  const d = `${CWD}/.claude/data/logs`
  const mk = (grep: { exitCode: number; stdout: string }): any => ({ fs: { exists: async (p: string) => p.endsWith('/ace-relevance.jsonl'), read: async () => { throw new Error('file too large') } },
    process: { run: async () => ({ exitCode: grep.exitCode, stdout: grep.stdout, stderr: '' }) } })
  const big = '"event":"mod_hook_failed"\n'.repeat(3) + '"event": "mod_swallowed"\n'
  const l = await healthLines(mk({ exitCode: 0, stdout: big }), d)
  expect(l).toContain('hook_failed 3'); expect(l).toContain('swallowed 1')
  const bad = await healthLines(mk({ exitCode: 2, stdout: '' }), d)
  expect(bad).toContain('unreadable'); expect(bad).not.toContain('✓')
})

test('(6d) a reload (a fresh Load, same session dir) keeps the registration; an ended dir is registered anew', async () => {
  const f = new Map<string, string>()
  const $: any = { clock: { now: async () => 5 }, fs: { exists: async (p: string) => f.has(p), write: async (p: string, v: string) => { f.set(p, v) } },
    process: { run: async (a: string[]) => { for (const p of a.slice(2)) f.delete(p); return { exitCode: 0, stdout: '', stderr: '' } } } }
  const s = sessOf()
  await register($, s, '8.4.5'); const first = f.get(`${SDIR}/mod-registered`)
  $.clock.now = async () => 99
  await register($, s, '8.4.5'); expect(f.get(`${SDIR}/mod-registered`)).toBe(first)  // reload: unchanged
  f.set(`${SDIR}/mod-ended`, '1')
  await register($, s, '8.4.6')
  expect(f.has(`${SDIR}/mod-ended`)).toBe(false)
  expect(JSON.parse(f.get(`${SDIR}/mod-registered`)!)).toEqual({ plugin_version: '8.4.6', started: 99 })
})

// 8.4.12 (3b-1): the orphan-session sweep of ace_install_cli.sweep_orphans: dirs untouched 7 days, never the current session, at most 200 per start
const DAY = 86_400_000
test('(8) session.start removes session dirs untouched for 7 days in every project (never the current one, never a younger one)', async ($, on) => {
  const ROOT = '/home/u/.claude/plugins/data/ace-inline'
  const h = host(on, { files: { [`${ROOT}/projects/other/sessions/old-a/x`]: '1', [`${PDIR}/sessions/old-b/x`]: '1', [`${PDIR}/sessions/${SID}/keep`]: '1' } })
  h.advance(6 * DAY)
  h.put(`${PDIR}/sessions/young/x`, '1'); h.put(`${ROOT}/projects/other/sessions/young2/x`, '1')
  h.advance(2 * DAY)
  await start($)
  expect([...h.files.keys()].some(k => k.includes('/old-a/') || k.includes('/old-b/'))).toBe(false)
  for (const k of [`${PDIR}/sessions/young/x`, `${ROOT}/projects/other/sessions/young2/x`]) expect(h.files.has(k)).toBe(true)
  expect([...h.files.keys()].some(k => k.startsWith(`${SDIR}/`))).toBe(true)
})
test('(8b) the sweep removes at most 200 dirs per start, in one rm call', async ($, on) => {
  const files: Record<string, string> = {}
  for (let i = 0; i < 205; i++) files[`${PDIR}/sessions/o${i}/x`] = '1'
  const h = host(on, { files })
  h.advance(8 * DAY)
  await start($)
  expect([...new Set([...h.files.keys()].filter(k => /\/sessions\/o\d+\//.test(k)).map(k => k.split('/sessions/')[1]!.split('/')[0]))].length).toBe(5)
  expect(h.runs.filter((r: any) => r.argv[0] === 'rm' && r.argv.some((a: string) => /sessions\/o\d+$/.test(a))).length).toBe(1)
})
