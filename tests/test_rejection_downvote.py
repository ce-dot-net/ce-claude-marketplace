#!/usr/bin/env python3
"""User rejection as a downvote on the NEXT task's trace (server-team spec, Python chain + phrase parity with the mod).

- A human main prompt (no machine prompt, no slash command) <= 300 chars holding a REJECTION_PHRASES phrase as a whole
  word, not negated ("nicht falsch" / "not wrong"), is a rejection of the previous main task.
- Each main learn stores <session dir>/last-main-applied.json {task_session_id, applied_log_ids, at}. A rejection with
  evidenced previous ids (< 6 h) and the server gate on (search response feedback_downvote, < 7 days; env
  ACE_FEEDBACK_DOWNVOTE=1/0 overrides; default off) adds feedback {kind: downvote, applied_log_ids} to the next main trace.
- Relevance row rejection_detected {matched, downvote_sent, prev_task (8 chars)}, never the prompt text.
"""
import json
import re
import subprocess
import sys
import time
from pathlib import Path

import pytest

from test_stop_v8 import Box, ORG_ID, PROJECT_ID, WORK, box  # noqa: F401  (puts shared-hooks on sys.path)
from ace_feedback import REJECTION_PHRASES, rejection_probe  # noqa: E402

REPO = Path(__file__).resolve().parent.parent
MOD = REPO / "plugins" / "ace" / "mod"
BEFORE = REPO / "plugins" / "ace" / "shared-hooks" / "ace_before_task.py"
CASES = json.loads((MOD / "tests" / "fixtures" / "rejection_cases.ts").read_text()[len("export default "):])
A = "11c8834e-fcca-5c36-9897-000000000001"


@pytest.mark.parametrize("case", CASES, ids=[c["text"][:40] for c in CASES])
def test_rejection_cases(case):
    assert rejection_probe(case["text"])["matched"] == case["match"]


def test_phrase_list_parity_with_the_mod():
    src = (MOD / "lib" / "evidence.ts").read_text()
    m = re.search(r"export const REJECTION_PHRASES = (\[.*?\])", src, re.S)
    assert m and json.loads(m.group(1)) == list(REJECTION_PHRASES)


def _prompt(box, sid, text, **env):
    ev = {"session_id": sid, "prompt": text, "cwd": str(box.project), "hook_event_name": "UserPromptSubmit"}
    p = subprocess.run([sys.executable, str(BEFORE)], input=json.dumps(ev), capture_output=True, text=True,
                       timeout=60, cwd=str(box.project), env=box.env(ACE_PROJECT_ID=PROJECT_ID, ACE_ORG_ID=ORG_ID, **env))
    assert p.returncode == 0, p.stderr


def _task(box, sid, tsid, answer, **env):
    box.write_state(sid, user_prompt="refactor the parser module", pattern_ids=[A], retrieval_id="ret-1",
                    retrieval_log_ids={A: 7}, task_session_id=tsid, render_variant="budget")
    box.seed_tools(sid, WORK)
    p = box.run_after_task(box.stop_event(sid, last_assistant_message=answer), ACE_PROJECT_ID=PROJECT_ID, ACE_ORG_ID=ORG_ID, **env)
    assert p.returncode == 0, p.stderr
    return box.cli_calls("learn")[-1]["trace"]


def _flow(box, sid, prev_answer, reply, **env):
    t1 = _task(box, sid, "tsid-aaaaaaaa-1", prev_answer, **env)
    rec = json.loads((box.session_dir(sid) / "last-main-applied.json").read_text())
    assert rec["task_session_id"] == "tsid-aaaaaaaa-1" and rec["applied_log_ids"] == t1["applied_log_ids"]
    _prompt(box, sid, reply, **env)
    return _task(box, sid, "tsid-bbbbbbbb-2", "did something else", **env)


















def test_search_response_gate_is_persisted():
    import plugin_data_dir
    plugin_data_dir.store_server_switches({"similar_patterns": [], "feedback_downvote": True})
    assert plugin_data_dir.stored_feedback_downvote() is True
    plugin_data_dir.store_server_switches({"similar_patterns": []})  # missing field keeps the stored value
    assert plugin_data_dir.stored_feedback_downvote() is True
    plugin_data_dir.store_server_switches({"feedback_downvote": "yes"})  # invalid ignored
    assert plugin_data_dir.stored_feedback_downvote() is True
    plugin_data_dir.store_server_switches({"feedback_downvote": False})
    assert plugin_data_dir.stored_feedback_downvote() is False


# ---- 8.2.9: the per-prompt check row, the skipped-task record, the wider guards ----

def _skipped_stop(box, sid, tsid):
    """A main Stop with a state but no substantial work (no tool rows): learn_skipped no_substantial_work."""
    box.write_state(sid, user_prompt="refactor the parser module", pattern_ids=[A], retrieval_id="ret-1",
                    retrieval_log_ids={A: 7}, task_session_id=tsid, render_variant="budget")
    p = box.run_after_task(box.stop_event(sid, last_assistant_message="just talking"), ACE_PROJECT_ID=PROJECT_ID, ACE_ORG_ID=ORG_ID)
    assert p.returncode == 0, p.stderr


# ---- restored (S1b): the Python Stop side of the vote contract (the mod's prompt.submit writes pending-downvote.json) ----

def _pending(box, sid, ids, age_s=0):
    d = box.session_dir(sid)
    d.mkdir(parents=True, exist_ok=True)
    (d / "pending-downvote.json").write_text(json.dumps({"applied_log_ids": ids, "at": time.time() - age_s,
                                                          "task_session_id": "tsid-aaaaaaaa-1"}))


def test_mod_pending_downvote_rides_the_next_python_trace_once(box):
    sid = "rej-s1b-1"
    _task(box, sid, "tsid-aaaaaaaa-1", "applied " + A)
    rec = json.loads((box.session_dir(sid) / "last-main-applied.json").read_text())
    assert rec["task_session_id"] == "tsid-aaaaaaaa-1" and rec["applied_log_ids"] == [7]
    _pending(box, sid, [7])
    assert _task(box, sid, "tsid-bbbbbbbb-2", "next")["feedback"] == {"kind": "downvote", "applied_log_ids": [7]}
    assert "feedback" not in _task(box, sid, "tsid-cccccccc-3", "again"), "a downvote is sent once"


def test_pending_downvote_older_than_6h_is_ignored(box):
    sid = "rej-s1b-2"
    _pending(box, sid, [7], age_s=7 * 3600)
    assert "feedback" not in _task(box, sid, "tsid-aaaaaaaa-1", "applied " + A)


def test_skipped_main_task_replaces_the_record_with_empty_ids_s1b(box):
    sid = "rej-s1b-3"
    _task(box, sid, "tsid-aaaaaaaa-1", "applied " + A)
    _skipped_stop(box, sid, "tsid-bbbbbbbb-2")
    rec = json.loads((box.session_dir(sid) / "last-main-applied.json").read_text())
    assert rec["task_session_id"] == "tsid-bbbbbbbb-2" and rec["applied_log_ids"] == []


def test_main_stop_without_state_keeps_the_previous_record_s1b(box):
    sid = "rej-s1b-4"
    _task(box, sid, "tsid-aaaaaaaa-1", "applied " + A)
    p = box.run_after_task(box.stop_event(sid, last_assistant_message="notified"), ACE_PROJECT_ID=PROJECT_ID, ACE_ORG_ID=ORG_ID)  # no state
    assert p.returncode == 0, p.stderr
    rec = json.loads((box.session_dir(sid) / "last-main-applied.json").read_text())
    assert rec["task_session_id"] == "tsid-aaaaaaaa-1" and rec["applied_log_ids"] == [7]

