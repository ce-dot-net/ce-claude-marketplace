// ACE mod suite, tool.call: no file-name search on a domain change (removed), the tool records. Harness: ./helpers.ts.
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

// ---------- tool.call Read: no search on a file's name (the domain-change search is removed) ----------
test('a Read, Grep or Glob of a file in another known domain makes no search, no block, no row and no marker (also with an old domains.json on disk)', async ($, on) => {
  const h = host(on, { files: { [`${PDIR}/domains.json`]: JSON.stringify({ 'ace-cli': 3, 'system-validation-and-testing': 2 }) } })
  await submit($)
  const n0 = h.searches().length
  const rs: any[] = []
  for (const input of [{ tool: 'Read', file_path: '/proj/ace-cli/notes.md' }, { tool: 'Grep', pattern: 'TODO', path: '/proj/ace-cli/src' },
    { tool: 'Glob', pattern: '/proj/system-validation/b.md' }, { tool: 'Read', file_path: '/proj/ace-cli/notes.md', agentId: 'agent-1' }])
    rs.push(await $.tool.call(input as any))
  expect(h.searches().length).toBe(n0)
  for (const r of rs) expect((r.context ?? []).some((c: string) => c.includes('<ace-patterns-domain-shift'))).toBe(false)
  expect(h.rows().some((x: any) => x.event === 'domain_shift')).toBe(false)
  expect([...h.files.keys()].some(k => k.includes('/domain-last-'))).toBe(false)
})
