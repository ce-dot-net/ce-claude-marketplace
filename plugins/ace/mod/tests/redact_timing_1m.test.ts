// The --tokens bound on a large input (the growth fits of this file moved to mod/tests-bun/growth.bun.ts: processor time, plain bun test). Twin:
// tests/test_redact_timing_1m.py.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact } from '../lib/redact.ts'

test('timing-1m: 90,910 lines of --tokens 1: the first 20,000 read --tokens [redacted], the remainder is one run', { timeoutMs: 600_000 }, () => {
  const t = '--tokens 1\n'.repeat(90_910)
  const o = redact(t)
  // at 20,000 addition spans the rest of the text is hidden (the documented bound) as one run merged into the last marker
  expect([o === '--tokens [redacted]\n'.repeat(19_999) + '--tokens [redacted]', o.length]).toEqual([true, 20 * 20_000 - 1])
})
