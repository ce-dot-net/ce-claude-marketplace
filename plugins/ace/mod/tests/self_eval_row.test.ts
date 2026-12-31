// ACE mod suite: the execution row says whether the main task's self-evaluation ran and how it ended (self_eval: one fixed word,
// self_eval_ms, self_eval_ids, self_eval_model), text-free; which ids are used and what is sent stay as they are. Synthetic strings only.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { SID, done, drain, execRow, host as host0, settle, spawn, submit } from './helpers.ts'

const ID = (k: number) => `ctx-${2000000000 + k}-q${String(k).padStart(3, '0')}`.slice(0, 20)
const LOG = (k: number) => 5000 + k
const tok = (k: number) => [`zmod${k}/zq_${k}.py`, `zq_${k}_helper`]
const search = (n = 8) => {
  const d = JSON.parse(S8), base = d.similar_patterns[0]
  d.similar_patterns = Array.from({ length: n }, (_, k) => ({ ...base, id: ID(k), content: `Use \`${tok(k)[0]}\` and \`${tok(k)[1]}\` for case ${k}.`, match_factors: { ...base.match_factors, retrieval_log_id: LOG(k) } }))
  return JSON.stringify(d)
}
const cmd = (...ks: number[]) => ({ tool: 'Bash', command: 'run ' + ks.flatMap(tok).join(' ') })
const SECRET = 'qzxreason vmplanted'
const said = (text: string, model?: string) => () => ({ isAnswered: true, text, usage: {}, ...(model ? { model } : {}) })
// the injected clock: a real host timer (the 3 s bound of a finished stale check) would hold every drain
const host = (on: any, o: any) => host0(on, { ...o, mockClock: true })
async function flow(on: any, $: any, o: { model?: (req: any) => any; env?: Record<string, string>; interactive?: boolean; end?: boolean; text?: string; kind?: string } = {}) {
  const h = host(on, { search: () => ({ stdout: search() }), selfEval: true, ...(o.model ? { model: o.model } : {}), ...(o.env ? { env: o.env } : {}) })
  if (o.interactive !== undefined) await $.session.start({ cwd: '/proj', surface: null, isInteractive: o.interactive } as any)
  await submit($, o.text, o.kind)
  await $.turn.start({ text: o.text ?? 'go', turnId: 't1' } as any)
  await $.tool.call(cmd(1) as any)
  await done($, `done\nPatterns used: ${ID(0)}`)
  if (o.end) await $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)
  await settle(h)
  return { h, row: execRow(h), t: h.trace(h.learns()[0]!) }
}
const fields = (row: any) => Object.fromEntries(Object.entries(row).filter(([k]) => k.startsWith('self_eval')))

test('answered: the answer named shown ids; ms, ids before the late filter, the reported model (cut to 64); no answer text in the row', async ($, on) => {
  const { row, t } = await flow(on, $, { model: said(`ACE_REVIEW: 70% | 4m saved | ${SECRET}\nACE_USED: ${ID(2)}, ${ID(3)}, ctx-unknown`, 'claude-haiku-' + 'x'.repeat(80)) })
  const f = fields(row)
  expect([f.self_eval, f.self_eval_ids, typeof f.self_eval_ms, f.self_eval_model]).toEqual(['answered', 2, 'number', ('claude-haiku-' + 'x'.repeat(80)).slice(0, 64)])
  expect(JSON.stringify(row).includes('qzxreason')).toBe(false)
  expect([t.applied_log_ids, t.evidence_source]).toEqual([[LOG(2), LOG(3), LOG(0), LOG(1)], 'both'])
})
test('answered_none: parsable, no id', async ($, on) => {
  const { row } = await flow(on, $, { model: said('ACE_REVIEW: 10% | 0m saved | none\nACE_USED: none') })
  expect([fields(row).self_eval, fields(row).self_eval_ids, 'self_eval_model' in row]).toEqual(['answered_none', 0, false])
})
test('unparsable: answered without an ACE_USED line', async ($, on) => {
  const { row } = await flow(on, $, { model: said(`I think it went fine, ${SECRET}`) })
  expect([fields(row).self_eval, fields(row).self_eval_ids]).toEqual(['unparsable', 0])
  expect(JSON.stringify(row).includes('qzxreason')).toBe(false)
})
test('timeout: the call resolved aborted; failed: an api error or a throw; ms in both, no ids', async ($, on) => {
  const a = await flow(on, $, { model: () => ({ isAnswered: false, reason: 'aborted' }) })
  expect([fields(a.row).self_eval, typeof fields(a.row).self_eval_ms, 'self_eval_ids' in a.row]).toEqual(['timeout', 'number', false])
})
test('failed: an api error', async ($, on) => {
  const { row, t } = await flow(on, $, {})
  expect([fields(row).self_eval, typeof fields(row).self_eval_ms, 'self_eval_ids' in row]).toEqual(['failed', 'number', false])
  expect([t.applied_log_ids, t.evidence_source]).toEqual([[LOG(0), LOG(1)], 'token'])
})
test('failed: the call throws', async ($, on) => {
  const { row } = await flow(on, $, { model: () => { throw new Error(SECRET) } })
  expect(fields(row).self_eval).toBe('failed')
  expect(JSON.stringify(row).includes('qzxreason')).toBe(false)
})
test('flushed: the session ended before the answer; the learn went out with the token evidence', async ($, on) => {
  const { row, t } = await flow(on, $, { model: () => new Promise(() => {}), end: true })
  expect(fields(row)).toEqual({ self_eval: 'flushed' })
  expect([t.applied_log_ids, t.evidence_source]).toEqual([[LOG(0), LOG(1)], 'token'])
})
test('not_run_machine: a machine-origin task', async ($, on) => {
  const text = '<cross-session-message from="bridge:session_x" from-name="Peer">please probe the nuc and fix the unit file there</cross-session-message>'
  const { row } = await flow(on, $, { interactive: true, text, kind: 'peer' })
  expect(fields(row)).toEqual({ self_eval: 'not_run_machine' })
})
test('not_run_headless: a non-interactive session', async ($, on) => {
  const { row } = await flow(on, $, { interactive: false })
  expect(fields(row)).toEqual({ self_eval: 'not_run_headless' })
})
test('not_run_switch: ACE_SELF_EVAL=0', async ($, on) => {
  const { row } = await flow(on, $, { env: { ACE_SELF_EVAL: '0' } })
  expect(fields(row)).toEqual({ self_eval: 'not_run_switch' })
})
test('not_run_hook: a sub-agent learn', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: search() }), selfEval: true })
  await spawn($, 'review the domain shift python port for parity bugs and report back')
  await $.tool.call({ ...cmd(1), agentId: 'agent-1' } as any)
  await done($, 'sub done', 'agent-1')
  await settle(h)
  expect(fields(execRow(h))).toEqual({ self_eval: 'not_run_hook' })
})

// the row's word describes what the SENT trace was built on: a call that settles after the session-end flush started the learn changes nothing
for (const [name, late] of [['an aborted call settling', () => ({ isAnswered: false, reason: 'aborted' })],
  ['a real answer landing', said(`ACE_REVIEW: 70% | 4m saved | ok\nACE_USED: ${ID(2)}`)]] as const)
  test(`snapshot: ${name} after the session-end flush started -> flushed, no self_eval_ids, the trace on token evidence, one learn`, async ($, on) => {
    let release: ((v: any) => void) | undefined, started = false
    const h = host(on, { search: () => ({ stdout: search() }), selfEval: true, model: () => { started = true; return new Promise(r => { release = r }) },
      beforeWrite: async (p: string) => { if (/\/tmp\/ace-trace-/.test(p) && release) { release(late()); release = undefined; await drain() } } })  // drained: the late answer was taken in before the trace is written
    await submit($)
    await $.turn.start({ text: 'go', turnId: 't1' } as any)
    await $.tool.call(cmd(1) as any)
    await done($, `done\nPatterns used: ${ID(0)}`)
    await $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any)
    await settle(h); await drain()  // one learn: a second one would be there by now
    expect([started, release]).toEqual([true, undefined])  // the model call started, and its answer did land while the flushed learn was being built
    const t = h.trace(h.learns()[0]!)
    expect([fields(execRow(h)), h.learns().length, t.evidence_source, t.applied_log_ids]).toEqual([{ self_eval: 'flushed' }, 1, 'token', [LOG(0), LOG(1)]])
  })
