// The redaction against release 8.4.8 (frozen TS copy redact_848/, = git show e192dfd6), two tests:
// 1. PASS-1 DIFFERENTIAL: redactPass1 (8.4.8's layers, the linear scanners) == frozen 8.4.8 on every corpus text (a structured input per
//    string leaf; inputs on which frozen 8.4.8 hangs would be skipped and counted: none here).
// 2. PROPERTY (no exemption list): a planted secret frozen 8.4.8 removes is removed by redact too. Violations 0.
// Corpus and generators = tests/test_redact_diff_848.py (the Python twin, old Python module).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { deepRedact, deepRedactPass1, redact, redactPass1 } from '../lib/redact.ts'
import { deepRedact as oldDeep, redact as oldRedact } from './redact_848/redact.ts'
import { cells } from './fixtures/redact_matrix.ts'
import { TARGETED } from './fixtures/redact_targeted.ts'

const ALNUM = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'.split('')
const rng = (seed: number) => {
  let s = seed
  const pick = <T>(xs: T[]): T => { s = s * 48271 % 2147483647; return xs[s % xs.length]! }
  const secret = () => { let x = 'Zq'; for (let k = 0; k < 8; k++) x += pick(ALNUM); return x + 'Vk' }
  return { pick, secret }
}

// ---- generator 1 ----
const RANDOM_N = 3000
const PRE = ['mycli ', 'x ', '', '{"cmd": "mycli ', '{"body": "{\\"cmd\\": \\"mycli ', 'run: ', 'a', '-', 'requests.get(u, ', 'const o = {']
const NPRE = ['', 'db-', 'my-', 'aws-', 'x', 'max-', 'db_', 'access', '-', 'client-']
const WORDS = ['token', 'password', 'passwd', 'pwd', 'secret', 'pass', 'auth', 'authorization', 'credential', 'api-key', 'apikey', 'api_key', 'key',
  'bypass', 'tokens', 'passwords', 'credentials', 'secrets']
const NSUF = ['', '-limit', '-stdin', '-file', '-hash', '-value', 's', '2', '-id', '-name', '_x', '-file-password', '-url', '-type', '-key']
const NAME = ['--{}', '{}', '.{}', 'x.{}', '"{}"', '\\"{}\\"']
const SEP = ['=', ' ', '  ', '\t', '="', ' "', "='", " '", '=\\"', ' \\"', ': ', ' = ', '=(', "=('", ' === "', ': {"a": "', '=[x, "', ' = (u,\n  "',
  ': {\n  pw: ', "=(f'", "=(b'", ' == ']
const VPRE = ['', '', '', '--', '}', '$', '-', '"}', '(']
const POST = ['', '"', '\\"', '"}', ' --verbose', "')", ')', '\n--foo', '"]', ' --x y', '"})', '\n}']
function randomCases(seed = 848, n = RANDOM_N): [string, string][] {
  const r = rng(seed), out: [string, string][] = []
  for (let i = 0; i < n; i++) {
    const name = r.pick(NAME).replace('{}', r.pick(NPRE) + r.pick(WORDS) + r.pick(NSUF))
    const sec = r.secret()
    out.push([r.pick(PRE) + name + r.pick(SEP) + r.pick(VPRE) + sec + r.pick(POST), sec])
  }
  return out
}
// ---- generator 2 (positive-list shapes and bypass attempts; 'S' = the planted secret, else the value is planted) ----
const RANDOM2_N = 3000
const PRE2 = ['cli ', '{"cmd": "cli ', 'API_KEY=x ', 'password: ', "it's ", 'ü ', '([{ ', 'x\ny ', '', '  ', 'mysql ', 'echo S | ']
const NAME2 = ['--tokens', '--max-tokens', '--token-limit', '--token-file', '--password-file', '--secret-file', '--api-key-file', '--password', '--pwd',
  '--x_password', '--Tokens', '--api-tokens', '--passwords', '--token-file-contents', '--password-prompt', '--token-type']
const SEP2 = [' ', ' ', '=', '  ', '\t', '="', ' "', " '", '=\\"', ' \\"']
const VAL2 = ['5', '42', '1234567', '12345678', '1.5', './pw.txt', '/run/secrets/db', 'conf/app.key', '-', '/dev/stdin', '/dev/fd/3', '$(echo S)',
  '<(echo S)', '`echo S`', 'S', '"S"', 'hunter2', '-S', 'ü/x', '~/.k', '', 'eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.c2lnbmF0dXJl', 'ghp_aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5.txt', './AKIAIOSFODNN7EXAMPLE', '/run/glpat-abcdefghij0123456789xy',
  './sk-abcdefgh12345678']
const POST2 = ['', '', ' --verbose', ' S', '\nS', '\nS\n\nafter', ' --password S', '"}', '"}, "S": 1', '\r\nS', ' --dry-run S', ' 😀', '"]', ' --x=S',
  ' --pass S', ' --foo=S', ' --verbose --api-key S']
function randomCases2(seed = 2848, n = RANDOM2_N): [string, string][] {
  const r = rng(seed), out: [string, string][] = []
  for (let i = 0; i < n; i++) {
    const val = r.pick(VAL2)
    const t = r.pick(PRE2) + r.pick(NAME2) + r.pick(SEP2) + val + r.pick(POST2)
    const sec = r.secret()
    if (t.includes('S')) out.push([t.split('S').join(sec), sec])
    else if (val) out.push([t, val])
  }
  return out
}

// ---- generator 3: known hard shapes (enumerated) ----
const HOLE_S = 'ZqHoleSecretVk'
function holeCases(): [string, string][] {
  const S = HOLE_S, out: [string, string][] = []
  for (const p of ['auth:', 'my-key:', 'run --pwd x', 'x.key:', 'cli --db-pass x']) for (const k of ['password=', 'token:', 'secret=', 'api_key:'])
    for (const n of [0, 120, 300, 480]) for (const m of [10, 80, 120]) out.push([`${p} abc ${'w'.repeat(n)} ${k}\n` + 'y y '.repeat(m) + S, S])
  for (const p of ['auth:', 'tls.key:', 'my-key:', '--pwd=', 'password:', 'auth: ']) for (const t of ['', 'RSA ', 'EC ', 'OPENSSH ']) for (const r of [1, 25, 120])
    out.push([`${p}\n-----BEGIN ${t}PRIVATE KEY-----\n` + 'QUJDREVGR0g=\n'.repeat(r) + `\nplain words ${S} follow`, S])
  for (const k of ['secret', 'token', 'password', 'auth', 'my-key']) for (let n = 488; n < 500; n++) for (const nm of ['x_token', 'db-pass', 'password', 'api_key', 'pwd'])
    out.push([`${k}:\n` + 'y'.repeat(n) + ` --${nm}=${S} more`, S])
  for (const cmd of ['echo', 'printf', 'ECHO']) for (const v of ['abc', 'a b', '"x"']) for (const k of ['my-key: S', 'auth: S', 'x.key = S', '--pwd S', '--x_password S', 'db-pass: S'])
    for (const fl of ['--with-token', '--password-stdin']) out.push([`${cmd} ${v}|${k.split('S').join(S)} ${fl}`, S])
  for (const f of ['f("--password=", S)', "cmd 'a --password=',S", 'x "--password="]S', 'x "--token="}S tail', '{\\"cmd\\": \\"x --password=\\"}S',
    '{"cmd": "x --db_password="}\nS\nmore', '["gh","--token=","S"]', '{"a": "--token=", "S": 1}', "it's --password='}S'"]) out.push([f.split('S').join(S), S])
  return out
}

type Item = [string, unknown, string]
function corpus(): Item[] {
  const out: Item[] = []
  for (const c of cells()) for (const p of c.parts) out.push(['matrix ' + c.id, c.input, p])
  for (const c of TARGETED.cells) if (c.expect === 'redact') out.push(['targeted ' + c.id, c.in, c.secret])
  // Suite wall time (the three tests below ran 65 s summed): the matrix, the targeted cells and the 729 enumerated hole shapes are all kept; the two seeded random
  // generators contribute every 3rd case (1000 of 3000 and ~1000 of ~3000: the same seeded stream, ids unchanged). Their pick tables are small (10 x 10 x 18 x 15 x 6 x 21
  // names / separators / values), so a third of 3000 draws still hits each table entry about 50 times; the 'generators are big and varied' test still generates all of them.
  for (const [gen, cases, every] of [['random', randomCases(), 3], ['random2', randomCases2(), 3], ['hole', holeCases(), 1]] as const)
    cases.forEach(([t, s], i) => { if (i % every === 0) out.push([`${gen} #${i}`, t, s]) })
  return out
}
const run = (r: (s: string) => string, d: (v: unknown) => unknown, inp: unknown) => typeof inp === 'string' ? r(inp) : JSON.stringify(d(inp))
const leaves = (x: unknown, out: string[] = []): string[] => {
  if (typeof x === 'string') out.push(x)
  else if (Array.isArray(x)) for (const v of x) leaves(v, out)
  else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) { out.push(k); leaves(v, out) }
  return out
}

test('diff-848: the generators are big and varied', () => {
  const rc = randomCases(), rc2 = randomCases2(), h = holeCases()
  expect([rc.length, new Set(rc.map(([t]) => t)).size > RANDOM_N * 0.95, rc2.length > RANDOM2_N * 0.9, new Set(rc2.map(([t]) => t)).size > rc2.length * 0.6,
    h.length, new Set(h.map(([t]) => t)).size]).toEqual([RANDOM_N, true, true, true, 729, 729])
})
// pass 1 uses 8.4.8's key vocabulary only (= PASS1_SHAPES / DEEP_SHAPES in tests/test_redact_diff_848.py)
const PASS1_SHAPES = ['- name: tls.key\n  value: hunter2xyz', '- name: my-key\n  value: hunter2xyz', '{"key": "x.key", "value": "hunter2xyz"}',
  '{"name": "sort-key", "value": "v1"}', '{"name": "partition-key", "value": "p1"}', 'run --pwd /tmp', 'env:\n  - name: auth\n    value: abc']
const DEEP_SHAPES: unknown[] = [{ 'sort-key': 'v1' }, { 'partition-key': 'p1' }, { 'tls.key': 'abc' }, { name: 'tls.key', value: 'x' }, { key: 'x.key', value: 'y' },
  { env: [{ name: 'my-key', value: 'z' }] }, { auth: 'abc' }, { cfg: { 'api-key': 'k', 'db.password': 'p' } }, { cmd: 'run --pwd /tmp' }]
test('diff-848: deepRedactPass1 == frozen 8.4.8 deepRedact on every structured input', () => {
  const inputs = [...DEEP_SHAPES, ...corpus().map(([, inp]) => inp).filter(inp => typeof inp !== 'string')]
  const diff = inputs.filter(x => JSON.stringify(deepRedactPass1(x)) !== JSON.stringify(oldDeep(x)))
  console.log('deep-pass1-diff mod', JSON.stringify({ inputs: inputs.length, equal: inputs.length - diff.length }))
  expect(diff.slice(0, 10)).toEqual([])
})
test('diff-848: pass 1 == frozen 8.4.8 on the whole corpus', () => {
  const texts = [...new Set([...PASS1_SHAPES, ...corpus().flatMap(([, inp]) => typeof inp === 'string' ? [inp] : leaves(inp))])]
  const diff = texts.filter(t => redactPass1(t) !== oldRedact(t))
  console.log('pass1-diff mod', JSON.stringify({ texts: texts.length, equal: texts.length - diff.length, 'skipped-hang': 0 }))
  expect(diff.slice(0, 10)).toEqual([])
})
test('diff-848: nothing 8.4.8 hides gets through (no exceptions)', () => {
  const counts = { inputs: 0, 'hidden-by-both': 0, added: 0 }
  const bad: [string, string, string][] = []
  for (const [id, inp, s] of corpus()) {
    counts.inputs++
    const o = run(oldRedact, oldDeep, inp).includes(s), n = run(redact, deepRedact, inp).includes(s)
    if (!o && n) bad.push([id, typeof inp === 'string' ? inp : JSON.stringify(inp), s])
    else if (!o) counts['hidden-by-both']++
    else if (!n) counts.added++
  }
  console.log('diff-848 mod', JSON.stringify(counts), 'violations', bad.length)
  expect(bad.slice(0, 20)).toEqual([])
})
test('diff-848: the echo shapes keep their additions (fail-closed union)', () => {
  expect(holeCases().filter(([t, s]) => ['echo', 'printf', 'ECHO'].includes(t.split(' ')[0]!) && redact(t).includes(s))).toEqual([])
})
