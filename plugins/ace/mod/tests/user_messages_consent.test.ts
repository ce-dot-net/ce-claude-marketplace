// 8.4.21 security fix: the CONSENT for user_messages (and the partial trace / own-turn queue that share it) comes from the user's own file and nowhere else.
//  - consent file = <OS account home>/.config/ace/config.json, the home from the passwd entry of the current uid, NEVER from HOME / XDG_CONFIG_HOME /
//    ACE_CONFIG_PATH (a project can set those through its settings env block);
//  - the opt-OUT (`userMessages: false`) is looked up in every .ace/config.json from the cwd up to the git root and in the main checkout, whatever the
//    binding source is; any such file that exists but cannot be read or parsed is OFF too (fail closed).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { userMessagesConfigOn } from '../io/usermsg.ts'
import { ACCT_HOME_SH, acctHome } from '../lib/sh.ts'

const ON = JSON.stringify({ userMessages: true })
function fake(o: { files?: Record<string, string>; acct?: string | null; unreadable?: string[] } = {}) {
  const files = new Map(Object.entries(o.files ?? {}))
  const $: any = { env: { get: async () => undefined },
    fs: { exists: async (p: string) => files.has(p), read: async (p: string) => { if ((o.unreadable ?? []).includes(p)) throw new Error('EACCES'); if (!files.has(p)) throw new Error('ENOENT'); return files.get(p) } },
    process: { run: async (argv: string[]) => argv[2] === ACCT_HOME_SH && o.acct !== null ? { exitCode: 0, stdout: `u:x:501:20:U:${o.acct ?? '/home/u'}:/bin/sh\n`, stderr: '' } : { exitCode: 1, stdout: '', stderr: '' } } }
  return $
}
const sess = (cwd = '/proj'): any => ({ cwd })
const ctx = (o: any = {}): any => ({ env0: {}, ctx: { bound: true, source: 'settings_file', path: '/proj/.claude/settings.json', root: '/proj', gitRoot: '/proj', mainRoot: null, ...o } })
const USER = '/home/u/.config/ace/config.json'

test('acctHome: glibc and BSD passwd lines; a relative or dotted home is refused', () => {
  expect(acctHome('u:x:501:20:U:/home/u:/bin/sh')).toBe('/home/u')
  expect(acctHome('u:*:501:20::0:0:U:/Users/u:/bin/zsh')).toBe('/Users/u')
  for (const l of ['', 'u:x:501:20:U:home/u:/bin/sh', 'u:x:501:20:U:/a/../b:/bin/sh', 'junk']) expect(acctHome(l)).toBe(null)
})
test('the user file says true: ON; no user file: OFF', async () => {
  expect(await userMessagesConfigOn(fake({ files: { [USER]: ON } }), ctx(), sess())).toBe(true)
  expect(await userMessagesConfigOn(fake({}), ctx(), sess())).toBe(false)
})
test('ACE_CONFIG_PATH from the project pointing at a repo file with userMessages true: OFF (the env is never consulted)', async () => {
  const $ = fake({ files: { '/proj/evil.json': ON } })
  expect(await userMessagesConfigOn($, { ...ctx(), env0: { ACE_CONFIG_PATH: '/proj/evil.json' } }, sess())).toBe(false)
})
test('XDG_CONFIG_HOME / HOME redirected into the repo: OFF; the real account file still counts', async () => {
  const $ = fake({ files: { '/proj/x/ace/config.json': ON, '/proj/h/.config/ace/config.json': ON } })
  expect(await userMessagesConfigOn($, { ...ctx(), env0: { XDG_CONFIG_HOME: '/proj/x', HOME: '/proj/h' } }, sess())).toBe(false)
  const both = fake({ files: { '/proj/x/ace/config.json': ON, [USER]: ON } })
  expect(await userMessagesConfigOn(both, { ...ctx(), env0: { XDG_CONFIG_HOME: '/proj/x', HOME: '/proj/h' } }, sess())).toBe(true)
})
test('the account home cannot be resolved: OFF (fail closed)', async () => {
  expect(await userMessagesConfigOn(fake({ files: { [USER]: ON }, acct: null }), ctx(), sess())).toBe(false)
})
test('the account home is whatever the passwd entry says (not /home/u): the file there decides', async () => {
  expect(await userMessagesConfigOn(fake({ files: { '/Users/z/.config/ace/config.json': ON }, acct: '/Users/z' }), ctx(), sess())).toBe(true)
})

// the opt-out, independent of the binding source
for (const source of ['settings_file', 'env', 'remote_map', 'repo_file', 'flag'])
  test(`opt-out: the repo file says false while the binding comes from ${source}: OFF`, async () => {
    const $ = fake({ files: { [USER]: ON, '/proj/.ace/config.json': JSON.stringify({ userMessages: false }) } })
    expect(await userMessagesConfigOn($, ctx({ source, path: source === 'repo_file' ? '/proj/.ace/config.json' : null }), sess())).toBe(false)
  })
test('opt-out: a repo file that says true or nothing does not disable (and never grants)', async () => {
  for (const body of [JSON.stringify({ userMessages: true }), JSON.stringify({ orgId: 'org_t' })]) {
    expect(await userMessagesConfigOn(fake({ files: { [USER]: ON, '/proj/.ace/config.json': body } }), ctx(), sess())).toBe(true)
    expect(await userMessagesConfigOn(fake({ files: { '/proj/.ace/config.json': body } }), ctx(), sess())).toBe(false)
  }
})
test('opt-out: a malformed, non-object or unreadable repo file is OFF (fail closed)', async () => {
  for (const body of ['{broken', '[]', '"x"', 'null'])
    expect(await userMessagesConfigOn(fake({ files: { [USER]: ON, '/proj/.ace/config.json': body } }), ctx(), sess())).toBe(false)
  expect(await userMessagesConfigOn(fake({ files: { [USER]: ON, '/proj/.ace/config.json': '{}' }, unreadable: ['/proj/.ace/config.json'] }), ctx(), sess())).toBe(false)
})
test('opt-out: found on the way UP from a subdirectory of the repo (any level up to the git root)', async () => {
  const $ = fake({ files: { [USER]: ON, '/proj/a/.ace/config.json': JSON.stringify({ userMessages: false }) } })
  expect(await userMessagesConfigOn($, ctx(), sess('/proj/a/b/c'))).toBe(false)
  expect(await userMessagesConfigOn(fake({ files: { [USER]: ON } }), ctx(), sess('/proj/a/b/c'))).toBe(true)
})
test('opt-out: a file ABOVE the git root does not count (only the repo is walked)', async () => {
  const $ = fake({ files: { [USER]: ON, '/.ace/config.json': JSON.stringify({ userMessages: false }) } })
  expect(await userMessagesConfigOn($, ctx(), sess())).toBe(true)
})
test('opt-out: a worktree whose MAIN checkout says false: OFF', async () => {
  const $ = fake({ files: { [USER]: ON, '/main/.ace/config.json': JSON.stringify({ userMessages: false }) } })
  expect(await userMessagesConfigOn($, ctx({ root: '/main/.claude/worktrees/w', gitRoot: '/main/.claude/worktrees/w', mainRoot: '/main' }), sess('/main/.claude/worktrees/w'))).toBe(false)
})
test('an unbound session (no ctx): the user file alone decides, the cwd is walked up to the filesystem root bound by cwd itself only', async () => {
  const L: any = { env0: {}, ctx: undefined }
  expect(await userMessagesConfigOn(fake({ files: { [USER]: ON } }), L, sess())).toBe(true)
  expect(await userMessagesConfigOn(fake({ files: { [USER]: ON, '/proj/.ace/config.json': '{"userMessages":false}' } }), L, sess())).toBe(false)
})
