// The step status table read by BOTH sides (tests-fixtures/step-status/table.json, twin ./fixtures/step_status_table.ts): every row through the
// real toolRec + recStatus of lib/trace.ts gives the row's `want`, and its command gives the row's step key (the key the Python port
// ace_stations.step_status reads; tests/test_insights_stations.py runs the same rows there). A change on either side turns one of them red.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { TABLE } from './fixtures/step_status_table.ts'
import { recStatus, toolRec } from '../lib/trace.ts'

const rec = (r: any) => toolRec(r.tool, r.tool === 'Bash' ? { command: r.command } : {}, r.res ?? undefined, r.is_error, r.denied, 0, 1, r.text ?? undefined)

test('step status table: toolRec + recStatus give want on every row', () => {
  expect(TABLE.rows.length).toBeGreaterThan(100)
  const bad = TABLE.rows.map((r: any, i: number) => [i, r.note, recStatus(rec(r)), r.want]).filter((x: any) => x[2] !== x[3])
  expect(bad).toEqual([])
})

test('step status table: every row\'s command gives its step key', () => {
  const bad = TABLE.rows.map((r: any, i: number) => [i, rec(r).key, r.key]).filter((x: any) => x[1] !== x[2])
  expect(bad).toEqual([])
})
