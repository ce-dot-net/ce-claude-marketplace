"""The Python readers of the mod's server switches use the windows of the mod's ONE table (plugins/ace/mod/lib/cohort.ts SWITCH_WINDOW_S, one JSON line):
ace_trace_queue.py WEAK_MAX_AGE (the weak_rejection switch at replay) and plugin_data_dir.py RENDER_FULL_PCT_MAX_AGE (the full-steps switch)."""
import json
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
UTILS = REPO / "plugins" / "ace" / "shared-hooks" / "utils"
sys.path.insert(0, str(UTILS))

import ace_trace_queue  # noqa: E402
import plugin_data_dir  # noqa: E402


def table():
    src = (REPO / "plugins" / "ace" / "mod" / "lib" / "cohort.ts").read_text(encoding="utf-8")
    m = re.search(r"^export const SWITCH_WINDOW_S: Record<string, number> = (\{.*\})$", src, re.M)
    assert m, "lib/cohort.ts: SWITCH_WINDOW_S must stay one JSON line"
    return json.loads(m.group(1))


def test_weak_rejection_window_is_the_tables():
    assert ace_trace_queue.WEAK_MAX_AGE == table()["weak-rejection.json"] == 6 * 3600


def test_full_steps_window_is_the_tables():
    assert plugin_data_dir.RENDER_FULL_PCT_MAX_AGE == table()["full-steps.json"] == 7 * 86400
