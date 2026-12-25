// The rule: a changed client contract gets a NEW capability word, and a new word is a new file by itself. The non-blocking action search answers
// `action_trigger_async` (file action-trigger-async.json), the three-class applied evidence `applied_evidence_classes` (applied-evidence-classes.json);
// this version never reads or writes the old words `action_trigger` / `applied_evidence` or their files (an 8.4.24-8.4.28 neighbour keeps them).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import * as C from '../lib/cohort.ts'
import * as St from '../io/state.ts'
import { PRIVATE_WRITE_SH } from '../lib/sh.ts'
import { CWD, HOME, PROOT, ROOT } from './helpers.ts'

const T0S = 1_800_000_000
function fake(files0: Record<string, string> = {}) {
  const files = new Map(Object.entries(files0))
  const $: any = { env: { get: async (k: string) => (k === 'HOME' ? HOME : undefined) }, plugin: { root: PROOT, name: 'ace' }, clock: { now: async () => T0S * 1000 },
    fs: { read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT: ' + p); return files.get(p) }, exists: async (p: string) => files.has(p) },
    process: { run: async (argv: string[], init: any = {}) => { if (argv[0] === '/bin/sh' && argv[2] === PRIVATE_WRITE_SH) files.set(argv[4]!, init.stdin ?? ''); return { exitCode: 0, stdout: '', stderr: '' } } } }
  return { $, files }
}
const S: any = { sessionId: 's', cwd: CWD, project: 'prj_a', org: 'org_a', root: ROOT, pdir: `${ROOT}/projects/prj_a`, sdir: `${ROOT}/projects/prj_a/sessions/s`,
  logs: `${CWD}/.claude/data/logs`, logRoot: CWD, minChars: 12, extraPrefixes: [], clientId: 'claude-code-plugin/8.4.29' }
const F = (name: string) => `${ROOT}/${C.switchFileFor(name, 'org_a', 'prj_a')}`
const on = JSON.stringify({ on: true, at: T0S, org: 'org_a', project: 'prj_a' })
const announced = async ($: any) => [await St.actionTriggerAnnounced($, S), await St.appliedEvidenceAnnounced($, S)]

// ---------- the tripwire table ----------
// a developer's tripwire, not a proof: a changed descriptor means the contract changed, and that needs a NEW word and a NEW file, not a new hash here
const PINS: Record<string, [string, string]> = {
  vote_scope: ['d4165fdfc2c204c79abbb9fa2cb5de3901e3d25a9fb212a1081978a54df9b745', 'ed7e0ccca98169ec40c13acb90f1c32eb4beea385b3998ad8ec1146ae8a1a838'],
  user_messages: ['047caa44d4e5c113f7691465b3bba3ef95d1a5a2d3f42803c0489bfd9d22f3d5', '5406cc5e18cd3b03654fd45a0c8491acb0c97ca9cfbe353c6b2ad5a0239bcc6b'],
  partial_traces: ['b6edfa43c99845640d202e21cd25b2131bac530b00f0bd1bb57569f5133f4ec2', '2e4bf6d46207dd0f4c36720117327bc1a9f695ebe99f18807276516698deef7e'],
  task_answer_end: ['c6548b38063fddc3eeec9951bb229f6691af363b8d69d8d0b799b935d0f9729f', 'd61512b2032eb3396b1b7ba41e0aa5c6a0755b8d8e623c4caaad043918e38476'],
  action_trigger_async: ['3b8f187546a300324cbbe504e8be0575dc3be1dbb7a5a8fef020fd8b39153fe4', '946e4c3d16ddb91eb2094b4faff2638edd3caa89da84094b125c7dbddadd9817'],
  show_receipt: ['074b72cd2c786ff1bb79d89b30ff5d47f4bb6de30630f6548790de4512c46a3b', 'efe9c0b70018e29bc39551f5130d377ef16594511e705377b657a8c547d932c7'],
  applied_evidence_classes: ['d59566e94c08605010cfd0f28d89b11f57819cfd7a62a294a9665f0d75d14d6a', '8d956ebc7943a4636656ce6bc56118f7f949c42d339b60a6a4c5ea82ef52a37c'],
  weak_rejection: ['7c8bd70ed1dda28475d5caacf5886ad05ce52043f5118413d26c3d79d43e57f6', '82c29e43e5f9c4ae2f2feaddadf04ed751e73be3a5820ac38401ecd6daf45e1c'],
}
test('CAPABILITY_CONTRACTS: each word\'s descriptor and file are pinned; words and files distinct; the old words are not in it', () => {
  const T: { word: string; file: string; contract: string }[] = (C as any).CAPABILITY_CONTRACTS ?? []
  expect(T.map(x => x.word).sort()).toEqual(Object.keys(PINS).sort())
  for (const x of T) expect([x.word, C.sha256Hex(x.contract), C.sha256Hex(x.file)]).toEqual([x.word, ...PINS[x.word]!])
  expect([new Set(T.map(x => x.word)).size, new Set(T.map(x => x.file)).size]).toEqual([T.length, T.length])
  for (const old of ['action_trigger', 'applied_evidence']) expect(T.some(x => x.word === old)).toBe(false)
  for (const old of ['action-trigger.json', 'applied-evidence.json']) expect(T.some(x => x.file === old)).toBe(false)
})

// ---------- the store and the read ----------
test('an answer with only the OLD words leaves both capabilities off and writes neither old file', async () => {
  const { $, files } = fake()
  await St.storeFullPct($, S, { similar_patterns: [], supports: ['action_trigger', 'applied_evidence'] }, true)
  expect(await announced($)).toEqual([false, false])
  expect([files.has(F('action-trigger.json')), files.has(F('applied-evidence.json'))]).toEqual([false, false])
})
test('an answer with the NEW words turns both on under the new file names', async () => {
  const { $, files } = fake()
  await St.storeFullPct($, S, { similar_patterns: [], supports: ['action_trigger_async', 'applied_evidence_classes'] }, true)
  expect(await announced($)).toEqual([true, true])
  expect([JSON.parse(files.get(F('action-trigger-async.json'))!).on, JSON.parse(files.get(F('applied-evidence-classes.json'))!).on]).toEqual([true, true])
  expect([files.has(F('action-trigger.json')), files.has(F('applied-evidence.json'))]).toEqual([false, false])
})
test('an old-name file saying on (an 8.4.28 neighbour) is never read; an old file is left alone by an answer', async () => {
  const { $, files } = fake({ [F('action-trigger.json')]: on, [F('applied-evidence.json')]: on })
  expect(await announced($)).toEqual([false, false])
  await St.storeFullPct($, S, { similar_patterns: [], supports: [] }, true)
  expect([files.get(F('action-trigger.json')), files.get(F('applied-evidence.json'))]).toEqual([on, on])
})
