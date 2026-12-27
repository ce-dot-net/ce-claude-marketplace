"""The queue replay decides full steps with the SAME stored switch the mod writes for the trace's project
(full-steps-<sha256(org NUL project)[:16]>.json, {on, at, org, project}; off only for on:false younger than 7 days; env off wins),
and strips a queued full trace to the live off form: no tool_input / tool_response, closed action / result words (the shared
cases in plugins/ace/mod/tests/fixtures/off_form_cases.ts, also run by the mod)."""
import hashlib
import importlib
import json
import sys
import time
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO / "plugins" / "ace" / "shared-hooks" / "utils"))

ORG, PRJ = "org_t", "prj_x"
CANARIES = ["ARGVALUE123", "/Users/alice/private", "LINE_ONE_OF_OUTPUT", "STDERR_TEXT_42", "ERRTEXT_77", "ROWDATA_55", "CELLSRC_66",
            "PATTERNARG_9", "DESCARG_8"]


def _switch_file(root, org, project, body):
    h = hashlib.sha256(("%s\0%s" % (org or "", project)).encode("utf-8")).hexdigest()[:16]
    root.mkdir(parents=True, exist_ok=True)
    (root / ("full-steps-%s.json" % h)).write_text(json.dumps(dict(body, org=org, project=project)))


@pytest.fixture
def pdd(monkeypatch, tmp_path):
    monkeypatch.setenv("CLAUDE_PLUGIN_DATA", str(tmp_path / "ace-pd"))
    monkeypatch.delenv("ACE_TRACE_FULL_STEPS", raising=False)
    import plugin_data_dir
    return importlib.reload(plugin_data_dir)


def test_r6_the_per_project_switch_turns_full_steps_off(pdd, tmp_path):
    _switch_file(tmp_path / "ace-pd", ORG, PRJ, {"on": False, "at": time.time()})
    assert pdd.full_steps_enabled(ORG, PRJ) is False
    assert pdd.full_steps_enabled(ORG, "prj_other") is True          # another project's switch is its own


@pytest.mark.parametrize("body", [{"on": False, "at": time.time() - 8 * 86400}, {"on": False}, {"on": True, "at": time.time()}, {"on": "no", "at": time.time()}])
def test_r6_a_stale_missing_or_non_false_switch_keeps_full_steps_on(pdd, tmp_path, body):
    _switch_file(tmp_path / "ace-pd", ORG, PRJ, body)
    assert pdd.full_steps_enabled(ORG, PRJ) is True


def test_r6_a_file_of_another_binding_under_this_name_does_not_count(pdd, tmp_path):
    _switch_file(tmp_path / "ace-pd", ORG, PRJ, {"on": False, "at": time.time()})
    p = next((tmp_path / "ace-pd").glob("full-steps-*.json"))
    p.write_text(json.dumps({"on": False, "at": time.time(), "org": ORG, "project": "prj_other"}))
    assert pdd.full_steps_enabled(ORG, PRJ) is True


def test_r6_env_off_wins(pdd, monkeypatch):
    monkeypatch.setenv("ACE_TRACE_FULL_STEPS", "No")
    assert pdd.full_steps_enabled(ORG, PRJ) is False


def _full_trace():
    steps = [
        ("Bash", "ok", "cat :: cat /Users/alice/private/notes.txt --flag ARGVALUE123", "LINE_ONE_OF_OUTPUT"),
        ("Bash", "ok", "make :: make", "Stderr: STDERR_TEXT_42"),
        ("Bash", "failed", "make test :: make test", "Error: Exit code 2\nERRTEXT_77"),
        ("mcp__srv__query", "ok", "Called MCP: mcp__srv__query", '{"rows": "ROWDATA_55"}'),
        ("NotebookEdit", "ok", "NotebookEdit", '{"new_source": "CELLSRC_66"}'),
        ("Grep", "ok", "Searched for: PATTERNARG_9", "Found 2 files"),
        ("Agent", "ok", "Spawned task: DESCARG_8 do it", "Task completed"),
    ]
    return {"task": "User request: fix it", "result": {"success": True, "summary": "done"},
            "trajectory": [{"step": i + 1, "tool": t, "action": a, "result": r, "status": s, "tool_input": {"command": "ARGVALUE123"},
                            "tool_response": {"stdout": "LINE_ONE_OF_OUTPUT"}} for i, (t, s, a, r) in enumerate(steps)]}


def test_r6_end_to_end_a_queued_full_trace_is_replayed_in_the_off_form(monkeypatch, tmp_path):
    import ace_trace_queue, ace_cli
    monkeypatch.setenv("CLAUDE_PLUGIN_DATA", str(tmp_path / "ace-pd"))
    monkeypatch.delenv("ACE_TRACE_FULL_STEPS", raising=False)
    monkeypatch.delenv("ACE_TRACE_SINK", raising=False)
    _switch_file(tmp_path / "ace-pd", ORG, PRJ, {"on": False, "at": time.time()})
    got, sent = [], []
    monkeypatch.setattr(ace_trace_queue, "replay", lambda qdir, send, *a, **k: got.append(send) or [])
    monkeypatch.setattr(ace_cli, "_auth_held", lambda: False)
    monkeypatch.setattr(ace_cli, "learn_once", lambda trace, **k: sent.append(trace) or (0, "", True))
    ace_trace_queue._main(["--replay"])
    got[0]({"trace": _full_trace(), "meta": {"org": ORG, "project": PRJ}, "key": "k"})
    body = json.dumps(sent[0])
    assert "tool_input" not in body and "tool_response" not in body
    assert [c for c in CANARIES if c in body] == []
    assert [(s["action"], s["result"]) for s in sent[0]["trajectory"]] == [
        ("Ran cat", "ok"), ("Ran make", "ok"), ("Ran make test", "exit 2"), ("Called mcp__srv__query", "ok"),
        ("NotebookEdit", "ok"), ("Searched", "2 files"), ("Spawned task", "ok")]
    # another project's queued trace keeps the full form
    got[0]({"trace": _full_trace(), "meta": {"org": ORG, "project": "prj_other"}, "key": "k2"})
    assert "tool_input" in json.dumps(sent[1])


def test_off_step_shared_cases():
    import ace_trace_queue
    src = (REPO / "plugins/ace/mod/tests/fixtures/off_form_cases.ts").read_text()
    cases = json.loads(src.split("export default ", 1)[1])
    assert len(cases) > 20
    for c in cases:
        i = c["in"]
        assert (c["in"], ace_trace_queue._off_step(i["tool"], i["status"], i["action"], i["result"])) == (c["in"], (c["out"]["action"], c["out"]["result"]))
