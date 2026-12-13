"""Status shapes: 1,392 probe shapes of tool calls (plugins/ace/tests-fixtures/step-status/shapes.json; `want` = the mod's 8.4.8 flag
class, checked by mod/tests/step_status_shapes.test.ts). Each shape becomes the row the Python chain would store (deny -> the batch deny
row, interrupt -> PostToolUseFailure is_interrupt, error -> PostToolUseFailure `error` (get_session_tools keeps its first line), ok -> the
batch tool_response). The Python step status equals `want` on every shape except the accepted limits, which are listed with exact counts:
  denial_text: a denial TEXT without the hook flag: the mod says failed (no text rule), Python reads its stored deny row as denied.
  structured_error: unreachable for Python: an is_error result whose STRUCTURED result carries `interrupted: true` or an `exitCode` (Python's
     PostToolUseFailure event has only the error text; an interrupt reaches it as is_interrupt, the `interrupt` kind)."""
import json
import sys
import types
from collections import Counter
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / 'plugins/ace/shared-hooks'))
sys.path.insert(0, str(REPO / 'plugins/ace/shared-hooks/utils'))

import ace_after_task as at  # noqa: E402

FIX = REPO / 'plugins/ace/tests-fixtures/step-status/shapes.json'
WRAPPER = REPO / 'plugins/ace/mod/tests/fixtures/status_shapes.ts'
SHAPES = json.loads(FIX.read_text())['shapes']
U = '__undef__'
PERM = 'Permission to use '


def wrapper_text():
    return ('// GENERATED from tests-fixtures/step-status/shapes.json (mods load only .ts); tests/test_step_status_shapes.py guards the sync.\n'
            'export const SHAPES = %s\n' % json.dumps(SHAPES))


def row(s):
    t = s['tool']
    if s['kind'] == 'deny':
        resp = {'content': '', 'error': 'Permission to use %s has been denied.' % t}
    elif s['kind'] == 'interrupt':
        resp = {'interrupted': True}
    elif s['kind'] == 'error':
        tx = '' if s['text'] == U else s['text']
        resp = {'error': (tx.splitlines() or [''])[0] or 'failed'}
    else:
        resp = None if s['res'] == U else s['res']
    return (t, json.dumps(s['input']), json.dumps(resp), 'id', None, 0, 1, 1)


def limit(s):
    res = s['res']
    if (s['kind'] == 'error' and s['text'].startswith(PERM)) or \
            (s['kind'] == 'ok' and isinstance(res, dict) and str(res.get('error', '')).startswith(PERM)):
        return 'denial_text'
    if s['kind'] == 'error' and isinstance(res, dict) and (res.get('interrupted') is True or 'exitCode' in res):
        return 'structured_error'
    return None


def test_wrapper_in_sync():
    assert WRAPPER.read_text() == wrapper_text()


def test_python_status_equals_the_mod_on_1392_shapes_except_the_listed_limits(monkeypatch):
    assert len(SHAPES) == 1392
    rows = [row(s) for s in SHAPES]
    fake = types.ModuleType('ace_tool_accumulator')
    fake.get_session_tools = lambda *a, **k: rows
    monkeypatch.setitem(sys.modules, 'ace_tool_accumulator', fake)
    traj, _ = at.build_trajectory_from_accumulated_tools('sid-shapes')
    diff = Counter()
    for s, st in zip(SHAPES, traj):
        if st.get('status') != s['want']:
            diff[(limit(s), s['want'], st.get('status'))] += 1
    assert diff.get((None, None, None), 0) == 0
    assert not [k for k in diff if k[0] is None], diff
    assert dict(diff) == RESIDUAL


# the exact residual differences: (limit, mod status, Python status) -> shapes; 1392 - 184 = 1208 shapes equal
RESIDUAL = {
    ('denial_text', 'failed', 'denied'): 122, ('denial_text', 'interrupted', 'denied'): 6, ('denial_text', 'ok', 'denied'): 4,
    ('structured_error', 'interrupted', 'failed'): 35, ('structured_error', 'ok', 'failed'): 16, ('structured_error', 'interrupted', 'ok'): 1,
}
