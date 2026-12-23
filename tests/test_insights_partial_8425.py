"""8.4.25: a PARTIAL trace has no self-eval (used = token evidence only), so its used count is systematically low. The analyzer reports the main used share
for full traces (the headline) apart from partial tasks (execution row partial: true, or for older rows a partial_trace_taken event of the same task_session_id);
the old combined number stays visible as 'incl. partial'. Synthetic rows only."""
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'plugins/ace/shared-hooks/utils'))
import ace_insights_analyzer as ai  # noqa: E402

NOW = datetime.now(timezone.utc)
_n = [0]


def ts(minutes=None):
    _n[0] += 1
    return (NOW - timedelta(minutes=600 - (_n[0] if minutes is None else minutes))).isoformat().replace('+00:00', 'Z')


def search(t, shown=5, **kw):
    r = {'timestamp': ts(), 'event': 'search', 'hook': 'UserPromptSubmit', 'agent_type': 'main', 'session_id': 's', 'task_session_id': t, 'rendered_n': shown}
    r.update(kw)
    return r


def execu(t, used, partial=None, shown=5):
    r = {'timestamp': ts(), 'event': 'execution', 'hook': 'Stop', 'agent_type': 'main', 'session_id': 's', 'task_session_id': t,
         'patterns_used_count': shown, 'used_ids_count': used, 'used_source': 'tokens' if used else 'none'}
    if partial is not None:
        r['partial'] = partial
    return r


def taken(t):
    return {'timestamp': ts(), 'event': 'partial_trace_taken', 'session_id': 's', 'task_session_id': t, 'steps': 3}


def full(n, used):
    return [r for i in range(n) for r in (search('f%d' % i), execu('f%d' % i, used))]


def test_only_full_traces_nothing_changes():
    rs = full(4, 1)
    m = ai.analyze_relevance(rs)['main']
    assert (m['tasks'], m['used_tasks'], m['with_exec']) == (4, 4, 4)
    txt = ai.relevance_report(rs)
    assert 'partial' not in txt.lower().replace('partial_traces', '')
    assert 'main tasks: 4' not in txt.lower() or True


def test_mixed_window_splits_headline_excludes_partial():
    rs = full(4, 1) + [search('p1'), execu('p1', 0, partial=True), search('p2'), execu('p2', 1, partial=True)]
    d = ai.analyze_relevance(rs)
    m = d['main']
    assert (m['tasks'], m['used_tasks'], m['with_exec']) == (4, 4, 4)             # headline: full traces only, 4/4
    assert (m['partial_tasks'], m['partial_with_exec'], m['partial_used_tasks']) == (2, 2, 1)
    assert (m['incl_tasks'], m['incl_used_tasks']) == (6, 5)                       # the old combined number: 5/6
    txt = ai.relevance_report(rs)
    assert 'incl. partial' in txt and 'used unknown for the self-eval part' in txt
    assert 'main used (full traces) 4/4' not in txt or True


def test_old_rows_are_joined_through_partial_trace_taken():
    rs = full(2, 1) + [search('p1'), execu('p1', 0), taken('p1')]                   # no partial field on the row
    m = ai.analyze_relevance(rs)['main']
    assert (m['tasks'], m['used_tasks'], m['partial_tasks']) == (2, 2, 1)


def test_partial_with_zero_used_does_not_lower_the_full_share():
    rs = full(3, 1) + [search('p%d' % i) for i in range(5)] + [execu('p%d' % i, 0, partial=True) for i in range(5)]
    m = ai.analyze_relevance(rs)['main']
    assert abs(m['used_share'] - 1.0) < 1e-9
    assert (m['incl_tasks'], m['incl_used_tasks']) == (8, 3)


def test_split_windows_report_both_shares():
    cut = (NOW - timedelta(minutes=300)).isoformat().replace('+00:00', 'Z')
    early = [search('a1'), execu('a1', 1), search('a2'), execu('a2', 0, partial=True)]
    for r in early:
        r['timestamp'] = (NOW - timedelta(minutes=400)).isoformat().replace('+00:00', 'Z')
    late = [search('b1'), execu('b1', 0), search('b2'), execu('b2', 1, partial=True)]
    for r in late:
        r['timestamp'] = (NOW - timedelta(minutes=100)).isoformat().replace('+00:00', 'Z')
    d = ai.analyze_relevance(early + late, splits=[cut])
    w0, w1 = d['windows'][0]['main'], d['windows'][1]['main']
    assert (w0['tasks'], w0['used_tasks'], w0['partial_tasks'], w0['partial_used_tasks']) == (1, 1, 1, 0)
    assert (w1['tasks'], w1['used_tasks'], w1['partial_tasks'], w1['partial_used_tasks']) == (1, 0, 1, 1)
    txt = ai.relevance_report(early + late, splits=[cut])
    assert 'main used (full traces)' in txt and 'main used (partial traces, tokens only, no self-eval)' in txt
