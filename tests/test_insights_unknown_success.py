"""8.4.16: a null/missing execution `success` is UNKNOWN: never a failure, never in a rate's denominator."""
from __future__ import annotations
import sys
from datetime import datetime, timezone, timedelta
from pathlib import Path

ROOT = Path(__file__).parent.parent
sys.path.insert(0, str(ROOT / "plugins" / "ace" / "shared-hooks" / "utils"))
from ace_insights_analyzer import (analyze_sessions, calculate_helpfulness, calculate_trends, extract_task_data_for_evaluation,
                                   generate_text_report, split_into_tasks)

NOW = datetime.now(timezone.utc)


def _ts(m): return (NOW - timedelta(minutes=m)).isoformat().replace("+00:00", "Z")


def _ex(m, success, pat=1, sid="s1", **kw):
    e = {"timestamp": _ts(m), "event": "execution", "hook": "Stop", "session_id": sid, "agent_type": "main",
         "patterns_used_count": pat, "tools_executed": 1, "learning_sent": True, "task_session_id": f"t{m}", **kw}
    if success is not ...: e["success"] = success
    return e


def _sess(*vals):
    return analyze_sessions([_ex(10 + i, v) for i, v in enumerate(vals)], hours=24)["sessions"][0]["success"]


def test_session_all_null_or_missing_is_unknown():
    assert _sess(None, ...) is None


def test_session_null_plus_true_is_true():
    assert _sess(None, True) is True


def test_session_any_false_is_false():
    assert _sess(True, None, False) is False


def test_helpfulness_rate_excludes_unknown():
    h = calculate_helpfulness([_ex(1, True), _ex(2, None), _ex(3, None), _ex(4, False)])
    assert h["success_rate_with_patterns"] == 50.0
    assert h["success_unknown"] == 2
    h = calculate_helpfulness([_ex(1, None), _ex(2, True)])
    assert h["success_rate_with_patterns"] == 100.0


def test_trends_rate_excludes_unknown():
    t = calculate_trends([_ex(1, True), _ex(2, None), _ex(3, False)])
    assert t["current_period"]["success_rate"] == 50.0
    assert t["current_period"]["success_unknown"] == 1


def test_task_success_unknown_when_all_null():
    r = extract_task_data_for_evaluation([{"timestamp": _ts(20), "event": "search", "session_id": "s1", "user_prompt": "p", "patterns_injected": 1},
                                          _ex(10, None)], hours=24)
    assert [t["success"] for t in r["tasks"]] == [None]


def test_recap_unknown_is_not_error():
    out = generate_text_report([{"timestamp": _ts(20), "event": "search", "hook": "UserPromptSubmit", "session_id": "s1", "task_session_id": "t10",
                                 "user_prompt": "p", "agent_type": "main"}, _ex(10, None)], hours=12)
    assert "error/partial" not in out and "unknown" in out


# --- round 2: an all-unknown cohort is n/a, never 0% (no delta, no advantage) ---
def test_all_unknown_cohort_rate_is_none_and_no_advantage():
    h = calculate_helpfulness([_ex(1, None, pat=1), _ex(2, None, pat=0), _ex(3, True, pat=0)])
    assert h["success_rate_with_patterns"] is None
    assert h["success_rate_without_patterns"] == 100.0
    assert h["pattern_advantage"] is None


def test_both_unknown_no_advantage():
    h = calculate_helpfulness([_ex(1, None, pat=1), _ex(2, None, pat=0)])
    assert (h["success_rate_with_patterns"], h["success_rate_without_patterns"], h["pattern_advantage"]) == (None, None, None)


def test_known_cohorts_unchanged():
    h = calculate_helpfulness([_ex(1, True, pat=1), _ex(2, False, pat=1), _ex(3, True, pat=0)])
    assert (h["success_rate_with_patterns"], h["success_rate_without_patterns"], h["pattern_advantage"]) == (50.0, 100.0, -50.0)


def test_trends_all_unknown_period_has_no_delta():
    t = calculate_trends([_ex(1, None)])  # current period unknown, previous period empty
    assert t["current_period"]["success_rate"] is None
    assert t["changes"]["success_rate"] == "N/A"
    t = calculate_trends([_ex(1, None), _ex(60 * 24 + 5, True)])
    assert t["current_period"]["success_rate"] is None and t["changes"]["success_rate"] == "N/A"


def test_text_report_shows_na_not_zero():
    from ace_insights_analyzer import format_insights_report, format_insights_html
    h = calculate_helpfulness([_ex(1, None, pat=1), _ex(2, True, pat=0)])
    tr = calculate_trends([_ex(1, None)])
    s = analyze_sessions([_ex(1, None)], hours=24)
    out = format_insights_report(s, h, [], tr)
    assert "success: n/a" in out and "advantage:      n/a" in out and "success: 0" not in out
    html = format_insights_html(s, h, [], tr)
    assert "n/a" in html and ">0.0%<" not in html


# --- round 3: an empty cohort/period is n/a too; advantage needs known outcomes on BOTH sides ---
def test_empty_period_is_na_and_no_delta():
    t = calculate_trends([_ex(60 * 24 + 5, True)])  # current period empty, previous successful
    assert t["current_period"]["success_rate"] is None
    assert t["changes"]["success_rate"] == "N/A"


def test_missing_without_cohort_gives_no_advantage():
    h = calculate_helpfulness([_ex(1, True, pat=1)])
    assert h["success_rate_without_patterns"] is None
    assert h["pattern_advantage"] is None


# --- round 4: one sweep, every success percentage with no known outcome is n/a ---
def test_helpfulness_no_executions_is_na():
    h = calculate_helpfulness([])
    assert (h["success_rate_with_patterns"], h["success_rate_without_patterns"], h["pattern_advantage"]) == (None, None, None)


def test_engagement_empty_and_no_ace_cohort_is_na():
    from ace_insights_analyzer import compute_ace_engagement
    e = compute_ace_engagement([])
    assert (e["ace_success_rate"], e["overall_success_rate"]) == (None, None)
    e = compute_ace_engagement([{"searches": 0, "success": True}])  # no ACE-assisted task
    assert e["ace_success_rate"] is None and e["overall_success_rate"] == 100.0
    e = compute_ace_engagement([{"searches": 1, "success": None}])
    assert e["ace_success_rate"] is None and e["overall_success_rate"] is None


import pytest as _pt


@_pt.mark.parametrize("entries", [[], [_ex(1, None, pat=1)]])
@_pt.mark.parametrize("kind", ["text", "html1", "html2", "eval_html"])
def test_reports_without_known_outcome_show_no_zero_success(kind, entries):
    import re
    from ace_insights_analyzer import format_insights_report, format_insights_html, generate_evaluated_html
    s, h, t = analyze_sessions(entries, hours=24), calculate_helpfulness(entries), calculate_trends(entries)
    if kind == "text": out = format_insights_report(s, h, [], t)
    elif kind == "html1": out = format_insights_html(s, h, [], t)
    elif kind == "html2": out = format_insights_html(s, h, [], t, raw_entries=entries)
    else:
        out = generate_evaluated_html(extract_task_data_for_evaluation(entries, hours=24), {}, hours=24)
    # no success percentage text of 0 / 0.0 and no advantage figure
    assert not re.search(r"success[^\n<]{0,40}\b0(\.0)?%|(?<![\d.])0(\.0)?%</[^>]*>\s*<div[^>]*>Success Rate|advantage[^\n]{0,30}[+-]?\d+(\.\d)?pp", out, re.I | re.S)


def test_text_report_missing_success_rate_key_is_na_not_zero():
    from ace_insights_analyzer import format_insights_report
    out = format_insights_report(analyze_sessions([], hours=24), calculate_helpfulness([]), [], {"current_period": {}, "changes": {}})
    assert "Success Rate: n/a" in out and "Success Rate: 0%" not in out


def test_html_v2_daily_row_without_known_outcome_has_no_red_bar():
    from ace_insights_analyzer import format_insights_html
    e = [_ex(5, None)]
    out = format_insights_html(analyze_sessions(e, hours=24), calculate_helpfulness(e), [], calculate_trends(e), raw_entries=e)
    assert 'class="daily-row"' in out
    row = out.split('class="daily-row"')[1].split("</div>\n        </div>")[0]
    assert "n/a" in row and "#ef4444" not in row
