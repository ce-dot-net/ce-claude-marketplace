// The 422 trap: the server requires GitContext.commit_hash; a trace with `git` but no commit_hash is rejected whole (422).
// gitContext (io/spawn.ts) returns undefined without a HEAD hash; turn.ts sets trace.git only from it and hangs
// session_commits only onto an existing git object (never a git object made of session_commits alone).
// 8.4.6: session_commits come from HEAD at task start (task state start_head) and HEAD at Stop; real-repo parity: tests/test_session_commits.py
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { SDIR, SID, done, host, mainTask, settle, submit } from './helpers.ts'
import { commitIsFix, gitContext } from '../io/spawn.ts'
import { buildTrace } from '../lib/trace.ts'

// a $ whose process.run answers git by argv; null = the spawn failed
const fake = (ans: (a: string[]) => { exitCode: number; stdout: string } | null) =>
  ({ process: { run: async (argv: string[]) => { const r = ans(argv.slice(1)); if (!r) throw new Error('spawn'); return { ...r, stderr: '' } } } })
const repo = (head: { exitCode: number; stdout: string } | null) => fake(a =>
  a[0] === 'rev-parse' && a[1] === '--is-inside-work-tree' ? { exitCode: 0, stdout: 'true\n' }
  : a[0] === 'rev-parse' && a[1] === 'HEAD' ? head : { exitCode: 0, stdout: 'x\n' })

test('gitContext: no repo -> undefined', async () => {
  expect(await gitContext(fake(() => ({ exitCode: 128, stdout: '' })), '/p')).toBe(undefined)
})
test('gitContext: repo without a commit (rev-parse HEAD exit 128), empty HEAD, failed spawn -> undefined', async () => {
  expect(await gitContext(repo({ exitCode: 128, stdout: 'HEAD\n' }), '/p')).toBe(undefined)
  expect(await gitContext(repo({ exitCode: 0, stdout: '  \n' }), '/p')).toBe(undefined)
  expect(await gitContext(repo(null), '/p')).toBe(undefined)
})
test('gitContext: with a HEAD hash the object carries commit_hash', async () => {
  const g = await gitContext(repo({ exitCode: 0, stdout: 'deadbeef1234\n' }), '/p')
  expect(g.commit_hash).toBe('deadbeef1234')
})

// the ONE assembly point (lib/trace.ts buildTrace): `git` only with a non-empty string commit_hash, whatever a caller hands in
const asm = (git: any) => buildTrace({ userPrompt: 'p', tools: [], answer: '', playbookUsed: [], agentType: 'main', appliedLogIds: [], effort: 'normal', git }).trace
test('buildTrace: git without a non-empty string commit_hash is dropped whole (no {}, no {session_commits: []})', () => {
  for (const g of [{}, { session_commits: [] }, { session_commits: ['c1'] }, { commit_hash: '' }, { commit_hash: null, session_commits: [] }, { commit_hash: 42 }, null, undefined])
    expect([g, 'git' in asm(g)]).toEqual([g, false])
  expect(asm({ commit_hash: 'c1', session_commits: [] }).git).toEqual({ commit_hash: 'c1', session_commits: [] })
})

const noHead = (a: string[]) => a[1] === 'rev-parse' && a[2] === '--is-inside-work-tree' ? 'true' : a[1] === 'rev-parse' && a[2] === 'HEAD' ? (() => { throw new Error('no HEAD') })() : undefined
test('trace: no HEAD but a commit in the task -> no git in the trace (session_commits alone never make one)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), git: noHead })
  await mainTask($, h, [{ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }, { tool: 'Bash', command: 'git commit -m x' }])
  await done($)
  expect('git' in h.trace(h.learns()[0]!)).toBe(false)
})

// ---- 8.4.6 (a): session_commits = HEAD at TASK start (the prompt, task state start_head) .. HEAD at Stop; never the Bash stdout ----
// a fake repo: commit -> parent; `head` moves as the test commits (a subagent, a skill: nothing in the main Bash stdout)
const fakeRepo = (parents: Record<string, string | null>, head: { v: string | null }) => {
  const anc = (c: string | null) => { const out: string[] = []; for (let x = c; x; x = parents[x] ?? null) out.push(x); return out }
  return (a: string[]) => a[1] === 'rev-parse' && a[2] === '--is-inside-work-tree' ? 'true'
    : a[1] === 'rev-parse' && a[2] === 'HEAD' ? (head.v ?? (() => { throw new Error('no HEAD') })())
    : a[1] === 'merge-base' ? (anc(a[3]!).find(x => anc(a[2]!).includes(x)) ?? (() => { throw new Error('no base') })())
    : a[1] === 'rev-list' ? (() => { const [from, to] = a[a.length - 1]!.split('..'); const l = anc(to!); return l.slice(0, l.indexOf(from!)).reverse().join('\n') })()
    : undefined
}
const EDIT = [{ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }, { tool: 'Bash', command: 'git commit -m x' }]
const RID = JSON.parse(S8).retrieval_id
// one task: the prompt records HEAD, `work` moves it, the Stop sends the trace
const task = async ($: any, h: any, work: () => void, tools: any[] = EDIT, n = 0) => { await mainTask($, h, tools); work(); await done($); return h.trace(h.learns()[n]!) }

test('the prompt records HEAD in the task state (start_head); no HEAD (no repo, unborn) = ""', async ($, on) => {
  const head = { v: 'c0' as string | null }
  const h = host(on, { search: () => ({ stdout: S8 }), git: fakeRepo({ c0: null }, head) })
  await submit($)
  expect(h.state().start_head).toBe('c0')
  head.v = null
  await submit($)
  expect(h.state().start_head).toBe('')
})
test('trace: a commit inside the task is listed; the Stop trace carries retrieval_id and the session ids', async ($, on) => {
  const head = { v: 'c0' as string | null }
  const h = host(on, { search: () => ({ stdout: S8 }), git: fakeRepo({ c0: null, c1: 'c0' }, head) })
  const t = await task($, h, () => { head.v = 'c1' })
  expect([t.git.commit_hash, t.git.session_commits]).toEqual(['c1', ['c1']])
  expect([t.retrieval_id, t.conversation_id, typeof t.session_id === 'string' && t.session_id !== '']).toEqual([RID, SID, true])
})
test('trace: a task without a commit sends an empty list, never the predecessor of HEAD', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), git: fakeRepo({ cp: null, c0: 'cp' }, { v: 'c0' }) })
  expect((await task($, h, () => {})).git.session_commits).toEqual([])  // the Bash stdout still says "[main abc1234f]": never read
})
test('trace: two tasks in one session: the second lists only its own commits', async ($, on) => {
  const head = { v: 'c0' as string | null }
  const h = host(on, { search: () => ({ stdout: S8 }), git: fakeRepo({ c0: null, c1: 'c0', c2: 'c1', c3: 'c2' }, head) })
  expect((await task($, h, () => { head.v = 'c1' })).git.session_commits).toEqual(['c1'])
  expect((await task($, h, () => { head.v = 'c3' }, EDIT, 1)).git.session_commits).toEqual(['c2', 'c3'])
})
test('trace: commits made outside the main Bash stdout (subagent, skill, dotted branch) are listed oldest first', async ($, on) => {
  const head = { v: 'c0' as string | null }
  const h = host(on, { search: () => ({ stdout: S8 }), git: fakeRepo({ cp: null, c0: 'cp', c1: 'c0', c2: 'c1' }, head) })
  const t = await task($, h, () => { head.v = 'c2' }, [{ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }, { tool: 'Bash', command: 'pytest -q' }])
  expect([t.git.commit_hash, t.git.session_commits]).toEqual(['c2', ['c1', 'c2']])
})
test('trace: no HEAD at task start (unborn), a root commit in the task -> [root]', async ($, on) => {
  const head = { v: null as string | null }
  const h = host(on, { search: () => ({ stdout: S8 }), git: fakeRepo({ r: null }, head) })
  expect((await task($, h, () => { head.v = 'r' })).git.session_commits).toEqual(['r'])
})
test('trace: start no ancestor of HEAD (rebase, reset) -> no list', async ($, on) => {
  const head = { v: 'c0' as string | null }
  const h = host(on, { search: () => ({ stdout: S8 }), git: fakeRepo({ cp: null, c0: 'cp', x1: 'cp' }, head) })
  const t = await task($, h, () => { head.v = 'x1' })
  expect([t.git.commit_hash, 'session_commits' in t.git]).toEqual(['x1', false])
})
test('trace: a task state without start_head (written before 8.4.6) -> no list', async ($, on) => {
  const head = { v: 'c0' as string | null }
  const h = host(on, { search: () => ({ stdout: S8 }), git: fakeRepo({ c0: null, c1: 'c0' }, head) })
  const t = await task($, h, () => { const { start_head, ...st } = h.state(); h.put(`${SDIR}/patterns-used-main.json`, JSON.stringify(st)); head.v = 'c1' })
  expect([t.git.commit_hash, 'session_commits' in t.git]).toEqual(['c1', false])
})
// F4: the ending HEAD is read at the Stop, BEFORE the (async, up to 15 s) self-eval: a commit that lands meanwhile (the next task)
// is not task A's, neither in session_commits nor as commit_hash
test('trace: a commit landing during the self-eval is not listed in the stopped task', async ($, on) => {
  const head = { v: 'c0' as string | null }
  const h = host(on, { selfEval: true, search: () => ({ stdout: S8 }), git: fakeRepo({ c0: null, c1: 'c0', c2: 'c1' }, head),
    model: async () => { head.v = 'c2'; return { isAnswered: false, reason: 'api-error', status: 500, error: 'x' } } })
  await mainTask($, h, EDIT); head.v = 'c1'; await done($)
  await settle(h)
  expect(h.modelCalls.length).toBe(1)
  const t = h.trace(h.learns()[0]!)
  expect([t.git.commit_hash, t.git.session_commits]).toEqual(['c1', ['c1']])
})
// backfill (no git object ever) is pinned in tests/test_git_commit_hash_guard.py: the mod test kit has no file reads

// ---- git minimisation (DSGVO): only commit_hash, timestamp, files_changed, insertions, deletions, commit_is_fix (+ session_commits) ----
const ALLOWED = ['commit_hash', 'commit_is_fix', 'deletions', 'files_changed', 'insertions', 'timestamp']
const full = (subject: string) => fake(a => a[0] === 'rev-parse' && a[1] === '--is-inside-work-tree' ? { exitCode: 0, stdout: 'true\n' }
  : a[0] === 'rev-parse' && a[1] === 'HEAD' ? { exitCode: 0, stdout: 'beef01\n' }
  : a[0] === 'log' && a[2] === '--format=%s' ? { exitCode: 0, stdout: subject + '\n' }
  : a[0] === 'log' && a[2] === '--format=%an' ? { exitCode: 0, stdout: 'Jane Doe\n' }
  : a[0] === 'log' && a[2] === '--format=%ae' ? { exitCode: 0, stdout: 'jane@example.org\n' }
  : a[0] === 'log' && a[2] === '--format=%aI' ? { exitCode: 0, stdout: '2026-11-24T10:00:00+01:00\n' }
  : a[0] === 'rev-parse' && a[1] === '--abbrev-ref' ? { exitCode: 0, stdout: 'feature/secret-customer\n' }
  : { exitCode: 0, stdout: '' })
test('git minimisation: gitContext carries only the allowed keys; no author, email, branch or message', async () => {
  const g = await gitContext(full('Fix login for ACME'), '/p')
  expect(Object.keys(g).sort()).toEqual(ALLOWED)
  expect(/Jane|jane@|secret-customer|ACME|login/.test(JSON.stringify(g))).toBe(false)
  expect([g.commit_hash, g.commit_is_fix, g.timestamp]).toEqual(['beef01', true, '2026-11-24T10:00:00+01:00'])
})
test('git minimisation: commit_is_fix from the subject line only', async () => {
  for (const [subj, want] of [['Fix login bug', true], ['fix(8.2.7): x', true], ['Revert "x"', true], ['hotfix: y', true], ['FIXES #12', true], ['bugfix', true],
    ['prefix handling', false], ['fixture update', false], ['suffix', false], ['affix', false], ['Add feature', false], ['', false], ['äfix things', true]] as [string, boolean][])
    expect([subj, commitIsFix(subj)]).toEqual([subj, want])
  expect((await gitContext(full('Add feature'), '/p')).commit_is_fix).toBe(false)
})
test('git minimisation: the trace git object has no forbidden key', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), git: (a: string[]) => a[1] === 'rev-parse' && a[2] === '--is-inside-work-tree' ? 'true' : a[1] === 'rev-parse' && a[2] === 'HEAD' ? 'cafe5678'
    : a[1] === 'log' && a[3] === '--format=%s' ? 'fix: thing' : a[1] === 'log' && a[3] === '--format=%an' ? 'Jane' : a[1] === 'rev-parse' && a[2] === '--abbrev-ref' ? 'main' : a[1] === 'merge-base' ? 'cafe5678' : undefined })
  await mainTask($, h, [{ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' }, { tool: 'Bash', command: 'git commit -m x' }])
  await done($)
  const g = h.trace(h.learns()[0]!).git
  expect(Object.keys(g).every(k => [...ALLOWED, 'session_commits'].includes(k))).toBe(true)
  expect([g.commit_is_fix, g.session_commits]).toEqual([true, []])
})
