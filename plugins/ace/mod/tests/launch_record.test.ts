// The launch record's read (io/continuation.ts readLaunches): a throwing exists check is a read error (no write may replace a file that may be there), and
// one launch_record_unreadable row per `why` per load. A minimal $ over an in-memory fs; rows are the appends to the relevance log.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { noteLaunch, noteSent } from '../io/continuation.ts'
import { newLoad } from '../io/state.ts'
import { PRIVATE_WRITE_SH } from '../lib/sh.ts'
import { CWD, HOME, PROOT, ROOT } from './helpers.ts'

const T0S = 1_800_000_000
const S: any = { sessionId: 's', cwd: CWD, project: 'prj_a', org: 'org_a', root: ROOT, pdir: `${ROOT}/projects/prj_a`, sdir: `${ROOT}/projects/prj_a/sessions/s`,
  logs: `${CWD}/.claude/data/logs`, logRoot: CWD, minChars: 12, extraPrefixes: [], clientId: 'claude-code-plugin/8.4.29' }
const FILE = `${S.sdir}/launches.json`
function fake(files0: Record<string, string>, o: { existsThrows?: () => boolean } = {}) {
  const files = new Map(Object.entries(files0)), rows: any[] = []
  const $: any = { env: { get: async (k: string) => (k === 'HOME' ? HOME : undefined) }, plugin: { root: PROOT, name: 'ace' }, clock: { now: async () => T0S * 1000 },
    fs: { read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT: ' + p); return files.get(p) },
      exists: async (p: string) => { if (p === FILE && o.existsThrows?.()) throw new Error('EIO'); return files.has(p) } },
    process: { run: async (argv: string[], init: any = {}) => {
      if (argv[0] === '/bin/sh' && argv[2] === PRIVATE_WRITE_SH) files.set(argv[4]!, init.stdin ?? '')
      else if (typeof init.stdin === 'string' && argv.some(a => a.endsWith('ace-relevance.jsonl'))) for (const l of init.stdin.split('\n').filter(Boolean)) rows.push(JSON.parse(l))
      return { exitCode: 0, stdout: '', stderr: '' } } } }
  return { $, files, rows }
}
const unreadable = (rows: any[]) => rows.filter(r => r.event === 'launch_record_unreadable').map(r => r.why)

test('a THROWING exists check is a read error: one row read_error, and no write replaces the file', async () => {
  const bytes = JSON.stringify({ tools: { toolu_a: { task_session_id: 't1', key: 'main', tool: 'Bash' } }, agents: {}, seqs: {}, sent: { t1: 1 }, parents: {} })
  const { $, files, rows } = fake({ [FILE]: bytes }, { existsThrows: () => true })
  const L = newLoad()
  await noteLaunch($, L, S, 'tools', 'toolu_b', { task_session_id: 't2', key: 'main', tool: 'Bash' })
  await noteSent($, L, S, 't2')
  expect(files.get(FILE)).toBe(bytes)
  expect(unreadable(rows)).toEqual(['read_error'])
})

test('one row per why per load: a read_error after a not_json still gets its row; a repeated why does not', async () => {
  let throwing = false
  const { $, rows } = fake({ [FILE]: '{not json' }, { existsThrows: () => throwing })
  const L = newLoad()
  await noteLaunch($, L, S, 'tools', 'toolu_a', { task_session_id: 't1', key: 'main', tool: 'Bash' })   // not_json, then replaced by a fresh record
  throwing = true
  await noteLaunch($, L, S, 'tools', 'toolu_b', { task_session_id: 't1', key: 'main', tool: 'Bash' })   // read_error
  await noteSent($, L, S, 't1')                                                                          // read_error again: no second row
  expect(unreadable(rows)).toEqual(['not_json', 'read_error'])
})
