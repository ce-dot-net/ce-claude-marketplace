// ACE mod suite, 8.4.5 tokens strand. (1) The visible set (full-injected.json) also starts over when the context shrinks
// (input tokens drop >= 25 % since the last main prompt: a compaction the mod's session.compact did not see on a guarded seat,
// or cleared tool results). (2) G: the first block of a compaction segment renders at the 9,500 budget, every later block of
// the segment (visible ids exist) at SEGMENT_BUDGET (3,000) with fresh ids only. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S100 from './fixtures/search_100.ts'
import { BUDGET, SEGMENT_BUDGET } from '../lib/render.ts'
import { FRAMING_LINE, HINT_LINE } from '../lib/evidence.ts'
import { HUMAN, SDIR, bodyOf, host, submit } from './helpers.ts'

const LINES = 2 + FRAMING_LINE.length + HINT_LINE.length
const ids = (r: any): string[] => bodyOf(r.context[0]).similar_patterns.map((p: any) => p.id).filter(Boolean)
const len = (r: any) => r.context[0].length

test('G: first block <= 9,500 + lines; second block <= 3,000 + lines with fresh ids only; constants as designed', async ($, on) => {
  expect([BUDGET, SEGMENT_BUDGET]).toEqual([9500, 3000])
  host(on, { search: () => ({ stdout: S100 }) })
  const r1: any = await submit($), r2: any = await submit($, HUMAN + ' second')
  expect(len(r1) <= BUDGET + LINES && len(r1) > SEGMENT_BUDGET + LINES).toBe(true)
  expect(len(r2) <= SEGMENT_BUDGET + LINES).toBe(true)
  expect(ids(r2).some(id => ids(r1).includes(id))).toBe(false)
})
test('G: after a compaction (session.compact) the next block is a full-budget first block again', async ($, on) => {
  host(on, { search: () => ({ stdout: S100 }) })
  await submit($); await submit($, HUMAN + ' second')
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as any)
  const r3: any = await submit($, HUMAN + ' third')
  expect(len(r3) > SEGMENT_BUDGET + LINES).toBe(true)
})
test('stale dedupe: a context drop >= 25 % without session.compact (guarded seat) starts a new segment', async ($, on) => {
  let tokens = 40000
  const h = host(on, { search: () => ({ stdout: S100 }), tokens: () => tokens })
  const r1: any = await submit($)
  tokens = 60000
  await submit($, HUMAN + ' second')
  tokens = 15000  // compacted by the engine; the mod saw no session.compact
  const r3: any = await submit($, HUMAN + ' third')
  expect(ids(r3)).toEqual(ids(r1))   // the whole first block again, not only fresh ids
  expect(h.files.has(`${SDIR}/full-injected.json`)).toBe(true)
})
test('stale dedupe: a growing context or no usage figure never resets', async ($, on) => {
  let tokens: number | undefined = 40000
  host(on, { search: () => ({ stdout: S100 }), tokens: () => tokens })
  const r1: any = await submit($)
  tokens = 39000  // -2.5 %: noise, same segment
  const r2: any = await submit($, HUMAN + ' second')
  tokens = undefined
  const r3: any = await submit($, HUMAN + ' third')
  expect([ids(r2).some(id => ids(r1).includes(id)), ids(r3).some(id => ids(r1).includes(id))]).toEqual([false, false])
})

// ---------- final review ----------
test('no double reset: compaction -> missing reading -> recovery reading keeps the new segment (baseline invalidated)', async ($, on) => {
  let tokens: number | undefined = 100000
  host(on, { search: () => ({ stdout: S100 }), tokens: () => tokens })
  await submit($)
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as any)
  tokens = undefined
  const r2: any = await submit($, HUMAN + ' after compact')   // first block of the new segment, full budget
  tokens = 20000                                                // the first reading after the compaction: no stale 100k baseline
  const r3: any = await submit($, HUMAN + ' next')
  expect([len(r2) > SEGMENT_BUDGET + LINES, ids(r3).some(id => ids(r2).includes(id))]).toEqual([true, false])
})
test('no double reset: a new session id (/clear, /resume) starts without a baseline', async ($, on) => {
  let tokens = 100000, sid = 'sess-1'
  host(on, { search: () => ({ stdout: S100 }), tokens: () => tokens, sid: () => sid })
  await submit($)
  sid = 'sess-2'; tokens = 10000
  const r2: any = await submit($, HUMAN + ' fresh conversation')
  tokens = 9000
  const r3: any = await submit($, HUMAN + ' next')
  expect(ids(r3).some(id => ids(r2).includes(id))).toBe(false)
})
test('reset boundary: exactly 25 % (40,000 -> 30,000) resets; a zero baseline never does', async ($, on) => {
  let tokens = 40000
  host(on, { search: () => ({ stdout: S100 }), tokens: () => tokens })
  const r1: any = await submit($)
  tokens = 30000
  const r2: any = await submit($, HUMAN + ' second')
  expect(ids(r2)).toEqual(ids(r1))
})
test('reset: a zero baseline never resets', async ($, on) => {
  let tokens = 0
  host(on, { search: () => ({ stdout: S100 }), tokens: () => tokens })
  const r1: any = await submit($)
  tokens = 0
  const r2: any = await submit($, HUMAN + ' second')
  expect(ids(r2).some(id => ids(r1).includes(id))).toBe(false)
})
