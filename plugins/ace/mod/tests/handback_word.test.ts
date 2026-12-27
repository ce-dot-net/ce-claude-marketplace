// A hand-back wake names a KNOWN agent type word (letters, digits, - _ :, at most 64 characters), else "an agent": never the raw from= attribute.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { reportText } from '../io/continuation.ts'

const HB = '<agent-message from="team lead ACME_SECRET_1">done</agent-message>'
test('a known agent type word is named', () => {
  expect(reportText(HB, 'general-purpose')).toBe('Woken by: a hand-back from general-purpose')
  expect(reportText(HB, 'plugin-dev:agent-creator')).toBe('Woken by: a hand-back from plugin-dev:agent-creator')
})
test('no type, or a word outside the pattern: "an agent"', () => {
  for (const w of [undefined, '', 'team lead ACME_SECRET_1', 'x'.repeat(65), 'a/b', 'agent"x'])
    expect([w, reportText(HB, w as any)]).toEqual([w, 'Woken by: a hand-back from an agent'])
})
