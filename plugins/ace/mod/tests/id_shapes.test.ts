// ACE mod suite, 8.4.12 piece 2: ONE shared lesson-id shape (UUID, ctx-..., web-<alnum/hyphen>, cpy_<hex>); the server also issues
// web-<uuid4 hex> (legacy web-<second>-<4 chars>) and cpy_<hex16> ids, which the old filter dropped (credit kept 0 ids, applied_log_ids empty).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { findPatternIds, isValidPatternId, renderBudget } from '../lib/render.ts'
import { appliedLogIds, parseUsedIds, usedPatternIds } from '../lib/evidence.ts'
import { mergeState } from '../lib/state.ts'
import { TAIL } from './helpers.ts'

const WEB = 'web-0123456789abcdef0123456789abcdef', WEB_OLD = 'web-1765432100-ab12'  /* legacy shape, not shown to be reachable (the server only writes web-<uuid4 hex> today): refused */, CPY = 'cpy_0123456789abcdef'
const UUID = '6e405d93-ffed-4235-a88b-c781ae662675', CTX = 'ctx-1000000001-aaaa'
const mk = (id: string, i: number) => ({ id, content: `Invented lesson ${i}.`, section: 's', match_factors: { bandit_rank: i + 1, semantic_score: 0.7, retrieval_log_id: 500 + i } })

test('isValidPatternId: UUID, ctx-, web- (uuid4 hex and legacy), cpy_<hex> accepted; junk refused', () => {
  for (const ok of [UUID, CTX, 'ctx-abc', WEB, CPY]) expect([ok, isValidPatternId(ok)]).toEqual([ok, true])
  for (const bad of [WEB_OLD, 'web-fetch', 'web-server', 'web-0123456789abcdef', 'web-0123456789abcdef0123456789abcdeg', 'web-' + 'a'.repeat(33), '', 'web-', 'web-a b', 'web-a/b', 'cpy_', 'cpy_xyz', 'cpy-0123', 'pattern_abc', 'WEB-abc', 'ctx-', 'x web-abc', 'web-a\n', undefined, 5, null]) expect([String(bad), isValidPatternId(bad)]).toEqual([String(bad), false])
})
test('findPatternIds: all four shapes found in free text, in order', () => {
  expect(findPatternIds(`see ${UUID}, then ${WEB}. Also ${CPY}; and ${CTX} / ${WEB_OLD}.`)).toEqual([UUID, WEB, CPY, CTX])
  expect(findPatternIds('use web-fetch and the web-server tool, web-0123456789abcdef')).toEqual([])  // no phantom ids
  expect(findPatternIds(undefined)).toEqual([])
})
test('credit keeps web- and cpy_ lessons: ids, rlog; the compact text carries them; applied ids are not empty', () => {
  const r = renderBudget({ similar_patterns: [mk(WEB, 0), mk(CPY, 1), mk(CTX, 2)] }, 'ace-patterns', 'agent-type="main"', TAIL)
  expect(r.ids).toEqual([WEB, CPY, CTX])
  expect(r.rlog).toEqual({ [WEB]: 500, [CPY]: 501, [CTX]: 502 })
  expect(findPatternIds(r.context)).toEqual([WEB, CPY, CTX])
  expect(appliedLogIds([WEB, CPY], r.rlog).ids).toEqual([500, 501])
})
test('a "Patterns used:" line with web- / cpy_ ids is credited; parseUsedIds takes them', () => {
  const ids = [WEB, CPY, CTX]
  expect(usedPatternIds(ids, {}, `Done.\nPatterns used: ${CPY}, ${WEB}`, '')).toEqual([WEB, CPY])
  expect(parseUsedIds(`ACE_REVIEW: 50% | 1m | ok\nACE_USED: ${WEB}, ${CPY}`, ids)).toEqual([WEB, CPY])
  expect(findPatternIds(`Patterns used: ${WEB}, ${CPY}`)).toEqual([WEB, CPY])
})
test('state merge accepts web- and cpy_ ids and their contents', () => {
  const st: any = mergeState(undefined as any, { ids: [WEB, CPY, 'junk id'], contents: { [WEB]: 'text web', [CPY]: 'text cpy' } } as any)
  expect(st.pattern_ids).toEqual([WEB, CPY])
  expect(Object.keys(st.pattern_contents)).toEqual([WEB, CPY])
})
test('a row whose id fails the shape is SKIPPED in the block and in shown= (of= still counts the candidate)', () => {
  const r = renderBudget({ similar_patterns: [mk('BAD id', 0), mk(WEB, 1), { ...mk(CTX, 2), id: undefined }] }, 'ace-patterns', 'agent-type="main"', TAIL)
  expect(r.ids).toEqual([WEB])
  expect(r.shown).toBe(1)
  expect(r.context).toContain('shown="1" of="3"')
  expect(r.context.includes('BAD id') || r.context.includes('- unknown')).toBe(false)
})
