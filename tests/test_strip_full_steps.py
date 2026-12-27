"""strip_full_steps (queue replay with full steps off) cuts the typed messages to the live off cap (2,000 code points, as
mod io/usermsg.ts textMax with full steps off), counted in truncated / truncated_chars; task_answer_end has no off cap of its own."""
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO / "plugins" / "ace" / "shared-hooks" / "utils"))


def test_r7_user_messages_are_cut_to_2000():
    import ace_trace_queue as Q
    t = {"task": "User request: x", "trajectory": [], "result": {"summary": "s"}, "task_answer_end": "the end",
         "user_messages": [{"after_step": 1, "text": "ü" * 8000, "truncated": False, "ts": "2026-12-27T00:00:00Z"},
                           {"after_step": 2, "text": "short", "truncated": False, "ts": "2026-12-27T00:00:01Z"}]}
    out = Q.strip_full_steps(t)
    m = out["user_messages"]
    assert [len(m[0]["text"]), m[0]["truncated"], m[0].get("truncated_chars")] == [2000, True, 6000]
    assert m[1] == t["user_messages"][1]
    assert out["task_answer_end"] == "the end"
    assert len(t["user_messages"][0]["text"]) == 8000          # the queued entry itself is not changed
