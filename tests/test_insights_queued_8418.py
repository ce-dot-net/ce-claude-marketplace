"""8.4.18: a prompt that arrived inside a running turn (search row mid_turn true) is not a task: the plugin deliberately gives it no learn.
The analyzer counts it apart and leaves it out of the main-task denominators and out of 'no execution row'. Synthetic rows only."""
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


def search(t, shown=None, **kw):
    r = {'timestamp': ts(), 'event': 'search', 'hook': 'UserPromptSubmit', 'agent_type': 'main', 'session_id': 's', 'task_session_id': t}
    if shown is not None:
        r['rendered_n'] = shown
    r.update(kw)
    return r


def execu(t, shown, used):
    return {'timestamp': ts(), 'event': 'execution', 'hook': 'Stop', 'agent_type': 'main', 'session_id': 's', 'task_session_id': t,
            'patterns_used_count': shown, 'used_ids_count': used, 'used_source': 'tokens' if used else 'none'}


def rows():
    return [search('t1', 5), execu('t1', 5, 2),
            search('q1', 4, mid_turn=True), search('q2', 3, mid_turn=True),     # queued into t1's running turn, no execution row
            search('t2', 2), execu('t2', 2, 0)]


def test_queued_prompts_are_counted_apart_and_leave_the_main_denominators():
    d = ai.analyze_relevance(rows())
    m = d['main']
    assert m['queued'] == 2
    assert (m['tasks'], m['with_exec'], m['no_execution']) == (2, 2, 0)   # q1, q2 are neither tasks nor 'no execution row'
    assert abs(m['used_share_all'] - 1 / 2) < 1e-9
    assert sum(d['outcomes'].values()) == 2                                # no outcome class for a queued prompt


def test_report_says_it_in_one_counted_line_and_keeps_the_other_numbers():
    t = ai.relevance_report(rows())
    assert 'queued into a running turn: 2, no own task' in t
    assert 'Main tasks: 2 · with execution 2' in t and 'no execution row: 0' in t
    assert 'USED share 1/2 (n < 20)' in t


def test_a_queued_prompt_with_an_execution_row_is_a_task():
    d = ai.analyze_relevance([search('q', 3, mid_turn=True), execu('q', 3, 1)])
    assert (d['main']['queued'], d['main']['tasks'], d['main']['with_exec']) == (0, 1, 1)


def test_mid_turn_must_be_exactly_true_and_other_numbers_are_unchanged():
    base = [search('t1', 5), execu('t1', 5, 2), search('t3', 2)]
    d0 = ai.analyze_relevance(base)['main']
    assert (d0['queued'], d0['tasks'], d0['no_execution']) == (0, 2, 1)       # an ordinary task without execution stays 'no execution'
    for bad in ('true', 1, 'yes', None, False):
        d = ai.analyze_relevance(base + [search('x', 1, mid_turn=bad)])['main']
        assert (d['queued'], d['tasks'], d['no_execution']) == (0, 3, 2)


def test_windows_follow_the_same_split():
    d = ai.analyze_relevance(rows(), splits=[(NOW - timedelta(days=1)).isoformat().replace('+00:00', 'Z')])
    assert [(w['main']['tasks'], w['main']['queued']) for w in d['windows']] == [(0, 0), (2, 2)]


# ---- review fix: a promoted queued prompt had its own turn: its own end rows make it a task ----
def out(ev, t, **kw):
    r = {'timestamp': ts(), 'event': ev, 'session_id': 's', 'task_session_id': t}
    r.update(kw)
    return r


def pair(*ends):
    return [search('A', 3), search('B', 2, mid_turn=True)] + list(ends)


def test_promoted_then_skipped_is_a_task():
    d = ai.analyze_relevance(pair(out('learn_skipped', 'A', reason='no_substantial_work', hook='Stop'), out('learn_skipped', 'B', reason='no_substantial_work', hook='Stop')))
    assert (d['main']['tasks'], d['main']['queued'], d['main']['no_execution']) == (2, 0, 2)
    assert d['outcomes'] == {'skipped:no_substantial_work': 2}


def test_promoted_then_task_replaced_without_queued_flag_is_a_task():
    d = ai.analyze_relevance(pair(out('task_replaced', 'B', by='human_prompt')))
    assert (d['main']['tasks'], d['main']['queued']) == (2, 0) and d['outcomes'].get('replaced') == 1


def test_promoted_then_turn_dropped_is_a_task():
    d = ai.analyze_relevance(pair(out('turn_dropped', 'B', why='anchor_mismatch')))
    assert (d['main']['tasks'], d['main']['queued']) == (2, 0) and d['outcomes'].get('dropped') == 1


def test_promoted_then_session_end_pending_is_a_task():
    d = ai.analyze_relevance(pair(out('session_end_pending', 'B', deferred=False)))
    assert (d['main']['tasks'], d['main']['queued']) == (2, 0) and d['outcomes'].get('session_end_pending') == 1


def test_pure_queued_with_queued_flag_end_rows_stays_apart():
    d = ai.analyze_relevance(pair(out('task_replaced', 'B', by='pending_slot', queued=True), out('session_end_pending', 'B', deferred=False, queued=True)))
    assert (d['main']['tasks'], d['main']['queued']) == (1, 1)
    assert sum(d['outcomes'].values()) == 1


def test_queued_flag_must_be_exactly_true():
    d = ai.analyze_relevance(pair(out('task_replaced', 'B', by='pending_slot', queued='true')))
    assert (d['main']['tasks'], d['main']['queued']) == (2, 0)


def test_a_later_real_end_beats_turn_dropped_and_skips_are_real_outcomes():
    for ends, want in (([out('turn_dropped', 'A', why='anchor_mismatch'), out('learn_skipped', 'A', reason='no_substantial_work', hook='Stop')], 'skipped:no_substantial_work'),
                       ([out('turn_dropped', 'A', why='anchor_mismatch'), out('learn_dispatched', 'A', hook='Stop')], 'dispatched'),
                       ([out('turn_dropped', 'A', why='anchor_mismatch'), out('task_replaced', 'A', by='human_prompt')], 'replaced'),
                       ([out('task_replaced', 'A', by='human_prompt'), out('learn_skipped', 'A', reason='trivial_task', hook='Stop')], 'skipped:trivial_task'),
                       ([out('turn_dropped', 'A', why='anchor_mismatch')], 'dropped')):
        assert ai.analyze_relevance([search('A', 3)] + ends)['outcomes'] == {want: 1}, want
