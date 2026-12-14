// 8.4.10 redaction START rules (made-up values only): text behind echo / printf / tee / '<<<', inside quotes, behind a literal '\n' and in
// a diff / YAML / JSON line is judged like text at the start of a line; DSN / CONN / CONNECTION_STRING names are secret-like; a YAML
// name / value pair and the pgpass form count at every start; a URL password with a second '@' or a quote goes whole. Fixture:
// tests-fixtures/redact-starts/cases.json via ./fixtures/redact_starts_cases.ts (generated; tests/test_redact_starts.py guards the sync).
// Linear time: adversarial runs up to 256,000 chars (timing.ts). Twin: tests/test_redact_starts.py.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact, redactPass1, startSpans } from '../lib/redact.ts'
import { CASES } from './fixtures/redact_starts_cases.ts'
import { expectLinear } from './timing.ts'

const left = (o: string, s: string) => o.includes(s) || o.includes(JSON.stringify(s).slice(1, -1))
const of = (kind: string) => CASES.cases.filter((c: any) => c.kind === kind)
test('remove cases lose every secret in every position', () => {
  expect(of('remove').filter((c: any) => !('open' in c) && c.secrets.some((s: string) => left(redact(c.input), s))).map((c: any) => c.id)).toEqual([])
})
test('keep cases stay byte-identical (code reading a setting, $(...), ${VAR} with a comment, placeholders)', () => {
  expect(of('keep').filter((c: any) => !('disputed' in c) && redact(c.input) !== c.expected).map((c: any) => [c.input, redact(c.input)])).toEqual([])
})
test('disputed and open cases give the listed plugin output', () => {
  expect(CASES.cases.filter((c: any) => ('disputed' in c || 'open' in c) && redact(c.input) !== (c.expected_plugin ?? c.expected)).map((c: any) => c.id)).toEqual([])
})
test('the expected output is the fixture\'s for every remove case (the same text Python gives)', () => {
  expect(of('remove').filter((c: any) => redact(c.input) !== c.expected).map((c: any) => c.id)).toEqual([])
})
test('what 8.4.9 removes stays removed: every pass-1 label is in the final output', () => {
  const bad: string[] = []
  for (const c of CASES.cases) {
    const o = redact(c.input)
    for (const lab of new Set(redactPass1(c.input).match(/\[redacted(?::[A-Za-z0-9_.:-]*)?\]/g) ?? [])) if (!o.includes(lab)) bad.push(`${c.id}: ${lab}`)
  }
  expect(bad).toEqual([])
})
// = ADVERSARIAL in tests/test_redact_starts.py
const ADVERSARIAL = ['"', "'", 'a', 'echo ', 'echo -n ', 'printf ', '<<< ', '\\n', 'name: x\n', '- name: DB_PASSWORD\n', 'name: A_SALT\\n',
  'echo DATABASE_DSN=', '"A_SALT": ', '"A_SALT"', "'x=", 'export ', 'export A', 'a:1:b:c:', ':1:', 'x://', 'x://a', "x://a'b",
  'x://a@', "a://b'c@", 'x://"', ' \t', '-', '- ', '+', '12\t', '"echo ', '\\"', '$A', '${A}', '<a>', 'A_SALT=$', 'A_'.repeat(3) + '=',
  'A_SALT: |\n', '  A_SALT: |\n  ${X}\n', '- name: A_SALT\n  value: >-\n', 'A_SALT=os.getenv("', 'A_SALT=$(', 'x://a\\"b@',
  "\\tTRUE\\t\\tTRUE\\t1\\t\\tv", "define(\\\"A_KEY\\\",\\\"v", "define(\"A_KEY\",\"v\\\" "]
test('linear time: adversarial runs up to 256k chars', { timeoutMs: 600_000 }, () => {
  for (const unit of ADVERSARIAL) expectLinear(f => unit.repeat(Math.floor(256_000 * f / unit.length)), redact, unit)
})
// the security check's three findings on the first version (= tests/test_redact_starts.py CHECK_*)
test('security check: prefixed block scalars, lone quotes and near-references go; empty values and references stay', () => {
  const remove: string[] = ["     1\tAUTH_SALT: |\n     2\t  Qm7vXz9Lp2\n", "1\u2192AUTH_SALT: |\n2\u2192  Qm7vXz9Lp2\n", "cfg/a.yml:3:AUTH_SALT: |\ncfg/a.yml:4:  Qm7vXz9Lp2\n", "cfg/a.yml-3-AUTH_SALT: |\ncfg/a.yml-4-  Qm7vXz9Lp2\n", "3:AUTH_SALT: |\n4:  Qm7vXz9Lp2\n", "AUTH_SALT: |\nQm7vXz9Lp2\nnext: 1\n", "AUTH_SALT=\",Qm7vXz9Lp2\"", "AUTH_SALT=\")Qm7vXz9Lp2\"", "AUTH_SALT=\";Qm7vXz9Lp2", "\"AUTH_SALT\": \" Qm7vXz9Lp2\"", "AUTH_SALT=$Qm#Qm7vXz9Lp2", "AUTH_SALT=$Qm7vXz9Lp2#x", "AUTH_SALT=\"$X\"Qm7vXz9Lp2", "AUTH_SALT=$X'Qm7vXz9Lp2", "AUTH_SALT=\"${X}#Qm7vXz9Lp2\"", "AUTH_SALT='$X\"Qm7vXz9Lp2", "AUTH_SALT=$X)Qm7vXz9Lp2"]
  const keep: string[] = ["echo \"AUTH_SALT=\" >> .env", "echo \"AUTH_SALT=$AUTH_SALT\" >> .env", "printf 'AUTH_SALT=${X}'", "AUTH_SALT=\"\"", "AUTH_SALT=''  # empty", "AUTH_SALT=\"$X\" # from the vault", "AUTH_SALT=$X;", "     1\tAUTH_SALT: |\n     2\t  ${X}\n     3\tnext: 1\n"]
  expect(remove.filter(c => redact(c).includes('Qm7vXz9Lp2'))).toEqual([])
  expect(keep.filter(c => startSpans(c).length)).toEqual([])  // the start rule only; older rules hide some
})
// item 6: under a lowercase AUTH / CONN / -key / .key name, code and log prose are no value (made-up; = tests/test_redact_starts.py CODE_*)
test('code and log prose after auth / conn names stay byte-identical; real values behind them still go', () => {
  const keep: string[] = ["conn = sqlite3.connect(path)", "    self._conn = sqlite3.connect(path)", "db_conn = self.pool.acquire()", "key = item.get(\"id\")", "auth: token expired, retrying", "  12\tauth: handle expiry on refresh, then retry", "run(x, no_auth=True if x else False)", "client(url, verify_auth=verify_auth)", "conn=conn", "client(auth=auth)", "const auth = getAuth(app)", "auth: Optional[str] = None", "auth: AuthContext;", "auth: none", "if not auth: return None", "log(\"conn=%s\", conn)", "f\"auth={auth_type} ok\"", "print(\"auth: token expired\")", "start(ssh_auth_sock=/tmp/ssh-abc/agent.1)", "env SSH_AUTH_SOCK=/tmp/ssh-abc/agent.1"]
  const remove: string[] = ["echo auth=Qm7vXz9Lp2", "echo \"auth: correct horse battery\"", "password=Qm7vXz9Lp2", "DB_CONN=\"Server=db1;Password=Qm7vXz9Lp2\"", "db_conn = \"Server=db1;Pwd=Qm7vXz9Lp2\"", "conn=Qm7vXz9Lp2", "auth: Qm7vXz9Lp2", "redis_auth: Qm7vXz9Lp2", "DB_AUTH=hunterQm7vXz9Lp2", "auth = login(\"admin\", \"Qm7vXz9Lp2\")", "auth: Basic Qm7vXz9Lp2==", "tls.key: Qm7vXz9Lp2"]
  expect(keep.filter(c => redact(c) !== c).map(c => [c, redact(c)])).toEqual([])
  expect(remove.filter(c => /Qm7vXz9Lp2|horse/.test(redact(c)))).toEqual([])
})

// after a label of the older rules the rest of the line goes too (= tests/test_redact_starts.py)
const TOK = 'qm7vxz9lp2rt5yw8kb3nd6fg1hj4mc0xa'
const gone = (o: string) => [...Array(TOK.length - 5).keys()].every(i => !o.includes(TOK.slice(i, i + 6)))
test('a made-up token straddling the 500-code-point cut leaves no part behind', () => {
  const pad = (n: number) => 'ab '.repeat(200).slice(0, n)
  const cases = [
    'password: ' + pad(490) + TOK + '\nnext line\n',
    'password: hunter\n' + pad(483) + TOK + '\nnext line\n',
    'password: -----BEGIN PRIVATE KEY-----\nMIIBmadeup\n-----END PRIVATE KEY----- ' + TOK + '\n',
    'password: |\n' + pad(490) + TOK + '\n',
    'password: "hunter\n' + pad(483) + TOK + '"\n',
  ]
  expect(cases.filter(c => !gone(redact(c)))).toEqual([])
})
// each exemption has to prove the whole rest of the line harmless (= tests/test_redact_starts.py WHOLE_LINE)
test('a code or prose prefix does not release what follows it on the line', () => {
  const remove: string[] = ["auth: Optional[str] = \"Qm7vXz9Lp2\"", "conn = get(x) or \"Qm7vXz9Lp2\"", "auth = getAuth(app), extra=\"Qm7vXz9Lp2\"", "auth: Optional[str] = Qm7vXz9Lp2", "conn: Qm7vXz.Lp2RtYw", "conn=Qm7vXz9.Lp2Rt5", "auth=abc.Qm7vXz9Lp2", "access-key: correct.horse", "tls.key: correct horse battery", "my-key=correct horse battery", "auth: correct horse \"battery\"", "auth: token expired, retrying \"Qm7vXz9Lp2\"", "auth: none, Qm7vXz9Lp2", "log(\"conn=%s\", \"Qm7vXz9Lp2\")", "auth: None # Qm7vXz9Lp2", "conn = connect(host) Qm7vXz9Lp2", "auth: handle expiry' Qm7vXz9Lp2", "auth=auth Qm7vXz9Lp2", "x.key = item.value horse", "tee -a .env <<< \"redis_auth=Summer.Rain24\"", "printf '%s\\n' 'db_conn=correct.horse'", "x = \"redis_auth=Summer.Rain\"", "db_conn = Summer.Rain", "echo redis_auth=getRain()", "printf '%s' 'auth=Rain()'"]
  expect(remove.filter(c => /Qm7vXz|Lp2Rt|horse|battery|Rain/.test(redact(c)))).toEqual([])
})
// 8.4.10 leaks: cookie-jar / define() lines inside a JSON string, several words after a piped 'auth:', NAME behind tee; and an empty
// quoted assignment followed by a redirect loses nothing (= tests/test_redact_starts.py LEAK_*)
test('escaped file formats and piped names lose their values; an empty quoted assignment before a redirect stays', () => {
  const remove: [string, string][] = [["{\"content\": \".example.com\\tTRUE\\t/\\tTRUE\\t1893456000\\tsession\\tqm7vxz9lp2\\n\"}", "qm7vxz9lp2"], ["{\"content\": \"#HttpOnly_.example.org\\tFALSE\\t/app\\tFALSE\\t0\\tsid\\tqm7vxz9lp2\"}", "qm7vxz9lp2"], ["{\"content\": \"define( \\\"DB_PASSWORD\\\" , \\\"qm7vxz9lp2\\\" );\"}", "qm7vxz9lp2"], ["echo auth: correct horse battery", "horse"], ["x && echo -n auth: correct horse battery >> f", "horse"], ["echo \"auth: correct horse battery\"", "horse"], ["foo; printf auth: correct horse battery", "horse"], ["ls | tee auth: correct horse battery", "horse"], ["cat x | tee -a AUTH_SALT=qm7vxz9lp2", "qm7vxz9lp2"], ["ls | tee MY_SALT: qm7vxz9lp2", "qm7vxz9lp2"], ["a && echo AUTH_SALT=qm7vxz9lp2 >> f", "qm7vxz9lp2"], ["a && printf MY_SALT: qm7vxz9lp2", "qm7vxz9lp2"], ["echo \"AUTH_SALT=\">qm7vxz9lp2\" x", "qm7vxz9lp2"]]
  const keep: string[] = ["echo \"AUTH_SALT=\" >> \"$F\"", "echo \"AUTH_SALT=\" >> \"$F\"; echo done", "printf 'MY_SALT=' | tee \"$F\""]
  expect(remove.filter(([c, s]) => redact(c).includes(s)).map(([c]) => [c, redact(c)])).toEqual([])
  expect(keep.filter(c => redact(c) !== c).map(c => [c, redact(c)])).toEqual([])
})
// review of the escaped file formats (= tests/test_redact_starts.py ESC_*)
test('escaped quotes, double-escaped tabs and mixed quotes leave no part of a cookie or define() value', () => {
  const remove: string[] = ["{\"c\": \".example.com\\tTRUE\\t/\\tTRUE\\t1893456000\\tsid\\tab\\\"qm7vxz9lp2\"}", "{\"c\": \"{\\\"d\\\": \\\".example.com\\\\tTRUE\\\\t/\\\\tTRUE\\\\t1893456000\\\\tsid\\\\tqm7vxz9lp2\\\"}\"}", "{\"c\": \"{\\\"d\\\": \\\".example.com\\\\tTRUE\\\\t/\\\\tTRUE\\\\t1893456000\\\\tsid\\\\tab\\\\\\\"qm7vxz9lp2\\\"}\"}", "{\"c\": \"define('DB_PASSWORD', \\\"qm7vxz9lp2\\\");\"}", "{\"c\": \"define(\\\"DB_PASSWORD\\\", 'qm7vxz9lp2');\"}", "{\"c\": \"define(\\\"DB_PASSWORD\\\", \\\"ab\\\\\\\"qm7vxz9lp2\\\");\"}", "{\"c\": \"{\\\"d\\\": \\\"define(\\\\\\\"DB_PASSWORD\\\\\\\", \\\\\\\"ab\\\\\\\\\\\\\\\"qm7vxz9lp2\\\\\\\");\\\"}\"}", "define('DB_PASSWORD', \"ab'qm7vxz9lp2\");", "define(\"DB_PASSWORD\", \"ab\\\"qm7vxz9lp2\");"]
  expect(remove.filter(c => redact(c).includes('qm7vxz9lp2')).map(c => [c, redact(c)])).toEqual([])
})
// '\b' fails right behind an escaped line break or tab inside a JSON string (= tests/test_redact_starts.py BOUNDARY)
test('define() and echo / tee behind an escaped newline or tab are still found', () => {
  const remove: string[] = ["{\"c\": \"x\\ndefine(\\\"DB_PASSWORD\\\", \\\"qm7vxz9lp2\\\");\"}", "{\"c\": \"x\\r\\ndefine(\\\"DB_PASSWORD\\\", \\\"qm7vxz9lp2\\\");\"}", "{\"c\": \"x\\tdefine(\\\"DB_PASSWORD\\\", \\\"qm7vxz9lp2\\\");\"}", "{\"d\": \"{\\\"c\\\": \\\"x\\\\ndefine(\\\\\\\"DB_PASSWORD\\\\\\\", \\\\\\\"qm7vxz9lp2\\\\\\\");\\\"}\"}", "{\"c\": \"define(\\\"A_KEY\\\", \\\"qm7vxz9lp2\\\");\\ndefine(\\\"B_SECRET\\\", \\\"qm7vxz9lp2\\\");\\r\\n\\tdefine(\\\"C_TOKEN\\\", \\\"qm7vxz9lp2\\\");\"}", "{\"c\": \"x\\necho auth: correct horse battery\"}", "{\"c\": \"x\\techo auth: correct horse battery\"}", "{\"c\": \"x\\ntee -a AUTH_SALT=qm7vxz9lp2\"}", "{\"c\": \"x\\necho \\\"db_conn = get_qm7vxz9lp2(x)\\\"\"}", "{\"c\": \"x\\necho auth=qm7vxz9lp2(x)\"}"]
  expect(remove.filter(c => /qm7vxz9lp2|horse/.test(redact(c))).map(c => [c, redact(c)])).toEqual([])
})
