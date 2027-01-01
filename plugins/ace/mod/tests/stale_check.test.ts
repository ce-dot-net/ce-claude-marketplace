// stale_check (log only): names in the injected lessons vs the task's start HEAD. Real-repo git: tests/test_stale_check.py.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { SID, done, drain, host as host0, mainTask, spawn, submit, until } from './helpers.ts'
import { lessonNames, staleCheck } from '../lib/stale.ts'

// the injected clock: the check's own bound (300 ms, 3 s) fires only when a test moves it, and no real timer of a finished check holds a later drain
const host = (on: any, o: any) => host0(on, { ...o, mockClock: true })
const lesson = (id: string, content: string) => ({ id, content, section: 's', confidence: 0.5, match_factors: { bandit_rank: 1, semantic_score: 0.5, retrieval_log_id: 7 } })
const LESSONS = [
  lesson('ctx-1000000001-aaaa', 'Edit src/kept.py and call `keptFunc()` there.'),
  lesson('ctx-1000000002-aaaa', 'The old helper lived in removed_mod.py and was `removed_helper`.'),
  lesson('ctx-1000000003-aaaa', 'Use `never_existed_name` from SECRETWORD text.'),
]
const SEARCH = () => ({ stdout: JSON.stringify({ retrieval_id: 'ret-s', count: 3, similar_patterns: LESSONS }) })
// a fake repo: HEAD abc123 holds src/kept.py with keptFunc; history knows removed_mod.py and removed_helper
const answer = (a: string[]): string | number | undefined =>
  a.includes('--get-regexp') ? 1
  : a.includes('--is-shallow-repository') ? 'false\n'
  : a.includes('ls-tree') ? 'src/kept.py\0README.md\0'
  : a.includes('grep') ? (a.includes('keptFunc') ? '' : 1)
  : a.includes('log') && a.some(x => x === '-Sremoved_helper' || x.endsWith('**/removed_mod.py')) ? 'c0\n'
  : a.includes('log') && a.some(x => x.startsWith('-S') || x.startsWith(':(top,glob)')) ? ''
  : undefined
const WANT = { lessons_checked: 3, names_checked: 5, names_missing: 3, names_gone: 2, gone_ids: ['ctx-1000000002-aaaa'], missing_ids: ['ctx-1000000003-aaaa'], capped: false, head_from: 'task', names_missing_strict: 3, missing_strict_ids: ['ctx-1000000002-aaaa', 'ctx-1000000003-aaaa'], unasked_ids: [] }

test('lessonNames: file names with an extension, backticked identifiers with _ or camelCase; nothing else', () => {
  const n = lessonNames('Run `git log -S foo_bar`, see plugins/ace/mod/handlers/turn.ts:12, turn.test.ts. and `L.earlyStart.set()`; not console.log, e.g. v8.4.10, plain_word, `word`, `--x`, /abs/path.py, https://x.io/a.js, `a/b_c/`')
  expect(n.files).toEqual(['plugins/ace/mod/handlers/turn.ts', 'turn.test.ts'])
  expect(n.idents).toEqual(['foo_bar', 'earlyStart'])
})
test('lessonNames: absurdly long and option-like names are dropped', () => {
  const n = lessonNames(`\`${'a_'.repeat(100)}\` ${'b'.repeat(300)}.py -rf.py \`-e\``)
  expect([n.files, n.idents]).toEqual([[], []])
})

test('trace: metadata.stale_check carries counts and lesson ids, never a name or lesson text (trace and logs)', async ($, on) => {
  const h = host(on, { search: SEARCH, git: answer })
  await mainTask($, h)
  await done($)
  const t = h.trace(h.learns()[0]!), { ms, ...rest } = t.metadata.stale_check
  expect(rest).toEqual(WANT)
  expect(typeof ms).toBe('number')
  const said = JSON.stringify(t.metadata) + JSON.stringify(h.logs) + [...h.files].filter(([k]) => k.endsWith('.jsonl')).map(([, v]) => v).join('')
  for (const word of ['keptFunc', 'removed_helper', 'removed_mod', 'never_existed_name', 'kept.py', 'SECRETWORD']) expect(said).not.toContain(word)
})
for (const [reason, git] of [
  ['shallow', (a: string[]) => a.includes('--is-shallow-repository') ? 'true\n' : answer(a)],
  ['git_failed', (a: string[]) => { if (a.includes('ls-tree')) throw new Error('boom'); return answer(a) }],
  ['no_head', (a: string[]) => a.includes('rev-parse') && a.includes('HEAD') ? (() => { throw new Error('unborn') })() : answer(a)],
] as const) test(`trace: ${reason} -> stale_check with that fixed reason, the learn still goes`, async ($, on) => {
  const h = host(on, { search: SEARCH, git })
  await mainTask($, h)
  await done($)
  const c = h.trace(h.learns()[0]!).metadata.stale_check
  expect([c.reason, c.lessons_checked, c.names_checked, c.gone_ids, c.missing_ids]).toEqual([reason, 3, 0, [], []])
})
test('trace: no injected lessons -> no stale_check', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: JSON.stringify({ retrieval_id: 'r', count: 0, similar_patterns: [] }) }), git: answer })
  await mainTask($, h)
  await done($)
  expect(h.trace(h.learns()[0]!).metadata?.stale_check).toBe(undefined)
})
test('prompt path runs no stale-check git command', async ($, on) => {
  const h = host(on, { search: SEARCH, git: answer })
  await submit($)
  expect(h.runs.filter((r: any) => r.argv[0] === 'git' && ['ls-tree', 'grep', 'log'].includes(r.argv[1]))).toEqual([])
})

// direct: a $ with a clock and a scripted git
const fake = (reply: (a: string[]) => { exitCode?: number; stdout?: string; isStdoutTruncated?: boolean } | null, cost = 0) => {
  let now = 0
  const calls: { a: string[]; timeoutMs: number }[] = []
  const $ = { clock: { now: async () => now }, process: { run: async (argv: string[], init: any) => {
    calls.push({ a: argv.slice(1), timeoutMs: init.timeoutMs }); now += Math.min(cost, init.timeoutMs)
    const r = reply(argv.slice(1)); if (!r || cost > init.timeoutMs) throw new Error('killed')
    return { exitCode: 0, stdout: '', stderr: '', ...r }
  } } }
  return { $, calls }
}
const gitAll = (a: string[]) => a[0] === 'config' ? { exitCode: 1 } : a[0] === 'rev-parse' ? { stdout: 'false\n' } : a[0] === 'grep' ? { exitCode: 1 } : a[0] === 'log' ? { stdout: 'c0\n' } : { stdout: '' }
const MANY = { x: Array.from({ length: 14 }, (_, k) => `gone_${k}.py`).join(' ') }
const lookups = (c: { a: string[] }[]) => c.filter(x => x.a[0] === 'log').length

test('at most 10 history lookups per task (capped); results are cached per HEAD', async () => {
  const f = fake(gitAll), L = {}
  const one: any = await staleCheck(f.$, L, '/p', 'h1', ['x'], MANY)
  expect([lookups(f.calls), one.names_checked, one.names_missing, one.names_gone, one.capped]).toEqual([10, 14, 14, 10, true])
  const two: any = await staleCheck(f.$, L, '/p', 'h1', ['x'], MANY)
  expect([lookups(f.calls), two.names_gone, two.capped, f.calls.filter(c => c.a[0] === 'ls-tree').length]).toEqual([14, 14, false, 1])
  await staleCheck(f.$, L, '/p', 'h2', ['x'], MANY)
  expect(f.calls.filter(c => c.a[0] === 'ls-tree').length).toBe(2)
})
test('3 s in total: every git call gets only what is left, and the check stops', async () => {
  const f = fake(gitAll, 900)
  const r: any = await staleCheck(f.$, {}, '/p', 'h1', ['x'], MANY)
  expect([r.capped, r.ms <= 3000, f.calls.map(c => c.timeoutMs)]).toEqual([true, true, [3000, 2100, 1200, 300]])
})
test('never throws: truncated output, failing git, a $ that throws', async () => {
  const t: any = await staleCheck(fake(a => a[0] === 'ls-tree' ? { stdout: 'a', isStdoutTruncated: true } : gitAll(a)).$, {}, '/p', 'h', ['x'], MANY)
  expect([t.reason, t.names_checked, t.gone_ids]).toEqual(['git_failed', 0, []])
  expect((await staleCheck(fake(() => null).$, {}, '/p', 'h', ['x'], MANY) as any).reason).toBe('git_failed')
  expect((await staleCheck({}, {}, '/p', 'h', ['x'], MANY) as any).reason).toBe('git_failed')
})
test('a lesson cut at the stored cap: its last, partial word is not a name', async () => {
  const content = `see real_file.py ${'z'.repeat(600 - 'see real_file.py  partial.p'.length)} partial.p`
  const f = fake(a => a[0] === 'ls-tree' ? { stdout: 'real_file.py\0' } : gitAll(a))
  const r: any = await staleCheck(f.$, {}, '/p', 'h', ['x'], { x: content })
  expect([content.length, r.names_checked, r.names_missing]).toEqual([600, 1, 0])
})

test('lessonNames: a framework written like a file (Node.js, Next.js) is no file; server.js and Foo.ts are', () => {
  expect(lessonNames('Node.js and Next.js run server.js, lib/Router.js and App.tsx').files).toEqual(['server.js', 'lib/Router.js', 'App.tsx'])
})
// `git grep -o` took 48 s on one real lesson; one quiet grep per name stops at the first hit
test('identifiers: one git grep -q per name, never -o; exit 1 = missing', async () => {
  const f = fake(a => a[0] === 'grep' ? { exitCode: a.includes('there_name') ? 0 : 1 } : a[0] === 'log' ? { stdout: '' } : gitAll(a))
  const r: any = await staleCheck(f.$, {}, '/p', 'h', ['x'], { x: '`there_name` and `not_there`' })
  const greps = f.calls.filter(c => c.a[0] === 'grep')
  expect([r.names_checked, r.names_missing, greps.length, greps.some(c => c.a.includes('-o'))]).toEqual([2, 1, 2, false])
})
test('a git call that runs out of the budget is capped, not git_failed', async () => {
  const f = fake(gitAll, 3100)
  const r: any = await staleCheck(f.$, {}, '/p', 'h', ['x'], MANY)
  expect([r.capped, r.reason]).toEqual([true, 'timeout'])
})
for (const [from, mainHead] of [['parent', true], ['learn', false]] as const)
  test(`trace: a sub-agent is checked against the ${from} head and says so`, async ($, on) => {
    const h = host(on, { search: SEARCH, git: answer })
    if (mainHead) await submit($)
    await spawn($, 'review the domain shift python port for parity bugs')
    await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
    await done($, 'x', 'agent-1')
    const c = h.trace(h.learns().at(-1)!).metadata.stale_check
    expect([c.head_from, c.reason]).toEqual([from, undefined])
  })

test('identifiers need 4 characters; strict = the whole backtick span is that identifier', () => {
  const n = lessonNames('`a_b` `run_all --dry_run` `the_one()` `obj.someField`')
  expect([n.idents, n.strict]).toEqual([['run_all', 'dry_run', 'the_one', 'someField'], ['the_one', 'someField']])
})
test('a partial clone is not searched (a search would fetch from the remote): reason partial, no grep, log or ls-tree', async () => {
  const f = fake(a => a[0] === 'config' ? { stdout: 'remote.origin.promisor true\n' } : gitAll(a))
  const r: any = await staleCheck(f.$, {}, '/p', 'h', ['x'], MANY)
  expect([r.reason, f.calls.filter(c => ['ls-tree', 'grep', 'log'].includes(c.a[0]!)).length]).toEqual(['partial', 0])
})
test('past the lookup cap: the lessons whose names were not asked are named, not silently dropped', async () => {
  const contents = Object.fromEntries(Array.from({ length: 12 }, (_, k) => [`l${k}`, `see nope_${k}.py`]))
  const f = fake(a => a[0] === 'log' ? { stdout: '' } : gitAll(a))
  const r: any = await staleCheck(f.$, {}, '/p', 'h', Object.keys(contents), contents)
  expect([r.missing_ids.length, r.unasked_ids, r.capped]).toEqual([10, ['l10', 'l11'], true])
})
test('an identifier that stands only in a binary file is present: grep must not skip binaries', async () => {
  const f = fake(gitAll)
  await staleCheck(f.$, {}, '/p', 'h', ['x'], { x: '`some_name`' })
  expect(f.calls.find(c => c.a[0] === 'grep')!.a.includes('-I')).toBe(false)
})

// the check may only take long where nobody waits for it: the self-eval path runs after the turn has ended
for (const [where, opts, budget] of [['a learn the turn waits for', {}, 300], ['the learn behind the self-eval', { selfEval: true }, 3000]] as const)
  test(`budget: ${where} -> ${budget} ms`, async ($, on) => {
    const h = host(on, { search: SEARCH, git: answer, ...opts })
    await mainTask($, h)
    await done($)
    await until('the first git call of the stale check', () => h.runs.some((r: any) => r.argv.includes('--is-shallow-repository')))
    expect(h.runs.find((r: any) => r.argv.includes('--is-shallow-repository'))?.timeoutMs).toBe(budget)
    // the self-eval learn is detached (nobody waits for it): the test waits for its dispatch, or the learn runs on past the test's end and its rows hit a closed host
    await until('a learn_dispatched row', () => h.rows().some((r: any) => r.event === 'learn_dispatched'))
  })
test('staleCheck: the budget is the caller\'s', async () => {
  const f = fake(gitAll, 90)
  await staleCheck(f.$, {}, '/p', 'h1', ['x'], MANY, 'task', 300)
  expect(f.calls.map(c => c.timeoutMs)).toEqual([300, 210, 120, 30])
})

test('session end while the check still runs: the learn goes out, with reason exit, and nobody waits for the check', async ($, on) => {
  let free!: (v: string) => void
  const held = new Promise<string>(r => { free = r })
  const h = host(on, { search: SEARCH, selfEval: true, git: (a: string[]) => a.includes('ls-tree') ? held : answer(a) })
  await mainTask($, h)
  await done($)
  await until('the self-eval asked and the check in its ls-tree call', () => h.modelCalls.length > 0 && h.runs.some((r: any) => r.argv.includes('ls-tree')))
  await drain()  // the self-eval (failing model) has answered: the learn waits for the check
  expect(h.learns().length).toBe(0)
  let ended = false
  const end = $.session.end({ reason: 'other', sessionId: SID, resume: {} } as any).then(() => { ended = true })
  await until('the session end, with the check still running,', () => ended); await end
  const at = h.learns().length
  free('src/kept.py\0')
  expect(at).toBe(1)
  expect(h.trace(h.learns()[0]!).metadata.stale_check).toEqual({ reason: 'exit' })
})

// git that never answers and ignores its timeout: the bound is the check's own
for (const hang of ['--is-shallow-repository', 'ls-tree', 'log'])
  test(`hard bound: a ${hang} call that never returns -> reason timeout after the budget`, async () => {
    const f = fake(gitAll)
    const real = f.$.process.run
    f.$.process.run = (argv: string[], init: any) => argv.includes(hang) ? new Promise<any>(() => {}) : real(argv, init)
    let waited = 0, ring: (() => void) | undefined, back = false
    ;(f.$.clock as any).sleep = (ms: number) => { waited = ms; return new Promise<void>(r => { ring = r }) }
    const check = staleCheck(f.$, {}, '/p', 'h', ['x'], MANY, 'task', 300).then(r => { back = true; return r })
    await until('the budget timer', () => !!ring); await drain()
    expect(back).toBe(false)  // git hangs and the budget is not over
    ring!(); await until('the check, its budget over,', () => back)
    const r: any = await check
    expect([r.reason, r.capped, r.lessons_checked, r.gone_ids, r.head_from, waited]).toEqual(['timeout', true, 1, [], 'task', 300])
  })
