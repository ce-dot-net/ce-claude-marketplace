"""8.4.7: the REAL Python Stop on a guarded seat (no mod marker): a main task state with task_origin (a machine task) neither
learns nor touches the human task's rejection record (last-main-applied.json); without task_origin the same Stop learns."""
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_learn_search_project as T  # noqa: E402  (its scaffolding: bound project, state seeding, the real Stop, the fake ace-cli)

HUMAN_REC = {"task_session_id": "human-task", "applied_log_ids": [7, 8], "at": 4102444800.0}


def _run(tmp_path, extra):
    a = T._bound(tmp_path / "A", "org_X", "prj_A")
    T._seed_state("prj_A", dict(T.BIND_A, hook_event_name="UserPromptSubmit", **extra), agent=None)
    rec = T._sdir("prj_A") / "last-main-applied.json"
    rec.write_text(json.dumps(HUMAN_REC))
    T._stop(a, a, tmp_path, hook="Stop")
    return rec


def test_machine_state_neither_learns_nor_overwrites_the_human_record(tmp_path, fake_cli_calls):
    rec = _run(tmp_path, {"task_origin": "peer"})
    assert T._learns(fake_cli_calls) == []
    assert json.loads(rec.read_text()) == HUMAN_REC


def test_the_same_stop_without_task_origin_learns(tmp_path, fake_cli_calls):
    _run(tmp_path, {})
    assert len(T._learns(fake_cli_calls)) == 1  # the harness reaches the learn: the skip above is the task_origin gate
