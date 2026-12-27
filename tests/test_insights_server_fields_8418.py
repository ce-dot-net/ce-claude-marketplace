"""8.4.18: `empty_reason` (closed value no_use) and `withheld_zero` (integer 0..1e6) on a search row. The analyzer counts a task whose search
row says no_use as 'nothing fitting found', NOT as 'nothing shown'; the headline denominators stay; withheld_zero is totalled per window.
Synthetic rows only."""
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'plugins/ace/shared-hooks/utils'))
import ace_insights_analyzer as ai  # noqa: E402

NOW = datetime.now(timezone.utc)
_n = [0]


def ts(days=0):
    _n[0] += 1
    return (NOW - timedelta(days=days, minutes=600 - _n[0])).isoformat().replace('+00:00', 'Z')


def search(t, shown, days=0, **kw):
    r = {'timestamp': ts(days), 'event': 'search', 'hook': 'UserPromptSubmit', 'agent_type': 'main', 'session_id': 's', 'task_session_id': t, 'rendered_n': shown}
    r.update(kw)
    return r


def execu(t, shown, used, days=0):
    return {'timestamp': ts(days), 'event': 'execution', 'hook': 'Stop', 'agent_type': 'main', 'session_id': 's', 'task_session_id': t,
            'patterns_used_count': shown, 'used_ids_count': used, 'used_source': 'none'}


def rows():
    return [search('a', 3), execu('a', 3, 0),                                              # shown, not used
            search('b', 0, empty_reason='no_use', withheld_zero=4), execu('b', 0, 0),     # nothing fitting found
            search('c', 0), execu('c', 0, 0),                                              # nothing shown (no reason)
            search('d', 2, withheld_zero=1), execu('d', 2, 1),                             # used
            search('e', 0, empty_reason='no_use', withheld_zero=6)]                        # nothing fitting found, no execution


def test_no_use_is_nothing_fitting_not_nothing_shown():
    m = ai.analyze_relevance(rows())['main']
    assert (m['nothing_fitting'], m['nothing_shown']) == (2, 1)
    assert m['zero_used_because'] == {'shown_not_used': 1, 'nothing_fitting': 1, 'nothing_shown': 1}   # executions with used 0


def test_headline_denominators_unchanged():
    m = ai.analyze_relevance(rows())['main']
    assert (m['tasks'], m['with_exec'], m['no_execution'], m['used_tasks']) == (5, 4, 1, 1)
    base = [dict(r) for r in rows()]
    for r in base:
        r.pop('empty_reason', None); r.pop('withheld_zero', None)
    m0 = ai.analyze_relevance(base)['main']
    assert all(m0[k] == m[k] for k in ('tasks', 'with_exec', 'no_execution', 'used_tasks', 'shown_total', 'used_total', 'shown_tasks'))
    assert (m0['nothing_fitting'], m0['nothing_shown']) == (0, 3)


def test_withheld_total_counts_only_valid_values():
    m = ai.analyze_relevance(rows())['main']
    assert (m['withheld_total'], m['withheld_rows']) == (11, 3)
    bad = [search('x%d' % i, 0, withheld_zero=v) for i, v in enumerate(['3', -1, 2.5, 10 ** 6 + 1, True, None])] + [search('ok', 0, withheld_zero=10 ** 6)]
    m = ai.analyze_relevance(bad)['main']
    assert (m['withheld_total'], m['withheld_rows']) == (10 ** 6, 1)


def test_empty_reason_only_exactly_no_use_and_only_when_nothing_shown():
    r = [search('p', 0, empty_reason='No_Use'), search('q', 0, empty_reason='other'), search('r', 0, empty_reason=5), search('s1', 3, empty_reason='no_use')]
    m = ai.analyze_relevance(r)['main']
    assert (m['nothing_fitting'], m['nothing_shown']) == (0, 3)   # s1 shows lessons: not a zero-shown task


def test_queued_prompts_do_not_count_here():
    r = rows() + [search('qq', 0, mid_turn=True, empty_reason='no_use')]
    m = ai.analyze_relevance(r)['main']
    assert (m['queued'], m['nothing_fitting']) == (1, 2)


def test_report_lines_and_window():
    t = ai.relevance_report(rows())
    assert 'nothing fitting found (server empty_reason no_use): 2 · nothing shown (no reason given): 1' in t
    assert 'zero used because (executions with used 0): shown but not used 1 · nothing fitting found 1 · nothing shown 1' in t
    assert 'withheld by the server as no use (withheld_zero): 11 over 3 searches' in t
    assert 'USED share 1/4 (n < 20)' in t
    split = (NOW - timedelta(days=1)).isoformat().replace('+00:00', 'Z')
    two = [search('o', 0, days=3, withheld_zero=2), execu('o', 0, 0, days=3)] + rows()
    d = ai.analyze_relevance(two, splits=[split])
    assert [w['main']['withheld_total'] for w in d['windows']] == [2, 11]
    assert 'withheld 2' in ai.relevance_report(two, splits=[split]) and 'withheld 11' in ai.relevance_report(two, splits=[split])


def test_domain_shift_rows_do_not_change_the_main_numbers():
    ds = {'timestamp': ts(), 'event': 'domain_shift', 'session_id': 's', 'empty_reason': 'no_use', 'withheld_zero': 99, 'rendered_n': 0}
    assert ai.analyze_relevance(rows() + [ds])['main']['withheld_total'] == 11


def test_zero_used_with_unknown_shown_is_unknown_not_nothing_shown():
    r = [{'timestamp': ts(), 'event': 'search', 'hook': 'UserPromptSubmit', 'agent_type': 'main', 'session_id': 's', 'task_session_id': 'u'},
         {'timestamp': ts(), 'event': 'execution', 'hook': 'Stop', 'agent_type': 'main', 'session_id': 's', 'task_session_id': 'u', 'used_ids_count': 0, 'used_source': 'none'}]
    m = ai.analyze_relevance(r)['main']
    assert m['zero_used_because'] == {'unknown': 1} and (m['nothing_shown'], m['nothing_fitting']) == (0, 0)
    assert 'nothing shown %d' % 0 in ai.relevance_report(r) and 'shown unknown 1' in ai.relevance_report(r)


# ---- 8.4.19: empty_reason encode_timeout = the search timed out on the server: its own class, never 'nothing fitting', never 'nothing shown' ----
def test_encode_timeout_is_its_own_class():
    r = rows() + [search('t1', 0, empty_reason='encode_timeout'), execu('t1', 0, 0), search('t2', 0, empty_reason='encode_timeout')]
    m = ai.analyze_relevance(r)['main']
    assert (m['nothing_fitting'], m['nothing_shown'], m['search_timeout']) == (2, 1, 2)
    assert m['zero_used_because'] == {'shown_not_used': 1, 'nothing_fitting': 1, 'nothing_shown': 1, 'search_timeout': 1}
    assert (m['tasks'], m['with_exec'], m['no_execution'], m['used_tasks']) == (7, 5, 2, 1)   # denominators: only the two new tasks added


def test_encode_timeout_only_exactly_and_only_when_nothing_shown():
    r = [search('p', 0, empty_reason='Encode_Timeout'), search('q', 0, empty_reason=['encode_timeout']), search('r', 0, empty_reason=5),
         search('s1', 3, empty_reason='encode_timeout'), search('u', 0, empty_reason='other')]
    m = ai.analyze_relevance(r)['main']
    assert (m['nothing_fitting'], m['nothing_shown'], m['search_timeout']) == (0, 4, 0)   # s1 shows lessons: not a zero-shown task


def test_encode_timeout_report_line_and_queued_and_domain_shift():
    r = rows() + [search('t1', 0, empty_reason='encode_timeout'), execu('t1', 0, 0), search('qq', 0, mid_turn=True, empty_reason='encode_timeout'),
                  {'timestamp': ts(), 'event': 'domain_shift', 'session_id': 's', 'empty_reason': 'encode_timeout', 'rendered_n': 0}]
    m = ai.analyze_relevance(r)['main']
    assert (m['search_timeout'], m['nothing_fitting'], m['queued']) == (1, 2, 1)
    t = ai.relevance_report(r)
    assert 'search timed out (empty_reason encode_timeout) 1' in t
    assert 'nothing fitting found (server empty_reason no_use): 2 · nothing shown (no reason given): 1' in t
    assert 'nothing shown 1 · search timed out 1 · scorer saw too few 0 · shown unknown' in t


# ---- 8.4.19: scored_too_few: the second 'server had no time' class, apart from encode_timeout, never nothing fitting / nothing shown ----
def test_scored_too_few_is_its_own_class_apart_from_encode_timeout():
    r = rows() + [search('t1', 0, empty_reason='encode_timeout'), execu('t1', 0, 0), search('f1', 0, empty_reason='scored_too_few'), execu('f1', 0, 0),
                  search('f2', 0, empty_reason='scored_too_few')]
    m = ai.analyze_relevance(r)['main']
    assert (m['nothing_fitting'], m['nothing_shown'], m['search_timeout'], m['scored_too_few']) == (2, 1, 1, 2)
    assert m['zero_used_because'] == {'shown_not_used': 1, 'nothing_fitting': 1, 'nothing_shown': 1, 'search_timeout': 1, 'scored_too_few': 1}
    assert (m['tasks'], m['with_exec'], m['no_execution'], m['used_tasks']) == (8, 6, 2, 1)   # only the three new tasks added


def test_scored_too_few_only_exactly_and_only_when_nothing_shown():
    r = [search('p', 0, empty_reason='Scored_Too_Few'), search('q', 0, empty_reason=['scored_too_few']), search('r', 0, empty_reason=5),
         search('s1', 3, empty_reason='scored_too_few'), search('u', 0, empty_reason='other')]
    m = ai.analyze_relevance(r)['main']
    assert (m['nothing_fitting'], m['nothing_shown'], m['search_timeout'], m['scored_too_few']) == (0, 4, 0, 0)


def test_scored_too_few_report_lines_queued_and_domain_shift():
    r = rows() + [search('t1', 0, empty_reason='encode_timeout'), execu('t1', 0, 0), search('f1', 0, empty_reason='scored_too_few'), execu('f1', 0, 0),
                  search('qq', 0, mid_turn=True, empty_reason='scored_too_few'),
                  {'timestamp': ts(), 'event': 'domain_shift', 'session_id': 's', 'empty_reason': 'scored_too_few', 'rendered_n': 0}]
    m = ai.analyze_relevance(r)['main']
    assert (m['scored_too_few'], m['search_timeout'], m['nothing_fitting'], m['queued']) == (1, 1, 2, 1)
    t = ai.relevance_report(r)
    assert 'server had no time: search timed out (empty_reason encode_timeout) 1 · scorer saw too few candidates (empty_reason scored_too_few) 1' in t
    assert 'nothing fitting found (server empty_reason no_use): 2 · nothing shown (no reason given): 1' in t
    assert 'nothing shown 1 · search timed out 1 · scorer saw too few 1 · shown unknown' in t


# ---- 8.4.21: unjudged = the scorer gave no complete reply: its own class, apart from the other server classes and from nothing shown ----
def test_unjudged_is_its_own_class_with_its_own_report_line():
    r = rows() + [search('u1', 0, empty_reason='unjudged'), execu('u1', 0, 0), search('u2', 0, empty_reason='unjudged'),
                  search('f1', 0, empty_reason='scored_too_few'), search('x1', 0, empty_reason='Unjudged'), search('s1', 3, empty_reason='unjudged')]
    m = ai.analyze_relevance(r)['main']
    assert (m['unjudged'], m['scored_too_few'], m['search_timeout'], m['nothing_fitting'], m['nothing_shown']) == (2, 1, 0, 2, 2)
    assert m['zero_used_because'].get('unjudged') == 1
    t = ai.relevance_report(r)
    assert 'unjudged (scorer gave no complete reply) 2' in t
    assert 'unjudged (scorer gave no complete reply) 1' in t.split('shown unknown')[1]
    assert 'search timed out (empty_reason encode_timeout) 0 · scorer saw too few candidates (empty_reason scored_too_few) 1' in t
