// session.compact writes ONE local row `compaction` per compaction the hook sees (main, sub-agent, any trigger, skipped or not), after next(e),
// with closed fields only: trigger (the host's closed set, else 'other'), agent, skipped, reset, lessons_back, the session fields, plugin_version.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { SID, host, mainTask } from './helpers.ts'
import S8 from './fixtures/search_8.ts'
import { findPatternIds } from '../lib/render.ts'

const msgs = (text = 'hi') => [{ role: 'user', text, toolUses: [] }]
const rows = (h: any) => h.rows().filter((r: any) => r.event === 'compaction')
const KEYS = ['agent', 'event', 'lessons_back', 'project_id', 'reset', 'session_id', 'skipped', 'source', 'timestamp', 'trigger']
const fields = (r: any) => { const { timestamp, plugin_version, project_id, ...rest } = r; return rest }

test('compaction row: main manual, sub-agent, precompute, skipped and plugin, each one row with the exact fields', async ($, on) => {
  let answer: any = undefined
  const h = host(on, { search: () => ({ stdout: S8 }), compact: () => answer ?? { messages: msgs('summary') } })
  await mainTask($, h)
  const n = findPatternIds(h.state()!.rendered_context).length
  expect(n > 0).toBe(true)
  // plugin_version as the other rows carry it (relLog adds it when the manifest is read; this test host has none)
  const other = h.rows().find((r: any) => r.event !== 'compaction' && r.project_id)
  await $.session.compact({ trigger: 'precompute', messages: msgs() } as any)
  await $.session.compact({ trigger: 'auto', agentId: 'agent-1', messages: msgs() } as any)
  answer = { skip: 'nothing to compact' }
  await $.session.compact({ trigger: 'auto', messages: msgs() } as any)
  answer = undefined
  await $.session.compact({ trigger: 'manual', messages: msgs() } as any)
  await $.session.compact({ trigger: 'plugin', agentId: 'agent-2', messages: msgs() } as any)
  const got = rows(h)
  expect(got.map(fields)).toEqual([
    { event: 'compaction', session_id: SID, trigger: 'precompute', agent: false, skipped: false, reset: false, lessons_back: 0, source: 'mod' },
    { event: 'compaction', session_id: SID, trigger: 'auto', agent: true, skipped: false, reset: false, lessons_back: 0, source: 'mod' },
    { event: 'compaction', session_id: SID, trigger: 'auto', agent: false, skipped: true, reset: false, lessons_back: 0, source: 'mod' },
    { event: 'compaction', session_id: SID, trigger: 'manual', agent: false, skipped: false, reset: true, lessons_back: n, source: 'mod' },
    { event: 'compaction', session_id: SID, trigger: 'plugin', agent: true, skipped: false, reset: false, lessons_back: n, source: 'mod' },
  ])
  for (const r of got) {
    expect(Object.keys(r).filter(k => k !== 'plugin_version').sort()).toEqual(KEYS)
    expect([r.plugin_version, r.project_id]).toEqual([other.plugin_version, other.project_id])
    expect(typeof r.timestamp).toBe('string')
  }
})

test('compaction row: no free text of the event or the result (markers in every string field)', async ($, on) => {
  let answer: any = { skip: 'MARK_skip reason' }
  const h = host(on, { search: () => ({ stdout: S8 }), compact: () => answer })
  await mainTask($, h)
  const e = { trigger: 'MARK_trigger', agentId: 'MARK_agent', instructions: 'MARK_instructions', messages: [{ role: 'user', text: 'MARK_message', toolUses: [] }] }
  await $.session.compact(e as any)
  answer = { messages: [{ role: 'user', text: 'MARK_result', toolUses: [] }] }
  await $.session.compact({ ...e, agentId: undefined, trigger: 'manual' } as any)
  const got = rows(h)
  expect(got.length).toBe(2)
  expect(got.filter((r: any) => JSON.stringify(r).includes('MARK'))).toEqual([])
  expect(got[0].trigger).toBe('other')
})
