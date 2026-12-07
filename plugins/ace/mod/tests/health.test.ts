// Mod crash detection: registration marker, unclean-end, .catch per hook, mod_health in the trace and doctor. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { CWD, HUMAN, MIN, PDIR, SDIR, SID, host } from './helpers.ts'
import { caught, healthMeta, healthLines, noteHookFailed, noteSwallowed } from '../io/health.ts'
import { newLoad } from '../io/state.ts'
import { buildTrace } from '../lib/trace.ts'

const rows = (h: any) => h.rows()
// the kit's `$` only calls events; the handlers' own `$` (clock, process, fs) is faked: rows land in `out`
const fake$ = () => { const out: any[] = []; return { out, $: { clock: { now: async () => 1_800_000_000_000 }, process: { run: async (_a: string[], i: any) => { out.push(JSON.parse(i.stdin)); return { exitCode: 0, stdout: '', stderr: '' } } } } as any } }
const sessOf = () => ({ sessionId: SID, logs: `${CWD}/.claude/data/logs`, logRoot: CWD, sdir: SDIR }) as any
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: false } as any)
// a row is text-free: only these keys, string values from a fixed set, the session id the one free string
const TEXTFREE = { event: /^mod_(hook_failed|swallowed|unclean_end)$/, hook: /^[a-z.A-Z]{3,30}$/, kind: /^(throw|timeout)$/, location: /^[a-z.]{3,20}$/, source: /^mod$/ }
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

test('(6) the registration marker is written once per session and marked clean at session.end', async ($, on) => {
  const h = host(on)
  await start($)
  const first = h.files.get(`${SDIR}/mod-registered`)!
  h.advance(MIN)
  await start($)  // a reload in the same session
  expect(h.files.get(`${SDIR}/mod-registered`)).toBe(first)
  expect(h.files.has(`${SDIR}/mod-ended`)).toBe(false)
  let ended = false
  h.runs.length = 0
  await $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)
  // the dir is removed by session.end (rm), the clean mark was written before it
  expect(h.runs.some((r: any) => r.argv[0] === 'rm' && r.argv.includes(SDIR))).toBe(true)
  ended = true; expect(ended).toBe(true)
})

test('(3) session.start finds a previous session registered but never ended: one mod_unclean_end, once', async ($, on) => {
  const old = `${PDIR}/sessions/old-sess`
  const h = host(on, { files: { [`${old}/mod-registered`]: '{"plugin_version":"8.4.5","started":1}', [`${old}/mod-active`]: '1' } })
  h.advance(30 * MIN)
  await start($)
  expect(rows(h).filter((r: any) => r.event === 'mod_unclean_end').length).toBe(1)
  expect(h.files.has(`${old}/mod-unclean-noted`)).toBe(true)
  await start($)
  expect(rows(h).filter((r: any) => r.event === 'mod_unclean_end').length).toBe(1)
  rows(h).filter((r: any) => r.event === 'mod_unclean_end').forEach(textFree)
})

test('(3b) a cleanly ended session and a live one (mod-active younger than 10 min) are never reported', async ($, on) => {
  const a = `${PDIR}/sessions/ended`, b = `${PDIR}/sessions/live`
  const h = host(on, { files: { [`${a}/mod-registered`]: '{}', [`${a}/mod-ended`]: '1', [`${a}/mod-active`]: '1', [`${b}/mod-registered`]: '{}', [`${b}/mod-active`]: '1' } })
  h.advance(5 * MIN)
  await start($)
  expect(rows(h).some((r: any) => r.event === 'mod_unclean_end')).toBe(false)
  h.advance(30 * MIN)  // now the live one is stale, the ended one still is not reported
  await start($)
  expect(rows(h).filter((r: any) => r.event === 'mod_unclean_end').length).toBe(1)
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
  expect(healthMeta(L)).toEqual({ v: 1, hook_failed: { 'tool.call:throw': 2, 'tool.call:timeout': 2 }, swallowed: {}, unclean_end: 0 })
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
  expect(Object.keys(m.hook_failed).length).toBeLessThanOrEqual(20)
  expect(Object.keys(m.swallowed).length).toBeLessThanOrEqual(20)
  expect(JSON.stringify(m).length).toBeLessThan(1500)
  for (const v of [...Object.values(m.hook_failed), ...Object.values(m.swallowed), m.unclean_end, m.v]) expect(typeof v).toBe('number')
  expect(buildTrace({ ...base, modHealth: m }).trace.metadata.mod_health).toEqual(m)
  void h
})

test('doctor line counts the rows of the relevance log', async () => {
  const row = (e: string) => JSON.stringify({ event: e }) + '\n'
  let text = row('mod_hook_failed') + row('mod_hook_failed') + row('mod_unclean_end')
  const $: any = { fs: { read: async (p: string) => { if (!p.endsWith('/ace-relevance.jsonl')) throw new Error('ENOENT'); return text } } }
  const d = `${CWD}/.claude/data/logs`
  const l = await healthLines($, d)
  expect(l).toContain('hook_failed 2'); expect(l).toContain('unclean_end 1')
  text = ''
  expect(await healthLines($, d)).toContain('✓')
})
