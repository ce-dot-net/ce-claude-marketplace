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
    now = T0 + Q.REPLAY_WINDOW + 10
    sent, _ = run(qdir, now, now - 5, [])
    assert sent == [] and (qdir / "dead" / (QID + ".json")).is_file()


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


def test_a_fresh_claim_by_another_reviver_is_not_revived_again(qdir):
    died(qdir)
    d = qdir / "dead"
    os.rename(d / (QID + ".json"), d / (QID + ".claim"))  # another reviver holds it
    sent, _ = run(qdir, T0 + 600, T0 + 300, [])
    assert sent == [] and not (qdir / (QID + ".json")).exists()


def test_a_stale_claim_without_a_queued_copy_is_restored_and_revived(qdir):
    died(qdir)
    d = qdir / "dead"
    os.rename(d / (QID + ".json"), d / (QID + ".claim"))
    os.utime(d / (QID + ".claim"), (T0, T0))
    sent, _ = run(qdir, T0 + Q.CLAIM_STALE + 600, T0 + 300, [(0, RESP202)])
    assert len(sent) == 1


def test_a_stale_claim_with_a_queued_copy_is_never_revived_twice(qdir):
    died(qdir)
    d = qdir / "dead"
    os.rename(d / (QID + ".json"), d / (QID + ".claim"))
    os.utime(d / (QID + ".claim"), (T0, T0))
    (qdir / (QID + ".json")).write_text((d / (QID + ".claim")).read_text())  # the first reviver's queue copy is there
    Q.revive_dead_auth(str(qdir), Q.load_key(str(qdir)), T0 + Q.CLAIM_STALE + 600, T0 + 300)
    assert not (d / (QID + ".json")).exists()
