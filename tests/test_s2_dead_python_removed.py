"""S2: Python code whose only callers were the retired Python UserPromptSubmit / SubagentStart hooks is gone, and the Python
Stop no longer writes the self-eval ask file (nothing reads it any more)."""
import importlib
import sys
from pathlib import Path

import pytest

from test_stop_v8 import Box, ORG_ID, PROJECT_ID, WORK, box  # noqa: F401  (puts shared-hooks on sys.path)

SHARED = Path(__file__).resolve().parent.parent / "plugins" / "ace" / "shared-hooks"
sys.path.insert(0, str(SHARED / "utils"))

GONE = {
    "ace_cli": ["run_search", "_pin_backoff_active", "check_auth_status"],
    "ace_feedback": ["on_human_prompt", "rejection_probe", "downvote_enabled", "REJECTION_PHRASES"],
    "ace_trace_queue": ["sink_line"],  # auth_held_line stays: the mod runs `ace_trace_queue.py --auth-held`
    "ace_project_context": ["session_notice", "verify_session"],
    "ace_pattern_render": ["render_patterns", "render_patterns_dict", "render_compact_all", "render_layout_a",
                           "render_layout_a_full", "render_layout_a_domain_shift", "layout_a_member", "layout_a_value",
                           "layout_a_applies", "layout_a_hint_on", "layout_a_pct"],
    "patterns_used_state": ["strip_and_gate", "injected_contents", "task_session_id_for"],
}


@pytest.mark.parametrize("mod,name", [(m, n) for m, ns in GONE.items() for n in ns])
def test_dead_symbol_is_gone(mod, name):
    assert not hasattr(importlib.import_module(mod), name), "%s.%s has no live caller and must be deleted" % (mod, name)


def test_stop_writes_no_self_eval_ask_file(box):
    sid = "s2-1"
    box.write_state(sid, user_prompt="refactor the parser module", pattern_ids=["11c8834e-fcca-5c36-9897-000000000001"],
                    retrieval_id="ret-1", retrieval_log_ids={"11c8834e-fcca-5c36-9897-000000000001": 7},
                    task_session_id="tsid-s2-1", render_variant="budget", eval_stats={"avg_relevance": 80, "domains": 2})
    box.seed_tools(sid, WORK)
    p = box.run_after_task(box.stop_event(sid, last_assistant_message="done"), ACE_PROJECT_ID=PROJECT_ID, ACE_ORG_ID=ORG_ID)
    assert p.returncode == 0, p.stderr
    assert len(box.cli_calls("learn")) == 1
    assert not list(box.project.rglob("ace-eval-request.json"))
    import ace_after_task
    assert not hasattr(ace_after_task, "write_eval_request")
