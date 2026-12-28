// The rejection judge's contract is pinned: the 8.3.0 3-way labels, no approval wording, and the prompt byte for byte as at v8.4.30.
// A silent edit of REJECTION_SYSTEM or of the rejectionPrompt wrapper fails here (the frozen copy is in fixtures/rejection_prompt_v8430.ts).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { REJECTION_LABELS, REJECTION_SYSTEM, parseRejection, rejectionPrompt } from '../lib/rejection.ts'
import { PROMPT_V8430, SYSTEM_V8430, TAIL, USER } from './fixtures/rejection_prompt_v8430.ts'

test('classifier is the 8.3.0 one: 3 labels, no approve in prompt or parser', () => {
  expect([...REJECTION_LABELS]).toEqual(['reject', 'new_request', 'neutral'])
  expect(parseRejection('{"label": "approve", "confidence": 0.9}')).toBe(null)
  const p = REJECTION_SYSTEM.toLowerCase()
  for (const w of ['approve', 'sarcasm', 'irony', 'accepting its offer']) expect([w, p.includes(w)]).toEqual([w, false])
  expect(REJECTION_SYSTEM.endsWith('Reply with strict JSON only, nothing else: {"label": "reject" | "new_request" | "neutral", "confidence": <number from 0 to 1>}')).toBe(true)
})

test('the judge prompt is byte-identical to v8.4.30: REJECTION_SYSTEM and the rejectionPrompt wrapper', () => {
  expect(REJECTION_SYSTEM).toBe(SYSTEM_V8430)
  expect(rejectionPrompt(USER, TAIL)).toBe(PROMPT_V8430)
})
