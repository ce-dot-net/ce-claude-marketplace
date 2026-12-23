"""8.4.25: the main used share is reported for DELEGATED (deferred) tasks apart from direct ones (full traces). A deferred task = execution row deferred: true,
or for older rows a learn_deferred event with the same task_session_id. Synthetic rows only."""
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'plugins/ace/shared-hooks/utils'))
import ace_insights_analyzer as ai  # noqa: E402

NOW = datetime.now(timezone.utc)
_n = [0]


def ts():
    _n[0] += 1
    return (NOW - timedelta(minutes=600 - _n[0])).isoformat().replace('+00:00', 'Z')


def search(t):
    return {'timestamp': ts(), 'event': 'search', 'hook': 'UserPromptSubmit', 'agent_type': 'main', 'session_id': 's', 'task_session_id': t, 'rendered_n': 5}


def execu(t, used, **kw):
    r = {'timestamp': ts(), 'event': 'execution', 'hook': 'Stop', 'agent_type': 'main', 'session_id': 's', 'task_session_id': t,
         'patterns_used_count': 5, 'used_ids_count': used, 'used_source': 'tokens' if used else 'none'}
    r.update(kw)
    return r


def deferred_ev(t):
    return {'timestamp': ts(), 'event': 'learn_deferred', 'hook': 'Stop', 'session_id': 's', 'task_session_id': t}


def test_no_deferred_task_no_deferred_line():
    rs = [search('a'), execu('a', 1)]
    assert 'deferred' not in ai.relevance_report(rs).lower().replace('learn_deferred', '')


def test_deferred_and_direct_are_split_by_field_and_by_event():
    rs = [search('d1'), execu('d1', 1, deferred=True), search('d2'), execu('d2', 0), deferred_ev('d2'),   # one by field, one joined through the event
          search('n1'), execu('n1', 1), search('n2'), execu('n2', 1), search('n3'), execu('n3', 0)]
    m = ai.analyze_relevance(rs)['main']
    assert (m['deferred_tasks'], m['deferred_used_tasks']) == (2, 1)
    assert (m['direct_tasks'], m['direct_used_tasks']) == (3, 2)
    assert (m['tasks'], m['used_tasks']) == (5, 3)                                       # the headline stays the whole full-trace share
    txt = ai.relevance_report(rs)
    assert 'main used (full traces, deferred) 1/2' in txt and 'main used (full traces, direct) 2/3' in txt


def test_partial_deferred_task_stays_out_of_both():
    rs = [search('p'), execu('p', 0, partial=True, deferred=True), search('n'), execu('n', 1)]
    m = ai.analyze_relevance(rs)['main']
    assert (m['deferred_tasks'], m['direct_tasks'], m['partial_tasks']) == (0, 1, 1)


def test_split_windows_carry_the_deferred_numbers():
    cut = (NOW - timedelta(minutes=300)).isoformat().replace('+00:00', 'Z')
    rs = [search('a'), execu('a', 1, deferred=True), search('b'), execu('b', 0)]
    for r in rs[:2]:
        r['timestamp'] = (NOW - timedelta(minutes=400)).isoformat().replace('+00:00', 'Z')
    for r in rs[2:]:
        r['timestamp'] = (NOW - timedelta(minutes=100)).isoformat().replace('+00:00', 'Z')
    d = ai.analyze_relevance(rs, splits=[cut])
    assert (d['windows'][0]['main']['deferred_tasks'], d['windows'][1]['main']['deferred_tasks']) == (1, 0)
    assert 'deferred' in ai.relevance_report(rs, splits=[cut])
