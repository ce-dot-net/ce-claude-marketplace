// 8.4.12: an empty interpreter never reaches a spawn. The detached-learn builder refuses (null) for a missing / empty / blank `python`; the learn handler
// then spawns nothing, removes the lock and the trace file (nothing can be queued either: the queue is Python) and logs learn_lost `no_python`; the
// permission trace does the same; the queue hand-over and the vote flush refuse. Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { detachedLearnArgv } from '../lib/trace.ts'
import { done, drain, host, mainTask, until, PDIR, SDIR } from './helpers.ts'

const job = { learnArgv: ['node', 'learn.js'], trace: '/t', lock: '/l', log: '/g', rowOk: '{}', rowFail: '{}' }

test('detachedLearnArgv: a missing, empty or blank python gives NO argv (never an empty argv[0]); a real one leads it', () => {
  expect(detachedLearnArgv({ ...job })).toBe(null)
  expect(detachedLearnArgv({ ...job, python: '' })).toBe(null)
  expect(detachedLearnArgv({ ...job, python: '   \t' })).toBe(null)
  expect(detachedLearnArgv({ ...job, python: ' /usr/bin/python3.12 ' })![0]).toBe('/usr/bin/python3.12')
})

test('the learn with no Python: nothing spawned, lock and trace file removed, learn_lost no_python, the execution row says not sent', async ($, on) => {
  const h = host(on, { noPython: true, search: () => ({ stdout: S8 }) })
  await mainTask($, h)
  await done($, 'finished')
  await until('the execution row (learning_sent false)', () => h.rows().some((r: any) => r.event === 'execution' && r.learning_sent === false))
  await drain()  // named last resort: the file removals (absence asserted below) have no row of their own
  expect(h.learns().length).toBe(0)
  expect(h.runs.some((r: any) => !String(r.argv[0]).trim())).toBe(false)  // no spawn with an empty argv[0]
  const lost = h.rows().filter((r: any) => r.event === 'learn_lost')
  expect(lost.map((r: any) => r.reason)).toEqual(['no_python'])
  expect(h.rows().some((r: any) => r.event === 'execution' && r.learning_sent === false)).toBe(true)
  expect([...h.files.keys()].some(k => k.includes('/tmp/ace-trace-'))).toBe(false)
  expect([...h.files.keys()].some(k => k.startsWith(SDIR) && k.includes('learn-inflight'))).toBe(false)
})
