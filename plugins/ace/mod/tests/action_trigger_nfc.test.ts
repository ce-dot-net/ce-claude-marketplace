// F2: the home rule of the action search compares the working folder with home in one Unicode form (NFC): a home written decomposed (NFD, as
// macOS file names often are) is still home.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { actionQuery } from '../handlers/action_trigger.ts'
import { HUMAN } from './helpers.ts'

const NFC = '/Users/josé', NFD = '/Users/josé'

test('F2: a working folder equal to home in another Unicode form (NFD / NFC) sends no path', () => {
  for (const [cwd, home] of [[NFD, NFC], [NFC, NFD], [NFD, NFC.toUpperCase()], [NFD + '/', NFC]]) {
    const q = actionQuery({ tool: 'Read', file_path: `${cwd.replace(/\/$/, '')}/notes/plan.md` }, cwd, HUMAN, [home])
    expect([cwd, home, q?.includes('notes'), q?.includes('plan'), q?.startsWith('read ' + HUMAN.slice(0, 10))]).toEqual([cwd, home, false, false, true])
  }
  // above home in the other form: no path either
  const q = actionQuery({ tool: 'Read', file_path: '/Users/x.md' }, '/Users', HUMAN, [NFD])
  expect(q?.includes('x.md')).toBe(false)
})
test('F2: a project below home keeps its relative path whatever the Unicode form of home', () => {
  for (const [root, home] of [[NFD, NFC], [NFC, NFD]])
    expect(actionQuery({ tool: 'Read', file_path: `${root}/proj/src/a.py` }, `${root}/proj`, HUMAN, [home])).toContain('read src/a.py')
})
