"""search / action_trigger rows with `fate` (the fate of every returned lesson, local log only): the insights text gets one 'held back:' line.
Made-up rows only."""
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'plugins/ace/shared-hooks/utils'))
import ace_insights_analyzer as ai  # noqa: E402

NOW = (datetime.now(timezone.utc) - timedelta(minutes=5)).strftime('%Y-%m-%dT%H:%M:%SZ')
OLD = (datetime.now(timezone.utc) - timedelta(hours=100)).strftime('%Y-%m-%dT%H:%M:%SZ')
I = ['ctx-%d-aaaa' % (1000000000 + k) for k in range(100)]


def row(fate, event='search', ts=NOW, **kw):
    return {'timestamp': ts, 'event': event, 'hook': 'UserPromptSubmit', 'session_id': 's', 'fate': {'shown': [], 'held_seen': [], **fate}, 'source': 'mod', **kw}


def line(rows, hours=24):
    out = [x for x in ai.generate_text_report(rows, hours=hours).split('\n') if x.startswith('held back:')]
    assert len(out) == 1, out
    return out[0]


def test_counts_seen_other_reasons_and_answers_that_showed_something():
    rows = [row({'held_seen': I[:3]}), row({'held_seen': I[:2]}),                       # 2 answers held back because they were shown before
            row({'held_seen': I[:1], 'held_gate': I[1:3]}),                              # mixed: the largest other reason (held_gate)
            row({'held_control_arm': I[:4]}, event='action_trigger'),
            row({'shown': I[:1], 'held_gate': I[1:9]}),                                  # showed something: not held back completely
            {'timestamp': NOW, 'event': 'search', 'patterns_returned': 0, 'session_id': 's'}]  # nothing returned: no fate, not counted
    assert line(rows) == ('held back: 4 answers held back completely (already shown in the session 2, other reasons 2 by reason held_control_arm 1, '
                          'held_gate 1), of 5 answers that returned lessons')


def test_a_cut_list_counts_by_fate_n():
    r = row({'held_seen': I[:60], 'held_budget': I[60:61]})
    r['fate_n'] = {'held_seen': 90, 'held_budget': 1}
    assert 'other reasons 1 by reason held_seen' not in line([r])
    assert line([r]).startswith('held back: 1 answers held back completely (already shown in the session 0, other reasons 1 by reason held_budget 1)')


def test_no_fate_rows_outside_the_window_and_hostile_shapes_do_not_break():
    rows = [row({'held_seen': I[:2]}, ts=OLD), {'timestamp': NOW, 'event': 'search', 'fate': 'not a dict'},
            {'timestamp': NOW, 'event': 'search', 'fate': {'shown': 'x', 'held_gate': 7, 'held_seen': [None]}, 'fate_n': ['bad']}]
    assert line(rows).startswith('held back: 1 answers held back completely (already shown in the session 1,')
    assert line([{'timestamp': NOW, 'event': 'search', 'session_id': 's'}]) == (
        'held back: 0 answers held back completely (already shown in the session 0, other reasons 0 by reason none), of 0 answers that returned lessons')
