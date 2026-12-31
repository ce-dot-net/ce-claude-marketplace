// A hostile input per redaction rule, derived from the rule tables (hostile_gen.ts): the scaling exponent of redact() on it must stay
// linear (the growth fits in mod/tests-bun/growth.bun.ts: fitted log-log slope, load-proof). A rule without a registry entry fails the first test.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact } from '../lib/redact.ts'
import { HOSTILE } from './fixtures/hostile_rules.ts'
import { build, hostileCases, tableRules } from './hostile_gen.ts'


test('every rule in the tables has a hostile-registry entry (derived, extra units, or linear with a reason), and no entry is stale', () => {
  const ids = tableRules().map(r => r.id), reg = Object.keys(HOSTILE.rules)
  expect(ids.filter(i => !(i in HOSTILE.rules))).toEqual([])
  expect(reg.filter(i => !ids.includes(i) && !i.startsWith('engine:'))).toEqual([])
  for (const [id, d] of Object.entries<any>(HOSTILE.rules)) if (d.linear) expect([id, typeof d.linear]).toEqual([id, 'string'])
})

