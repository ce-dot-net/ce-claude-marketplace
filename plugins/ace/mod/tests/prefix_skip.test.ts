// ACE mod suite: ACE_MACHINE_PROMPT_PREFIXES keeps its released meaning (v8.4.29 handlers/prompt.ts: skipReason(text, s.minChars, s.extraPrefixes)):
// a prompt that begins with a declared prefix is SKIPPED (search_skipped machine_prompt): no search, no learn, no trace, no partial trace, no follow-up,
// no vote, whatever the origin; a sub-agent brief that begins with one is skipped too (plain prefix, as released). Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, done, host, settle, spawn } from './helpers.ts'

const TEXT = 'relay note: please rebuild the docs index and run the link checker'
const rowsOf = (h: any, ...ev: string[]) => h.rows().filter((r: any) => ev.includes(r.event))
const mk = (on: any) => host(on, { search: () => ({ stdout: S8 }), env: { ACE_MACHINE_PROMPT_PREFIXES: 'relay note:', ACE_FEEDBACK_DOWNVOTE: '1', ACE_FEEDBACK_UPVOTE: '1' } })
const turn = async ($: any, text: string) => {
  await $.turn.start({ text, turnId: 't1' } as any)
  for (let i = 0; i < 3; i++) await $.tool.call({ tool: 'Bash', command: `step ${i}` } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($, 'finished')
}
for (const [name, origin] of [['composer', { kind: 'composer' }], ['bridge', { kind: 'bridge' }], ['no origin object', undefined]] as const)
  test(`a turn-start prompt that begins with a declared machine prefix is skipped (${name}): nothing is sent`, async ($, on) => {
    const h = mk(on)
    await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
    await $.prompt.submit({ text: TEXT, wait: false, origin, isMeta: false } as any)
    await turn($, TEXT)
    await settle(h)
    expect(rowsOf(h, 'search_skipped').map((r: any) => r.reason)).toContain('machine_prompt')
    expect(h.searches().length).toBe(0)
    expect(h.learns().length).toBe(0)
    expect([...h.files.keys()].filter((k: string) => /ace-trace-|pending-followup|followup-target|vote-claim-|last-main-applied/.test(k))).toEqual([])
    expect(h.state()?.task_origin).toBeUndefined()
  })
test('a sub-agent brief that begins with a declared machine prefix is skipped (plain prefix, as released)', async ($, on) => {
  const h = mk(on)
  await spawn($, TEXT)
  expect(h.searches().length).toBe(0)
  expect(rowsOf(h, 'search_skipped').some((r: any) => r.hook === 'SubagentStart' && r.reason === 'machine_prompt')).toBe(true)
})
