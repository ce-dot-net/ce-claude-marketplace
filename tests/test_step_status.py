"""Per-step `status` in the Python chain's trajectory (= mod lib/trace.ts recStatus): every trajectory step carries a status: ok | failed |
denied | interrupted, or unknown when no result was seen for that call; a missing status key means the trace was written by an older
plugin. The value follows the rule 8.4.8 already has (_step_status, the task_outcome rule; denied only by the stored
deny row, no new text rule), a denial checked before an interrupt (mod parity). An accumulator row exists only after a result event
(PostToolBatch / PostToolUseFailure), so an empty / unparsable stored response is ok; unknown only for a transcript tool_use without
tool_result (agent transcript, or the late main-transcript tail). The permission-gate trace's one step is denied. task_outcome untouched."""
import importlib.util
import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / 'plugins/ace/shared-hooks'))
sys.path.insert(0, str(REPO / 'plugins/ace/shared-hooks/utils'))

import ace_after_task as at  # noqa: E402
import ace_tool_accumulator  # noqa: E402

VALUES = {'ok', 'failed', 'interrupted', 'denied', 'unknown'}


def row(tool, tin, resp, i):
    return (tool, json.dumps(tin), resp if isinstance(resp, str) and resp in ('', '{}') else json.dumps(resp), 'toolu_%d' % i, None, None, None, None)


ROWS = [
    ('Edit', {'file_path': '/p/x.ts'}, 'The file /p/x.ts has been updated successfully.', 'ok'),
    ('Edit', {'file_path': '/p/x.ts'}, {'error': '<tool_use_error>String to replace not found in file.</tool_use_error>'}, 'failed'),
    ('Bash', {'command': 'make'}, {'error': 'Exit code 2\nboom'}, 'failed'),
    ('Bash', {'command': 'grep -rn foo .'}, {'error': 'Exit code 1'}, 'ok'),
    ('Bash', {'command': 'ls nope'}, {'error': 'Exit code 1\nls: nope'}, 'failed'),
    ('Bash', {'command': 'echo hi'}, 'hi', 'ok'),
    ('Bash', {'command': 'sleep 9'}, {'interrupted': True}, 'interrupted'),
    ('Bash', {'command': 'rm -rf build'}, {'error': 'Permission to use Bash has been denied.'}, 'denied'),
]


def build(monkeypatch, rows, **kw):
    monkeypatch.setattr(ace_tool_accumulator, 'get_session_tools', lambda *a, **k: rows)
    traj, _ = at.build_trajectory_from_accumulated_tools('sess-step-status', **kw)
    return traj


def test_every_observed_step_gets_the_8_4_8_status(monkeypatch):
    traj = build(monkeypatch, [row(t, i, r, k) for k, (t, i, r, _) in enumerate(ROWS)])
    assert [s.get('status') for s in traj] == [w for *_, w in ROWS]


def test_empty_but_seen_accumulator_row_is_ok(monkeypatch):
    traj = build(monkeypatch, [row('Read', {'file_path': '/a'}, '{}', 0), row('Read', {'file_path': '/b'}, '', 1),
                               ('Read', '{}', 'not json', 'toolu_2', None, None, None, None), ('Read', '{}', 'null', 'toolu_3', None, None, None, None),
                               ('Read', '{}', '[]', 'toolu_4', None, None, None, None)])
    assert [s.get('status') for s in traj] == ['ok'] * 5


def test_late_main_transcript_tool_use_without_result_is_unknown(monkeypatch, tmp_path):
    p = tmp_path / 'main.jsonl'
    lines = [
        {'message': {'role': 'user', 'content': 'do it'}},
        {'message': {'role': 'assistant', 'content': [{'type': 'tool_use', 'id': 'b', 'name': 'Bash', 'input': {'command': 'make'}}]}},
        {'message': {'role': 'assistant', 'content': [{'type': 'tool_use', 'id': 'c', 'name': 'Read', 'input': {'file_path': '/x'}}]}},
        {'message': {'role': 'user', 'content': [{'type': 'tool_result', 'tool_use_id': 'c', 'content': ''}]}},
    ]
    p.write_text('\n'.join(json.dumps(x) for x in lines) + '\n')
    traj = build(monkeypatch, [row('Read', {'file_path': '/a'}, '{}', 0)], main_transcript_path=str(p))
    assert [s.get('status') for s in traj] == ['ok', 'unknown', 'ok']  # db row {} = seen; tail: no result / an empty result


def test_no_step_is_ever_without_a_status(monkeypatch, tmp_path):
    rows = [row(t, i, r, k) for k, (t, i, r, _) in enumerate(ROWS)] + [row('Read', {'file_path': '/a'}, '', 99)]
    assert all(s.get('status') in VALUES for s in build(monkeypatch, rows))
    spec = importlib.util.spec_from_file_location('ace_permission_denied_ss', REPO / 'plugins/ace/shared-hooks/ace_permission_denied.py')
    pd = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(pd)
    t = pd._build_trace({'tool_name': 'Bash', 'tool_input': {'command': 'rm -rf /'}, 'session_id': 's'})
    assert [s.get('status') for s in t['trajectory']] == ['denied']


def test_transcript_tool_use_without_result_is_unknown(tmp_path):
    p = tmp_path / 'agent-abc.jsonl'
    lines = [
        {'message': {'role': 'assistant', 'content': [{'type': 'tool_use', 'id': 'a', 'name': 'Bash', 'input': {'command': 'ls'}}]}},
        {'message': {'role': 'user', 'content': [{'type': 'tool_result', 'tool_use_id': 'a', 'content': 'x.py'}]}},
        {'message': {'role': 'assistant', 'content': [{'type': 'tool_use', 'id': 'b', 'name': 'Bash', 'input': {'command': 'make deploy'}}]}},
    ]
    p.write_text('\n'.join(json.dumps(x) for x in lines) + '\n')
    traj, _ = at.build_trajectory_from_accumulated_tools('sess', agent_transcript_path=str(p))
    assert [s.get('status') for s in traj] == ['ok', 'unknown']


def test_denied_before_interrupted_but_task_outcome_stays_8_4_8(monkeypatch):
    resp = {'interrupted': True, 'error': 'Permission to use Bash has been denied.'}
    rows = [row('Bash', {'command': 'rm -rf build'}, resp, 0)]
    assert [s.get('status') for s in build(monkeypatch, rows)] == ['denied']
    assert at._step_status('Bash', {'command': 'rm -rf build'}, resp) == 'interrupted'  # the outcome rule is unchanged
    assert at.task_outcome(rows) == (False, 1, True, 0)


def test_is_error_starting_with_a_denial_or_interrupt_phrase_is_failed(monkeypatch):
    for msg in ("The user doesn't want to proceed with this tool use. The tool use was rejected.", '[Request interrupted by user for tool use]'):
        rows = [row('Bash', {'command': 'make deploy'}, {'content': msg, 'error': msg}, 0)]
        traj = build(monkeypatch, rows)
        assert traj[0]['status'] == 'failed'
        assert at.task_outcome(rows) == (False, 1, False, 0)
