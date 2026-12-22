"""8.4.16: a null/missing execution `success` is UNKNOWN: never a failure, never in a rate's denominator."""
from __future__ import annotations
import sys
from datetime import datetime, timezone, timedelta
from pathlib import Path

ROOT = Path(__file__).parent.parent
sys.path.insert(0, str(ROOT / "plugins" / "ace" / "shared-hooks" / "utils"))
from ace_insights_analyzer import (generate_text_report)

NOW = datetime.now(timezone.utc)


def _ts(m): return (NOW - timedelta(minutes=m)).isoformat().replace("+00:00", "Z")


def _ex(m, success, pat=1, sid="s1", **kw):
    e = {"timestamp": _ts(m), "event": "execution", "hook": "Stop", "session_id": sid, "agent_type": "main",
         "patterns_used_count": pat, "tools_executed": 1, "learning_sent": True, "task_session_id": f"t{m}", **kw}
    if success is not ...: e["success"] = success
    return e


def test_recap_unknown_is_not_error():
    out = generate_text_report([{"timestamp": _ts(20), "event": "search", "hook": "UserPromptSubmit", "session_id": "s1", "task_session_id": "t10",
                                 "user_prompt": "p", "agent_type": "main"}, _ex(10, None)], hours=12)
    assert "error/partial" not in out and "unknown" in out
