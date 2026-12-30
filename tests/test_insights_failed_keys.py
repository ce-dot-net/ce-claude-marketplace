"""failed_keys on the task end rows (execution, learn_skipped, trace_sinked; local log only): the insights text gets one 'repeats:' line.
Made-up rows only."""
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'plugins/ace/shared-hooks/utils'))
import ace_insights_analyzer as ai  # noqa: E402

NOW = (datetime.now(timezone.utc) - timedelta(minutes=5)).strftime('%Y-%m-%dT%H:%M:%SZ')
OLD = (datetime.now(timezone.utc) - timedelta(hours=100)).strftime('%Y-%m-%dT%H:%M:%SZ')
A, B, C = 'aaaaaaaaaaaa', 'bbbbbbbbbbbb', 'cccccccccccc'


def end(tsid, keys, event='execution', ts=NOW, **kw):
    return {'timestamp': ts, 'event': event, 'session_id': 's', 'task_session_id': tsid, 'source': 'mod',
            'failed_keys': [{'k': k, 'n': 1, 'rec': rec, 'last': not rec} for k, rec in keys], **kw}


def line(rows, hours=24):
    out = [x for x in ai.generate_text_report(rows, hours=hours).split('\n') if x.startswith('repeats:')]
    assert len(out) == 1, out
    return out[0]


def test_keys_in_more_than_one_task_tasks_and_recovered():
    rows = [end('t1', [(A, False), (B, False)]), end('t2', [(A, True)], event='learn_skipped'), end('t3', [(A, False), (B, False)], event='trace_sinked'),
            end('t4', [(C, False)]),                                     # C in one task only: no repeat
            end('t1', [(A, False)])]                                     # the same task twice (a row written twice) counts once
    assert line(rows) == 'repeats: 2 keys failed in more than one task of the window (in 3 tasks), of which 1 were recovered at least once'


def test_refused_keys_and_old_rows_do_not_count_and_bad_shapes_do_not_break():
    rows = [end('t1', [(A, False)], ts=OLD), end('t2', [(A, False)]),
            {'timestamp': NOW, 'event': 'execution', 'task_session_id': 't3', 'refused_keys': [{'k': A, 'n': 1, 'rec': False, 'last': True, 'by': {'rule': 1}}]},
            {'timestamp': NOW, 'event': 'execution', 'task_session_id': 't4', 'failed_keys': 'bad'},
            {'timestamp': NOW, 'event': 'execution', 'task_session_id': 't5', 'failed_keys': [7, {'k': ['x']}, {'k': 'not hex!'}]},
            {'timestamp': NOW, 'event': 'search', 'task_session_id': 't6', 'failed_keys': [{'k': A}]}]
    assert line(rows) == 'repeats: 0 keys failed in more than one task of the window (in 0 tasks), of which 0 were recovered at least once'
