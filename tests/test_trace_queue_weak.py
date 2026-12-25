"""Weak rejection in the trace queue: feedback.detect_source "model_weak" must never reach a server that does not announce "weak_rejection".
replay() (ace_trace_queue.py) is the one place every queued trace passes before a sender: a weak feedback goes only while the stored switch of the
entry's org/project binding is {on: true} and younger than 6 h; else a feedback-only entry is dropped unsent and a full trace is sent without
its feedback. Strong feedback (model / phrase / ui) is never touched."""
import hashlib
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "plugins" / "ace" / "shared-hooks" / "utils"))
import ace_trace_queue as Q  # noqa: E402

T0 = 1_800_000_000.0
NOW = T0 + 61
HOUR = 3600
META = {"org": "org_t", "project": "prj_t", "retrieval_id": None, "applied_log_ids": [], "hook": "SessionEnd", "agent_type": "main"}
DEAD_502 = '{"event":"ace_trace_dead_letter","attempts":4,"status":502,"error":"Server error (502)","timestamp":"x"}\n{"error":{"code":"server_error","status":502,"message":"Server error"}}'


def qid(n=1):
    return "%032x" % n


def fb(src="model_weak", **kw):
    return dict({"kind": "downvote", "applied_log_ids": [11, 12], "vote_scope": "shown", "detect_source": src, "model_conf": 0.65}, **kw)


def vote_only(src="model_weak"):
    return {"task": "User request: ", "trajectory": [], "result": {"success": True}, "playbook_used": [], "applied_log_ids": [], "feedback": fb(src)}


def full(src="model_weak"):
    return {"task": "User request: fix it", "trajectory": [{"step": 1, "tool": "Edit"}], "result": {"success": True}, "playbook_used": [],
            "applied_log_ids": [11], "feedback": fb(src)}


@pytest.fixture
def qdir(tmp_path, monkeypatch):
    monkeypatch.delenv("ACE_TRACE_QUEUE", raising=False)
    return tmp_path / "data" / "trace-queue"


def switch(qdir, on=True, age=HOUR, org="org_t", project="prj_t", text=None, body_org="same", body_project="same", meta=None):
    """The file of the binding (org, project) of the entry; body_* put another binding INSIDE the file (the content check)."""
    f = qdir.parent / Q.weak_rejection_file((meta or META).get("org"), (meta or META).get("project"))
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(text if text is not None else json.dumps({"on": on, "at": NOW - age, "org": org if body_org == "same" else body_org,
                                                           "project": project if body_project == "same" else body_project}))


def queued(qdir, t, n=1):
    rows = Q.settle(qdir, qid(n), t, META, 1, DEAD_502, now=T0)
    assert rows[0]["event"] == "learn_requeued", rows
    return qdir / (qid(n) + ".json")


def replay(qdir):
    got = []
    rows = Q.replay(qdir, lambda e: (got.append(e), (0, "{}"))[1], now=NOW)
    return got, rows


def test_weak_vote_only_entry_is_dropped_unsent_when_the_switch_is_off_or_missing(qdir):
    for setup in (lambda: None, lambda: switch(qdir, on=False), lambda: switch(qdir, text="not json"), lambda: switch(qdir, body_org="other"), lambda: switch(qdir, body_project="prj_other")):
        p = queued(qdir, vote_only())
        setup()
        got, rows = replay(qdir)
        assert got == [] and not p.exists()
        drop = [r for r in rows if r["event"] == "vote_dropped"]
        assert len(drop) == 1 and drop[0]["reason"] == "weak_rejection_off" and drop[0]["kind"] == "downvote" and drop[0]["ids"] == 2
        assert all(isinstance(v, (str, int, bool, type(None))) for v in drop[0].values())  # counts only, no ids or text
        for f in qdir.parent.glob("weak-rejection-*.json"):
            f.unlink()


def test_weak_feedback_of_a_full_trace_is_removed_and_the_rest_is_sent(qdir):
    t = full()
    queued(qdir, t)
    got, rows = replay(qdir)
    assert len(got) == 1 and "feedback" not in got[0]["trace"]
    assert {k: v for k, v in t.items() if k != "feedback"} == got[0]["trace"]
    assert [r["event"] for r in rows] == ["vote_dropped", "learn_replayed"]


def test_weak_feedback_goes_unchanged_while_the_switch_is_on_and_fresh(qdir):
    t = vote_only()
    queued(qdir, t)
    switch(qdir, on=True, age=HOUR)
    got, rows = replay(qdir)
    assert [g["trace"] for g in got] == [t]
    assert [r["event"] for r in rows] == ["learn_replayed"]


@pytest.mark.parametrize("age,sent", [(5 * HOUR, True), (7 * HOUR, False), (8 * 86400, False)])
def test_the_switch_must_be_younger_than_6_hours(qdir, age, sent):
    queued(qdir, vote_only())
    switch(qdir, on=True, age=age)
    got, _ = replay(qdir)
    assert (len(got) == 1) is sent


@pytest.mark.parametrize("src", ["model", "phrase", "ui"])
def test_strong_feedback_is_never_touched(qdir, src):
    for t in (vote_only(src), full(src)):
        queued(qdir, t)
        got, rows = replay(qdir)  # no switch file at all
        assert [g["trace"] for g in got] == [t] and [r["event"] for r in rows] == ["learn_replayed"]


def test_the_switch_file_name_is_pinned_for_both_sides():
    """The mod (weak_rejection.test.ts, switchFileFor) pins the same two names: they cannot drift apart."""
    assert Q.weak_rejection_file("ce-dot-net", "prj_abc123") == "weak-rejection-11871ef80686a38c.json"
    assert Q.weak_rejection_file(None, "prj_x") == "weak-rejection-47dcb6487adee9ac.json"
    assert Q.weak_rejection_file("", "prj_x") == Q.weak_rejection_file(None, "prj_x")


def test_org_none_matches_a_stored_null_and_an_empty_org_behaves_like_none(qdir):
    for org_meta, stored in ((None, None), ("", None), (None, "")):
        meta = dict(META, org=org_meta)
        qdir.parent.mkdir(parents=True, exist_ok=True)
        (qdir.parent / Q.weak_rejection_file(org_meta, "prj_t")).write_text(json.dumps({"on": True, "at": NOW - HOUR, "org": stored, "project": "prj_t"}))
        assert Q.weak_rejection_on(qdir.parent, meta, NOW) is True


def test_an_at_in_the_future_beyond_the_skew_is_off(qdir):
    queued(qdir, vote_only())
    switch(qdir, on=True, age=-3600)  # an hour ahead
    assert replay(qdir)[0] == []
    qdir2 = qdir
    switch(qdir2, on=True, age=-100)  # inside the 5 min skew
    queued(qdir, vote_only(), n=2)
    assert len(replay(qdir)[0]) == 1
