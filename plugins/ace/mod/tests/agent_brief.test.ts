// ACE mod suite, the sub-agent task: the WHOLE brief is the stored and sent task (redacted, up to the 200,000-character text cap) on
// every path that anchors a sub-agent (spawn, fork, resume and the workflow placeholder, both via anchorRun). The skip rules stay on the
// first 500 characters (lib/text.ts subagentQuery), and so does the learn's trivial gate; the search query (and its reuse key) is the
// dense text of the brief (lib/search_text.ts).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import P from './fixtures/brief_parity.ts'
import { HOME, PLACEHOLDER, REL, ROOT, SDIR, done, host, settle, spawn, submit } from './helpers.ts'
import { sha256Hex } from '../lib/cohort.ts'
import { subagentBrief, subagentQuery } from '../lib/text.ts'
import { subagentSearchText } from '../lib/search_text.ts'
import { redact } from '../lib/redact.ts'
// the sub-agent's search text as the plugin sends it (form dense; the helpers' spawn passes description 'x'; a placeholder's late search has none)
const dense = (prompt: string, desc: string | undefined = 'x') => redact(subagentSearchText(prompt, desc))

const MARKER = 'The computed task text follows:'
// a brief of exactly n characters that no skip rule or trivial rule matches
const brief = (n: number, head = 'Implement the parser change in src/parser: ') => (head + 'adjust the tokenizer branch and keep the tests green. '.repeat(Math.ceil(n / 50))).slice(0, n - 1) + 'z'
const B = brief(3000)
const task = (h: any, i = 0) => h.trace(h.learns()[i]!).task as string
const work = ($: any, agentId: string) => $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId } as any)

test('subagentBrief: marker strip + trim, no cut; subagentQuery = its first 500 code points (unchanged)', () => {
  const pre = 'You are a workflow agent. Rules follow.\n' + MARKER + '\n  ' + B + '  \n'
  expect([subagentBrief(pre), subagentBrief('  ' + B + '\n'), subagentBrief(''), subagentBrief(MARKER + '   ')]).toEqual([B, B, '', ''])
  expect([subagentQuery(pre), subagentQuery(B)]).toEqual([B.slice(0, 500), B.slice(0, 500)])
  const astral = '😀'.repeat(600)  // code points, not UTF-16 units
  expect([[...subagentQuery(astral)].length, subagentBrief(astral)]).toEqual([500, astral])
})

test('spawn: search query = the dense text of the brief, stored task = the whole 3,000, trace task = User request: + 3,000', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, B)
  expect(h.searches().map((r: any) => r.stdin)).toEqual([dense(B)])
  expect(h.state('agent-1')!.user_prompt).toBe(B)
  const row = h.rows().find((x: any) => x.event === 'search' && x.hook === 'SubagentStart')
  expect(row.user_prompt.length <= 500).toBe(true)  // the relevance log row keeps the query, not the brief
  await work($, 'agent-1')
  await done($, 'report', 'agent-1')
  expect(task(h)).toBe('User request: ' + B)
})

test('fork: no search, stored task = the whole brief, trace task = User request: + brief', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($)
  await spawn($, B, { fork: true, subagentType: 'fork' })
  expect(h.searches().length).toBe(1)
  expect(h.state('agent-1')!.user_prompt).toBe(B)
  await work($, 'agent-1')
  await done($, 'fork done', 'agent-1')
  expect(task(h)).toBe('User request: ' + B)
})

test('resume of an agent without state (anchorRun): stored task = whole brief, the late search = its dense text, trace task = whole brief', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, B, { resume: { agentId: 'agent-7' } })
  expect(h.state('agent-7')!.user_prompt).toBe(B)
  expect(h.searches().length).toBe(0)
  await work($, 'agent-7')
  expect(h.searches().map((r: any) => r.stdin)).toEqual([dense(B)])
  await done($, 'resumed done', 'agent-7')
  expect(task(h)).toBe('User request: ' + B)
})

test('workflow with the marker: the preamble before it is dropped, the brief after it is kept whole; search = the dense text of the brief after it', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const pre = 'You are one agent of a workflow. Keep to the plan and report back.\n' + MARKER + '\n' + B
  await spawn($, pre, { workflow: { runId: 'wf_b', agentIndex: 1 } })
  expect(h.searches().map((r: any) => r.stdin)).toEqual([dense(B)])
  expect(h.state('agent-1')!.user_prompt).toBe(B)
  await work($, 'agent-1')
  await done($, 'wf done', 'agent-1')
  expect(task(h)).toBe('User request: ' + B)
})

test('workflow placeholder (anchorRun from turn.start): the real text is stored whole, the late search gets its dense text (no description)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, PLACEHOLDER, { workflow: { runId: 'wf_x', agentIndex: 2 } })
  await $.turn.start({ text: 'preamble line\n' + MARKER + '\n' + B, turnId: 'w1', agentId: 'agent-1' } as any)
  expect(h.state('agent-1')!.user_prompt).toBe(B)
  await work($, 'agent-1')
  expect(h.searches()[1]!.stdin).toBe(dense(B, ''))
  await done($, 'wf done', 'agent-1')
  expect(task(h)).toBe('User request: ' + B)
})

test('a brief under 500 characters: stored task = trace task text = the brief; the query is its dense text', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const b = brief(300)
  await spawn($, b)
  expect([h.searches()[0]!.stdin, h.state('agent-1')!.user_prompt]).toEqual([dense(b), b])
  await work($, 'agent-1')
  await done($, 'r', 'agent-1')
  expect(task(h)).toBe('User request: ' + b)
})

test('empty brief: spawn skips and stores no task (as before); a resume falls back to the description; marker only = empty', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, '   ')
  expect(h.searches().length).toBe(0)
  expect('user_prompt' in h.state('agent-1')!).toBe(false)
  await $.agent.spawn({ prompt: 'preamble\n' + MARKER + '  ', description: 'resume fallback text', subagentType: 'general-purpose', resume: { agentId: 'agent-9' } } as any)
  expect(h.state('agent-9')!.user_prompt).toBe('resume fallback text')
  expect(h.searches().length).toBe(0)
})

test('200,000 cap: a 250,000-character brief is stored and sent as its first 200,000 characters; spawn + trace build timed', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const big = brief(250_000)
  const t0 = performance.now()
  await spawn($, big)
  await work($, 'agent-1')
  await done($, 'r', 'agent-1')
  const ms = performance.now() - t0
  console.log(`brief 250k: spawn + learn (trace build) ${ms.toFixed(0)} ms`)
  expect(ms < 30_000).toBe(true)  // generous: redaction is linear; seen ~1-2 s on an idle host
  expect(h.searches()[0]!.stdin).toBe(dense(big))
  expect(task(h)).toBe('User request: ' + big.slice(0, 200_000))  // the store cuts at 200,000 = the text cap: no marker is left to add
})

test('200,000-character brief: spawn + trace build time, and a lower text cap appends the <truncated: N chars> marker', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), env: { ACE_TEXT_HARD_CAP_CHARS: '1000' } })
  const big = brief(200_000)
  const t0 = performance.now()
  await spawn($, big)
  await work($, 'agent-1')
  await done($, 'r', 'agent-1')
  const ms = performance.now() - t0
  console.log(`brief 200k: spawn + learn (trace build) ${ms.toFixed(0)} ms`)
  expect(ms < 30_000).toBe(true)
  expect(task(h)).toBe('User request: ' + big.slice(0, 1000) + '<truncated: 200000 chars>')
  expect(h.rows().some((x: any) => x.event === 'text_cap_hit' && x.field === 'task' && x.chars_before === 200_000)).toBe(true)
})

// ---------- redaction: a made-up password at character ~1,800 of a 3,000-character brief ----------
const SECRET = P.secret
const leaks = (h: any) => [...h.files.entries()].filter(([, v]: any) => typeof v === 'string' && v.includes(SECRET)).map(([k]: any) => k)
  .concat(h.runs.filter((r: any) => (r.stdin ?? '').includes(SECRET) || r.argv.some((a: string) => a.includes(SECRET))).map((r: any) => 'run:' + r.argv[0]))
const PATHS: [string, (h: any, $: any) => Promise<string>][] = [
  ['spawn', async (_h, $) => { await spawn($, P.brief); return 'agent-1' }],
  ['fork', async (_h, $) => { await submit($); await spawn($, P.brief, { fork: true, subagentType: 'fork' }); return 'agent-1' }],
  ['anchorRun (resume)', async (_h, $) => { await spawn($, P.brief, { resume: { agentId: 'agent-7' } }); return 'agent-7' }],
  ['anchorRun (workflow placeholder)', async (_h, $) => { await spawn($, PLACEHOLDER, { workflow: { runId: 'wf_s', agentIndex: 1 } })
    await $.turn.start({ text: P.brief, turnId: 'w1', agentId: 'agent-1' } as any); return 'agent-1' }],
]
for (const [name, go] of PATHS) {
  test(`redaction (${name}): the password is in neither the state file, the relevance log, the trace nor any other file or process input`, async ($, on) => {
    expect([P.brief.length, P.secret_at > 1700 && P.secret_at < 1900, P.brief.includes(SECRET)]).toEqual([3000, true, true])
    const h = host(on, { search: () => ({ stdout: S8 }) })
    const id = await go(h, $)
    const st = h.files.get(`${SDIR}/patterns-used-${id}.json`)!
    expect([st.includes(SECRET), st.includes('[redacted]'), h.state(id)!.user_prompt]).toEqual([false, true, P.task.slice('User request: '.length)])
    await work($, id)
    await done($, 'report', id)
    const tr = JSON.stringify(h.trace(h.learns()[0]!))
    expect([tr.includes(SECRET), task(h)]).toEqual([false, P.mod_task])  // stored redacted, redacted again at build (tests/test_subagent_brief_parity.py)
    expect([(h.files.get(REL) ?? '').includes(SECRET), JSON.stringify(h.rows()).includes(SECRET)]).toEqual([false, false])
    expect(leaks(h)).toEqual([])
  })
  test(`redaction (${name}): a parked trace (held token) carries no password in its queue entry`, async ($, on) => {
    const h = host(on, { search: () => ({ stdout: S8 }), files: { [`${HOME}/.config/ace/config.json`]: '{}', [`${ROOT}/auth-rejected`]: sha256Hex('{}') } })
    const id = await go(h, $)
    await work($, id)
    await done($, 'report', id)
    expect(h.enqueued.length).toBe(1)
    const body = h.enqueued[0]!.body!
    expect([body.includes(SECRET), JSON.parse(body).task]).toEqual([false, P.mod_task])
    expect(leaks(h)).toEqual([])
  })
}

test('parity with the Python chain: a brief without a secret is sent as the same task text (tests/test_subagent_brief_parity.py)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, P.brief_clean)
  await work($, 'agent-1')
  await done($, 'r', 'agent-1')
  expect(task(h)).toBe(P.task_clean)
})

// ---------- the learn's gates for a sub-agent read the first 500 characters, as before ----------
test('trivial gate: a sub-agent brief trivial only past character 500 is still learned; trivial within 500 is still skipped', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const ends = [brief(1200) + ' can you check?', brief(1200) + ' then run /ace-search x', brief(1200) + ' ace-status', brief(1200) + '\ngit diff',
    brief(1200) + '\nPasted log:\n[12:01] ran ace-patterns to list the lessons\n[12:02] done']  // the same probe as tests/test_subagent_brief_gate_py.py
  for (const b of ends) await spawn($, b)
  await spawn($, 'ls ' + brief(1200))  // trivial within the first 500 (a shell command first; the English opener rule 'list' is gone)
  for (let i = 1; i <= 6; i++) { await work($, 'agent-' + i); await done($, 'r', 'agent-' + i) }
  const skipped = h.rows().filter((x: any) => x.event === 'learn_skipped').map((x: any) => [x.agent_id, x.reason])
  expect(skipped).toEqual([['agent-6', 'trivial_task']])
  expect(h.learns().length).toBe(5)
})

test('main task gate unchanged: the whole prompt (a main prompt ending in git diff after 500 chars is trivial)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const p = 'about the parser branch and the tokenizer '.repeat(20) + 'then git diff'
  await submit($, p)
  await $.turn.start({ text: p, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z' } as any)
  await done($)
  expect(h.rows().some((x: any) => x.event === 'learn_skipped' && x.reason === 'trivial_task' && x.agent_id === null)).toBe(true)
})

test('self-eval: the main task still gets its 2,000-character cut; a sub-agent learn makes no self-eval call (main only, unchanged)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), selfEval: true, model: () => ({ isAnswered: true, text: 'USED: none' }) })
  await spawn($, B)
  await work($, 'agent-1')
  await done($, 'r', 'agent-1')
  expect(h.modelCalls.length).toBe(0)
  const p = 'please ' + brief(2999, 'rework the main parser: ')
  await submit($, p)
  await $.turn.start({ text: p, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z' } as any)
  await done($)
  await settle(h, 2)  // the main learn goes out after the self-eval answer
  expect([h.modelCalls.length, h.learns().length]).toEqual([1, 2])
  const sent: string = h.modelCalls[0].prompt
  expect([sent.includes(p.slice(0, 2000)), sent.includes(p.slice(0, 2001))]).toEqual([true, false])
})
