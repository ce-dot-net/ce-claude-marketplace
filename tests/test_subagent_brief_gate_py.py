"""Python chain, SubagentStop: what counts as trivial does not change now that the mod stores a sub-agent's WHOLE brief. When the task
text comes from the stored state (the sub-agent's own transcript has no usable first prompt), the trivial / machine gate reads the
first 500 characters of it, as when the mod stored only those (8.4.8); the task SENT is the whole stored brief. The own-transcript
path is unchanged (it already read the whole first prompt in 8.4.8). Mod side of the same probe: mod/tests/agent_brief.test.ts."""
import importlib.util
import io
import json
import sys
from pathlib import Path
from unittest.mock import MagicMock

REPO = Path(__file__).resolve().parent.parent
SHARED = REPO / 'plugins/ace/shared-hooks'
for p in (SHARED, SHARED / 'utils', REPO / 'plugins/ace/utils'):
    sys.path.insert(0, str(p))

import patterns_used_state as pus  # noqa: E402

SESSION, AGENT, TSID = 'cc-sess-brief-gate', 'aaaa1111-2222-3333-4444-555566667777', 'tsid-brief-gate-1'
NORMAL = ('Implement the retry logic in src/net/client.ts: wrap the fetch call, back off on 503, and keep the existing tests green. '
          * 5)[:500]
# trivial only past character 500: a pasted log line naming the lessons command
PROBE = NORMAL + '\nPasted log:\n[12:01] ran ace-patterns to list the lessons\n[12:02] done'
TRIVIAL_HEAD = 'list ' + NORMAL[5:] + '\nmore text after the first 500 characters'


def run(tmp_path, monkeypatch, stored, first_message=None):
    monkeypatch.setenv('CLAUDE_PROJECT_DIR', str(tmp_path))
    monkeypatch.setenv('CLAUDE_PLUGIN_DATA', str(tmp_path / 'data'))
    monkeypatch.setenv('ACE_PROJECT_ID', 'prj_1')
    monkeypatch.setenv('ACE_ORG_ID', 'org_test')
    monkeypatch.chdir(tmp_path)
    pus.append_patterns_used(SESSION, AGENT, ['ctx-4338628010-5127'], project_id='prj_1', task_session_id=TSID, user_prompt=stored)
    tp = tmp_path / f'agent-{AGENT}.jsonl'
    tp.write_text('' if first_message is None else json.dumps({'type': 'user', 'message': {'role': 'user', 'content': first_message}}) + '\n')
    spec = importlib.util.spec_from_file_location('ace_after_task_brief_gate', SHARED / 'ace_after_task.py')
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    gate_inputs = []
    real = mod.is_trivial_task
    monkeypatch.setattr(mod, 'is_trivial_task', lambda t: (gate_inputs.append(t), real(t))[1])
    monkeypatch.setattr(mod, 'get_context', lambda: {'org': 'org_1', 'project': 'prj_1'})
    monkeypatch.setattr(mod, 'build_trajectory_from_accumulated_tools', lambda *a, **k: ([], [('Edit', '{}', '{}', 'tu-01', None, None, None, None)]))
    monkeypatch.setattr(mod, 'has_substantial_work_from_accumulated', lambda tools: True)
    monkeypatch.setattr(mod, 'get_git_context', lambda wd: None)
    sent = []

    def fake_learn(trace, *a, **k):
        sent.append(trace)
        r = MagicMock()
        r.returncode = 1
        return r
    monkeypatch.setattr(mod, 'run_learn', lambda *a, **k: (fake_learn(*a, **k), (None, 0))[1])
    event = {'hook_event_name': 'SubagentStop', 'session_id': SESSION, 'agent_id': AGENT, 'agent_type': 'coder', 'cwd': str(tmp_path),
             'agent_transcript_path': str(tp)}
    monkeypatch.setattr('sys.stdin', io.StringIO(json.dumps(event)))
    monkeypatch.setattr('sys.stdout', io.StringIO())
    try:
        mod.main()
    except SystemExit:
        pass
    return gate_inputs, sent


def test_stored_brief_trivial_only_past_500_is_learned_and_sent_whole(tmp_path, monkeypatch):
    gate, sent = run(tmp_path, monkeypatch, PROBE)
    assert gate == [PROBE[:500]]
    assert len(sent) == 1 and sent[0]['task'] == 'User request: ' + PROBE


def test_stored_brief_trivial_within_500_is_still_skipped(tmp_path, monkeypatch):
    gate, sent = run(tmp_path, monkeypatch, TRIVIAL_HEAD)
    assert gate == [TRIVIAL_HEAD[:500]] and sent == []


def test_own_transcript_prompt_unchanged_whole_text_gated(tmp_path, monkeypatch):
    # 8.4.8 already read the whole first prompt of the sub-agent's own transcript: it stays the gate input and the task
    gate, sent = run(tmp_path, monkeypatch, 'stored brief text that is not used here at all', first_message=PROBE)
    assert gate == [PROBE] and sent == []
    gate, sent = run(tmp_path, monkeypatch, 'stored brief text that is not used here at all', first_message=NORMAL)
    assert gate == [NORMAL] and sent[0]['task'] == 'User request: ' + NORMAL
