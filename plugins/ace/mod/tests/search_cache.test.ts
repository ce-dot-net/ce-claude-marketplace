// ACE mod suite, 8.4.12 piece 3a: the local search-reuse cache (sub-agent + domain shift only; main prompt and late search stay uncached).
// Pruned at session start and on every write (entries older than the 15-minute TTL, orphan .used-* files; no total size cap), the key carries
// the org, a hit keeps the cached retrieval_id (shown_by_retrieval cached: true), and the relevance log says what the cache did.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { normalizeQuery, reuseKey } from '../lib/state.ts'
import { sha256Hex } from '../lib/cohort.ts'
import { PDIR, PRJ, ROOT, SDIR, host, mainTask, spawn } from './helpers.ts'

const DIR = `${ROOT}/cache/search`
const P1 = 'review the domain shift python port for parity bugs'
const MIN = 60_000
const age = (h: any, path: string, ms: number) => h.mtime.set(path, h.now() - ms)
const start = ($: any) => $.session.start({ cwd: '/proj', surface: null, isInteractive: true } as any)
const events = (h: any, ev: string) => h.rows().filter((x: any) => x.event === ev)

test('key: sha256 of org + project + kind + normalized query; another org or an old-style key never matches', () => {
  const q = 'Some  Query'
  expect(reuseKey('org_a', PRJ, 'subagent', q)).toBe(sha256Hex(['org_a', PRJ, 'subagent', normalizeQuery(q)].join('\x1f')))
  expect(reuseKey('org_a', PRJ, 'subagent', q)).not.toBe(reuseKey('org_b', PRJ, 'subagent', q))
  expect(reuseKey('org_a', PRJ, 'subagent', q)).not.toBe(sha256Hex([PRJ, 'subagent', normalizeQuery(q)].join('\x1f')))
  expect(reuseKey(undefined, PRJ, 'subagent', q)).toBe(reuseKey('', PRJ, 'subagent', q))
})
test('an entry stored under the OLD key (no org) is never served: the search goes to the server', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  h.put(`${DIR}/${sha256Hex([PRJ, 'subagent', normalizeQuery(P1)].join('\x1f'))}.json`, S8)
  await spawn($, P1)
  expect(h.searches().length).toBe(1)
  expect(h.files.has(`${DIR}/${reuseKey('org_t', PRJ, 'subagent', P1)}.json`)).toBe(true)
})
test('session.start prunes: entries older than 15 minutes and orphan .used-* files go, fresh entries and foreign files stay', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  for (const f of ['old.json', 'fresh.json', '.used-abc', '.used-def.json', 'notes.txt']) h.put(`${DIR}/${f}`, '{}')
  age(h, `${DIR}/old.json`, 16 * MIN); age(h, `${DIR}/fresh.json`, 5 * MIN); age(h, `${DIR}/notes.txt`, 99 * MIN)
  await start($)
  expect([...h.files.keys()].filter(k => k.startsWith(DIR + '/')).map(k => k.slice(DIR.length + 1)).sort()).toEqual(['fresh.json', 'notes.txt'])
})
test('a write prunes too (no total size cap: many fresh entries all stay)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  h.put(`${DIR}/old.json`, '{}'); age(h, `${DIR}/old.json`, 20 * MIN)
  h.put(`${DIR}/.used-x`, '')
  for (let i = 0; i < 40; i++) h.put(`${DIR}/fresh${i}.json`, '{}')
  await spawn($, P1)  // a miss -> a server search -> a store
  const names = [...h.files.keys()].filter(k => k.startsWith(DIR + '/')).map(k => k.slice(DIR.length + 1))
  expect(names.includes('old.json') || names.includes('.used-x')).toBe(false)
  expect(names.filter(n => n.startsWith('fresh')).length).toBe(40)
  expect(names.length).toBe(41)
})
test('cache hit end to end: the second agent keeps the cached retrieval_id, shown_by_retrieval carries cached: true, cache_age_s is logged', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, P1)
  h.advance(3 * MIN)
  await spawn($, P1)
  expect(h.searches().length).toBe(1)
  const st = h.state('agent-2')!
  expect(st.retrieval_id).toBe(JSON.parse(S8).retrieval_id)
  expect(st.shown_searches[0].cached).toBe(true)
  const hit = events(h, 'search_cache_hit')
  expect(hit.length).toBe(1)
  expect([hit[0].kind, hit[0].cache_age_s]).toEqual(['subagent', 180])
})
test('store event and miss reasons are logged: absent, expired, used_by_this_agent, empty', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, P1)  // absent -> store
  expect(events(h, 'search_cache_miss').map((x: any) => x.reason)).toEqual(['absent'])
  expect(events(h, 'search_cache_store').map((x: any) => x.kind)).toEqual(['subagent'])
  const f = `${DIR}/${reuseKey('org_t', PRJ, 'subagent', P1)}.json`
  age(h, f, 20 * MIN)
  await spawn($, P1)  // the entry exists but is older than the TTL
  expect(events(h, 'search_cache_miss').map((x: any) => x.reason)).toEqual(['absent', 'expired'])
  h.put(f, JSON.stringify({ retrieval_id: 'r', count: 0, similar_patterns: [] }))
  await spawn($, P1)  // an entry without patterns
  expect(events(h, 'search_cache_miss').map((x: any) => x.reason).slice(-1)).toEqual(['empty'])
  expect(JSON.stringify(events(h, 'search_cache_miss')).includes(P1)).toBe(false)  // no query text in the log
})
test('used_by_this_agent: the same agent asking again for the same key is not served its own result again', async ($, on) => {
  const h = host(on, { files: { [`${PDIR}/domains.json`]: JSON.stringify({ 'ace-cli': 3 }) }, search: () => ({ stdout: S8 }) })
  const DS = { tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any
  await $.tool.call(DS)
  h.files.delete(`${SDIR}/domain-last-main.txt`)  // the same domain again for the same agent: the same key
  await $.tool.call(DS)
  expect(events(h, 'search_cache_miss').map((x: any) => x.reason)).toEqual(['absent', 'used_by_this_agent'])
})
test('ACE_LOCAL_REUSE off for the kind: no cache file, no cache event', async ($, on) => {
  const h = host(on, { env: { ACE_LOCAL_REUSE: 'domain' }, search: () => ({ stdout: S8 }) })
  await spawn($, P1)
  expect([...h.files.keys()].some(k => k.startsWith(DIR + '/'))).toBe(false)
  expect(h.rows().filter((x: any) => /^search_cache_/.test(x.event)).length).toBe(0)
})
test('the main prompt search stays uncached: no cache event, no file', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await mainTask($, h, [])
  expect([...h.files.keys()].some(k => k.startsWith(DIR + '/'))).toBe(false)
  expect(h.rows().filter((x: any) => /^search_cache_/.test(x.event)).length).toBe(0)
})

// 8.4.12: the cache stores only the fields the plugin reads (similar_patterns, retrieval_id, domains_summary) plus its own _cache meta: a server field
// the plugin does not use (a retired capability flag, a switch, anything unknown) never lands in the file.
const ALLOWED = ['_cache', 'domains_summary', 'retrieval_id', 'similar_patterns']
test('the stored cache entry holds only the used fields: bootstrap_backfill:true, a switch and an unknown field are not copied', async ($, on) => {
  const resp = JSON.stringify({ ...JSON.parse(S8), bootstrap_backfill: true, feedback_downvote: true, render_control_pct: 10, zz_unknown: { a: 1 } })
  const h = host(on, { search: () => ({ stdout: resp }) })
  await spawn($, P1)
  const text = h.files.get(`${DIR}/${reuseKey('org_t', PRJ, 'subagent', P1)}.json`)!
  expect(text).toBeDefined()
  expect([Object.keys(JSON.parse(text)).filter(k => !ALLOWED.includes(k)), text.includes('bootstrap_backfill'), text.includes('zz_unknown')]).toEqual([[], false, false])
})
test('an older entry that still carries extra fields stays readable (same schema): it is served, the extras are never read', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, P1)
  const f = `${DIR}/${reuseKey('org_t', PRJ, 'subagent', P1)}.json`
  h.put(f, JSON.stringify({ ...JSON.parse(h.files.get(f)!), bootstrap_backfill: true, zz_unknown: 1 }))
  h.advance(MIN)
  await spawn($, P1)
  expect([h.searches().length, h.state('agent-2')!.retrieval_id]).toEqual([1, JSON.parse(S8).retrieval_id])
  expect(events(h, 'search_cache_hit').length).toBe(1)
})
