"""A prompt typed into a running turn and taken INTO that turn ends in one task_absorbed row {task_session_id: its own id, into: the running task}
(mod handlers/prompt.ts absorbPending, session.ts at session end). Stations and the relevance analyzer count such an id with its HOST task's outcome.
Synthetic rows only."""
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'plugins/ace/shared-hooks/utils'))
import ace_insights_analyzer as ai  # noqa: E402
import ace_stations as st  # noqa: E402

NOW = datetime.now(timezone.utc)
_n = [0]


def ts():
    _n[0] += 1
    return (NOW - timedelta(minutes=600 - _n[0])).isoformat().replace('+00:00', 'Z')


def search(t, shown=3, **kw):
    r = {'timestamp': ts(), 'event': 'search', 'hook': 'UserPromptSubmit', 'agent_type': 'main', 'session_id': 's', 'task_session_id': t,
         'rendered_n': shown, 'patterns_injected': shown, 'searched_origin': 'composer'}
    r.update(kw)
    return r


def row(ev, t, **kw):
    r = {'timestamp': ts(), 'event': ev, 'session_id': 's', 'task_session_id': t}
    r.update(kw)
    return r


def execu(t, used=1):
    return row('execution', t, hook='Stop', agent_type='main', patterns_used_count=3, used_ids_count=used, used_source='tokens')


def rows():
    return [search('A'), search('B', mid_turn=True), row('task_absorbed', 'B', into='A', retrieval_id=None, after_step=2),
            execu('A'), row('learn_dispatched', 'A', hook='Stop')]


def test_analyzer_counts_the_absorbed_id_once_with_its_host():
    d = ai.analyze_relevance(rows())
    assert d['outcomes'].get('dispatched') == 1          # A only: B went into A, one task's work is one outcome
    assert 'neither' not in d['outcomes']


def test_analyzer_absorbed_into_an_unknown_host_has_no_outcome_of_its_own():
    d = ai.analyze_relevance([search('B', mid_turn=True), row('task_absorbed', 'B', into='Z')])
    assert sum(d['outcomes'].values()) == 0             # still a queued prompt: no class


def test_stations_class_of_the_absorbed_id_is_its_hosts():
    t0 = (NOW - timedelta(hours=11)).isoformat().replace('+00:00', 'Z')
    pt = st.main_tasks(rows(), t0)
    assert pt['A']['cls'] == st.CLASSES[0]
    assert pt['B']['cls'] == st.CLASSES[0] and pt['B']['last'] is pt['A']['last'] and pt['B']['used'] is True


def test_stations_absorbed_into_a_host_outside_the_window_keeps_no_end_row():
    t0 = (NOW - timedelta(hours=11)).isoformat().replace('+00:00', 'Z')
    pt = st.main_tasks([search('B', mid_turn=True), row('task_absorbed', 'B', into='Z')], t0)
    assert pt['B']['cls'] == st.CLASSES[-1]
