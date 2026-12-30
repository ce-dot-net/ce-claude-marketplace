"""Layout (a) arm in the Python chain: the hooks (UPS, SubagentStart), state key render_layout, the trace field
render_layout, the relevance-log label, queue validity. render_variant itself stays 'budget' | 'full'. Synthetic data only."""
import json
import sys
import uuid
from pathlib import Path

import pytest

from wpd_harness import HookEnv
import ace_trace_queue as Q

IDS = ["ctx-1111111111-aaaa", "ctx-2222222222-bbbb"]


def _pat(pid, rank, content):
    return {"id": pid, "domain": "auth", "content": content, "section": "strategies", "confidence": 0.8, "helpful": 3,
            "harmful": 0, "evidence": ["e \"1\"", "é"], "cumulative_v15_reward": 1.0, "isAtRisk": False,
            "n_hot_pos": 1, "n_hot_neg": 0, "match_factors": {"bandit_rank": rank, "semantic_score": 0.5, "retrieval_log_id": rank + 100}}


RESPONSE = {"count": 2, "retrieval_id": "ret-la", "similar_patterns": [_pat(IDS[0], 2, "second"), _pat(IDS[1], 1, 'first "q" \n é')]}
SID = "sess-layout-a"
ON = {"ACE_RENDER_LAYOUT_A_PCT": "100"}


@pytest.fixture
def henv(tmp_path):
    e = HookEnv(tmp_path, project_id="prj_la_%s" % uuid.uuid4().hex[:6])
    e.set_search_response(RESPONSE)
    e.write_domains({"auth:local": {"count": 3}})
    return e


def _ups(env, **extra):
    ev = {"session_id": SID, "cwd": str(env.proj), "hook_event_name": "UserPromptSubmit",
          "prompt_id": "11111111-1111-4111-8111-111111111111", "transcript_path": str(env.tmp / "t.jsonl"),
          "prompt": "refactor the authentication middleware to use JSON web tokens"}
    p = env.run("ace_before_task_wrapper.sh", ev, extra_env=extra)
    assert p.returncode == 0, p.stderr
    return json.loads(p.stdout).get("hookSpecificOutput", {}).get("additionalContext") if p.stdout.strip() else None


def _search_row(env):
    return [r for r in env.relevance_rows() if r.get("event") == "search"][-1]












# ---------- learn: the trace field render_layout (own optional field, next to render_variant / render_path) ----------
def _learn(box, **state):
    box.write_state("s-la", "main", user_prompt="refactor the parser module", **state)
    box.seed_tools("s-la", WORK)
    p = box.run_after_task(box.stop_event("s-la"), ACE_PROJECT_ID=PROJECT_ID, ACE_ORG_ID=ORG_ID)
    assert p.returncode == 0, p.stderr
    (learn,) = box.cli_calls("learn")
    return learn["trace"]






# ---------- the queue: a trace field is no queue meta; _valid_meta (8.3.0) is untouched ----------
def test_queue_entries_with_the_new_trace_field_stay_valid(tmp_path, monkeypatch):
    monkeypatch.delenv("ACE_TRACE_QUEUE", raising=False)
    qdir = tmp_path / "data" / "trace-queue"
    meta = {"org": "org_t", "project": "prj_t", "retrieval_id": "rid-1", "applied_log_ids": [1, 2], "hook": "Stop", "agent_type": "main"}
    assert Q._valid_meta(meta) and not Q._valid_meta(dict(meta, render_layout="a"))  # meta stays closed: the field lives in the trace
    trace = {"task": "t", "trajectory": [], "result": {"success": True}, "playbook_used": [], "timestamp": "x",
             "render_variant": "budget", "render_path": "python", "render_layout": "a"}
    dead = '{"event":"ace_trace_dead_letter","attempts":4,"status":502,"error":"Server error (502)","timestamp":"x"}\n{"error":{"code":"server_error","status":502,"message":"Server error (502): "}}'
    rows = Q.settle(qdir, "%032x" % 1, trace, meta, 1, dead, now=1_800_000_000.0)
    assert rows[0]["event"] == "learn_requeued", rows
    assert not (qdir / "dead").exists() or not list((qdir / "dead").glob("*.json"))
    f = qdir / ("%032x.json" % 1)
    e = json.loads(f.read_text())
    assert e["trace"]["render_layout"] == "a" and Q._valid_entry(e)


# ---------- review fixes: W2 no sticky field, I3 recap rows, I8 hint value ----------
HINT = {"ACE_RENDER_LAYOUT_A_HINT": "1"}








def test_i8_queue_accepts_the_hint_value(tmp_path, monkeypatch):
    monkeypatch.delenv("ACE_TRACE_QUEUE", raising=False)
    qdir = tmp_path / "data" / "trace-queue"
    meta = {"org": "org_t", "project": "prj_t", "retrieval_id": "rid-1", "applied_log_ids": [1], "hook": "Stop", "agent_type": "main"}
    trace = {"task": "t", "trajectory": [], "result": {"success": True}, "playbook_used": [], "timestamp": "x", "render_layout": "a+hint"}
    dead = '{"event":"ace_trace_dead_letter","attempts":4,"status":502,"error":"Server error (502)","timestamp":"x"}\n{"error":{"code":"server_error","status":502,"message":"Server error (502): "}}'
    assert Q.settle(qdir, "%032x" % 2, trace, meta, 1, dead, now=1_800_000_000.0)[0]["event"] == "learn_requeued"
    assert Q._valid_entry(json.loads((qdir / ("%032x.json" % 2)).read_text()))


def test_i3_recap_has_no_evidenced_use_per_arm_section():
    import time
    import ace_insights_analyzer as I
    now = time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime())
    rows = []
    for arm in ("budget", "full", "budget+layout_a", "full+layout_a+hint"):
        rows.append({"timestamp": now, "event": "execution", "agent_type": "main", "render_cohort": arm,
                     "used_ids_count": 2, "patterns_used_count": 5, "used_source": "tokens", "task_session_id": "t-" + arm})
    out = I.generate_text_report(rows, hours=1)
    # 559f64a6 removed the section on purpose: neither its heading nor any per-arm row may come back, and no other output names the arms
    assert "Evidenced use per arm" not in out and "tasks with evidenced use" not in out, out
    for arm in ("budget", "full", "budget+layout_a", "full+layout_a+hint"):
        assert arm not in out, (arm, out)


# ---------- re-review: zero rendered patterns stamp nothing; PermissionDenied trace carries the stored value ----------
