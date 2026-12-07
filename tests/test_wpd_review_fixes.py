"""WP-D review fixes (fix(WP-D): review fixes). Subprocess tests via wpd_harness."""
import json
import os
import uuid
from pathlib import Path

import pytest

from wpd_harness import HookEnv, PLUGIN_ROOT

SID = "sess-wpd-fix"
RENDERED = '<ace-patterns shown="1" of="1">{"similar_patterns": []}</ace-patterns>'


def _pattern(pid, content, rank, domain="auth"):
    return {"id": pid, "domain": domain, "content": content, "section": "strategies",
            "confidence": 0.8, "helpful": 3, "harmful": 0, "evidence": [],
            "cumulative_v15_reward": 1.0, "isAtRisk": False, "n_hot_pos": 1, "n_hot_neg": 0,
            "match_factors": {"bandit_rank": rank, "semantic_score": 0.5,
                              "retrieval_log_id": rank + 100}}


@pytest.fixture
def env(tmp_path):
    return HookEnv(tmp_path, project_id="prj_wpd-fix-%s" % uuid.uuid4().hex[:8])


def _compact_event(env):
    return {"session_id": SID, "transcript_path": str(env.tmp / "t.jsonl"), "cwd": str(env.proj),
            "hook_event_name": "SessionStart", "source": "compact"}


# ── must_fix: compact re-inject survives Stop's reap ─────────────────────────

@pytest.mark.parametrize("reaper", ["load_playbook_used", "reap_patterns_used"])
def test_compact_reinject_survives_stop_reap(env, monkeypatch, reaper):
    env.write_state(SID, None, rendered_context=RENDERED)
    monkeypatch.setenv("CLAUDE_PLUGIN_DATA", str(env.pd))
    import patterns_used_state as pus
    getattr(pus, reaper)(SID, None, 'Stop', project_id=env.project_id)
    assert not env.state_file(SID).exists(), "Stop still reaps the state file"
    proc = env.run("ace_sessionstart_compact.sh", _compact_event(env))
    out = json.loads(proc.stdout)
    assert out["hookSpecificOutput"]["additionalContext"] == RENDERED


def test_subagent_stop_reap_does_not_leave_main_sidecar(env, monkeypatch):
    env.write_state(SID, "agent-x", rendered_context=RENDERED)
    monkeypatch.setenv("CLAUDE_PLUGIN_DATA", str(env.pd))
    import patterns_used_state as pus
    pus.load_playbook_used(SID, "agent-x", 'SubagentStop', project_id=env.project_id)
    assert not (env.session_dir(SID) / "rendered-main.txt").exists()


# ── SubagentStart ────────────────────────────────────────────────────────────

def _sa_event(env, agent_id="agent-a1"):
    t = env.tmp / "main.jsonl"
    t.write_text(json.dumps({"message": {"content": [{"type": "tool_use", "name": "Agent",
                 "input": {"subagent_type": "coder", "prompt": "Do the thing"}}]}}) + "\n")
    return {"session_id": SID, "transcript_path": str(t), "cwd": str(env.proj),
            "hook_event_name": "SubagentStart", "agent_id": agent_id, "agent_type": "coder"}


def test_subagent_resume_reemits_stored_context_without_search(env):
    env.write_state(SID, "agent-a1", task_session_id="tsid-1", rendered_context=RENDERED)
    proc = env.run("ace_subagent_start_wrapper.sh", _sa_event(env))
    assert env.cli_calls() == []
    out = json.loads(proc.stdout)
    assert out["hookSpecificOutput"]["additionalContext"] == RENDERED
    assert out["hookSpecificOutput"]["hookEventName"] == "SubagentStart"


def test_subagent_injection_stores_rendered_context(env):
    env.set_search_response({"count": 1, "retrieval_id": "r1",
                             "similar_patterns": [_pattern("ctx-1111111111-aaaa", "hello", 1)]})
    proc = env.run("ace_subagent_start_wrapper.sh", _sa_event(env))
    ctx = json.loads(proc.stdout)["hookSpecificOutput"]["additionalContext"]
    assert env.read_state(SID, "agent-a1")["rendered_context"] == ctx


def test_subagent_no_project_context_writes_no_default_dir(env):
    (env.proj / ".claude" / "settings.json").unlink()
    proc = env.run("ace_subagent_start_wrapper.sh", _sa_event(env))
    assert proc.returncode == 0
    assert not (env.pd / "projects" / "default" / "sessions" / SID).exists()


def test_compact_exception_is_logged(env):
    env.write_state(SID, None, rendered_context=RENDERED)
    proc = env.run("ace_sessionstart_compact.sh", None, raw_stdin="{not json")
    assert proc.returncode == 0 and proc.stdout.strip() == ""


# ── hooks.json guard ─────────────────────────────────────────────────────────

def test_every_hooks_json_command_path_exists():
    data = json.loads((PLUGIN_ROOT / "hooks" / "hooks.json").read_text())
    missing = []
    for entries in data["hooks"].values():
        for e in entries:
            for h in e["hooks"]:
                rel = h["command"].replace("${CLAUDE_PLUGIN_ROOT}/", "").split()[0]
                if not (PLUGIN_ROOT / rel).exists():
                    missing.append(rel)
    assert not missing, missing


def test_compact_shim_registered_for_sessionstart_compact():
    data = json.loads((PLUGIN_ROOT / "hooks" / "hooks.json").read_text())
    assert any(e.get("matcher") == "compact" and
               any("ace_sessionstart_compact.sh" in h["command"] for h in e["hooks"])
               for e in data["hooks"]["SessionStart"])


def test_stale_precompact_shell_test_removed():
    assert not (PLUGIN_ROOT / "tests" / "test_precompact_sessionstart_handoff.sh").exists()
