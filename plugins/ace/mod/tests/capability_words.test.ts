// The rule: a changed client contract gets a NEW capability word, and a new word is a new file by itself. The non-blocking action search answers
// `action_trigger_async` (file action-trigger-async.json), the only new word for an old one; this version never reads or writes the old words
// `action_trigger` / `applied_evidence` / `applied_evidence_classes` or their files (the server never reads per-lesson evidence; a neighbour keeps its files).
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
const announced = async ($: any) => [await St.actionTriggerAnnounced($, S)]
const OLD_WORDS = ['action_trigger', 'applied_evidence', 'applied_evidence_classes'], OLD_FILES = ['action-trigger.json', 'applied-evidence.json', 'applied-evidence-classes.json']

// ---------- the tripwire table ----------
// a developer's tripwire, not a proof: a changed descriptor means the contract changed, and that needs a NEW word and a NEW file, not a new hash here
const PINS: Record<string, [string, string]> = {
  vote_scope: ['d4165fdfc2c204c79abbb9fa2cb5de3901e3d25a9fb212a1081978a54df9b745', 'ed7e0ccca98169ec40c13acb90f1c32eb4beea385b3998ad8ec1146ae8a1a838'],
  user_messages: ['047caa44d4e5c113f7691465b3bba3ef95d1a5a2d3f42803c0489bfd9d22f3d5', '5406cc5e18cd3b03654fd45a0c8491acb0c97ca9cfbe353c6b2ad5a0239bcc6b'],
  partial_traces: ['b6edfa43c99845640d202e21cd25b2131bac530b00f0bd1bb57569f5133f4ec2', '2e4bf6d46207dd0f4c36720117327bc1a9f695ebe99f18807276516698deef7e'],
  task_answer_end: ['c6548b38063fddc3eeec9951bb229f6691af363b8d69d8d0b799b935d0f9729f', 'd61512b2032eb3396b1b7ba41e0aa5c6a0755b8d8e623c4caaad043918e38476'],
  action_trigger_async: ['3b8f187546a300324cbbe504e8be0575dc3be1dbb7a5a8fef020fd8b39153fe4', '946e4c3d16ddb91eb2094b4faff2638edd3caa89da84094b125c7dbddadd9817'],
  show_receipt: ['074b72cd2c786ff1bb79d89b30ff5d47f4bb6de30630f6548790de4512c46a3b', 'efe9c0b70018e29bc39551f5130d377ef16594511e705377b657a8c547d932c7'],
  weak_rejection: ['be2b86567be3284b6e987c09c171a088abbd41413cd6d0b65669b904c3b6018b',  // released since 8.4.26, read there only together with applied_evidence, which the server never announces: their behaviour does not change; this descriptor dropped 'opened only with applied_evidence_classes'
    '82c29e43e5f9c4ae2f2feaddadf04ed751e73be3a5820ac38401ecd6daf45e1c'],
  refused_by: ['95b7d284c33c89ce85328f8a8551560e7d161d960ad039899e97ad522bfe15e8',  // not released yet (this branch): the descriptor changed with ask_unapproved / ask_declined, the same word
    'b43aa6eededfdf65dfed9605900c8f651882bb488f69ff790056a109c0525f78'],
  hidden_failure: ['d14312629a77ef99fa53f0a730acf81c3efafd9ae35fe4de55ded90d8940230d',  // not released yet (this branch): the host's own hiddenRunFailure as the ok Bash step's mark
    '15b9093a52d2b5d0ead5ec8602b806277ab64920d58e31dc58ffc75d3252f4ff'],
}
test('CAPABILITY_CONTRACTS: each word\'s descriptor and file are pinned; words and files distinct; the old words are not in it', () => {
  const table: Record<string, { file: string; contract: string }> = (C as any).CAPABILITY_CONTRACTS ?? {}
  const T = Object.entries(table).map(([word, x]) => ({ word, ...x }))
  expect(T.map(x => x.word).sort()).toEqual(Object.keys(PINS).sort())
  for (const x of T) expect([x.word, C.sha256Hex(x.contract), C.sha256Hex(x.file)]).toEqual([x.word, ...PINS[x.word]!])
  expect([new Set(T.map(x => x.word)).size, new Set(T.map(x => x.file)).size]).toEqual([T.length, T.length])
  for (const old of OLD_WORDS) expect([old, T.some(x => x.word === old)]).toEqual([old, false])
  for (const old of OLD_FILES) expect([old, T.some(x => x.file === old)]).toEqual([old, false])
})

// ---------- the store and the read ----------
test('an answer with only the OLD words leaves action_trigger_async off and writes no old file', async () => {
  const { $, files } = fake()
  await St.storeFullPct($, S, { similar_patterns: [], supports: OLD_WORDS }, true)
  expect(await announced($)).toEqual([false])
  expect(OLD_FILES.map(f => files.has(F(f)))).toEqual([false, false, false])
})
test('an answer with action_trigger_async (and the retired applied_evidence_classes) turns it on; no evidence file is written', async () => {
  const { $, files } = fake()
  await St.storeFullPct($, S, { similar_patterns: [], supports: ['action_trigger_async', 'applied_evidence_classes'] }, true)
  expect(await announced($)).toEqual([true])
  expect(JSON.parse(files.get(F('action-trigger-async.json'))!).on).toBe(true)
  expect(OLD_FILES.map(f => files.has(F(f)))).toEqual([false, false, false])
})
test('an old-name file saying on (a neighbour) is never read; an old file is left alone by an answer', async () => {
  const { $, files } = fake(Object.fromEntries(OLD_FILES.map(f => [F(f), on])))
  expect(await announced($)).toEqual([false])
  await St.storeFullPct($, S, { similar_patterns: [], supports: [] }, true)
  expect(OLD_FILES.map(f => files.get(F(f)))).toEqual([on, on, on])
})

// grep-style over lib/cohort.ts: the test host gives no file access, so every exported function's own source text (Function.prototype.toString) is
// searched: no function may name a capability word as a string literal; the readers take their word from the table
test('every capability word is read through the table: no exported function of lib/cohort.ts names a word literally; files come from the table', () => {
  const table: Record<string, { file: string }> = (C as any).CAPABILITY_CONTRACTS ?? {}
  const words = [...Object.keys(table), ...OLD_WORDS]
  expect(Object.keys(table).length).toBe(9)
  for (const [name, f] of Object.entries(C)) if (typeof f === 'function') for (const w of words)
    expect([name, w, (f as any).toString().includes(`'${w}'`) || (f as any).toString().includes(`"${w}"`)]).toEqual([name, w, false])
  expect([C.VOTE_SCOPE_FILE, C.USER_MESSAGES_FILE, C.PARTIAL_TRACES_FILE, C.TASK_ANSWER_END_FILE, C.ACTION_TRIGGER_ASYNC_FILE, C.SHOW_RECEIPT_FILE, C.WEAK_REJECTION_FILE, C.REFUSED_BY_FILE, C.HIDDEN_FAILURE_FILE])
    .toEqual(['vote_scope', 'user_messages', 'partial_traces', 'task_answer_end', 'action_trigger_async', 'show_receipt', 'weak_rejection', 'refused_by', 'hidden_failure'].map(w => table[w]?.file))
  for (const [w, fn] of [['vote_scope', C.serverVoteScope], ['user_messages', C.serverUserMessages], ['partial_traces', C.serverPartialTraces], ['task_answer_end', C.serverTaskAnswerEnd],
    ['action_trigger_async', C.serverActionTriggerAsync], ['show_receipt', C.serverShowReceipt], ['weak_rejection', C.serverWeakRejection], ['refused_by', C.serverRefusedBy], ['hidden_failure', C.serverHiddenFailure]] as const)
    expect([w, fn({ supports: [w] }), fn({ supports: [] }), fn({})]).toEqual([w, true, false, undefined])
})
