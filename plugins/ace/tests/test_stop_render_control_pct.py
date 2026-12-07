"""Python Stop on a guarded seat: the trace's render_control_pct is the share the MOD stored next to render_variant
(the share that decided the arm), never the learn-time global file value (that file is written by the Python search only)."""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'shared-hooks'))
import ace_tool_accumulator  # noqa: E402
import patterns_used_state  # noqa: E402
import plugin_data_dir  # noqa: E402

ORG, PROJECT, SID = 'org_test', 'prj_test', 'sess-rcp-1'


def _stop(tmp_path, monkeypatch, state):
    sink = tmp_path / 'sink'
    # the binding the way a guarded seat gets it: the mod's fresh ACE_CONTEXT export for this root
    root = os.path.realpath(tmp_path)
    ctx = {'root': root, 'source': 'repo_file', 'path': root + '/.ace/config.json', 'orgId': ORG, 'projectId': PROJECT,
           'at': int(time.time() * 1000)}
    for k, v in (('ACE_CONTEXT', json.dumps(ctx)), ('ACE_PROJECT_ID', PROJECT), ('ACE_LEARN_INLINE', '1'),
                 ('ACE_TRACE_SINK', 'file:%s' % sink), ('ACE_AUTO_INSTALL', '0')):
        monkeypatch.setenv(k, v)
    sf = patterns_used_state.state_file_path(SID, None, project_id=PROJECT)
    sf.parent.mkdir(parents=True, exist_ok=True)
    sf.write_text(json.dumps(dict(state, user_prompt='Refactor the parser module so the tokenizer handles unicode input')))
    # a guarded seat: the mod is active but its classic.* hooks are filtered (no mod-classic marker) -> Python Stop learns
    plugin_data_dir.mod_active_marker(PROJECT, SID).touch()
    ace_tool_accumulator.append_tool(SID, 'Bash', {'command': 'ls'}, {'stdout': 'x', 'exit_code': 0}, 'tu1')
    ev = {'hook_event_name': 'Stop', 'session_id': SID, 'cwd': root, 'last_assistant_message': 'done'}
    r = subprocess.run([sys.executable, str(ROOT / 'shared-hooks' / 'ace_after_task.py')], input=json.dumps(ev),
                       capture_output=True, text=True, env=os.environ.copy(), cwd=tmp_path, timeout=60)
    files = list(sink.glob('ace-trace-*.json')) if sink.exists() else []
    assert files, 'no trace sunk: rc=%s out=%s err=%s logs=%s' % (r.returncode, r.stdout[-300:], r.stderr[-300:], [x.read_text()[-600:] for x in tmp_path.rglob('*.jsonl')])
    return json.loads(files[0].read_text())


@pytest.mark.parametrize('variant', ['budget', 'control'])
def test_stop_sends_the_share_the_mod_stored(tmp_path, monkeypatch, variant):
    monkeypatch.delenv('ACE_AB_CONTROL_PCT', raising=False)
    t = _stop(tmp_path, monkeypatch, {'render_variant': variant, 'render_control_pct': 30})
    assert (t['render_variant'], t['render_path'], t['render_control_pct']) == (variant, 'mod', 30)


@pytest.mark.parametrize('state_extra', [{}, {'render_control_pct': -1}, {'render_control_pct': 101}, {'render_control_pct': 30.5},
                                          {'render_control_pct': '30'}, {'render_control_pct': True}, {'render_control_pct': None}])
def test_stop_without_a_valid_stored_share_uses_the_learn_time_value_like_the_mod(tmp_path, monkeypatch, state_extra):
    """Same rule as mod/handlers/turn.ts: a state without a valid stored share (Python-rendered, legacy) -> the learn-time value."""
    monkeypatch.setenv('ACE_AB_CONTROL_PCT', '20')
    t = _stop(tmp_path, monkeypatch, dict({'render_variant': 'budget'}, **state_extra))
    assert t['render_control_pct'] == 20


def test_permission_denied_trace_carries_the_stored_share(tmp_path, monkeypatch):
    sys.path.insert(0, str(ROOT / 'shared-hooks' / 'utils'))
    import ace_permission_denied as pd
    monkeypatch.setattr(pd, '_PROJECT_ID', PROJECT)
    monkeypatch.delenv('ACE_AB_CONTROL_PCT', raising=False)
    sf = patterns_used_state.state_file_path(SID, None, project_id=PROJECT)
    sf.parent.mkdir(parents=True, exist_ok=True)
    sf.write_text(json.dumps({'render_variant': 'control', 'render_control_pct': 30}))
    t = pd._build_trace({'tool_name': 'Bash', 'tool_input': {'command': 'x'}, 'session_id': SID})
    assert (t['render_variant'], t['render_control_pct']) == ('control', 30)
