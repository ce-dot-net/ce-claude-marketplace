"""8.4.25: a render that shows nothing logs gate_mode null (and an arm); the analyzer counts only rerank | cosine_fallback, so such rows drop out of the gate shares."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'plugins/ace/shared-hooks/utils'))
import ace_insights_analyzer as ai  # noqa: E402


def row(i, mode, arm=None):
    r = {'timestamp': '2026-12-23T10:%02d:00Z' % i, 'event': 'search', 'hook': 'UserPromptSubmit', 'agent_type': 'main', 'session_id': 's',
         'task_session_id': 't%d' % i, 'rendered_n': 0 if mode is None else 3, 'gate_mode': mode}
    if arm:
        r['arm'] = arm
    return r


def test_null_gate_mode_rows_are_not_counted_in_the_gate_shares():
    d = ai.analyze_relevance([row(1, 'rerank', 'treatment'), row(2, 'cosine_fallback', 'treatment'), row(3, None, 'control'), row(4, None)])
    assert d['search']['gate_mode'] == {'rerank': 1, 'cosine_fallback': 1}
    assert d['search']['main_searches'] == 4
