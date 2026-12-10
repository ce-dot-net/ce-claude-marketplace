#!/usr/bin/env python3
"""The tool accumulator (guarded-seat fallback, ace_tool_accumulator.py) redacts the tool input at WRITE time with the same
deep_redact() the Stop hook applies (utils/redact.py, the twin of mod/lib/redact.ts): a token or an e-mail inside an Agent
tool's prompt never reaches the local sqlite row; an ordinary input is stored byte-identically to before (json.dumps)."""
import json

import pytest

from redact import deep_redact, redact
from test_posttoolbatch_accumulator import SHIM, FAIL_SHIM, _batch, _rows
from test_stop_v8 import Box

TOKEN = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"
MAIL = "jane.doe@acme-corp.de"


@pytest.fixture
def box(tmp_path):
    return Box(tmp_path)


def test_agent_prompt_secret_and_email_are_not_stored(box):
    sid = "s-redact"
    inp = {"description": "fix login", "prompt": f"the token {TOKEN} fails, mail {MAIL}", "subagent_type": "general-purpose"}
    calls = [{"tool_name": "Agent", "tool_input": inp, "tool_use_id": "toolu_r1", "tool_response": "done"}]
    p = box.run_shim(SHIM, _batch(box, sid, calls), args=["--batch"])
    assert p.returncode == 0, p.stderr
    stored = _rows(box, sid)[0]["tool_input"]
    assert TOKEN not in stored and MAIL not in stored
    assert "[redacted" in stored
    assert json.loads(stored)["subagent_type"] == "general-purpose"  # the structure is kept, only strings are redacted


def test_failure_path_redacts_the_input_too(box):
    sid = "s-redact-fail"
    ev = {"session_id": sid, "transcript_path": str(box.root / "t.jsonl"), "cwd": str(box.project), "permission_mode": "default",
          "hook_event_name": "PostToolUseFailure", "tool_name": "Bash", "tool_input": {"command": f"curl -H 'Authorization: token {TOKEN}' x"},
          "tool_use_id": "toolu_rf", "error": "Exit code 1", "is_interrupt": False}
    box.run_shim(FAIL_SHIM, ev)
    assert TOKEN not in _rows(box, sid)[0]["tool_input"]


ORDINARY = [
    {"tool_name": "Read", "tool_input": {"file_path": "/p/ledger/accounts.py"}, "tool_use_id": "toolu_o1", "tool_response": "x"},
    {"tool_name": "Bash", "tool_input": {"command": "pytest -q tests/test_ledger.py && git status --short"}, "tool_use_id": "toolu_o2",
     "tool_response": "ok"},
    {"tool_name": "Agent", "tool_input": {"description": "Prüfung", "prompt": "Bitte prüfe die Buchungslogik in ledger/accounts.py und "
     "schreibe die fehlenden Tests für Überweisungen."}, "tool_use_id": "toolu_o3", "tool_response": "fertig"},
]


def test_ordinary_inputs_are_stored_byte_identically(box):
    sid = "s-ordinary"
    box.run_shim(SHIM, _batch(box, sid, ORDINARY), args=["--batch"])
    assert [r["tool_input"] for r in _rows(box, sid)] == [json.dumps(c["tool_input"]) for c in ORDINARY]


def test_redact_is_idempotent_so_the_stop_hook_redacting_again_changes_nothing():
    for s in (f"the token {TOKEN} fails, mail {MAIL}", f"curl -H 'Authorization: token {TOKEN}' x"):
        once = redact(s)
        assert redact(once) == once
    v = {"prompt": f"x {TOKEN} {MAIL}", "n": [f"{MAIL}"]}
    assert deep_redact(deep_redact(v)) == deep_redact(v)
