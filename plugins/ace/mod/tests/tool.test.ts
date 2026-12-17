// ACE mod suite, tool.call: the domain shift. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S100 from './fixtures/search_100.ts'
import S8 from './fixtures/search_8.ts'
import SEDGE from './fixtures/search_edge.ts'
import G from './fixtures/golden.ts'
import GC from './fixtures/golden_compact.ts'
import USED_CASES from './fixtures/used_cases.ts'
import REJECTION_CASES from './fixtures/rejection_cases.ts'
import { pyDumps, pyLoads, sanitizeResp } from '../lib/pyjson.ts'
import { reduceForCache, renderPatternsDict } from '../lib/render.ts'
import { reuseKey } from '../lib/state.ts'
import { renderCohort } from '../lib/cohort.ts'
import { hasSubstantialWork, toolRec } from '../lib/trace.ts'
import { rejectionProbe, evalStats, usedPatternIds, toolHaystack } from '../lib/evidence.ts'
import { PRIVATE_WRITE_SH } from '../lib/sh.ts'
import { statusLine, learnLine } from '../ui/status.ts'
import { CWD, EVAL_REQ, FULL_PCT, HOME, HUMAN, LOCAL_CLI, LOCKED, MALFORMED, MIN, PDIR, PLACEHOLDER, PRJ, PROOT, REAL, REL, ROOT, SDIR, SECOND, SID, UUID4, bodyOf, cliOf, cmd, done, dsSearches, execRow, host, mainTask, ranked, rejectFlow, settle, shownOf, spawn, st8a, submit, withPct, framed } from './helpers.ts'
import type { Opts, Run, SearchAnswer } from './helpers.ts'

// ---------- tool.call Read: domain shift ----------


test('domain shift: Read in a known domain → one unpinned search without --top-k, NO pin (§16 P8), context attached, once per domain', async ($, on) => {
  const h = host(on)
  await submit($)
  const main = h.pin(h.searches()[0]!)!
  h.files.delete(`${SDIR}/full-injected.json`)  // stage c: one S8 id is also in the main render (still visible -> skipped); this golden is the whole top-8
  const r1: any = await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any)
  const r2: any = await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/other.md' } as any)
  const ds = h.searches().filter(s => !s.argv.includes('--pin-session'))
  expect(ds.length).toBe(1)
  expect(h.flag(ds[0]!.argv, '--top-k')).toBeUndefined()  // 8.4.12: the server's adaptive default, as the prompt search
  expect(h.pin(ds[0]!)).toBeUndefined()  // §16 P8: the server never credits domain-shift rows; the sqlite pin is the lock source
  expect(h.flag(ds[0]!.argv, '--session-id')).toBe(main)  // cli 4.3.1: unpinned session stamp
  expect(h.state()!.task_session_id).toBe(main)
  expect(ds[0]!.stdin).toBe('notes')
  expect(ds[0]!.timeoutMs! <= 17000).toBe(true)
  expect(r1.context[r1.context.length - 1]).toBe(framed(GC.domain_shift_8))
  expect(r2.context === undefined || r2.context.length === 0).toBe(true)
  expect(h.files.get(`${SDIR}/domain-last-main.txt`)!.trim()).toBe('ace-cli')
  const st = h.state()!
  expect(st.retrieval_id).toBe(JSON.parse(S100).retrieval_id)
  for (const p of JSON.parse(S8).similar_patterns) if (/^[0-9a-f-]{36}$/.test(p.id ?? '')) expect(st.pattern_ids).toContain(p.id)
  expect(h.rows().some((x: any) => x.event === 'domain_shift' && x.to_domain === 'ace-cli')).toBe(true)
})

// S0 (Python retirement): the mod is the only domain-shift path, so it covers every input the Python hook took.
for (const [name, input] of [
  ['Grep path', { tool: 'Grep', pattern: 'TODO', path: '/proj/ace-cli/src' }],
  ['Glob path', { tool: 'Glob', pattern: '*.ts', path: '/proj/ace-cli/src' }],
  ['Glob literal pattern', { tool: 'Glob', pattern: '/proj/ace-cli/notes.md' }],
] as const) {
  test(`domain shift covers ${name}: one search, one block, once per domain`, async ($, on) => {
    const h = host(on)
    await submit($)
    const r1: any = await $.tool.call(input as any)
    const r2: any = await $.tool.call(input as any)
    expect(h.searches().filter(s => !s.argv.includes('--pin-session')).length).toBe(1)
    expect((r1.context ?? []).filter((c: string) => c.includes('<ace-patterns-domain-shift')).length).toBe(1)
    expect((r2.context ?? []).filter((c: string) => c.includes('<ace-patterns-domain-shift')).length).toBe(0)
  })
}

test('domain-shift claim: two parallel Reads in the same new domain → exactly one search', async ($, on) => {
  const h = host(on)
  await submit($)
  await Promise.all([
    $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/a.md' } as any),
    $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/b.md' } as any),
  ])
  expect(h.searches().filter(s => !s.argv.includes('--pin-session')).length).toBe(1)
})

test('domain-shift claim is per agent+domain: a Read of domain B while A is in flight still searches; last-domain is the newest claim', async ($, on) => {
  const h = host(on)
  await submit($)
  await Promise.all([
    $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/a.md' } as any),
    $.tool.call({ tool: 'Read', file_path: '/proj/system-validation/b.md' } as any),
  ])
  expect(h.searches().filter(s => !s.argv.includes('--pin-session')).length).toBe(2)
  expect(h.files.get(`${SDIR}/domain-last-main.txt`)!.trim()).toBe('system-validation-and-testing')
})

test('domain shift inside a subagent: no pin (§16 P8), merges into the SUBAGENT state, its id kept', async ($, on) => {
  const h = host(on)
  await submit($)
  await spawn($, 'review the domain shift python port for parity bugs')
  const sub = h.state('agent-1')!.task_session_id
  await $.tool.call({ tool: 'Read', file_path: '/proj/ace-cli/notes.md', agentId: 'agent-1' } as any)
  const ds = h.searches().filter(s => !s.argv.includes('--pin-session'))
  expect(ds.length).toBe(1)
  expect(h.pin(ds[0]!)).toBeUndefined()
  expect(h.files.get(`${SDIR}/domain-last-agent-1.txt`)!.trim()).toBe('ace-cli')
  expect(h.state('agent-1')!.task_session_id).toBe(sub)
})

// 8.4.12 Codex review: the domain-last marker is written only when the render is FINAL. A cached prefix that dedupe walks past is `short`: the caller must
// search afresh; when that search fails the marker stays unwritten and a later Read of the domain searches again (the cache hit alone must never block it).
test('domain shift: a short cached prefix + a failed fresh search leaves no domain-last marker, a later Read searches again', async ($, on) => {
  const rows = Array.from({ length: 300 }, (_, i) => ({ id: `ctx-${1000000000 + i}-aaaa`, content: `Lesson ${i}: ` + 'x'.repeat(1000), section: 'strategies_and_hard_rules', domain: 'ace-cli', confidence: 0.5, helpful: 1, harmful: 0,
    match_factors: { bandit_rank: i + 1, semantic_score: 0.5, rerank_score: 0.9 - 0.001 * i, retrieval_log_id: 5000 + i } }))
  const resp = sanitizeResp(pyLoads(JSON.stringify({ retrieval_id: 'ret-short', count: 300, similar_patterns: rows })))
  const cache = reduceForCache(resp)
  expect(cache._cache.more).toBe(true)  // the stored prefix is shorter than the admitted rows
  const seen = (cache.similar_patterns as any[]).slice(0, cache.similar_patterns.length - 2).map(p => p.id)  // dedupe walks to the end of the prefix without a ceiling break
  const h = host(on, { files: { [`${PDIR}/domains.json`]: JSON.stringify({ 'ace-cli': 3 }) }, search: argv => argv.includes('--pin-session') ? { stdout: S8 } : { exitCode: 1, stdout: '', stderr: 'boom' } })
  await submit($)  // the arm of the conversation (injects) and its main block
  h.put(`${SDIR}/full-injected.json`, JSON.stringify(seen))
  h.put(`${ROOT}/cache/search/${reuseKey('org_t', PRJ, 'domain', 'notes')}.json`, pyDumps(cache))
  const DS = { tool: 'Read', file_path: '/proj/ace-cli/notes.md' } as any
  await $.tool.call(DS)
  expect(dsSearches(h).length).toBe(1)  // the short hit went to the server, which failed
  expect(h.files.has(`${SDIR}/domain-last-main.txt`)).toBe(false)  // no marker: the domain is still retryable
  await $.tool.call(DS)
  expect(dsSearches(h).length).toBe(2)
})
