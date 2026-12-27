"""A vote goes straight into the trace queue (mod io/vote.ts queueVote: `--enqueue --due-now`, meta hook VoteCast). The queue is the
vote's only station, so the sender's rows are the vote's terminal rows:
- every row the sender writes for a VoteCast feedback-only entry names the vote's kind and its ids count (joinable with the mod's vote_queued row);
- a replay run that holds the whole queue (login held, sink, queue off) writes ONE vote_held row per process with the count of vote entries it held;
- the hand-over is no attempt: the first real send that fails waits the FIRST backoff step and uses none of the six sends;
- a delivered vote (exit 6, 202 stored:false) leaves no row that reads like a failure (no error row, the engine row ok).
"""
import json
import sys
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "plugins" / "ace" / "shared-hooks" / "utils"))
import ace_trace_queue as Q  # noqa: E402

T0 = 1_800_000_000.0
VOTE_META = {"org": "org_t", "project": "prj_t", "retrieval_id": None, "applied_log_ids": [], "hook": "VoteCast", "agent_type": "main"}
LEARN_META = dict(VOTE_META, hook="Stop", retrieval_id="rid-1", applied_log_ids=[1, 2])
NET = '{"event":"ace_trace_dead_letter","attempts":4,"error":"fetch failed","timestamp":"x"}\nError: connect ECONNREFUSED 127.0.0.1:9'
PRE = "Error: connect ECONNREFUSED 127.0.0.1:9"  # proven never stored: nothing reached the server
UNPROVEN = '{"event":"ace_trace_dead_letter","attempts":4,"error":"fetch failed","timestamp":"x"}\nfetch failed'


def R(status, **kw):
    return Q.RESPONSE_TAG + json.dumps(dict(status=status, **kw))


def qid(n=1):
    return "%032x" % n


def vote_trace(kind="downvote", ids=(7, 8)):
    return {"task": "User request: ", "trajectory": [], "result": {"success": True}, "playbook_used": [], "applied_log_ids": [],
            "timestamp": "x", "feedback": {"kind": kind, "applied_log_ids": list(ids), "detect_source": "ui"}}


@pytest.fixture
def qdir(tmp_path, monkeypatch):
    monkeypatch.delenv("ACE_TRACE_QUEUE", raising=False)
    monkeypatch.delenv("ACE_TRACE_SINK", raising=False)
    return tmp_path / "ace-data" / "trace-queue"


def hand_over(tmp_path, n=9, kind="downvote", ids=(7, 8), meta=VOTE_META):
    """The mod's hand-over through the script's own argv entry; (queue dir, its rows, its stdout lines)."""
    root, proj = tmp_path / "ace-data", tmp_path / "proj"
    proj.mkdir(exist_ok=True)
    body = tmp_path / ("trace-%d.json" % n)
    body.write_text(json.dumps(vote_trace(kind, ids)))
    log = proj / ".claude/data/logs/ace-relevance.jsonl"
    job = {"id": qid(n), "root": str(root), "meta": dict(meta, session_id="sess-1"), "log": str(log), "cwd": str(proj), "on": True}
    Q._main(["--enqueue", "--due-now", str(body), json.dumps(job)])
    rows = [json.loads(l) for l in log.read_text().splitlines()] if log.exists() else []
    return root / "trace-queue", rows


def entry(q, n=9):
    return json.loads((q / (qid(n) + ".json")).read_text())


# ---------- a. the sender's rows of a vote entry carry kind and ids ----------

def test_the_hand_over_row_names_the_vote(tmp_path, qdir):
    _, rows = hand_over(tmp_path, kind="upvote", ids=(1, 2, 3))
    assert [(r["event"], r["reason"], r["kind"], r["ids"]) for r in rows] == [("learn_requeued", "handed_over", "upvote", 3)], rows


def test_delivered_row_names_the_vote(tmp_path, qdir):
    q, _ = hand_over(tmp_path)
    rows = Q.replay(q, lambda e: (6, R(202, stored=False), True))
    assert [(r["event"], r["kind"], r["ids"]) for r in rows] == [("vote_delivered", "downvote", 2)], rows


def test_requeued_row_names_the_vote(tmp_path, qdir):
    q, _ = hand_over(tmp_path)
    rows = Q.replay(q, lambda e: (1, R(503), True))
    assert [(r["event"], r["error_class"], r["kind"], r["ids"]) for r in rows] == [("learn_requeued", "gateway_5xx", "downvote", 2)], rows


def test_lost_row_names_the_vote_and_its_reason(tmp_path, qdir):
    q, _ = hand_over(tmp_path)
    rows = Q.replay(q, lambda e: (1, R(422), True))
    assert [(r["event"], r["reason"], r["kind"], r["ids"]) for r in rows] == [("learn_lost", "rejected", "downvote", 2)], rows


def test_expired_and_removed_rows_name_the_vote(tmp_path, qdir):
    q, _ = hand_over(tmp_path)
    now = entry(q)["created_at"] + Q.UNSENT_KEEP + 10
    rows = Q.replay(q, lambda e: (0, "{}", True), now=now)
    assert [(r["event"], r["kind"], r["ids"]) for r in rows] == [("learn_expired", "downvote", 2)], rows
    rows = Q.replay(q, lambda e: (0, "{}", True), now=now + Q.DEAD_KEEP + 10)
    assert [(r["event"], r["reason"], r["kind"], r["ids"]) for r in rows] == [("learn_removed", "dead_age", "downvote", 2)], rows


def test_weak_drop_row_names_the_vote(tmp_path, qdir):
    root, proj = tmp_path / "ace-data", tmp_path / "proj"
    proj.mkdir()
    t = vote_trace(ids=(5,))
    t["feedback"].update(detect_source="model_weak", vote_scope="shown", model_conf=0.6)
    body = tmp_path / "w.json"
    body.write_text(json.dumps(t))
    job = {"id": qid(3), "root": str(root), "meta": dict(VOTE_META, session_id="s"), "log": str(proj / "l.jsonl"), "cwd": str(proj), "on": True}
    Q._main(["--enqueue", "--due-now", str(body), json.dumps(job)])
    rows = Q.replay(root / "trace-queue", lambda e: (0, "{}", True))
    assert [(r["event"], r["reason"], r["kind"], r["ids"]) for r in rows] == [("vote_dropped", "weak_rejection_off", "downvote", 1)], rows


def test_a_learn_entry_row_stays_as_it_was(qdir):
    t = {"task": "t", "trajectory": [{"tool": "Read"}], "result": {"success": True}, "playbook_used": [], "timestamp": "x"}
    rows = Q.settle(qdir, qid(1), t, LEARN_META, 1, NET, now=T0)
    assert rows and "kind" not in rows[0] and "ids" not in rows[0], rows


def test_the_queue_still_greps_its_delivery_words(tmp_path, qdir):
    # vote_delivered / learn_replayed are what _delivered() looks for: never renamed
    q, _ = hand_over(tmp_path)
    assert [r["event"] for r in Q.replay(q, lambda e: (6, R(202, stored=False), True))] == ["vote_delivered"]


# ---------- b. a replay that holds the whole queue says so once per process ----------

def _main_replay(monkeypatch, tmp_path, **env):
    monkeypatch.setenv("CLAUDE_PLUGIN_DATA", str(tmp_path / "ace-data"))  # named ace-*: plugin_data_dir.data_root takes it (never the real data dir)
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    import ace_cli
    import ace_relevance_logger
    logged = []
    monkeypatch.setattr(ace_relevance_logger, "log_event", lambda ev, **f: logged.append(dict(f, event=ev)))
    monkeypatch.setattr(ace_cli, "_auth_held", lambda: env.get("_HELD") == "1")
    sent = []
    monkeypatch.setattr(ace_cli, "learn_once", lambda *a, **k: (sent.append(1), (0, "{}", True))[1])
    Q._main(["--replay"])
    return [r for r in logged if r["event"] == "vote_held"], sent


@pytest.mark.parametrize("env,reason", [({"_HELD": "1"}, "login_held"), ({"ACE_TRACE_SINK": "file:/x"}, "sink"), ({"ACE_TRACE_QUEUE": "0"}, "queue_off")])
def test_a_held_replay_writes_one_vote_held_row_with_the_count(tmp_path, qdir, monkeypatch, env, reason):
    hand_over(tmp_path, n=1)
    hand_over(tmp_path, n=2, kind="upvote")
    learn = {"task": "t", "trajectory": [{"tool": "Read"}], "result": {"success": True}, "playbook_used": [], "timestamp": "x"}
    Q.settle(tmp_path / "ace-data" / "trace-queue", qid(3), learn, LEARN_META, 1, NET, now=T0)  # not a vote: not counted
    held, sent = _main_replay(monkeypatch, tmp_path, **env)
    assert [(r["reason"], r["count"]) for r in held] == [(reason, 2)], held
    assert sent == []


def test_a_held_replay_without_vote_entries_writes_nothing(tmp_path, qdir, monkeypatch):
    held, _ = _main_replay(monkeypatch, tmp_path, _HELD="1")
    assert held == []


def test_a_replay_that_sends_writes_no_vote_held_row(tmp_path, qdir, monkeypatch):
    hand_over(tmp_path, n=1)
    held, sent = _main_replay(monkeypatch, tmp_path)
    assert held == [] and sent == [1]


# ---------- c. the hand-over is no attempt ----------

@pytest.mark.parametrize("out", [PRE, UNPROVEN])
def test_first_real_send_that_fails_waits_the_first_backoff_step(tmp_path, qdir, out):
    q, _ = hand_over(tmp_path)
    now = entry(q)["created_at"] + 1
    rows = Q.replay(q, lambda e: (1, out, True), now=now)
    assert [(r["event"], r["attempts"]) for r in rows] == [("learn_requeued", 1)], rows
    e = entry(q)
    assert (e["next_at"] - now, e["attempts"]) == (Q.BACKOFF[0], 1), e


def test_a_handed_over_vote_gets_six_real_sends(tmp_path, qdir):
    q, _ = hand_over(tmp_path)
    now, sends = entry(q)["created_at"], []
    for _ in range(10):
        now = max(now, entry(q)["next_at"]) + 1 if (q / (qid(9) + ".json")).exists() else now
        Q.replay(q, lambda e: (sends.append(e["attempts"]), (1, UNPROVEN, True))[1], now=now)
    assert len(sends) == Q.MAX_ATTEMPTS, sends  # an unproven failure (the server may have got it): the cap counts real sends only


def test_the_hand_over_entry_stays_valid_for_older_versions(tmp_path, qdir):
    q, _ = hand_over(tmp_path)
    e = entry(q)
    assert Q._valid_entry(e) and e["attempts"] >= 1 and set(e["meta"]) <= set(Q._META) | {"applied_log_ids"}


def test_a_replayer_killed_mid_send_counts_the_send(tmp_path, qdir):
    q, _ = hand_over(tmp_path)
    now = entry(q)["created_at"] + 1

    def die(e):
        raise SystemExit("killed")  # never settles: the claim keeps what was written before the send
    with pytest.raises(SystemExit):
        Q.replay(q, die, now=now)
    claim = next((q / "inflight").glob("*.json"))
    d = json.loads(claim.read_text())
    assert d["sent_at"] == now  # possibly sent: the next replay counts it as a real attempt
    claim.rename(q / (qid(9) + ".json"))
    sends = []
    Q.replay(q, lambda e: (sends.append(e["attempts"]), (1, NET, True))[1], now=now + 10)
    assert sends == [2], sends


# ---------- d. a delivered vote leaves no failure row ----------

@pytest.fixture
def cli(monkeypatch, tmp_path):
    import importlib
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("CLAUDE_PLUGIN_DATA", str(tmp_path / "ace-pd"))
    import ace_cli
    mod = importlib.reload(ace_cli)
    import ace_relevance_logger
    ace_relevance_logger._logger = None
    return mod


def _relevance(tmp_path):
    p = tmp_path / ".claude" / "data" / "logs" / "ace-relevance.jsonl"
    return [json.loads(l) for l in p.read_text().splitlines() if l.strip()] if p.exists() else []


def _run_exit(code, stderr):
    r = MagicMock()
    r.returncode, r.stdout, r.stderr = code, "", stderr
    return r


def test_a_delivered_vote_writes_no_error_row_and_an_ok_engine_row(cli, tmp_path):
    import ace_engine
    with patch.object(ace_engine, "preflight", return_value=("/usr/bin/node", "ok")), \
         patch("subprocess.run", return_value=_run_exit(6, R(202, stored=False) + "\n")):
        code, out, keyed = cli.learn_once(vote_trace(), org="org_t", project="prj_t", idempotency_key=qid(9))
    assert code == 6 and Q.classify(code, out, keyed=keyed, feedback_only=True) == ("ok", "vote_delivered")
    rows = _relevance(tmp_path)
    assert [r for r in rows if r.get("event") == "error"] == [], rows
    eng = [r for r in rows if r.get("event") == "engine"]
    assert [(r["engine"], r["ok"]) for r in eng] == [("lib", True)], eng


def test_a_learn_trace_exit_6_still_writes_its_error_row(cli, tmp_path):
    import ace_engine
    t = {"task": "t", "trajectory": [{"tool": "Read"}], "result": {"success": True}}
    with patch.object(ace_engine, "preflight", return_value=("/usr/bin/node", "ok")), \
         patch("subprocess.run", return_value=_run_exit(6, R(202, stored=False) + "\n")):
        cli.learn_once(t, org="org_t", project="prj_t", idempotency_key=qid(9))
    assert [r["location"] for r in _relevance(tmp_path) if r.get("event") == "error"] == ["ace_cli_learn_nonzero_exit"]


def test_a_vote_that_really_failed_still_writes_its_error_row(cli, tmp_path):
    import ace_engine
    with patch.object(ace_engine, "preflight", return_value=("/usr/bin/node", "ok")), \
         patch("subprocess.run", return_value=_run_exit(1, R(500) + "\n")):
        cli.learn_once(vote_trace(), org="org_t", project="prj_t", idempotency_key=qid(9))
    assert [r["location"] for r in _relevance(tmp_path) if r.get("event") == "error"] == ["ace_cli_learn_nonzero_exit"]


# ---------- the queue's own reason for an exit 0 without an entry reaches the mod (stdout) ----------

def test_a_due_now_hand_over_that_queues_nothing_prints_its_row_and_does_not_log_it(tmp_path, qdir, capsys, monkeypatch):
    # the mod writes the ONE terminal row (vote_dropped with this trace_id); the queue's own refusal is only printed for it
    monkeypatch.setattr(Q, "MAX_FILES", 0)
    _, logged = hand_over(tmp_path, n=4)
    lines = [json.loads(l) for l in capsys.readouterr().out.splitlines() if l.strip()]
    assert [(r["event"], r["reason"], r["trace_id"], r["session_id"], r["source"]) for r in lines] == [("learn_lost", "queue_full", qid(4), "sess-1", "mod")], lines
    assert logged == [], logged


def test_a_due_now_hand_over_prints_and_logs_its_handed_over_row(tmp_path, qdir, capsys):
    _, logged = hand_over(tmp_path, n=5)
    lines = [json.loads(l) for l in capsys.readouterr().out.splitlines() if l.strip()]
    assert [(r["event"], r["reason"], r["trace_id"]) for r in lines] == [("learn_requeued", "handed_over", qid(5))], lines
    assert [(r["event"], r["reason"]) for r in logged] == [("learn_requeued", "handed_over")]


def test_an_enqueue_without_due_now_that_queues_nothing_still_logs_its_row(tmp_path, qdir, monkeypatch):
    monkeypatch.setattr(Q, "MAX_FILES", 0)
    root, proj = tmp_path / "ace-data", tmp_path / "proj"
    proj.mkdir()
    body = tmp_path / "t.json"
    body.write_text(json.dumps(vote_trace()))
    log = proj / "l.jsonl"
    job = {"id": qid(6), "root": str(root), "meta": dict(LEARN_META, session_id="s"), "log": str(log), "cwd": str(proj), "on": True}
    Q._main(["--enqueue", str(body), json.dumps(job)])
    assert [(r["event"], r["reason"]) for r in map(json.loads, log.read_text().splitlines())] == [("learn_lost", "queue_full")]
