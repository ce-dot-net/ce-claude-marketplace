"""The local `compaction` row (one per compaction the mod's session.compact hook sees) is a known event of /ace-insights. Synthetic rows only."""
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'plugins/ace/shared-hooks/utils'))
import ace_insights_analyzer as ai  # noqa: E402

NOW = (datetime.now(timezone.utc) - timedelta(minutes=5)).strftime('%Y-%m-%dT%H:%M:%SZ')


def test_compaction_is_a_known_event():
    row = {'timestamp': NOW, 'event': 'compaction', 'session_id': 's', 'trigger': 'manual', 'agent': False, 'skipped': False,
           'reset': True, 'lessons_back': 3, 'source': 'mod'}
    assert 'compaction' in ai._KNOWN_EVENTS
    assert 'compaction' not in '\n'.join(ai.unknown_events_line([row]))
