// ACE mod suite, 8.4.21: the `search` row of the relevance log lists `shown_ids` (all injected lesson ids, injected order, ids only, no cap);
// top_patterns keeps the first 5. Log only. Absent when no valid id is left (never []). The filtered list decides (as used_ids in turn.ts).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { searchRow } from '../io/log.ts'

const id = (i: number) => `ctx-${1000000000 + i}-aaaa`
const pat = (i: number, o: any = {}) => ({ id: id(i), content: `SECRET lesson text ${i}`, confidence: 0.77123, helpful: 3, harmful: 1, domain: 'd', section: 's', ...o })
const row = (injected: any[]): any => searchRow({ hook: 'UserPromptSubmit', sessionId: 's', userPrompt: 'q', query: 'q', returned: injected, injected,
  projectId: 'p', agentType: 'main', cohort: 'c', hookMs: 1, nowIso: '2026-12-21T00:00:00Z' })

test('shown_ids: 7 injected -> 7 ids in injected order, top_patterns still 5', () => {
  const r = row([1, 2, 3, 4, 5, 6, 7].map(i => pat(i)))
  expect(r.shown_ids).toEqual([1, 2, 3, 4, 5, 6, 7].map(id))
  expect(r.top_patterns.length).toBe(5)
})

test('shown_ids: 25 injected -> 25 ids, no cap and no omitted field', () => {
  const r = row(Array.from({ length: 25 }, (_, i) => pat(i + 1)))
  expect(r.shown_ids).toEqual(Array.from({ length: 25 }, (_, i) => id(i + 1)))
  expect('shown_ids_omitted' in r).toBe(false)
})

test('shown_ids: nothing injected -> key absent (not [])', () => {
  expect('shown_ids' in row([])).toBe(false)
})

test('shown_ids: an invalid-shape id is left out; all invalid -> key absent', () => {
  const r = row([pat(1), pat(2, { id: 'not an id' }), pat(3, { id: undefined }), pat(4)])
  expect(r.shown_ids).toEqual([id(1), id(4)])
  expect('shown_ids' in row([pat(1, { id: 'bad' })])).toBe(false)
})

test('shown_ids: ids only, no text and no score', () => {
  const s = JSON.stringify(row([pat(1), pat(2)]).shown_ids)
  expect(s).toBe(JSON.stringify([id(1), id(2)]))
  expect(s.includes('SECRET') || s.includes('0.77')).toBe(false)
})
