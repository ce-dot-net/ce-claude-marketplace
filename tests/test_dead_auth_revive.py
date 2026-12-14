"""8.4.7: a dead/ entry with last_error "auth" (a 401'd trace) is revived and replayed ONCE when the token file changed
after the entry died (the holdAuth signal), bounded by the entry's age (REPLAY_WINDOW minus a margin)."""
import json
import os
import sys
from pathlib import Path

import pytest

U = Path(__file__).resolve().parent.parent / "plugins" / "ace" / "shared-hooks" / "utils"
sys.path.insert(0, str(U))
import ace_trace_queue as Q  # noqa: E402

T0 = 1_800_000_000.0
META = {"org": "o", "project": "p", "retrieval_id": "r", "hook": "Stop", "agent_type": "main"}
RESP401 = 'ace_trace_response {"status":401,"path":"/traces","detail":"Invalid user token"}'
RESP202 = 'ace_trace_response {"status":202,"path":"/traces","stored":true}'
QID = "%032x" % 11


@pytest.fixture
def qdir(tmp_path, monkeypatch):
    monkeypatch.delenv("ACE_TRACE_QUEUE", raising=False)
    return tmp_path / "trace-queue"


def died(qdir, at=T0):
    Q.settle(qdir, QID, {"task": "t"}, META, 1, RESP401, now=at)
    assert (qdir / "dead" / (QID + ".json")).is_file()


def run(qdir, now, token_mtime, answers):
    sent = []

    def send(e):
        sent.append(e["key"])
        return answers.pop(0)
    rows = Q.replay(qdir, send, now=now, token_mtime=token_mtime)
    return sent, rows


def test_token_changed_revives_and_replays_once(qdir):
    died(qdir)
    sent, rows = run(qdir, T0 + 600, T0 + 300, [(0, RESP202)])
    assert len(sent) == 1 and sent[0] == Q.send_key(QID, 0)  # the stable Idempotency-Key
    assert not (qdir / "dead" / (QID + ".json")).exists() and not (qdir / (QID + ".json")).exists()
    sent2, _ = run(qdir, T0 + 1200, T0 + 300, [])
    assert sent2 == []  # no duplicate


def test_token_unchanged_keeps_it_dead(qdir):
    died(qdir)
    sent, _ = run(qdir, T0 + 600, T0 - 10, [])  # the token file is OLDER than the death
    assert sent == [] and (qdir / "dead" / (QID + ".json")).is_file()
    sent, _ = run(qdir, T0 + 600, None, [])  # no token file at all
    assert sent == [] and (qdir / "dead" / (QID + ".json")).is_file()


def test_too_old_entry_stays_dead(qdir):
    Q.settle(qdir, QID, {"task": "t"}, META, 1, RESP401, now=T0)
    now = T0 + 7 * 86400 - 200  # a 401 stored nothing: revivable for 7 days less the margin
    assert Q.revive_dead_auth(str(qdir), Q.load_key(str(qdir)), now, now - 5) == []
    assert (qdir / "dead" / (QID + ".json")).is_file()


def test_second_401_does_not_loop(qdir):
    died(qdir)
    sent, _ = run(qdir, T0 + 600, T0 + 300, [(1, RESP401)])
    assert len(sent) == 1 and (qdir / "dead" / (QID + ".json")).is_file()  # dead again
    sent, _ = run(qdir, T0 + 1200, T0 + 300, [])  # the token file is older than the new death: not revived
    assert sent == []
    sent, _ = run(qdir, T0 + 1800, T0 + 1500, [(0, RESP202)])  # a NEW token: once more
    assert len(sent) == 1


def test_other_dead_reasons_are_not_revived(qdir):
    d = qdir / "dead"
    Q.settle(qdir, QID, {"task": "t"}, META, 1, 'ace_trace_response {"status":422,"path":"/traces"}', now=T0)
    assert json.loads((d / (QID + ".json")).read_text())["last_error"] == "invalid"
    sent, _ = run(qdir, T0 + 600, T0 + 300, [])
    assert sent == []


def test_replay_is_spawned_for_a_dead_only_queue(qdir, monkeypatch, tmp_path):
    died(qdir)
    assert not Q.has_entries(qdir) and Q.has_dead(qdir)


def test_old_entry_overlapping_revivers_promote_it_once(qdir):
    died(qdir, at=T0 - 2 * Q.CLAIM_STALE)  # died long ago: older than any claim window
    key = Q.load_key(str(qdir))
    now, tok = T0 + 600, T0 + 300
    r1 = Q.revive_dead_auth(str(qdir), key, now, tok)
    r2 = Q.revive_dead_auth(str(qdir), key, now, tok)  # an overlapping run: the dead file is gone, nothing to promote
    assert len(r1) == 1 and r2 == []
    assert [p.name for p in (qdir).glob("*.json")] == [QID + ".json"] and not (qdir / "dead" / (QID + ".json")).exists()


def test_an_entry_in_flight_or_already_queued_is_never_replaced(qdir):
    died(qdir)
    d = qdir / "dead"
    (qdir / (QID + ".json")).write_text("{}")  # a queued file with this id exists: no overwrite
    assert Q.revive_dead_auth(str(qdir), Q.load_key(str(qdir)), T0 + 600, T0 + 300) == []
    assert (d / (QID + ".json")).is_file() and (qdir / (QID + ".json")).read_text() == "{}"
    (qdir / (QID + ".json")).unlink()
    (qdir / "inflight").mkdir()
    (qdir / "inflight" / ("%s.%d.json" % (QID, int(T0 + 500)))).write_text("{}")  # the real claim name: <id>.<epoch>.json
    assert Q.revive_dead_auth(str(qdir), Q.load_key(str(qdir)), T0 + 600, T0 + 300) == []
    assert (d / (QID + ".json")).is_file()


def test_an_entry_that_died_again_after_the_scan_is_put_back(qdir, monkeypatch):
    died(qdir)
    key = Q.load_key(str(qdir))
    real = os.rename

    def swap(src, dst):  # another run replayed it, got a 401 and re-created dead/<id>.json with a newer mtime, between scan and rename
        os.utime(src, (T0 + 400, T0 + 400))
        return real(src, dst)
    monkeypatch.setattr(Q.os, "rename", swap)
    assert Q.revive_dead_auth(str(qdir), key, T0 + 600, T0 + 300) == []
    monkeypatch.undo()
    assert (qdir / "dead" / (QID + ".json")).is_file() and not (qdir / (QID + ".json")).exists()


def test_replayed_once_then_gone_is_never_resurrected(qdir):
    died(qdir, at=T0 - 2 * Q.CLAIM_STALE)
    sent, _ = run(qdir, T0 + 600, T0 + 300, [(0, RESP202)])
    assert len(sent) == 1
    for later in (T0 + 2000, T0 + 9000):
        sent, _ = run(qdir, later, T0 + 300, [])
        assert sent == []  # the token file did not change again: nothing comes back, however often it runs
    assert not list((qdir / "dead").glob("*"))


def test_a_crash_after_the_rename_leaves_a_due_queue_entry(qdir):
    died(qdir)
    key = Q.load_key(str(qdir))
    Q.revive_dead_auth(str(qdir), key, T0 + 600, T0 + 300)
    # the run dies here: the entry sits in the queue, due, with its attempts; the next replay sends it
    sent, _ = run(qdir, T0 + 700, T0 + 300, [(0, RESP202)])
    assert len(sent) == 1
