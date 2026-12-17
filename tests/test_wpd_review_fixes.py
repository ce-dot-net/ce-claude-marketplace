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





# ── SubagentStart ────────────────────────────────────────────────────────────

def _sa_event(env, agent_id="agent-a1"):
    t = env.tmp / "main.jsonl"
    t.write_text(json.dumps({"message": {"content": [{"type": "tool_use", "name": "Agent",
                 "input": {"subagent_type": "coder", "prompt": "Do the thing"}}]}}) + "\n")
    return {"session_id": SID, "transcript_path": str(t), "cwd": str(env.proj),
            "hook_event_name": "SubagentStart", "agent_id": agent_id, "agent_type": "coder"}










# ── hooks.json guard ─────────────────────────────────────────────────────────





def test_stale_precompact_shell_test_removed():
    assert not (PLUGIN_ROOT / "tests" / "test_precompact_sessionstart_handoff.sh").exists()
