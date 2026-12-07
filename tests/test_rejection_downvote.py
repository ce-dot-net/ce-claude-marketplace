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








