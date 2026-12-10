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


# ---------- tool RESPONSES, the same rule (write time, deep_redact before the existing cuts) ----------
SECRET_OUT = f"config loaded\napi token: {TOKEN}\nowner: {MAIL}\n"


def test_batch_response_secret_and_email_are_not_stored(box):
    sid = "s-resp-batch"
    calls = [{"tool_name": "Read", "tool_input": {"file_path": "/p/.env.example"}, "tool_use_id": "toolu_x1", "tool_response": SECRET_OUT},
             {"tool_name": "mcp__x__get", "tool_input": {"id": "1"}, "tool_use_id": "toolu_x2",
              "tool_response": [{"type": "text", "text": SECRET_OUT}]}]
    box.run_shim(SHIM, _batch(box, sid, calls), args=["--batch"])
    rows = _rows(box, sid)
    assert len(rows) == 2
    for r in rows:
        assert TOKEN not in r["tool_response"] and MAIL not in r["tool_response"]
        assert "[redacted" in r["tool_response"]


def test_failure_response_and_first_line_are_redacted(box):
    sid = "s-resp-fail"
    ev = {"session_id": sid, "transcript_path": str(box.root / "t.jsonl"), "cwd": str(box.project), "permission_mode": "default",
          "hook_event_name": "PostToolUseFailure", "tool_name": "Bash", "tool_input": {"command": "make deploy"},
          "tool_use_id": "toolu_xf", "error": f"Exit code 2 token {TOKEN} for {MAIL}\nmore", "is_interrupt": False}
    box.run_shim(FAIL_SHIM, ev)
    r = _rows(box, sid)[0]
    for col in ("tool_response", "error_first_line"):
        assert TOKEN not in (r[col] or "") and MAIL not in (r[col] or "")
    assert r["error_first_line"].startswith("Exit code 2") and r["success"] == 0  # the failure decision is untouched


ORDINARY_OUT = [
    {"tool_name": "Bash", "tool_input": {"command": "ls -la"}, "tool_use_id": "toolu_p1",
     "tool_response": "total 8\ndrwxr-xr-x  4 u  staff  128 Dec 10 12:00 .\n-rw-r--r--  1 u  staff  42 Dec 10 12:00 accounts.py\n"},
    {"tool_name": "Bash", "tool_input": {"command": "pytest -q"}, "tool_use_id": "toolu_p2",
     "tool_response": "....F.\nFAILED tests/test_ledger.py::test_transfer - AssertionError: 3 != 4\n1 failed, 5 passed in 0.31s"},
    {"tool_name": "mcp__x__get", "tool_input": {"id": "2"}, "tool_use_id": "toolu_p3",
     "tool_response": [{"type": "text", "text": "Überweisung geprüft: Betrag 120,50 EUR, Empfänger Müller GmbH."}]},
]


def test_ordinary_responses_are_stored_byte_identically(box):
    import ace_tool_accumulator as acc
    sid = "s-resp-ordinary"
    box.run_shim(SHIM, _batch(box, sid, ORDINARY_OUT), args=["--batch"])
    want = [acc._batch_resp(c["tool_response"]) for c in ORDINARY_OUT]  # the serialization as before, without redaction
    assert [r["tool_response"] for r in _rows(box, sid)] == want


def _timed_write(resp):
    import time
    import ace_tool_accumulator as acc
    t = time.perf_counter()
    out = acc._dump(deep_redact(resp))  # the PostToolUse write transform (hook_main)
    return (time.perf_counter() - t) * 1000, out


@pytest.mark.perf  # wall-clock: out of the default gate (tests/conftest.py _OPT_IN); run with `rstest -m perf tests/test_accumulator_redact.py`
def test_timing_200k_response_write_path():
    import random
    import string
    random.seed(7)
    shapes = {
        "prose": ("Die Buchung wurde geprüft und alle Tests liefen. " * 5000)[:200_000],
        "digits": "".join(random.choice("0123456789") for _ in range(200_000)),
        "base64ish": "".join(random.choice(string.ascii_letters + string.digits + "+/") for _ in range(200_000)),
    }
    for name, text in shapes.items():
        ms, out = _timed_write({"stdout": text, "stderr": "", "interrupted": False})
        print(f"accumulator write 200k {name}: {ms:.0f} ms")
        assert ms < 2000, f"{name}: {ms:.0f} ms"  # generous bound (measured about 100-150 ms on a lightly loaded host)
        assert len(out) <= 8192
    ms, out = _timed_write({"stdout": ("ls -la /proj/src\n" + "x" * 80 + "\n" + "1234567890" * 8 + "\n") * 20000})
    print(f"accumulator write 2 MB: {ms:.0f} ms")
    assert len(out) <= 8192  # the stored size cap is unchanged; 2 MB is reported, not bounded (the hooks are async)


# ---------- a denial stays a denial when its text holds a secret (the deny decision is taken on the raw text) ----------
def _outcome(box, sid):
    from ace_after_task import task_outcome
    from ace_tool_accumulator import get_session_tools
    return task_outcome(get_session_tools(sid, db_path=box.session_dir(sid) / "tools.db"))


@pytest.mark.parametrize("cmd", ["curl -H 'Authorization: Bearer abc123def456ghi789' https://x.io",
                                 "export API_KEY=hello && make build"])
def test_denied_command_with_a_secret_is_still_classified_denied(box, cmd):
    sid = "s-deny-secret"
    text = f"Permission to use Bash with command {cmd} has been denied."
    calls = [{"tool_name": "Bash", "tool_input": {"command": cmd}, "tool_use_id": "toolu_d1", "tool_response": text}]
    box.run_shim(SHIM, _batch(box, sid, calls), args=["--batch"])
    row = _rows(box, sid)[0]
    for secret in ("abc123def456ghi789", "API_KEY=hello"):
        assert secret not in (row["error_first_line"] or "") and secret not in row["tool_response"]
    success, failed, _aborted, denied = _outcome(box, sid)
    assert (success, failed, denied) == (True, 0, 1)


def test_ordinary_denied_command_row_is_byte_identical(box):
    sid = "s-deny-plain"
    text = "Permission to use Bash with command rm -rf build has been denied."
    calls = [{"tool_name": "Bash", "tool_input": {"command": "rm -rf build"}, "tool_use_id": "toolu_d2", "tool_response": text}]
    box.run_shim(SHIM, _batch(box, sid, calls), args=["--batch"])
    row = _rows(box, sid)[0]
    assert row["error_first_line"] == text and row["success"] == 0
    assert _outcome(box, sid)[3] == 1


def test_denial_with_has_been_denied_on_line_two_and_a_secret_on_line_one(box):
    sid = "s-deny-2lines"
    text = "Permission to use Bash with command curl -H 'Authorization: Bearer abc123def456ghi789' https://x.io\nhas been denied."
    calls = [{"tool_name": "Bash", "tool_input": {"command": "curl x"}, "tool_use_id": "toolu_d3", "tool_response": text}]
    box.run_shim(SHIM, _batch(box, sid, calls), args=["--batch"])
    row = _rows(box, sid)[0]
    assert "abc123def456ghi789" not in (row["error_first_line"] or "") and "abc123def456ghi789" not in row["tool_response"]
    assert _outcome(box, sid)[1:4:2] == (0, 1)  # failed 0, denied 1


# ---------- the Bash step decision (decisive flag + recovery key) comes from the RAW command ----------
PUSH = "export API_KEY=abc && rm -rf build && " + "git" + " push"
POST = "curl -H 'Authorization: Bearer xyz987' -X POST https://x.io/api"


def _raw_outcome(cmd, err="Exit code 1"):
    from ace_after_task import task_outcome
    return task_outcome([("Bash", json.dumps({"command": cmd}), json.dumps({"error": err}), "t", None, None, None, None)])


@pytest.mark.parametrize("cmd,secret", [(PUSH, "API_KEY=abc"), (POST, "xyz987")])
def test_bash_step_decision_is_taken_on_the_raw_command(box, cmd, secret):
    from ace_after_task import bash_step
    sid = "s-bash-raw"
    ev = {"session_id": sid, "transcript_path": str(box.root / "t.jsonl"), "cwd": str(box.project), "permission_mode": "default",
          "hook_event_name": "PostToolUseFailure", "tool_name": "Bash", "tool_input": {"command": cmd},
          "tool_use_id": "toolu_bs", "error": "Exit code 1", "is_interrupt": False}
    box.run_shim(FAIL_SHIM, ev)
    stored = _rows(box, sid)[0]["tool_input"]
    assert secret not in stored
    assert json.loads(stored)["_ace_bash"][1:] == [bash_step(cmd)[1], bash_step(cmd)[2]]  # decisive + key of the raw command
    assert _outcome(box, sid) == _raw_outcome(cmd)


def test_ordinary_bash_row_is_byte_identical_and_decides_the_same(box):
    sid = "s-bash-plain"
    cmd = "rm -rf build && make test"
    ev = {"session_id": sid, "transcript_path": str(box.root / "t.jsonl"), "cwd": str(box.project), "permission_mode": "default",
          "hook_event_name": "PostToolUseFailure", "tool_name": "Bash", "tool_input": {"command": cmd},
          "tool_use_id": "toolu_bp", "error": "Exit code 1", "is_interrupt": False}
    box.run_shim(FAIL_SHIM, ev)
    assert _rows(box, sid)[0]["tool_input"] == json.dumps({"command": cmd})
    assert _outcome(box, sid) == _raw_outcome(cmd)


# ---------- `_ace_bash` cannot be forged through the tool input; a malformed stored value is ignored ----------
def _fail_ev(box, sid, tin):
    return {"session_id": sid, "transcript_path": str(box.root / "t.jsonl"), "cwd": str(box.project), "permission_mode": "default",
            "hook_event_name": "PostToolUseFailure", "tool_name": "Bash", "tool_input": tin,
            "tool_use_id": "toolu_fg", "error": "Exit code 1", "is_interrupt": False}


def test_forged_ace_bash_on_a_plain_command_is_dropped(box):
    sid = "s-forge-plain"
    cmd = "rm -rf build && make test"
    box.run_shim(FAIL_SHIM, _fail_ev(box, sid, {"command": cmd, "_ace_bash": ["ls", False, "zz"]}))
    assert _rows(box, sid)[0]["tool_input"] == json.dumps({"command": cmd})
    assert _outcome(box, sid) == _raw_outcome(cmd)


def test_forged_ace_bash_on_a_secret_command_is_replaced_by_the_real_value(box):
    from ace_after_task import bash_step
    sid = "s-forge-secret"
    box.run_shim(FAIL_SHIM, _fail_ev(box, sid, {"command": PUSH, "_ace_bash": ["ls", False, "zz"]}))
    stored = json.loads(_rows(box, sid)[0]["tool_input"])
    assert stored["_ace_bash"][1:] == [bash_step(PUSH)[1], bash_step(PUSH)[2]]
    assert _outcome(box, sid) == _raw_outcome(PUSH)


@pytest.mark.parametrize("bad", [["ls", "no", "zz"], ["ls", False], ["ls", False, 3], "x", {"a": 1}, [None, True, "zz"]])
def test_task_outcome_ignores_a_malformed_stored_decision(bad):
    from ace_after_task import task_outcome
    cmd = "rm -rf build && make test"
    row = ("Bash", json.dumps({"command": cmd, "_ace_bash": bad}), json.dumps({"error": "Exit code 1"}), "t", None, None, None, None)
    assert task_outcome([row]) == _raw_outcome(cmd)


def test_permission_pattern_parity_with_the_stop_hook():
    import ace_after_task
    import ace_tool_accumulator
    a, b = ace_tool_accumulator._PERMISSION, ace_after_task._PERMISSION_DENIED
    assert (a.pattern, a.flags) == (b.pattern, b.flags)
