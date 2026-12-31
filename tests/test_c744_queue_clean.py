"""C744: a queued trace is resent only when this version wrote it (its trace was built and cleaned by today's mod). Such an entry carries
clean = CLEAN with its OWN signature (clean_sig over id, mark and hmac), outside the signed part an older version checks, so an older
session (the frozen 8.4.37 queue code, tests/fixtures/ace_trace_queue_8437.py) still verifies it unchanged. An entry without a valid mark
(an older version's, a swept leftover job file, a revived dead entry) is dropped once with a learn_lost row (old_version_dropped), never
sent, votes too. No node is needed anywhere. Proven up to ace_cli.learn_once (the last call before the engine / ace-cli) through
_main(['--replay']). Invented values only; no network.
"""
import importlib.util
import json
import os
import shutil
import sys
import time
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO / "plugins" / "ace" / "shared-hooks" / "utils"))
import ace_trace_queue as Q  # noqa: E402

T0 = 1_800_000_000.0
META = {"org": "org_t", "project": "prj_t", "retrieval_id": "rid-1", "applied_log_ids": [1, 2], "hook": "Stop", "agent_type": "main"}
DEAD_502 = '{"event":"ace_trace_dead_letter","attempts":4,"status":502,"error":"Server error (502)","timestamp":"x"}\n{"error":{"code":"server_error","status":502,"message":"Server error (502): "}}'
SECRETS = ("Hunter2-invented-0000", "AKIAINVENTED0000TEST")


def qid(n=1):
    return "%032x" % n


def raw_trace():
    return {"task": "User request: deploy", "trajectory": [{"step": 1, "tool": "Bash", "action": "export :: export", "result": "ok", "status": "ok",
            "tool_input": {"command": "export DB_PASSWORD=Hunter2-invented-0000"}, "tool_response": {"stdout": "key AKIAINVENTED0000TEST"}}],
            "result": {"success": True, "output": "done"}, "playbook_used": [], "session_id": "s-1", "retrieval_id": "rid-1",
            "applied_log_ids": [1, 2], "feedback": {"kind": "downvote", "applied_log_ids": [1]}}


@pytest.fixture
def qdir(tmp_path, monkeypatch):
    monkeypatch.delenv("ACE_TRACE_QUEUE", raising=False)
    return tmp_path / "data" / "trace-queue"


def entry(qdir, n, clean, now=T0):
    assert Q.settle(qdir, qid(n), raw_trace(), META, 1, DEAD_502, now=now, clean=clean)[0]["event"] == "learn_requeued"
    return qdir / (qid(n) + ".json")


def sends(qdir, now=T0 + 3600):
    got = []
    rows = Q.replay(qdir, lambda e: (got.append(e), (0, "{}"))[1], now=now)
    return got, rows


@pytest.mark.old_entries
def test_c744_an_older_version_entry_is_dropped_once_and_never_sent(qdir):
    entry(qdir, 1, clean=False)
    got, rows = sends(qdir)
    assert got == []
    assert [(r["event"], r["reason"]) for r in rows] == [("learn_lost", "old_version_dropped")]
    assert list(qdir.glob("*.json")) == [] and not list((qdir / "dead").glob("*.json"))  # gone: a second replay finds nothing
    assert sends(qdir)[1] == []


@pytest.mark.old_entries
def test_c744_a_forged_mark_without_its_own_signature_is_dropped(qdir):
    p = entry(qdir, 2, clean=False)
    e = json.loads(p.read_text())
    e["clean"], e["clean_sig"] = Q.CLEAN, "0" * 64
    p.write_text(json.dumps(e))
    got, rows = sends(qdir)
    assert got == [] and rows[0]["reason"] == "old_version_dropped"


@pytest.mark.old_entries
def test_c744_a_swept_leftover_job_file_is_dropped_never_sent(tmp_path, monkeypatch):
    monkeypatch.delenv("ACE_TRACE_QUEUE", raising=False)
    monkeypatch.delenv("ACE_TRACE_SINK", raising=False)
    root = tmp_path / "data"
    qd = root / "trace-queue"
    qd.mkdir(parents=True)
    key = Q.load_key(str(qd))
    job = {"trace": raw_trace(), "org": "org_t", "project": "prj_t", "retrieval_id": "rid-1", "applied_log_ids": [1, 2],
           "hook_event_name": "Stop", "metrics": {"agent_type": "main"}}
    job["sig"] = Q.sign(key, job)
    p = root / "projects" / "prj_t" / "sessions" / "s1" / "learn-job-1.json"
    p.parent.mkdir(parents=True)
    p.write_text(json.dumps(job))
    os.utime(p, (T0 - 3600, T0 - 3600))
    Q.sweep_orphans(str(root), now=T0)
    got, rows = sends(qd, now=T0 + 7 * 3600)
    assert got == [] and [r["reason"] for r in rows] == ["old_version_dropped"]


def test_c744_an_entry_of_this_version_is_sent_without_node(qdir, monkeypatch):
    entry(qdir, 3, clean=True)
    monkeypatch.setattr(shutil, "which", lambda name: None)  # no node anywhere: nothing on the queue's side needs it
    got, _ = sends(qdir)
    assert len(got) == 1 and got[0]["trace"]["task"] == "User request: deploy"


def test_c744_the_mark_has_its_own_signature_and_an_older_version_still_verifies_the_entry(qdir):
    p = entry(qdir, 4, clean=True)
    e = json.loads(p.read_text())
    key = Q.load_key(str(qdir))
    assert e["clean"] == Q.CLEAN and Q.marked(qid(4), e, key)
    assert e["hmac"] == Q.sign(key, {"id": qid(4), "created_at": e["created_at"], "meta": e["meta"], "trace": e["trace"]})  # the old signed part
    spec = importlib.util.spec_from_file_location("ace_trace_queue_8437", REPO / "tests" / "fixtures" / "ace_trace_queue_8437.py")
    old = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(old)
    loaded, why = old._load(str(p), p.name, old.load_key(str(qdir)))
    assert why is None and loaded["id"] == qid(4)  # 8.4.37's verify accepts it: it is not moved to dead/ as unsigned


@pytest.mark.old_entries
def test_c744_end_to_end_the_replay_command_never_hands_an_old_entry_to_the_sender(tmp_path, monkeypatch):
    import ace_cli
    import plugin_data_dir
    monkeypatch.delenv("ACE_TRACE_QUEUE", raising=False)
    monkeypatch.delenv("ACE_TRACE_SINK", raising=False)
    qd = plugin_data_dir.data_root() / "trace-queue"
    now = time.time() - 2 * 3600
    entry(qd, 5, clean=False, now=now)
    entry(qd, 6, clean=True, now=now)
    seen = []
    monkeypatch.setattr(ace_cli, "_auth_held", lambda *a, **k: False)
    monkeypatch.setattr(ace_cli, "learn_once", lambda trace, **k: (seen.append((k.get("idempotency_key"), json.dumps(trace))), (0, "{}", True))[1])
    Q._main(["--replay"])
    assert len(seen) == 1  # the entry of this version only
    assert seen[0][0] == Q.send_key(qid(6), 0)


def test_c744_one_entry_with_a_non_ascii_signature_is_moved_to_dead_and_the_rest_is_sent(qdir):
    """(older fault) compare_digest raised on a non-ASCII signature and stopped every replay: now that entry alone goes to dead/ as unsigned"""
    entry(qdir, 7, clean=True)
    p = entry(qdir, 8, clean=True)
    e = json.loads(p.read_text())
    e["hmac"] = "é" * 64
    p.write_text(json.dumps(e))
    got, rows = sends(qdir)
    assert [g["id"] for g in got] == [qid(7)]
    assert (qid(8) + ".json") in [x.name for x in (qdir / "dead").glob("*.json")]
    assert ("learn_lost", "unsigned") in [(r["event"], r.get("reason")) for r in rows]


@pytest.mark.old_entries
def test_c744_the_drop_row_is_written_before_the_entry_file_goes(qdir):
    p = entry(qdir, 9, clean=False)
    seen = []
    Q.replay(qdir, lambda e: pytest.fail("sent"), now=T0 + 3600,
             log=lambda r: seen.append((r["reason"], any(qdir.glob("inflight/%s.*.json" % qid(9))) or p.exists())))
    assert seen == [("old_version_dropped", True)]  # the row came while the (claimed) file was still there
    assert not list(qdir.glob("inflight/*.json")) and not p.exists()


@pytest.mark.old_entries
def test_c744_requeue_dead_reports_a_dropped_entry_as_dropped_not_sent(tmp_path, monkeypatch, capsys):
    import ace_requeue_dead as RD
    monkeypatch.delenv("ACE_TRACE_QUEUE", raising=False)
    root = tmp_path / "ace-data"
    qd = root / "trace-queue"
    now = time.time() - 3600
    for n, clean in ((10, False), (11, True)):
        p = entry(qd, n, clean=clean, now=now)
        e = json.loads(p.read_text())
        e["last_error"] = "auth"  # dead by auth: eligible for --send
        (qd / "dead").mkdir(exist_ok=True)
        (qd / "dead" / p.name).write_text(json.dumps(e))
        p.unlink()
    monkeypatch.setattr(RD.subprocess, "run", lambda *a, **k: Q.replay(str(qd), lambda e: (0, "{}")))  # the replay, in process
    assert RD.main(["--root", str(root), "--send"]) == 0
    out = capsys.readouterr().out
    assert "sent=1 dropped_old_version=1" in out, out
