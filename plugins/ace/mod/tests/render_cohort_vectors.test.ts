// ACE mod suite: the render arms of the server's cohort vectors (plugins/ace/tests-fixtures/layout-a/cohort_vectors.json): buckets and the
// arms of both configs, exactly. (8.4.12: the layout (a) columns of the vectors are not read any more: that arm is deleted.)
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import V from './fixtures/layout_a_vectors.ts'
import { renderCohort, sha256Hex } from '../lib/cohort.ts'

const cfgEnv = (c: any) => ({ ACE_AB_CONTROL_PCT: String(c.C), ACE_AB_COMPACT_PCT: String(c.K), ACE_RENDER_FULL_PCT: String(c.F) })
const bucket = (salt: string, id: string) => parseInt(sha256Hex(salt + id).slice(0, 8), 16) % 100

test('cohort vectors: render buckets and the arms of both configs, exactly (8.4.5: no compact arm)', async () => {
  const v: any = V
  expect(v.cases.length >= 14).toBe(true)
  for (const c of v.cases) {
    if (c.id) expect(bucket('render:', c.id)).toBe(c.render_bucket)
    const sid = c.id || undefined
    const mod = (a: string) => a === 'full' || a === 'compact' ? 'budget' : a  // 8.4.5: the mod has neither a full nor a compact arm
    expect([c.id, renderCohort(sid, cfgEnv(v.configs.c0))]).toEqual([c.id, mod(c.arm_c0)])
    expect([c.id, renderCohort(sid, cfgEnv(v.configs.c10))]).toEqual([c.id, mod(c.arm_c10)])
  }
  const byId = (id: string) => v.cases.find((c: any) => c.id === id)
  expect(byId('tv-02').arm_c10).toBe('compact'); expect(byId('tv-05').arm_c10).toBe('control')
})
