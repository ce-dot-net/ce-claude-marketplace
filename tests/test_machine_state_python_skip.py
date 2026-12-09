"""8.4.7: the Python Stop (guarded seats) skips a machine task state (task_origin) and never replaces the human task's rejection record."""
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
for p in (REPO / "plugins" / "ace" / "shared-hooks", REPO / "plugins" / "ace" / "shared-hooks" / "utils", REPO / "plugins" / "ace" / "utils"):
    sys.path.insert(0, str(p))
import ace_after_task as A  # noqa: E402
import ace_feedback  # noqa: E402


def _spy(monkeypatch, state):
    calls = []
    monkeypatch.setattr(A, "load_state", lambda *a, **k: state)
    monkeypatch.setattr(A, "load_task_session_id", lambda *a, **k: state.get("task_session_id"))
    monkeypatch.setattr(ace_feedback, "record_main_applied", lambda *a, **k: calls.append(a))
    return calls


def test_machine_state_never_writes_the_main_record(monkeypatch):
    calls = _spy(monkeypatch, {"task_session_id": "t-machine", "task_origin": "peer"})
    A._note_main_skipped("p", "s", None, "Stop")
    assert calls == []


def test_human_skip_still_writes_the_record(monkeypatch):
    calls = _spy(monkeypatch, {"task_session_id": "t-human"})
    A._note_main_skipped("p", "s", None, "Stop")
    assert len(calls) == 1
