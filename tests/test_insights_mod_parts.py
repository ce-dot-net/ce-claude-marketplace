"""mod_parts rows (one per session end, or per session without a proper end from its heartbeat file): the insights text gets one 'mods:' line.
Synthetic rows only."""
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'plugins/ace/shared-hooks/utils'))
import ace_insights_analyzer as ai  # noqa: E402

NOW = (datetime.now(timezone.utc) - timedelta(minutes=5)).strftime('%Y-%m-%dT%H:%M:%SZ')
OLD = (datetime.now(timezone.utc) - timedelta(hours=100)).strftime('%Y-%m-%dT%H:%M:%SZ')


def parts(sid, never, failed=0, ended='session_end', ts=NOW, registered=5):
    seen = {n: {'n': 1, 'slow_ms': 3} for n in ('session.start', 'session.end', 'turn.start', 'session.compact', 'job.heartbeat') if n not in never}
    return {'timestamp': ts, 'event': 'mod_parts', 'parts': seen, 'never': list(never), 'registered': registered, 'seen': registered - len(never),
            'failed': failed, 'ended': ended, 'session_id': sid, 'source': 'mod', 'plugin_version': '8.4.35'}


def line(rows, hours=24):
    out = [x for x in ai.generate_text_report(rows, hours=hours).split('\n') if x.startswith('mods:')]
    assert len(out) == 1, out
    return out[0]


def test_counts_sessions_failures_never_seen_and_no_end():
    rows = [parts('a', ['session.compact']), parts('b', ['session.compact', 'turn.start'], failed=2), parts('c', ['session.compact', 'session.end'], ended='no_end')]
    l = line(rows)
    assert l.startswith('mods: 4 of 5 parts seen in the last 24h in 3 sessions, 1 with a failure;')
    assert 'never seen in any session: session.compact;' in l
    assert 'sessions without a proper end: 1;' in l
    assert l.endswith('rows by end: session_end 2, unload 0, no_end 1')


def test_rows_outside_the_window_are_not_counted():
    rows = [parts('a', []), parts('old', ['turn.start'], failed=1, ended='no_end', ts=OLD)]
    l = line(rows)
    assert 'in 1 sessions, 0 with a failure' in l and 'never seen in any session: none' in l and 'without a proper end: 0;' in l


def test_no_rows_from_an_older_plugin_is_said_and_not_an_error():
    rows = [{'timestamp': NOW, 'event': 'search', 'hook': 'UserPromptSubmit', 'session_id': 's'}]
    assert line(rows) == 'mods: no mod_parts rows in the last 24h (older plugin, or no session ended yet)'


def test_mod_parts_is_a_known_event_and_hostile_names_are_left_out():
    bad = parts('x', ['session.compact'])
    bad['never'] = ['session.compact', '\x1b[31mFAKE LINE\n', 'x' * 500, 7]
    bad['session_id'] = ['not', 'a', 'string']
    l = line([bad, parts('a', ['session.compact'])])
    assert '\x1b' not in l and 'FAKE' not in l and 'x' * 50 not in l
    assert 'never seen in any session: session.compact;' in l
    assert 'mod_parts' not in '\n'.join(ai.unknown_events_line([parts('a', [])]))


def test_rows_by_end_kind_counts_unload_and_other_values():
    rows = [parts('a', [], ended='unload'), parts('a', []), parts('b', [], ended='no_end'), parts('c', [], ended='\x1bweird')]
    l = line(rows)
    assert 'in 3 sessions' in l and l.endswith('rows by end: session_end 1, unload 1, no_end 1, other 1') and '\x1b' not in l


def test_a_name_with_a_trailing_newline_is_not_a_name():
    l = line([parts('a', ['session.compact\n']), parts('b', ['session.compact\n'])])
    assert 'never seen in any session: none;' in l and 'session.compact\n' not in l
