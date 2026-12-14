"""Redaction matrix (backslash inside quotes and more): key variants x characters inside the value x quoting
forms, generated here exactly like mod/tests/fixtures/redact_matrix.ts (same cell ids), invented secrets only. No part of the secret
('hunter2', 'planted') may remain outside the documented RESIDUAL cells; ordinary prose stays byte-identical. The parity test runs
the TS chain on the TS cells (bun) and requires the same ids and the same set of leaking cells in both chains."""
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from urllib.parse import quote

import pytest

ROOT = Path(__file__).resolve().parent.parent
PLUGIN = ROOT / "plugins" / "ace"
sys.path.insert(0, str(PLUGIN / "shared-hooks" / "utils"))
import redact as rd  # noqa: E402

PARTS = ['hunter2', 'planted']
KEYS = ['PASSWORD', 'PASSWD', 'PWD', 'SECRET', 'TOKEN', 'API_KEY', 'APIKEY', 'ACCESS_KEY', 'PRIVATE_KEY', 'CLIENT_SECRET', 'AUTH',
        'MY_SERVICE_PASSWORD', 'password', 'api_key', 'token', 'Password', 'ApiKey', 'clientSecret', 'db_password_hash', 'old_pwd', 'auth_token',
        'api-key', 'access-key', 'client-secret', 'db.password', 'client.secret', 'api.token']
CHARS = [('backslash-mid', '\\'), ('escaped-dquote', '\\"'), ('dquote', '"'), ('squote', "'"), ('backtick', '`'), ('space', ' '), ('tab', '\t')] \
    + [('char-' + c, c) for c in '$!#%&;|<>(){}[]@:,=/'] + [('umlaut', 'äöü'), ('cyrillic', 'пароль'), ('emoji', '😀'), ('none', '')]
VALUES = [(n, 'hunter2' + c + 'planted') for n, c in CHARS] + [
    ('backslash-start', '\\hunter2planted'), ('backslash-trailing', 'hunter2planted\\'), ('backslash-double', 'hunter2\\\\planted'),
    ('nonascii-start', 'ühunter2planted'), ('long', 'hunter2' + 'x' * 2000 + 'planted'), ('empty', '')]


def _kebab(k):
    return re.sub(r'[_.]', '-', re.sub(r'([a-z])([A-Z])', r'\1-\2', k)).lower()


def _dq(v):
    return v.replace('"', '\\"')


def _js(o, pretty=False):  # = JSON.stringify(o) / JSON.stringify(o, null, 2)
    return json.dumps(o, ensure_ascii=False, indent=2) if pretty else json.dumps(o, ensure_ascii=False, separators=(',', ':'))


def _enc(v):  # = encodeURIComponent
    return quote(v, safe="-_.!~*'()")


FORMS = [
    ('bare', lambda k, v: f'{k}={v}'),
    ('dquoted', lambda k, v: f'{k}="{_dq(v)}"'),
    ('dquoted-raw', lambda k, v: f'{k}="{v}"'),
    ('squoted', lambda k, v: f"{k}='{v}'"),
    ('backtick', lambda k, v: f'{k}=`{v}`'),
    ('env-file', lambda k, v: f'NODE_ENV=production\n{k}={v}\nPORT=3000'),
    ('export', lambda k, v: f'export {k}="{_dq(v)}"'),
    ('json', lambda k, v: _js({k: v})),
    ('json-pretty', lambda k, v: _js({'name': 'svc', k: v, 'port': 3000}, True)),
    ('json-in-json', lambda k, v: _js({'body': _js({k: v})})),
    ('json-escaped-raw', lambda k, v: '{\\"' + k + '\\": \\"' + v + '\\"}'),
    ('yaml', lambda k, v: f'config:\n  {k}: {v}\n  port: 3000'),
    ('yaml-quoted', lambda k, v: f'{k}: "{_dq(v)}"'),
    ('heredoc', lambda k, v: f"cat > .env <<'EOF'\n{k}={v}\nEOF"),
    ('url-query', lambda k, v: f'GET https://api.svc.io/v1/items?{k.lower()}={_enc(v)}&page=2'),
    ('cli-eq', lambda k, v: f'mycli --{_kebab(k)}={v}'),
    ('cli-space', lambda k, v: f'mycli --{_kebab(k)} {v}'),
    ('cli-quoted', lambda k, v: f'mycli --{_kebab(k)} "{_dq(v)}"'),
    ('bash-input', lambda k, v: {'tool_name': 'Bash', 'tool_input': {'command': f'export {k}="{_dq(v)}" && ./run.sh', 'description': 'run'}}),
    ('bash-response', lambda k, v: {'tool_name': 'Bash', 'tool_response': {'stdout': f'NODE_ENV=production\n{k}={v}\n', 'stderr': '', 'interrupted': False}}),
    ('deep-key', lambda k, v: {'config': {k: v}}),
]
KEYLESS = [
    ('url-userinfo', lambda v: f'git clone https://deploy:{_enc(v)}@git.internal.io/org/repo.git'),
    ('bearer', lambda v: f'Authorization: Bearer {v}'),
    ('curl-bearer', lambda v: f'curl -H "Authorization: Bearer {_dq(v)}" https://api.svc.io/v1'),
    ('bearer-input', lambda v: {'tool_name': 'Bash', 'tool_input': {'command': f'curl -H "Authorization: Bearer {_dq(v)}" https://api.svc.io'}}),
]
# = RESIDUAL in mod/tests/fixtures/redact_matrix.ts (the reason is written there)
RESIDUAL = [re.compile(r"^(?:url-query|url-userinfo) ‖ .* ‖ squote$")]
PROSE = ['Please reset your password in the settings page.', 'The token expired, so the request failed.',
         'Use a secret manager for production.', 'Rotate the API key every 90 days.', 'auth is handled by the gateway',
         'session abc123 started', 'Fixed the pwd command output.', 'The author field is required.', 'id: 42', 'see issue #123 and PR #63']


def cells():
    out = []
    for vn, v in VALUES:
        parts = [p for p in PARTS if p in v]
        for k in KEYS:
            for fn, f in FORMS:
                out.append((f'{fn} ‖ {k} ‖ {vn}', f(k, v), parts))
        for fn, f in KEYLESS:
            out.append((f'{fn} ‖ - ‖ {vn}', f(v), parts))
    return out


def residual(cid):
    return any(r.search(cid) for r in RESIDUAL)


def leaks(cell, red=rd):
    _cid, inp, parts = cell
    o = red.redact(inp) if isinstance(inp, str) else json.dumps(red.deep_redact(inp), ensure_ascii=False)
    return any(p in o for p in parts)


ALL = cells()


def test_matrix_size():
    assert len(ALL) > 20000
    assert len({c[0] for c in ALL}) == len(ALL)


@pytest.mark.parametrize('form', [f for f, _ in FORMS + KEYLESS])
def test_matrix_no_part_of_the_secret_remains(form):
    assert [c[0] for c in ALL if c[0].startswith(form + ' ‖') and not residual(c[0]) and leaks(c)] == []


def test_server_cases():
    for k in ['password', 'api_key', 'token', 'PASSWORD', 'clientSecret']:
        for t in ['{\\"' + k + '\\": \\"hunter2planted\\"}', '{"' + k + '": "hunter2\\planted"}', 'MY_SERVICE_PASSWORD="hunter2\\planted"']:
            r = rd.redact(t)
            assert 'hunter2' not in r and 'planted' not in r, t


def test_residual_entries_name_real_cells():
    for r in RESIDUAL:
        assert any(r.search(c[0]) for c in ALL), r.pattern


def test_prose_unchanged():
    assert [p for p in PROSE if rd.redact(p) != p] == []


def test_parity_ts_python_every_cell(tmp_path):
    bun = shutil.which("bun")
    if not bun:
        pytest.skip("bun not installed") if os.environ.get("ACE_ALLOW_NO_BUN") == "1" else pytest.fail("bun missing: the TS/Python parity tests must run (ACE_ALLOW_NO_BUN=1 skips them locally)")
    mod = PLUGIN / "mod"
    (tmp_path / "m.ts").write_text(
        f"import {{ cells }} from '{mod}/tests/fixtures/redact_matrix.ts'\n"
        f"import {{ redact, deepRedact }} from '{mod}/lib/redact.ts'\n"
        "const out = (c: any) => typeof c.input === 'string' ? redact(c.input) : JSON.stringify(deepRedact(c.input))\n"
        "const cs = cells()\n"
        f"import {{ writeFileSync }} from 'node:fs'\n"
        f"import {{ TARGETED }} from '{mod}/tests/fixtures/redact_targeted.ts'\n"
        # a file, not console.log: bun 1.2.2 (the CI version) writes broken UTF-8 for large strings there
        f"writeFileSync('{tmp_path}/out.json', JSON.stringify({{ ids: cs.map(c => c.id), leaks: cs.filter(c => c.parts.some((p: string) => out(c).includes(p))).map(c => c.id),"
        " targeted: TARGETED.cells.map((c: any) => [c.id, redact(c.in)]) }))\n")
    p = subprocess.run([bun, str(tmp_path / "m.ts")], capture_output=True, text=True, timeout=300)
    assert p.returncode == 0, p.stderr
    ts = json.loads((tmp_path / "out.json").read_text(encoding="utf-8"))
    assert ts['ids'] == [c[0] for c in ALL]  # the same cells, in the same order
    py_leaks = [c[0] for c in ALL if leaks(c)]
    assert sorted(set(ts['leaks']) ^ set(py_leaks)) == []
    assert ts['targeted'] == [[c['id'], rd.redact(c['in'])] for c in TARGETED['cells']]  # targeted cells: byte-identical output


# ---- targeted cells (tests-fixtures/redact-matrix/targeted.json, shared with mod/tests/redact_matrix.test.ts): flag --*-pass /
# --authorization, code after a bare auth / .key key, requested negatives, an external synthetic list. Every failing cell must be
# a documented gap and every gap must still fail. ----
TARGETED = json.loads((PLUGIN / "tests-fixtures" / "redact-matrix" / "targeted.json").read_text())


def _t_fails(c):
    o = rd.redact(c['in'])
    return o != c['in'] if c['expect'] == 'keep' else c['secret'] in o or any(s not in o for s in c['stays'])


def _gap(cid):
    return any(re.search(g['match'], cid) for g in TARGETED['gaps'])


def test_targeted_ts_mirror_matches_the_shared_fixture():
    text = (PLUGIN / "mod" / "tests" / "fixtures" / "redact_targeted.ts").read_text()
    assert json.loads(text[text.index("= ") + 2:].strip()) == TARGETED


def test_targeted_every_failing_cell_is_a_documented_gap():
    assert [c['id'] for c in TARGETED['cells'] if _t_fails(c) and not _gap(c['id'])] == []


def test_targeted_every_gap_still_fails():
    assert [g['match'] for g in TARGETED['gaps'] if not any(_t_fails(c) and re.search(g['match'], c['id']) for c in TARGETED['cells'])] == []


def test_targeted_idempotent():
    assert [c['id'] for c in TARGETED['cells'] if c.get('idem', True) and rd.redact(rd.redact(c['in'])) != rd.redact(c['in'])] == []


# ---- private-use chars, swallowed spans (no protect step exists; the behaviour must hold) ----
def test_placeholder_char_in_the_input_disables_the_positive_list():
    """(a) a private-use char in the original text: nothing is protected, the 8.4.8 behaviour runs (a forged placeholder neither carries
    text past a redaction nor is swapped for another span)."""
    for t in ['--tokens 12 \ue100 --password Zq9Xk7WpQ', 'mycli --password \ue000\nmycli --tokens 5', '\ue000 cli --token-file ./pw.txt']:
        o = rd.redact(t)
        assert 'Zq9Xk7WpQ' not in o and '--tokens 5' not in o and './pw.txt' not in o, (t, o)
    assert rd.redact('\ue000 cli --tokens 5') == '\ue000 cli --tokens [redacted]'


def test_a_protected_span_swallowed_by_a_rule_stays_blacked_out():
    """(b) restore only a placeholder that came out of the redaction unchanged."""
    for t, gone in [('mycli --password x --tokens 5', 'tokens 5'), ('API_KEY=abc --token-file ./pw.txt', './pw.txt'),
                    ('password: hunter2Zq9 --tokens 5', 'tokens 5'), ('auth_token: x\n--token-file ./pw.txt', './pw.txt')]:
        assert gone not in rd.redact(t), t


def test_former_positive_list_spans_are_redacted_as_in_848():
    """No positive list: --tokens N, --token-limit N, --token-file ./x go as in 8.4.8."""
    for t, v in [('cli --tokens 1234567', '1234567'), ('cli --max-tokens 4096 --verbose', '4096'), ('cli --token-limit=25', '25'),
                 ('cli --token-file ./pw.txt', './pw.txt'), ('cli --password-file /run/secrets/db', '/run/secrets/db')]:
        assert v not in rd.redact(t), t


def test_addition_span_bound_at_20000_or_more_hides_the_rest():
    """Documented bound: at 20,000 or more addition spans in one text the remainder is hidden (fail closed), as one run."""
    assert 'plain words after' not in rd.redact('auth: a\n' * 20_000 + 'plain words after the bound\n')
    assert 'plain words after' in rd.redact('auth: a\n' * 19_999 + 'plain words after the bound\n')
