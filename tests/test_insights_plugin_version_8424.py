"""8.4.24: relevance rows carry plugin_version; the report gets one 'rows by plugin_version' line, only when a row has it. Synthetic rows."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'plugins/ace/shared-hooks/utils'))
import ace_insights_analyzer as ai  # noqa: E402


def row(v=None):
    r = {'timestamp': '2026-12-23T10:00:00Z', 'event': 'search', 'hook': 'UserPromptSubmit', 'agent_type': 'main', 'session_id': 's', 'task_session_id': 't', 'rendered_n': 1}
    if v is not None:
        r['plugin_version'] = v
    return r


def test_counts_rows_by_version():
    out = ai.relevance_report([row('8.4.23'), row('8.4.23'), row('8.4.24'), row()])
    assert 'rows by plugin_version: 8.4.23 2, 8.4.24 1' in out


def test_no_line_without_versions():
    assert 'rows by plugin_version' not in ai.relevance_report([row(), row()])


def test_hostile_values_are_bucketed_and_output_is_clean():
    rows = [row('8.4.23'), row('1.2.3\nFAKE LINE'), row('\x1b[31m9.9.9'), row('9' * 5000), row('1.2.3\n'), row('v1.2.3')]
    out = ai.relevance_report(rows)
    line = [x for x in out.split('\n') if x.startswith('rows by plugin_version')]
    assert len(line) == 1 and '8.4.23 1' in line[0] and 'other 5' in line[0]
    assert '\x1b' not in out and 'FAKE LINE' not in out and '9' * 100 not in out


def test_distinct_versions_capped_at_ten():
    rows = [row('1.0.%d' % i) for i in range(15)]
    line = [x for x in ai.relevance_report(rows).split('\n') if x.startswith('rows by plugin_version')][0]
    assert line.count('1.0.') == 10 and 'other 5' in line
