// learn_skipped rows (a task that ends without a learn: no substantial work, trivial task, an aborted turn): which shown lessons the answer's own words point
// to, by the learn's own token test (lib/evidence.ts usedPatternIds with the answer as its haystack). pointed_ids (valid ids, at most 20, like used_ids),
// pointed_n, shown_n (the shown lessons, as the execution row's patterns_used_count). Ids and counts only, never text; no read, no process start for it.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { HUMAN, host, submit } from './helpers.ts'

const id = (i: number) => `ctx-${1000000000 + i}-aaaa`
const LESSONS = [
  'After editing plugins/ace/mod/io/state.ts run scripts/ace_statusline.sh --refresh so the statusline_cache_file is rebuilt',
  'Quote jq filters with single quotes in bash_profile_exports and never interpolate shell_variables_inside',
  'Prefer rstest_parallel_runner over serial_pytest_invocations for the python_helper_suite',
]
const pat = (i: number, content: string) => ({ id: id(i), content, section: 's', confidence: 0.5, match_factors: { bandit_rank: i, semantic_score: 0.9, rerank_score: 0.8, retrieval_log_id: 100 + i } })
const resp = (contents: string[]) => JSON.stringify({ retrieval_id: 'a0b1c2d3-e4f5-4a6b-8c7d-0e1f2a3b4c5d', similar_patterns: contents.map((c, i) => pat(i + 1, c)) })
async function skipped($: any, on: any, answer: string, o: { contents?: string[]; prompt?: string; aborted?: boolean } = {}) {
  const h = host(on, { search: () => ({ stdout: resp(o.contents ?? LESSONS) }) })
  const prompt = o.prompt ?? HUMAN
  await submit($, prompt)
  await $.turn.start({ text: prompt, turnId: 't1' } as any)
  await $.turn.complete({ answer, durationMs: 5, isAborted: !!o.aborted, turnId: 't1', reason: o.aborted ? 'abort' : 'answer' } as any)  // no tools: no_substantial_work
  return { h, row: h.rows().find((r: any) => r.event === 'learn_skipped') }
}
test('an answer that names a shown lesson\'s key words: that id in pointed_ids', async ($, on) => {
  const { row } = await skipped($, on, 'I edited plugins/ace/mod/io/state.ts and ran scripts/ace_statusline.sh --refresh; the statusline_cache_file is rebuilt now.')
  expect(row.reason).toBe('no_substantial_work')
  expect([row.shown_n, row.pointed_n, row.pointed_ids]).toEqual([3, 1, [id(1)]])
})
test('an answer that points to no shown lesson: pointed_n 0, shown_n 3, no pointed_ids', async ($, on) => {
  const { row } = await skipped($, on, 'The weather is fine and nothing else needs to change today.')
  expect([row.shown_n, row.pointed_n, 'pointed_ids' in row]).toEqual([3, 0, false])
})
test('no shown lessons: shown_n 0, pointed_n 0, no pointed_ids', async ($, on) => {
  const { row } = await skipped($, on, 'I edited plugins/ace/mod/io/state.ts and ran scripts/ace_statusline.sh --refresh.', { contents: [] })
  expect([row.shown_n, row.pointed_n, 'pointed_ids' in row]).toEqual([0, 0, false])
})
test('an aborted turn (learn_skipped turn_abort): the same fields from the answer it had', async ($, on) => {
  const { row } = await skipped($, on, 'I edited plugins/ace/mod/io/state.ts and ran scripts/ace_statusline.sh --refresh; the statusline_cache_file is rebuilt now.', { aborted: true })
  expect(row.reason).toBe('turn_abort')
  expect([row.shown_n, row.pointed_n, row.pointed_ids]).toEqual([3, 1, [id(1)]])
})
test('marker strings in prompt, answer and lesson text: none appears in the new fields', async ($, on) => {
  const M = ['QQPROMPTMARK', 'QQANSWERMARK', 'QQLESSONMARK']
  const { row } = await skipped($, on, `${M[1]} I edited plugins/ace/mod/io/state.ts and ran scripts/ace_statusline.sh --refresh; the statusline_cache_file ${M[2]}`,
    { prompt: `${HUMAN} ${M[0]}`, contents: LESSONS.map(c => `${c} ${M[2]}`) })
  const vals = JSON.stringify([row.pointed_ids, row.pointed_n, row.shown_n])
  expect(row.pointed_n).toBe(1)
  expect(M.filter(m => vals.includes(m))).toEqual([])
})
test('a lesson whose key words stand only in the task\'s prompt, not in the answer: not pointed to', async ($, on) => {
  const { row } = await skipped($, on, 'Done, nothing else to report here.',
    { prompt: 'please edit plugins/ace/mod/io/state.ts and run scripts/ace_statusline.sh --refresh so the statusline_cache_file is rebuilt' })
  expect([row.shown_n, row.pointed_n, 'pointed_ids' in row]).toEqual([3, 0, false])
})
test('a lesson whose key words stand in both the prompt and the answer: not pointed to (a prompt token is no evidence)', async ($, on) => {
  const words = 'plugins/ace/mod/io/state.ts and scripts/ace_statusline.sh --refresh and the statusline_cache_file'
  const { row } = await skipped($, on, `I used ${words}.`, { prompt: `please look at ${words} now` })
  expect([row.shown_n, row.pointed_n]).toEqual([3, 0])
})
