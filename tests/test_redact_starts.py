"""8.4.10 redaction START rules (made-up values only). Text behind echo / printf / tee / '<<<', inside quotes, behind a literal '\\n' and
in a diff / YAML / JSON line is judged by the same name and value rules as text at the start of a line; DSN / CONN / CONNECTION_STRING
names are secret-like; a YAML name / value pair and the pgpass form count at every start; a URL password with a second '@' or a quote
goes whole. Fixture: plugins/ace/tests-fixtures/redact-starts/cases.json (shared with mod/tests/redact_starts.test.ts through the
generated fixtures/redact_starts_cases.ts; the server team can use the same file). Linear time: 256,000 adversarial chars, the limit
relative to half the size on the same machine. Twin: mod/tests/redact_starts.test.ts."""
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "plugins" / "ace" / "shared-hooks" / "utils"))
import redact as rd  # noqa: E402

FIX = ROOT / "plugins" / "ace" / "tests-fixtures" / "redact-starts" / "cases.json"
TS_FIX = ROOT / "plugins" / "ace" / "mod" / "tests" / "fixtures" / "redact_starts_cases.ts"
CASES = json.loads(FIX.read_text())


def _left(out, secret):
    return secret in out or json.dumps(secret)[1:-1] in out


def _of(kind):
    return [c for c in CASES["cases"] if c["kind"] == kind]


def test_remove_cases_lose_every_secret_in_every_position():
    bad = [c["id"] for c in _of("remove") if "open" not in c and any(_left(rd.redact(c["input"]), s) for s in c["secrets"])]
    assert bad == [], (len(bad), bad[:40])


def test_keep_cases_stay_byte_identical():
    """Ordinary code and prose, reading a setting in code, $(...), ${VAR} (with a comment), placeholders."""
    bad = [(c["input"], rd.redact(c["input"])) for c in _of("keep") if "disputed" not in c and rd.redact(c["input"]) != c["expected"]]
    assert bad == [], bad


def test_disputed_and_open_cases_give_the_listed_plugin_output():
    bad = [c["id"] for c in CASES["cases"] if ("disputed" in c or "open" in c) and rd.redact(c["input"]) != c.get("expected_plugin", c.get("expected"))]
    assert bad == [], bad


def test_expected_output_is_the_fixture_s_for_every_remove_case():
    """The fixture's expected output (the same file the mod test runs): TS and Python give the same text."""
    bad = [c["id"] for c in _of("remove") if rd.redact(c["input"]) != c.get("expected")]
    assert bad == [], (len(bad), bad[:20])


def test_what_8_4_9_removes_stays_removed():
    """Pass 1 is untouched: every label of 8.4.8 / 8.4.9's output is in the final output (union, no exemptions)."""
    for c in CASES["cases"]:
        o1, o = rd.redact_pass1(c["input"]), rd.redact(c["input"])
        for lab in set(rd._LABEL.findall(o1)) - {" [redacted] |"}:
            assert lab in o, (c["id"], lab)


def test_mod_fixture_copy_is_in_sync():
    head = "export const CASES: any = "
    text = TS_FIX.read_text()
    assert json.loads(text[text.index(head) + len(head):].rstrip().rstrip(";")) == CASES


# Linear time: adversarial runs for the START scan (quotes, echos, '\n' escapes, name: lines, URL tokens, pgpass-like fields). The time at
# 256,000 chars divided by the time at 128,000 chars (same test, same machine) stays < 2.6 (linear ~2, quadratic ~4).
ADVERSARIAL = ['"', "'", 'a', 'echo ', 'echo -n ', 'printf ', '<<< ', '\\n', 'name: x\n', '- name: DB_PASSWORD\n', 'name: A_SALT\\n',
               'echo DATABASE_DSN=', '"A_SALT": ', '"A_SALT"', "'x=", 'export ', 'export A', 'a:1:b:c:', ':1:', 'x://', 'x://a', "x://a'b",
               'x://a@', "a://b'c@", 'x://"', ' \t', '-', '- ', '+', '12\t', '"echo ', '\\"', '$A', '${A}', '<a>', 'A_SALT=$', 'A_' * 3 + '=',
               'A_SALT: |\n', '  A_SALT: |\n  ${X}\n', '- name: A_SALT\n  value: >-\n', 'A_SALT=os.getenv("', 'A_SALT=$(', 'x://a\\"b@',
               '\\tTRUE\\t\\tTRUE\\t1\\t\\tv', 'define(\\"A_KEY\\",\\"v', 'define("A_KEY","v\\" ']


def _time(t):
    t0 = time.process_time()
    rd.redact(t)
    return time.process_time() - t0


def test_linear_time_256k_relative_to_half_size():
    bad = []
    for unit in ADVERSARIAL:
        a, b = unit * (128_000 // len(unit)), unit * (256_000 // len(unit))
        half = full = float("inf")
        for _ in range(5):  # the minimum of each over up to five rounds: a load spike is not a slow rule
            half, full = min(half, _time(a)), min(full, _time(b))
            if full / max(half, 0.004) < 2.6:
                break
        else:
            bad.append((unit, round(half, 4), round(full, 4)))
    assert bad == [], bad


# the security check's three findings on the first version (made-up values only)
CHECK_REMOVE = [
    "     1\tAUTH_SALT: |\n     2\t  Qm7vXz9Lp2\n", "1\u2192AUTH_SALT: |\n2\u2192  Qm7vXz9Lp2\n", "cfg/a.yml:3:AUTH_SALT: |\ncfg/a.yml:4:  Qm7vXz9Lp2\n",
    "cfg/a.yml-3-AUTH_SALT: |\ncfg/a.yml-4-  Qm7vXz9Lp2\n", "3:AUTH_SALT: |\n4:  Qm7vXz9Lp2\n", "AUTH_SALT: |\nQm7vXz9Lp2\nnext: 1\n",
    'AUTH_SALT=",Qm7vXz9Lp2"', 'AUTH_SALT=")Qm7vXz9Lp2"', 'AUTH_SALT=";Qm7vXz9Lp2', '"AUTH_SALT": " Qm7vXz9Lp2"',
    "AUTH_SALT=$Qm#Qm7vXz9Lp2", "AUTH_SALT=$Qm7vXz9Lp2#x", 'AUTH_SALT="$X"Qm7vXz9Lp2', "AUTH_SALT=$X'Qm7vXz9Lp2", 'AUTH_SALT="${X}#Qm7vXz9Lp2"',
    "AUTH_SALT='$X\"Qm7vXz9Lp2", "AUTH_SALT=$X)Qm7vXz9Lp2",
]
CHECK_KEEP = ['echo "AUTH_SALT=" >> .env', 'echo "AUTH_SALT=$AUTH_SALT" >> .env', "printf 'AUTH_SALT=${X}'", 'AUTH_SALT=""', "AUTH_SALT=''  # empty",
              'AUTH_SALT="$X" # from the vault', "AUTH_SALT=$X;", '     1\tAUTH_SALT: |\n     2\t  ${X}\n     3\tnext: 1\n']


def test_security_check_findings():
    leaks = [c for c in CHECK_REMOVE if "Qm7vXz9Lp2" in rd.redact(c)]
    assert leaks == [], leaks
    changed = [(c, rd._start_spans(c)) for c in CHECK_KEEP if rd._start_spans(c)]  # the start rule only; older rules hide some
    assert changed == [], changed


# item 6: under a lowercase AUTH / CONN / -key / .key name, code and log prose are no value (= mod redact_starts.test.ts)
CODE_KEEP = ['conn = sqlite3.connect(path)', '    self._conn = sqlite3.connect(path)', 'db_conn = self.pool.acquire()', 'key = item.get("id")', 'auth: token expired, retrying', '  12\tauth: handle expiry on refresh, then retry', 'run(x, no_auth=True if x else False)', 'client(url, verify_auth=verify_auth)', 'conn=conn', 'client(auth=auth)', 'const auth = getAuth(app)', 'auth: Optional[str] = None', 'auth: AuthContext;', 'auth: none', 'if not auth: return None', 'log("conn=%s", conn)', 'f"auth={auth_type} ok"', 'print("auth: token expired")', 'start(ssh_auth_sock=/tmp/ssh-abc/agent.1)', 'env SSH_AUTH_SOCK=/tmp/ssh-abc/agent.1']
CODE_REMOVE = ['echo auth=Qm7vXz9Lp2', 'echo "auth: correct horse battery"', 'password=Qm7vXz9Lp2', 'DB_CONN="Server=db1;Password=Qm7vXz9Lp2"', 'db_conn = "Server=db1;Pwd=Qm7vXz9Lp2"', 'conn=Qm7vXz9Lp2', 'auth: Qm7vXz9Lp2', 'redis_auth: Qm7vXz9Lp2', 'DB_AUTH=hunterQm7vXz9Lp2', 'auth = login("admin", "Qm7vXz9Lp2")', 'auth: Basic Qm7vXz9Lp2==', 'tls.key: Qm7vXz9Lp2']


def test_code_and_log_prose_after_auth_and_conn_names_stay():
    assert [(c, rd.redact(c)) for c in CODE_KEEP if rd.redact(c) != c] == []
    assert [c for c in CODE_REMOVE if 'Qm7vXz9Lp2' in rd.redact(c) or 'horse' in rd.redact(c)] == []


# the older rules' cut (= mod redact_starts.test.ts): made-up token across the 500-code-point cut
TOK = 'qm7vxz9lp2rt5yw8kb3nd6fg1hj4mc0xa'


def _gone(o):
    return all(TOK[i:i + 6] not in o for i in range(len(TOK) - 5))


def test_a_token_straddling_the_cut_leaves_no_part_behind():
    pad = lambda n: ('ab ' * 200)[:n]
    cases = ['password: ' + pad(490) + TOK + '\nnext line\n',
             'password: hunter\n' + pad(483) + TOK + '\nnext line\n',
             'password: -----BEGIN PRIVATE KEY-----\nMIIBmadeup\n-----END PRIVATE KEY----- ' + TOK + '\n',
             'password: |\n' + pad(490) + TOK + '\n',
             'password: "hunter\n' + pad(483) + TOK + '"\n']
    assert [c for c in cases if not _gone(rd.redact(c))] == []


# each exemption has to prove the whole rest of the line harmless (= mod redact_starts.test.ts)
WHOLE_LINE = ['auth: Optional[str] = "Qm7vXz9Lp2"', 'conn = get(x) or "Qm7vXz9Lp2"', 'auth = getAuth(app), extra="Qm7vXz9Lp2"', 'auth: Optional[str] = Qm7vXz9Lp2', 'conn: Qm7vXz.Lp2RtYw', 'conn=Qm7vXz9.Lp2Rt5', 'auth=abc.Qm7vXz9Lp2', 'access-key: correct.horse', 'tls.key: correct horse battery', 'my-key=correct horse battery', 'auth: correct horse "battery"', 'auth: token expired, retrying "Qm7vXz9Lp2"', 'auth: none, Qm7vXz9Lp2', 'log("conn=%s", "Qm7vXz9Lp2")', 'auth: None # Qm7vXz9Lp2', 'conn = connect(host) Qm7vXz9Lp2', "auth: handle expiry' Qm7vXz9Lp2", 'auth=auth Qm7vXz9Lp2', 'x.key = item.value horse', 'tee -a .env <<< "redis_auth=Summer.Rain24"', "printf '%s\\n' 'db_conn=correct.horse'", 'x = "redis_auth=Summer.Rain"', 'db_conn = Summer.Rain', 'echo redis_auth=getRain()', "printf '%s' 'auth=Rain()'"]


def test_a_code_or_prose_prefix_does_not_release_what_follows():
    assert [(c, rd.redact(c)) for c in WHOLE_LINE if any(x in rd.redact(c) for x in ('Qm7vXz', 'Lp2Rt', 'horse', 'battery', 'Rain'))] == []


# 8.4.10 leaks and one over-redaction (= mod redact_starts.test.ts)
LEAK_REMOVE = [('{"content": ".example.com\\tTRUE\\t/\\tTRUE\\t1893456000\\tsession\\tqm7vxz9lp2\\n"}', 'qm7vxz9lp2'), ('{"content": "#HttpOnly_.example.org\\tFALSE\\t/app\\tFALSE\\t0\\tsid\\tqm7vxz9lp2"}', 'qm7vxz9lp2'), ('{"content": "define( \\"DB_PASSWORD\\" , \\"qm7vxz9lp2\\" );"}', 'qm7vxz9lp2'), ('echo auth: correct horse battery', 'horse'), ('x && echo -n auth: correct horse battery >> f', 'horse'), ('echo "auth: correct horse battery"', 'horse'), ('foo; printf auth: correct horse battery', 'horse'), ('ls | tee auth: correct horse battery', 'horse'), ('cat x | tee -a AUTH_SALT=qm7vxz9lp2', 'qm7vxz9lp2'), ('ls | tee MY_SALT: qm7vxz9lp2', 'qm7vxz9lp2'), ('a && echo AUTH_SALT=qm7vxz9lp2 >> f', 'qm7vxz9lp2'), ('a && printf MY_SALT: qm7vxz9lp2', 'qm7vxz9lp2'), ('echo "AUTH_SALT=">qm7vxz9lp2" x', 'qm7vxz9lp2')]
LEAK_KEEP = ['echo "AUTH_SALT=" >> "$F"', 'echo "AUTH_SALT=" >> "$F"; echo done', 'printf \'MY_SALT=\' | tee "$F"']


def test_escaped_file_formats_and_piped_names_lose_their_values():
    assert [(c, rd.redact(c)) for c, s in LEAK_REMOVE if s in rd.redact(c)] == []


def test_an_empty_quoted_assignment_before_a_redirect_stays():
    assert [(c, rd.redact(c)) for c in LEAK_KEEP if rd.redact(c) != c] == []


# review of the escaped file formats (= mod redact_starts.test.ts)
ESC_REMOVE = ['{"c": ".example.com\\tTRUE\\t/\\tTRUE\\t1893456000\\tsid\\tab\\"qm7vxz9lp2"}', '{"c": "{\\"d\\": \\".example.com\\\\tTRUE\\\\t/\\\\tTRUE\\\\t1893456000\\\\tsid\\\\tqm7vxz9lp2\\"}"}', '{"c": "{\\"d\\": \\".example.com\\\\tTRUE\\\\t/\\\\tTRUE\\\\t1893456000\\\\tsid\\\\tab\\\\\\"qm7vxz9lp2\\"}"}', '{"c": "define(\'DB_PASSWORD\', \\"qm7vxz9lp2\\");"}', '{"c": "define(\\"DB_PASSWORD\\", \'qm7vxz9lp2\');"}', '{"c": "define(\\"DB_PASSWORD\\", \\"ab\\\\\\"qm7vxz9lp2\\");"}', '{"c": "{\\"d\\": \\"define(\\\\\\"DB_PASSWORD\\\\\\", \\\\\\"ab\\\\\\\\\\\\\\"qm7vxz9lp2\\\\\\");\\"}"}', 'define(\'DB_PASSWORD\', "ab\'qm7vxz9lp2");', 'define("DB_PASSWORD", "ab\\"qm7vxz9lp2");']


def test_escaped_quotes_double_escaped_tabs_and_mixed_quotes_leave_no_value():
    assert [(c, rd.redact(c)) for c in ESC_REMOVE if 'qm7vxz9lp2' in rd.redact(c)] == []


# '\\b' fails right behind an escaped line break or tab inside a JSON string (= mod redact_starts.test.ts)
BOUNDARY = ['{"c": "x\\ndefine(\\"DB_PASSWORD\\", \\"qm7vxz9lp2\\");"}', '{"c": "x\\r\\ndefine(\\"DB_PASSWORD\\", \\"qm7vxz9lp2\\");"}', '{"c": "x\\tdefine(\\"DB_PASSWORD\\", \\"qm7vxz9lp2\\");"}', '{"d": "{\\"c\\": \\"x\\\\ndefine(\\\\\\"DB_PASSWORD\\\\\\", \\\\\\"qm7vxz9lp2\\\\\\");\\"}"}', '{"c": "define(\\"A_KEY\\", \\"qm7vxz9lp2\\");\\ndefine(\\"B_SECRET\\", \\"qm7vxz9lp2\\");\\r\\n\\tdefine(\\"C_TOKEN\\", \\"qm7vxz9lp2\\");"}', '{"c": "x\\necho auth: correct horse battery"}', '{"c": "x\\techo auth: correct horse battery"}', '{"c": "x\\ntee -a AUTH_SALT=qm7vxz9lp2"}', '{"c": "x\\necho \\"db_conn = get_qm7vxz9lp2(x)\\""}', '{"c": "x\\necho auth=qm7vxz9lp2(x)"}']


def test_define_and_echo_behind_an_escaped_newline_or_tab_are_found():
    assert [(c, rd.redact(c)) for c in BOUNDARY if 'qm7vxz9lp2' in rd.redact(c) or 'horse' in rd.redact(c)] == []
