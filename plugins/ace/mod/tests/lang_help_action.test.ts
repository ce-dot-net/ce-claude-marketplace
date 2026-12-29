// File names in the action search query (handlers/action_trigger.ts actionQuery): combining marks are plain path characters (Hindi, Thai, and any
// name written decomposed, as macOS file names often are), and the project-relative path is checked and sent in one Unicode form (NFC). Everything the
// rule withheld before (dot segments, climbing out, backslashes, escapes, a path outside the project or at home) is still withheld; ASCII paths give
// exactly the query of the rule before this change.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { QUERY_MAX, actionQuery } from '../handlers/action_trigger.ts'
import { CONTROL_MARK, redactSafe } from '../lib/redact.ts'
import { cpSlice } from '../lib/text.ts'

const CWD = '/work/proj', HOME = ['/home/u'], TASK = 'please fix the hook'
const q = (name: string, tool = 'Read') => actionQuery({ tool, file_path: `${CWD}/${name}` }, CWD, TASK, HOME)!

test('Hindi and Thai file names (combining marks) are sent', () => {
  for (const name of ['docs/फ़ाइल.md', 'नोट्स/सूची.txt', 'บันทึก/งานที่ต้องทำ.txt', 'ไฟล์.ts'])
    expect([name, q(name)]).toEqual([name, `read ${name} ${TASK}`])
})
test('a decomposed (NFD) name is sent in NFC; a name already sent before (Japanese, Chinese, Arabic, Cyrillic) is unchanged', () => {
  const nfd = 'notes/café/Größe.md'.normalize('NFD')
  expect(nfd).not.toBe(nfd.normalize('NFC'))
  expect(q(nfd, 'Edit')).toBe(`edit ${nfd.normalize('NFC')} ${TASK}`)
  for (const name of ['設定/フック.ts', '说明/文件.md', 'ملفات/سجل.txt', 'заметки/план.md']) expect(q(name)).toBe(`read ${name} ${TASK}`)
})
test('still withheld: dot segments, climbing out, backslashes, escapes, a lone mark after a dot, outside the project', () => {
  for (const name of ['.ssh/फ़ाइल', 'a/../ไฟล์', 'a\\b.ts', 'a%2Fb.ts', 'x/.\u0301hidden', 'a?b.ts'])
    expect([name, q(name)]).toEqual([name, `read ${TASK}`])
  expect(actionQuery({ tool: 'Read', file_path: '/etc/फ़ाइल' }, CWD, TASK, HOME)).toBe(`read ${TASK}`)
  expect(actionQuery({ tool: 'Read', file_path: '/home/u/फ़ाइल' }, '/home/u', TASK, HOME)).toBe(`read ${TASK}`)
})

// ---------- parity: the file-tool rule before this change, frozen here ----------
function oldQuery(e: any, cwd: string, task: string, home: string[]): string | null {
  const f = e.file_path, tool = e.tool
  const op = tool === 'Read' ? 'read' : tool === 'Write' ? 'write' : 'edit'
  const root = cwd.replace(/\/+$/, ''), lr = root.toLowerCase().normalize('NFC')
  const homes = home.map(h => h.replace(/\/+$/, '').toLowerCase().normalize('NFC')).filter(Boolean)
  let rel = root && f.startsWith(root + '/') ? f.slice(root.length + 1) : f.startsWith('/') || f.startsWith('~') ? '' : f
  if (!root || !/^[\p{L}\p{N}_@.+ \/-]+$/u.test(rel) || /(^|\/)\./.test(rel) || !homes.length || homes.some(h => h === lr || h.startsWith(lr + '/'))) rel = ''
  const head = redactSafe([op, rel].filter(Boolean).join(' '))
  const qq = `${head} ${redactSafe(String(task ?? '')).replace(/\s+/g, ' ').trim()}`.trim()
  return qq.includes(CONTROL_MARK) ? null : cpSlice(qq.slice(0, 2 * QUERY_MAX), QUERY_MAX)
}
const SEG = ['src', 'lib', 'a_b', 'x.ts', '..', '.env', 'with space', 'v1.2+3', '@scope', 'a-b', '%20', 'c:\\x', '~', 'README.md', 'tests', 'q?x', 'naïve', 'план', '設定']
function gen(seed: number): string {
  let x = seed * 2654435761 >>> 0
  const r = (k: number) => { x = (x * 1103515245 + 12345) >>> 0; return x % k }
  return Array.from({ length: 1 + r(5) }, () => SEG[r(SEG.length)]).join('/')
}
test('parity: 500 generated paths without combining marks (ASCII, Latin, Cyrillic, Japanese) give exactly the query of the rule before this change', () => {
  for (let i = 1; i <= 500; i++) {
    const rel = gen(i)
    for (const [f, cwd] of [[`${CWD}/${rel}`, CWD], [rel, CWD], [`/elsewhere/${rel}`, CWD], [`/home/u/${rel}`, '/home/u']]) for (const tool of ['Read', 'Write', 'Edit']) {
      const e = { tool, file_path: f }
      expect([f, actionQuery(e, cwd!, TASK, HOME)]).toEqual([f, oldQuery(e, cwd!, TASK, HOME)])
    }
  }
})
