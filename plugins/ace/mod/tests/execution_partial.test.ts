// The `execution` log row of a PARTIAL trace carries partial: true (boolean; absent on every other row), used_ids_count unchanged: the partial task has no self-eval, so its used
// count is tokens-only and the analyzer must be able to keep it out of the main used share.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, HUMAN, PRJ, ROOT, SDIR, SID, done, host, mainTask, submit } from './helpers.ts'
import { PARTIAL_TRACES_FILE, USER_MESSAGES_FILE, switchFileFor } from '../lib/cohort.ts'

const ANN = (f: string) => ({ [`${ROOT}/${switchFileFor(f, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }) })
const GC = '/home/u/.config/ace/config.json'
const mk = (partial: boolean) => ({ search: () => ({ stdout: S8 }), files: { ...(partial ? ANN(PARTIAL_TRACES_FILE) : {}), ...ANN(USER_MESSAGES_FILE), [GC]: JSON.stringify({ userMessages: true, partialTraces: true }) } })
const exec = (h: any) => h.rows().filter((r: any) => r.event === 'execution')

test('partial trace: the execution row has partial: true and keeps used_ids_count', async ($, on) => {
  const h = host(on, mk(true))
  await mainTask($, h)
  await $.classic.Stop({ session_id: SID, background_tasks: [{ type: 'subagent', status: 'running' }] })
  await done($, 'waiting for the agent')
  await submit($, 'GitHub CI is no gate for server releases')
  expect(h.rows().some((r: any) => r.event === 'partial_trace_taken')).toBe(true)
  const e = exec(h)
  expect(e.length).toBe(1)
  expect(e[0].partial).toBe(true)
  expect(typeof e[0].used_ids_count).toBe('number')
})
test('a normal trace: the execution row has no partial key at all', async ($, on) => {
  const h = host(on, mk(false))
  await mainTask($, h); await done($)
  await new Promise(r => setTimeout(r, 100))
  const e = exec(h)
  expect(e.length).toBe(1)
  expect('partial' in e[0]).toBe(false)
})
