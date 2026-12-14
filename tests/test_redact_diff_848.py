"""The redaction against release 8.4.8 (frozen copy tests/fixtures/redact-base-e192dfd6/redact.py), two tests:
1. PASS-1 DIFFERENTIAL: redact_pass1 (8.4.8's layers, the linear scanners) == frozen 8.4.8 on every input of the corpus (string inputs;
   a structured input per string leaf). Inputs on which frozen 8.4.8 itself hangs would be skipped and counted (none in this corpus).
2. PROPERTY (no exemption list): for every input, a planted secret that frozen 8.4.8 removes is removed by redact too. Violations 0.
Corpus: every matrix cell, every targeted 'redact' cell, generator 1 (flag / key names x separators x values), generator 2 (formerly
positive-list shapes, stdin / substitution values, known token formats, quotes, brackets, newlines, unicode) and generator 3 (the shapes
of earlier failure analysis: block windows after an earlier bare auth / .key / --pwd, truncated PEM after an empty-value key, a 500-code-point
block cut inside '--NAME=', the valueless-flag-before-a-quote forms). Same generators (MINSTD) as mod/tests/redact_diff_848.test.ts."""
import importlib.util
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tests"))
import test_redact_matrix as mx  # noqa: E402

_spec = importlib.util.spec_from_file_location("redact_848", ROOT / "tests" / "fixtures" / "redact-base-e192dfd6" / "redact.py")
old = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(old)
new = mx.rd

ALNUM = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'


class _Rng:
    def __init__(self, seed):
        self.s = seed

    def pick(self, xs):
        self.s = self.s * 48271 % 2147483647
        return xs[self.s % len(xs)]

    def secret(self):
        return 'Zq' + ''.join(self.pick(ALNUM) for _ in range(8)) + 'Vk'


# ---- generator 1 ----
RANDOM_N = 3000
PRE = ['mycli ', 'x ', '', '{"cmd": "mycli ', '{"body": "{\\"cmd\\": \\"mycli ', 'run: ', 'a', '-', 'requests.get(u, ', 'const o = {']
NPRE = ['', 'db-', 'my-', 'aws-', 'x', 'max-', 'db_', 'access', '-', 'client-']
WORDS = ['token', 'password', 'passwd', 'pwd', 'secret', 'pass', 'auth', 'authorization', 'credential', 'api-key', 'apikey', 'api_key', 'key',
         'bypass', 'tokens', 'passwords', 'credentials', 'secrets']
NSUF = ['', '-limit', '-stdin', '-file', '-hash', '-value', 's', '2', '-id', '-name', '_x', '-file-password', '-url', '-type', '-key']
NAME = ['--{}', '{}', '.{}', 'x.{}', '"{}"', '\\"{}\\"']
SEP = ['=', ' ', '  ', '\t', '="', ' "', "='", " '", '=\\"', ' \\"', ': ', ' = ', '=(', "=('", ' === "', ': {"a": "', '=[x, "', ' = (u,\n  "',
       ': {\n  pw: ', '=(f\'', "=(b'", ' == ']
VPRE = ['', '', '', '--', '}', '$', '-', '"}', '(']
POST = ['', '"', '\\"', '"}', ' --verbose', "')", ')', '\n--foo', '"]', ' --x y', '"})', '\n}']


def random_cases(seed=848, n=RANDOM_N):
    r, out = _Rng(seed), []
    for _ in range(n):
        name = r.pick(NAME).format(r.pick(NPRE) + r.pick(WORDS) + r.pick(NSUF))
        sec = r.secret()
        out.append((r.pick(PRE) + name + r.pick(SEP) + r.pick(VPRE) + sec + r.pick(POST), sec))
    return out


# ---- generator 2: 'S' in a piece is the planted secret, else the value is planted ----
RANDOM2_N = 3000
PRE2 = ['cli ', '{"cmd": "cli ', 'API_KEY=x ', 'password: ', "it's ", 'ü ', '([{ ', 'x\ny ', '', '  ', 'mysql ', 'echo S | ']
NAME2 = ['--tokens', '--max-tokens', '--token-limit', '--token-file', '--password-file', '--secret-file', '--api-key-file', '--password', '--pwd',
         '--x_password', '--Tokens', '--api-tokens', '--passwords', '--token-file-contents', '--password-prompt', '--token-type']
SEP2 = [' ', ' ', '=', '  ', '\t', '="', ' "', " '", '=\\"', ' \\"']
VAL2 = ['5', '42', '1234567', '12345678', '1.5', './pw.txt', '/run/secrets/db', 'conf/app.key', '-', '/dev/stdin', '/dev/fd/3', '$(echo S)',
        '<(echo S)', '`echo S`', 'S', '"S"', 'hunter2', '-S', 'ü/x', '~/.k', '', 'eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.c2lnbmF0dXJl',
        'ghp_aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5.txt', './AKIAIOSFODNN7EXAMPLE', '/run/glpat-abcdefghij0123456789xy', './sk-abcdefgh12345678']
POST2 = ['', '', ' --verbose', ' S', '\nS', '\nS\n\nafter', ' --password S', '"}', '"}, "S": 1', '\r\nS', ' --dry-run S', ' 😀', '"]', ' --x=S',
         ' --pass S', ' --foo=S', ' --verbose --api-key S']


def random_cases2(seed=2848, n=RANDOM2_N):
    r, out = _Rng(seed), []
    for _ in range(n):
        val = r.pick(VAL2)
        t = r.pick(PRE2) + r.pick(NAME2) + r.pick(SEP2) + val + r.pick(POST2)
        sec = r.secret()
        if 'S' in t:  # 'S' is the placeholder (no other capital S in the pieces)
            out.append((t.replace('S', sec), sec))
        elif val:
            out.append((t, val))
    return out


# ---- generator 3: known hard shapes (enumerated) ----
HOLE_S = 'ZqHoleSecretVk'


def hole_cases():
    S, out = HOLE_S, []
    for p in ['auth:', 'my-key:', 'run --pwd x', 'x.key:', 'cli --db-pass x']:  # 1: an earlier key word must not pull 8.4.8's window earlier
        for k in ['password=', 'token:', 'secret=', 'api_key:']:
            for n in [0, 120, 300, 480]:
                for m in [10, 80, 120]:
                    out.append(('%s abc %s %s\n' % (p, 'w' * n, k) + 'y y ' * m + S, S))
    for p in ['auth:', 'tls.key:', 'my-key:', '--pwd=', 'password:', 'auth: ']:  # 2: a truncated PEM after an empty-value key
        for t in ['', 'RSA ', 'EC ', 'OPENSSH ']:
            for r in [1, 25, 120]:
                out.append(('%s\n-----BEGIN %sPRIVATE KEY-----\n' % (p, t) + 'QUJDREVGR0g=\n' * r + '\nplain words %s follow' % S, S))
    for k in ['secret', 'token', 'password', 'auth', 'my-key']:  # 3: a 500-code-point block cut inside '--NAME='
        for n in range(488, 500):
            for nm in ['x_token', 'db-pass', 'password', 'api_key', 'pwd']:
                out.append(('%s:\n' % k + 'y' * n + ' --%s=%s more' % (nm, S), S))
    for cmd in ['echo', 'printf', 'ECHO']:  # 5: the echo rule's ' [redacted] |' (inserted chars) before a key only pass 2 knows
        for v in ['abc', 'a b', '"x"']:
            for k in ['my-key: S', 'auth: S', 'x.key = S', '--pwd S', '--x_password S', 'db-pass: S']:
                for fl in ['--with-token', '--password-stdin']:
                    out.append(('%s %s|%s %s' % (cmd, v, k.replace('S', S), fl), S))
    for f in ['f("--password=", S)', "cmd 'a --password=',S", 'x "--password="]S', 'x "--token="}S tail', '{\\"cmd\\": \\"x --password=\\"}S',  # 4
              '{"cmd": "x --db_password="}\nS\nmore', '["gh","--token=","S"]', '{"a": "--token=", "S": 1}', "it's --password='}S'"]:
        out.append((f.replace('S', S), S))
    return out


def corpus():
    out = []
    for cid, inp, parts in mx.ALL:
        for p in parts:
            out.append(('matrix ' + cid, inp, p))
    for c in mx.TARGETED['cells']:
        if c['expect'] == 'redact':
            out.append(('targeted ' + c['id'], c['in'], c['secret']))
    for gen, cases in (('random', random_cases()), ('random2', random_cases2()), ('hole', hole_cases())):
        for i, (t, sec) in enumerate(cases):
            out.append(('%s #%d' % (gen, i), t, sec))
    return out


def _out(mod, inp):
    return mod.redact(inp) if isinstance(inp, str) else json.dumps(mod.deep_redact(inp), ensure_ascii=False)


def _leaves(x, out):
    if isinstance(x, str):
        out.append(x)
    elif isinstance(x, dict):
        for k, v in x.items():
            _leaves(k, out)
            _leaves(v, out)
    elif isinstance(x, list):
        for v in x:
            _leaves(v, out)
    return out


def test_generators_are_big_and_varied():
    rc, rc2, h = random_cases(), random_cases2(), hole_cases()
    assert len(rc) == RANDOM_N and len({t for t, _ in rc}) > RANDOM_N * 0.95
    assert len(rc2) > RANDOM2_N * 0.9 and len({t for t, _ in rc2}) > len(rc2) * 0.6
    assert len(h) == len({t for t, _ in h}) == 240 + 72 + 300 + 108 + 9


# pass 1 uses 8.4.8's key vocabulary only: name / value pairs and deep keys whose name is a secret only for the additions
PASS1_SHAPES = ['- name: tls.key\n  value: hunter2xyz', '- name: my-key\n  value: hunter2xyz', '{"key": "x.key", "value": "hunter2xyz"}',
                '{"name": "sort-key", "value": "v1"}', '{"name": "partition-key", "value": "p1"}', 'run --pwd /tmp', 'env:\n  - name: auth\n    value: abc']
DEEP_SHAPES = [{'sort-key': 'v1'}, {'partition-key': 'p1'}, {'tls.key': 'abc'}, {'name': 'tls.key', 'value': 'x'}, {'key': 'x.key', 'value': 'y'},
               {'env': [{'name': 'my-key', 'value': 'z'}]}, {'auth': 'abc'}, {'cfg': {'api-key': 'k', 'db.password': 'p'}}, {'cmd': 'run --pwd /tmp'}]


def test_pass1_equals_frozen_848_on_the_whole_corpus():
    texts = list(PASS1_SHAPES)
    for _cid, inp, _s in corpus():
        texts.extend([inp] if isinstance(inp, str) else _leaves(inp, []))
    texts = list(dict.fromkeys(texts))
    diff = [t for t in texts if new.redact_pass1(t) != old.redact(t)]
    print('pass1-diff python', json.dumps({'texts': len(texts), 'equal': len(texts) - len(diff), 'skipped-hang': 0}))
    assert diff[:10] == []


def test_deep_redact_pass1_equals_frozen_848():
    """deep_redact_pass1 (8.4.8's key vocabulary, pass-1 strings) == frozen 8.4.8 deep_redact on every structured input."""
    inputs = DEEP_SHAPES + [inp for _cid, inp, _s in corpus() if not isinstance(inp, str)]
    diff = [x for x in inputs if json.dumps(new.deep_redact_pass1(x), ensure_ascii=False) != json.dumps(old.deep_redact(x), ensure_ascii=False)]
    print('deep-pass1-diff python', json.dumps({'inputs': len(inputs), 'equal': len(inputs) - len(diff)}))
    assert diff[:10] == []


def test_nothing_848_hides_gets_through_no_exceptions():
    counts, bad = {'inputs': 0, 'hidden-by-both': 0, 'added': 0}, []
    for cid, inp, s in corpus():
        counts['inputs'] += 1
        o, n = s in _out(old, inp), s in _out(new, inp)
        if not o and n:
            bad.append((cid, inp if isinstance(inp, str) else json.dumps(inp), s))
        elif not o:
            counts['hidden-by-both'] += 1
        elif not n:
            counts['added'] += 1
    print('diff-848 python', json.dumps(counts, sort_keys=True), 'violations', len(bad))
    assert bad[:20] == []


def test_echo_shapes_keep_their_additions():
    """The echo rule inserts ' [redacted] |'; a key only pass 2 knows on that line must still be hidden (fail-closed union)."""
    left = [t for t, s in hole_cases() if t.split(' ', 1)[0] in ('echo', 'printf', 'ECHO') and s in new.redact(t)]
    assert left == []
