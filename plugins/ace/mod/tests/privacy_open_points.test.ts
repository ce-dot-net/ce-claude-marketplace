// The search error row keeps no program text (C744: its length, error class and HTTP status only); with full steps off by EITHER switch the
// self-evaluation prompt lists the off-form step labels (no command text). Synthetic secrets only.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { SW, bound, done, host, quiet, settle, spawn, submit } from './helpers.ts'
import { FULL_STEPS_FILE } from '../lib/cohort.ts'
import { searchCmd } from '../commands/search.ts'

const URL_A = 'https://user:Kq7Wd9P', URL_B = 'z2Lm4Xv8@example.org/x'
const KA = 'Zq9xT4mW8pL2vK7n', KB = 'R3sB6yH1cF5jD0gA'
const leaks = (s: unknown) => ['Kq7Wd9P', 'z2Lm4Xv8', KA, KB].filter(x => String(s).includes(x))

for (const [name, err] of [['a URL credential across code point 300', 'e'.repeat(300 - URL_A.length) + URL_A + URL_B], ['a key split by NUL', `failed: key ${KA}\x00${KB}`]])
  test(`search error row: stderr_sample holds no half of ${name}`, async ($, on) => {
    const h = host(on, { search: () => ({ exitCode: 1, stdout: '', stderr: err }) })
    await spawn($, 'review the domain shift python port for parity bugs')
    const rows = h.rows().filter((r: any) => r.location === 'mod.search')
    expect(rows.length > 0).toBe(true)
    expect(leaks(JSON.stringify(rows))).toEqual([])
  })

// C744 (reading of 47e4ff04): the error rows of the main and the sub-agent search keep a closed error word and the length of the program's
// text, never the text (the log sits in the user's repository)
test('search error rows: no program text, only its length, error class and HTTP status', async ($, on) => {
  const err = 'boom password=Hunter2-invented-0000 {"error":{"code":"server_error","status":502,"message":"x"}}'
  const h = host(on, { search: () => ({ exitCode: 1, stdout: '', stderr: err }) })
  await spawn($, 'review the domain shift python port for parity bugs')
  await submit($, 'please review the parser and the band for parity bugs today')
  const rows = h.rows().filter((r: any) => r.location === 'mod.search')
  expect(rows.length >= 2).toBe(true)  // the sub-agent's and the main prompt's
  expect(JSON.stringify(rows)).not.toMatch(/Hunter2|boom|stderr_sample/)
  expect(rows.every((r: any) => r.stderr_chars > 0 && r.error_class === 'server_error' && r.http_status === 502)).toBe(true)
})

for (const how of ['env', 'server'])
  test(`self-evaluation prompt: full steps off by the ${how} switch -> the off-form labels, no command text`, async ($, on) => {
    const h = host(on, { search: () => ({ stdout: S8 }), selfEval: true, model: () => ({ isAnswered: true, text: 'USED: none' }),
      ...(how === 'env' ? { env: { ACE_TRACE_FULL_STEPS: '0' } } : { files: { [SW(FULL_STEPS_FILE)]: bound({ on: false, at: 1_800_000_000 }) } }) })
    const p = 'please rework the main parser and deploy it to the staging host'
    await submit($, p)
    await $.turn.start({ text: p, turnId: 't1' } as any)
    await $.tool.call({ tool: 'Bash', command: 'deploy --target ARGSECRET_1' } as any)
    await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z' } as any)
    await done($)
    await settle(h, 1)  // the one learn (after the self-eval answer)
    await quiet(h)
    expect(h.learns().length).toBe(1)
    expect(h.modelCalls.length).toBe(1)
    const sent: string = h.modelCalls[0].prompt
    expect([sent.includes('ARGSECRET_1'), sent.includes('Bash: Ran a command'), sent.includes('Ran deploy')]).toEqual([false, true, false])  // `deploy` is in no fixed program list
  })

test('/ace-search: a control-split secret in the typed query is never sent', async () => {
  const sent: string[] = []
  const k: any = { args: `deploy key ${KA}\x00${KB}`, cli: async (_a: string[], o?: { stdin?: string }) => { sent.push(o?.stdin ?? ''); return { exitCode: 0, stdout: '{"similar_patterns":[]}', stderr: '' } } }
  await searchCmd({}, k)
  expect(leaks(sent.join('\n'))).toEqual([])
})

// C744 (review of e16e5013): a server answer that carries an error STRING (exit 0) is logged as ONE closed word with its length, never the text
test('search error row: a string error from the server is a closed word, never the text', async ($, on) => {
  const h = host(on, { search: () => ({ exitCode: 0, stdout: JSON.stringify({ error: 'boom password=Hunter2-invented-0000 at /srv/x' }) }) })
  await submit($, 'please review the parser and the band for parity bugs today')
  const rows = h.rows().filter((r: any) => r.location === 'mod.search')
  expect(rows.length > 0).toBe(true)
  expect(JSON.stringify(rows)).not.toMatch(/Hunter2|boom|\/srv\/x/)
  expect(rows.every((r: any) => r.error === 'server_error' && r.error_chars > 0)).toBe(true)
})
