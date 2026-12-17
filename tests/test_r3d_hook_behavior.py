#!/usr/bin/env python3
"""Round 3d RED: DESIGN §15 + §16 P1-P10 at hook level (fake ace-cli, tmp plugin data).

Evidence: research2/critic-pass2.md §1, cc_hooks_reference.md:2597 (SubagentHandback), :2750-2757
(background_tasks). P8 lives in test_prompt_id_anchor.py, the full Stop
deferral chain in tests/e2e/test_e2e_r3d.py.
"""
import importlib
import json
import subprocess
import sys
import uuid
from unittest.mock import MagicMock, patch

import pytest

from r3d_harness import Box3d, system_message
from wpd_harness import HookEnv, flag_value
from wpa_harness import Env


# ── P1 SubagentStop summary = last SubagentHandback message ─────────────────────────────

REPORT = "## Findings\n" + "the delivered report body. " * 80


def _handback_transcript(box, agent_id, *messages, closing="Now qdrant_search."):
    """Deferred: box.subagent_event() rewrites the agent transcript, so the handback lines are appended after it."""
    return lambda: _write_handback(box, agent_id, messages, closing)


def _write_handback(box, agent_id, messages, closing):
    p = box.agent_transcript(agent_id)
    extra = []
    for i, m in enumerate(messages):
        extra += [{"type": "assistant", "message": {"role": "assistant", "content": [
                      {"type": "tool_use", "id": "toolu_hb_%d" % i, "name": "SubagentHandback",
                       "input": {"message": m}}]}},
                  {"type": "user", "message": {"role": "user", "content": [
                      {"type": "tool_result", "tool_use_id": "toolu_hb_%d" % i, "content": "delivered"}]}}]
    extra.append({"type": "assistant", "message": {"role": "assistant", "content": [{"type": "text", "text": closing}]}})
    with p.open("a") as f:
        f.write("\n".join(json.dumps(e) for e in extra) + "\n")
    return str(p)


def _subagent_trace(box, agent_id, transcript, last="Now qdrant_search.", agent_type="Explore", **state):
    sid = "s-" + agent_id
    box.write_state(sid, agent_id, task_session_id="own-uuid", user_prompt="refactor the parser module", **state)
    box.seed_tools(sid, WORK, agent_id=agent_id)
    ev = box.subagent_event(sid, agent_id, agent_type=agent_type, last_assistant_message=last)
    if callable(transcript):
        transcript = transcript()
    if transcript:
        ev["agent_transcript_path"] = transcript
    p = box.run_after_task(ev, ACE_PROJECT_ID=PROJECT_ID, ACE_ORG_ID=ORG_ID)
    assert p.returncode == 0, p.stderr
    (learn,) = box.cli_calls("learn")
    return learn["trace"]














def _own_prompt_event(box, sid, aid, prompt):
    ev = box.subagent_event(sid, aid, agent_type="Explore", last_assistant_message="done")
    path = ev["agent_transcript_path"]  # the subagent's own first prompt is its task: swap it in, keep the tool lines
    with open(path) as f:
        lines = [json.loads(x) for x in f.read().splitlines() if x.strip()]
    lines[0]["message"]["content"] = prompt
    with open(path, "w") as f:
        f.write("\n".join(json.dumps(x) for x in lines) + "\n")
    return ev










# ── P2 Stop defers while delegated work of this task is still running ───────────────────

def _bg(type_, status="running", **kw):
    return dict({"id": "w0nda8a8l", "type": type_, "status": status, "description": "x"}, **kw)


def _stop(box, sid, background_tasks):
    f = box.write_state(sid, user_prompt="refactor the parser module", pattern_ids=["p1"], retrieval_id="r-1",
                        retrieval_log_ids={"p1": 7})
    box.seed_tools(sid, WORK)
    p = box.run_after_task(box.stop_event(sid, background_tasks=background_tasks),
                           ACE_PROJECT_ID=PROJECT_ID, ACE_ORG_ID=ORG_ID)
    assert p.returncode == 0, p.stderr
    return p, f














# ── P3 trace field name ─────────────────────────────────────────────────────────────────







# ── P4 (verify): --no-stream also on the PermissionDenied learn ─────────────────────────



# ── P5 foreign CLAUDE_PLUGIN_DATA ───────────────────────────────────────────────────────

@pytest.fixture
def pdd(monkeypatch):
    monkeypatch.delenv("CLAUDE_PLUGIN_ROOT", raising=False)
    import plugin_data_dir
    return importlib.reload(plugin_data_dir)


@pytest.mark.parametrize("value", ["/x/data/cursor-tomas-cursor", "/x/data/codex-openai-codex", "/x/data/graceful"])
def test_foreign_plugin_data_is_rejected(pdd, monkeypatch, value):
    monkeypatch.setenv("CLAUDE_PLUGIN_DATA", value)
    root = str(pdd.data_root())
    assert root != value and "cursor" not in root and "codex" not in root


@pytest.mark.parametrize("value", ["/x/data/ace-ce-dot-net-marketplace", "/x/data/ace-inline", "/x/ace"])
def test_own_plugin_data_is_accepted(pdd, monkeypatch, value):
    monkeypatch.setenv("CLAUDE_PLUGIN_DATA", value)
    assert str(pdd.data_root()) == value






# ── §15 / P6 Claude Code floor 2.1.311 ──────────────────────────────────────────────────













# ── P7 forks inherit the parent context: own session, no second injection ───────────────

PROMPT_ID = "f486434d-1111-4222-8333-944455556666"
RESPONSE = {"count": 1, "retrieval_id": "r", "similar_patterns": [{
    "id": "ctx-1234567890-abcd", "content": "p", "section": "s", "confidence": 0.9, "helpful": 1, "harmful": 0,
    "cumulative_v15_reward": 1.0, "isAtRisk": False, "match_factors": {"bandit_rank": 1, "retrieval_log_id": 11}}]}
SID = "cc-r3d"


@pytest.fixture
def env(tmp_path):
    e = HookEnv(tmp_path, project_id="prj_r3d_%s" % uuid.uuid4().hex[:6])
    e.set_search_response(RESPONSE)
    return e


def _parent(env, prompt="sibling agent prompt that belongs to someone else"):
    t = env.tmp / "parent.jsonl"
    t.write_text(json.dumps({"type": "assistant", "message": {"role": "assistant", "content": [
        {"type": "tool_use", "id": "toolu_1", "name": "Agent",
         "input": {"subagent_type": "Explore", "description": "x", "prompt": prompt}},
        {"type": "tool_use", "id": "toolu_2", "name": "Workflow",
         "input": {"script": "agent('secret-script-text-do-not-parse')"}}]}}) + "\n")
    return t














# ── P9 correctness one-liners ───────────────────────────────────────────────────────────

@pytest.fixture
def cli(monkeypatch, tmp_path):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("CLAUDE_PLUGIN_DATA", str(tmp_path / "ace-pd"))
    import ace_cli
    return importlib.reload(ace_cli)


def _res(rc, out=b"", err=b""):
    r = MagicMock()
    r.returncode, r.stdout, r.stderr = rc, out, err
    return r












def _denied_then_api_requests(tmp_path, n, size):
    """2.1.300+ transcripts record each API request's system prompt/tools after the denied result."""
    p = tmp_path / "t.jsonl"
    lines = [json.dumps({"type": "user", "message": {"role": "user", "content": [
        {"type": "tool_result", "content": INFRA_TEXT, "is_error": True, "tool_use_id": "t1"}]}})]
    lines += [json.dumps({"type": "api-request", "system": "s" * size}) for _ in range(n)]
    p.write_text("\n".join(lines) + "\n")
    return str(p)








# ── P10 workflow agents: own transcript -> parent main state -> parent scan ─────────────

def _main_state(env, tsid=PROMPT_ID, prompt="audit the payment webhook retry logic for idempotency bugs"):
    env.write_state(SID, None, task_session_id=tsid, user_prompt=prompt)
    return prompt


def _query_sent(env):
    (c,) = [c for c in env.cli_calls() if c["argv"][:1] == ["search"]]
    return c["stdin"]














