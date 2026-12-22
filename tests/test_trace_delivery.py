"""8.1.4 trace delivery, Python chain (DESIGN "Trace delivery"): a built trace is never lost without a row.

- A send that failed before reaching the server (dead letter 502/503/504, connection) is queued with the exact,
  already redacted body; 4xx goes to dead/ and is never replayed; ACE_TRACE_QUEUE=0 logs learn_lost only.
- Canary secrets never reach a queue file or a log.
- The replay entry point (`ace_trace_queue.py --replay`) sends the queued body and logs learn_replayed.
- Every automatic trace carries result.plugin_version (manifest x.y.z) and result.outcome_rule from OUTCOME_RULES.
- The engine sends the queue id as Idempotency-Key (never the CLI: it has no such flag).
"""
from learn_driver import send_trace
import importlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

import engine_harness as E

REPO = Path(__file__).resolve().parent.parent
PLUGIN = REPO / "plugins" / "ace"
UTILS = PLUGIN / "shared-hooks" / "utils"
sys.path.insert(0, str(UTILS))
import ace_trace_queue as Q  # noqa: E402

DEAD_502 = '{"event":"ace_trace_dead_letter","attempts":4,"status":502,"error":"Server error (502)","timestamp":"t"}'
# ace-cli has no stable key: only a send that provably never reached the server is queued (one refused attempt). After
# retries whose reasons do not name a connect error, one of them may have arrived: DEAD_RETRIED is never sent again.
DEAD_NET = "Error: connect ECONNREFUSED 127.0.0.1:1"
DEAD_RETRIED = '{"event":"ace_trace_dead_letter","attempts":4,"error":"fetch failed","timestamp":"t"}\n' + DEAD_NET
VERSION = json.loads((PLUGIN / ".claude-plugin" / "plugin.json").read_text())["version"]
needs_node = pytest.mark.skipif(E.node_bin() is None, reason="node not installed")


@pytest.fixture
def box(tmp_path):
    return Box(tmp_path)


def _stop(box, sid, **env):
    box.seed_tools(sid, WORK)
    box.write_state(sid, user_prompt="implement the retry queue for learn traces please")
    proc = box.run_after_task(box.stop_event(sid), ACE_PROJECT_ID=PROJECT_ID, ACE_ORG_ID=ORG_ID, ACE_LEARN_INLINE="1", **env)
    assert proc.returncode == 0, proc.stderr
    return proc


def _qfiles(box):
    q = box.pd / "trace-queue"
    return sorted(q.glob("*.json")) if q.is_dir() else []


def _rows(box, ev):
    return box.relevance_rows(ev)


def _wait_replayed(box, timeout=30):
    """The detached replay: done when its learn_replayed row is written (the claim empties the queue dir earlier)."""
    import time
    end = time.monotonic() + timeout
    while time.monotonic() < end and not _rows(box, "learn_replayed"):
        time.sleep(0.1)


# ---------- requeue / dead / disabled ----------

















# ---------- replay entry point (next session) ----------





# ---------- result.plugin_version / result.outcome_rule ----------









# ---------- engine: idempotency key, quota ----------

def test_learn_command_idempotency_key_only_for_the_engine():
    import ace_engine
    lib = ace_engine.learn_command("/t.json", node="/n", idempotency_key="k-1")
    assert lib[lib.index("--idempotency-key") + 1] == "k-1"
    assert "--idempotency-key" not in ace_engine.learn_command("/t.json", idempotency_key="k-1")


@pytest.fixture
def eng(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("ACE_FAKE_CORE_LOG", str(tmp_path / "core.log"))
    monkeypatch.setenv("ACE_FAKE_CLI_LOG", str(tmp_path / "cli.log"))
    monkeypatch.delenv("ACE_ENGINE", raising=False)
    monkeypatch.setenv("PATH", E.path_with(E.make_prefix(tmp_path)))
    import plugin_data_dir
    importlib.reload(plugin_data_dir)
    import ace_relevance_logger
    ace_relevance_logger._logger = None
    import ace_engine
    importlib.reload(ace_engine)
    import ace_cli
    return importlib.reload(ace_cli)


@needs_node
def test_engine_sends_the_queue_id_as_idempotency_key(eng, tmp_path):
    out, _ = send_trace(eng, {"task": "t", "trajectory": [], "result": {}}, org="o", project="p")
    assert out
    ops = [r for r in E.read_jsonl(tmp_path / "core.log") if r.get("op") == "learn"]
    assert re.fullmatch(r"[0-9a-f]{32}", ops[0]["opts"]["idempotencyKey"])


def settle_one(eng, **meta):
    """One replay-style send, then the queue's verdict on it (what the mod's learn child does with Q.settle)."""
    import uuid
    import ace_trace_queue as Q
    import plugin_data_dir
    trace, qid = {"task": "t", "trajectory": [], "result": {}}, uuid.uuid4().hex
    m = {"org": "o", "project": "p", "retrieval_id": None, "applied_log_ids": [], "hook": "Stop", "agent_type": "main"}
    code, out, keyed = eng.learn_once(trace, org="o", project="p", hook_event_name="Stop", idempotency_key=qid)
    return list(Q.settle(str(plugin_data_dir.data_root() / "trace-queue"), qid, trace, m, code, out, keyed=keyed))


@needs_node
def test_engine_dead_letter_is_queued_under_the_key_it_sent(eng, tmp_path, monkeypatch):
    monkeypatch.setenv("ACE_FAKE_CORE_MODE", "deadletter")
    rows = settle_one(eng)
    import plugin_data_dir
    files = list((plugin_data_dir.data_root() / "trace-queue").glob("*.json"))
    ops = [r for r in E.read_jsonl(tmp_path / "core.log") if r.get("op") == "learn"]
    assert len(files) == 1 and files[0].stem == ops[0]["opts"]["idempotencyKey"]
    assert [c for c in E.read_jsonl(tmp_path / "cli.log") if c["argv"][:1] == ["learn"]] == [], "no CLI re-post"


@needs_node
def test_engine_quota_exceeded_is_not_counted_as_sent(eng, tmp_path, monkeypatch):
    monkeypatch.setenv("ACE_FAKE_CORE_MODE", "quota")
    rows = settle_one(eng)
    assert any(r.get("event") == "learn_requeued" and r.get("error_class") == "quota" for r in rows), rows







