// context/resolve.ts gitdirOf: the target named by a `.git` FILE, which a repository controls (up to 64 KiB). The old pattern below retried its
// lazy group at every split of a whitespace run (7 s on one 64 KiB file); the new code must give exactly its value, in linear time.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { expectLinear } from './timing.ts'
import { MISC, SPACES, differ, strings } from './slow_gen.ts'
import { git, gitdirOf } from '../context/resolve.ts'

const oldGitdir = (txt: string) => /^\s*gitdir:\s*(.+?)\s*$/.exec(txt)?.[1] ?? null
// the .git file contents of context.test.ts and init_target.test.ts, and the shapes around them
const FROM_TESTS = ['gitdir: /m/.git/worktrees/w1\n', 'gitdir: /gd\n', 'gitdir: ../gd\n', 'gitdir: /m/.git/worktrees/wt\n', 'gitdir:/x', ' gitdir:  /x  ',
  'gitdir: ', 'gitdir:  ', 'gitdir:\n', 'gitdir: \n', 'gitdir:\u2028 ', 'gitdir: a\nb', 'gitdir: a\rb\n', 'x gitdir: a', 'GITDIR: a', 'gitdir', '']

test('gitdirOf: exactly the old pattern on test inputs, generated inputs and the worst shape at small sizes', () => {
  const gen = strings(8, 400, ['gitdir:', 'a', 'b', '/x/.git', '..', ...SPACES, ...MISC])
  const all = [...FROM_TESTS, ...gen, ...gen.map(s => 'gitdir:' + s), ...gen.map(s => ' \n\tgitdir:' + s),
    ...[0, 1, 2, 10, 100, 1000].map(k => 'gitdir: a' + ' '.repeat(k) + 'b'), ...[1, 10, 100].map(k => 'gitdir:' + ' \n\u2028'.repeat(k))]
  expect(differ(all, oldGitdir, gitdirOf)).toEqual([])
  expect(all.length).toBeGreaterThan(1200)
})

test('gitdirOf: linear on `gitdir: a`, a long run of spaces, `b` (64 KiB, the cut of a repository file)', () => {
  expectLinear(f => 'gitdir: a' + ' '.repeat(Math.floor(65536 * f)) + 'b', gitdirOf, 'gitdirOf')
})

test('git(): the worst .git file still resolves (its target read like the old pattern did)', async () => {
  const worst = 'gitdir: a' + ' '.repeat(65000) + 'b'
  const files: Record<string, string> = { '/r/.git': worst }
  const r = await git('/r', async p => files[p] ?? null)
  expect(r).toEqual({ root: '/r', mainRoot: null, config: `/r/a${' '.repeat(65000)}b/config`, untrusted: false })
})
