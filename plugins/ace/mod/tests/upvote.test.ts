// An upvote comes only from the hand votes (/ace-up, the band key): a typed reply is never read as praise (no phrase list, no model upvote;
// tests/vote_head.test.ts pins that a neutral reply votes nothing). The trace shape of an upvote.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { buildTrace } from '../lib/trace.ts'

test('buildTrace: upvote shape is {kind, applied_log_ids, detect_source}; phrase is no detect source any more; a downvote wins', () => {
  const t = (o: any) => buildTrace({ userPrompt: 'p', answer: 'a', playbookUsed: [], agentType: 'main', appliedLogIds: [], nowIso: 'x', effort: 'normal', tools: [], ...o }).trace.feedback
  expect(t({ upvote: [7], upvoteDetect: { detect_source: 'ui' } })).toEqual({ kind: 'upvote', applied_log_ids: [7], detect_source: 'ui' })
  expect(t({ upvote: [7], upvoteDetect: { detect_source: 'phrase' } })).toEqual({ kind: 'upvote', applied_log_ids: [7] })
  expect(t({ upvote: [], upvoteDetect: { detect_source: 'ui' } })).toBe(undefined)
  expect(t({ downvote: [1], upvote: [7] })).toEqual({ kind: 'downvote', applied_log_ids: [1] })
})
