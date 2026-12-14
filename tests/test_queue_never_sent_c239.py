"""C239: only a trace the server MAY already have is bound to the 24 h idempotency window.

A trace that provably never arrived (connection refused, 429, stored:false) cannot be doubled by a later send, so it must
survive an outage longer than 23 h. A possibly delivered one is never sent after 23 h, and is kept in dead/, not deleted.
Fake clock: every call passes `now`.
"""
import json
import os
import subprocess
import sys

import pytest

import engine_harness as E
from test_trace_queue import DEAD_504, META, Q, T0, dead, entries, qid, trace

H = 3600
RETRY = "[ace] trace retry attempt=%%d/4 reason=%%s idempotency_key=%s at=x\n" % qid(1)
RETRIES_REFUSED = "".join(RETRY % (n, "ECONNREFUSED") for n in (2, 3, 4))
# the real core's shape: the dead letter carries only error.message; the engine's last lines name the cause
REFUSED = (RETRIES_REFUSED + '{"event":"ace_trace_dead_letter","attempts":4,"error":"fetch failed","timestamp":"x"}\n'
           'ace_trace_response {"status":null,"network":true,"path":"/traces"}\nfetch failed (ECONNREFUSED)')
# the core retried: an earlier attempt got a 504 (maybe committed), only the last one was refused
MIXED = REFUSED.replace("reason=ECONNREFUSED", "reason=504", 1)
ANSWER = "ace_trace_response %s"
Q429 = ANSWER % json.dumps({"status": 429})
NOT_STORED = ANSWER % json.dumps({"status": 200, "stored": False})
STORED = ANSWER % json.dumps({"status": 200, "stored": True})


@pytest.fixture
def qdir(tmp_path, monkeypatch):
    monkeypatch.delenv("ACE_TRACE_QUEUE", raising=False)
    return tmp_path / "data" / "trace-queue"


def first_send(qdir, out):
    Q.settle(qdir, qid(1), trace(1), META, 1, out, now=T0)
    assert entries(qdir), out


def replay(qdir, hours, out=STORED):
    """One replay at T0+hours; returns the Idempotency-Keys it sent."""
    sent = []

    def send(e):
        sent.append(Q.send_key(e["id"], e["key_gen"]))
        return (0 if out == STORED else 1), out

    Q.replay(qdir, send, now=T0 + hours * H, token_mtime=None)
    return sent


@pytest.mark.parametrize("hours", [24, 72])
@pytest.mark.parametrize("out", [REFUSED, Q429], ids=["refused", "429"])
def test_never_stored_is_still_sent_after_the_window(qdir, out, hours):
    first_send(qdir, out)
    assert replay(qdir, hours) == [qid(1)]
    assert not entries(qdir) and not dead(qdir)


def test_a_long_outage_does_not_use_up_the_attempts(qdir):
    first_send(qdir, REFUSED)
    for h in range(1, 72, 3):
        replay(qdir, h, REFUSED)
    assert entries(qdir) and replay(qdir, 85) == [qid(1)]


def test_stored_false_starts_a_fresh_key_that_may_wait(qdir):
    first_send(qdir, NOT_STORED)
    assert replay(qdir, 72) == [qid(1) + "-r1"]


def test_the_window_starts_at_the_first_send_that_may_have_arrived(qdir):
    first_send(qdir, REFUSED)
    assert replay(qdir, 72, DEAD_504) == [qid(1)]      # first contact: the server's 24 h start here
    assert replay(qdir, 73) == [qid(1)]


@pytest.mark.parametrize("hours", [24, 72])
@pytest.mark.parametrize("out", [DEAD_504, MIXED], ids=["504", "504-then-refused"])
def test_possibly_delivered_is_not_sent_again_and_not_deleted(qdir, out, hours):
    first_send(qdir, out)
    assert replay(qdir, hours) == []
    assert not entries(qdir) and dead(qdir)


def test_a_later_refusal_does_not_undo_possibly_delivered(qdir):
    first_send(qdir, DEAD_504)
    replay(qdir, 1, REFUSED)
    assert replay(qdir, 24) == []


def test_an_entry_from_an_older_plugin_counts_as_possibly_delivered(qdir):
    first_send(qdir, REFUSED)
    p = qdir / (qid(1) + ".json")
    e = json.loads(p.read_text())
    e.pop("sent_at", None)
    p.write_text(json.dumps(e))
    assert replay(qdir, 24) == []


def test_a_replayer_killed_mid_send_leaves_possibly_delivered(qdir):
    first_send(qdir, REFUSED)

    def killed(e):
        raise KeyboardInterrupt

    with pytest.raises(KeyboardInterrupt):
        Q.replay(qdir, killed, now=T0 + H, token_mtime=None)
    assert replay(qdir, 30) == []


def test_never_sent_is_not_kept_for_ever(qdir):
    first_send(qdir, REFUSED)
    assert replay(qdir, 8 * 24) == []


# ---------- what counts as proof ----------

@pytest.mark.parametrize("out", [
    REFUSED.replace("reason=ECONNREFUSED", "reason=fetch failed"),  # a retry that may have been a reset
    REFUSED.replace(RETRIES_REFUSED, ""),                          # attempts=4, but no retry line was seen
], ids=["unnamed-retry", "no-retry-lines"])
def test_an_unproven_earlier_attempt_counts_as_possibly_delivered(qdir, out):
    first_send(qdir, out)
    assert replay(qdir, 24) == [] and dead(qdir)


def test_the_window_row_says_maybe_delivered_expired(qdir):
    first_send(qdir, DEAD_504)
    rows = Q.replay(qdir, lambda e: (0, STORED), now=T0 + 24 * H, token_mtime=None)
    assert [(r["event"], r["reason"]) for r in rows] == [("learn_expired", "maybe_delivered_expired")]


def test_a_never_sent_401_is_revived_after_days(qdir):
    Q.settle(qdir, qid(1), trace(1), META, 1, ANSWER % json.dumps({"status": 401}), now=T0)
    assert Q.revive_dead_auth(str(qdir), Q.load_key(qdir), T0 + 72 * H, T0 + H)
    assert replay(qdir, 72) == [qid(1)]


# ---------- the engine names the pre-connect error in the core's retry line ----------

@pytest.mark.skipif(E.node_bin() is None, reason="node not installed")
def test_engine_puts_the_connect_code_on_the_fetch_error(tmp_path):
    """The core prints `reason=${error.code || error.message}`; Node's refused fetch has the code only on `cause`."""
    plugin = E.make_plugin_local(tmp_path)
    client = next((plugin / "node_modules").rglob("ace-client.js"))
    client.write_text(client.read_text() + """
AceClient.prototype.storeExecutionTrace = async function () {
  globalThis.fetch = async () => { const e = new TypeError('fetch failed'); e.cause = { code: 'ECONNREFUSED' }; throw e; };
  try { await this.opts.fetchFn('http://127.0.0.1:9/traces', { method: 'POST' }); }
  catch (e) { process.stderr.write('reason=' + (e.code || e.message) + '\\n'); throw e; }
};
""")
    f = tmp_path / "t.json"
    f.write_text(json.dumps(trace(1)))
    r = subprocess.run([E.node_bin(), str(plugin / "engine" / "learn.js"), "--transcript", str(f), "--json"],
                       capture_output=True, text=True, timeout=30)
    assert "reason=ECONNREFUSED" in r.stderr, r.stderr


# ---------- dead/ is bounded by age, count and size, and every removal is a row ----------

def reject(qdir, n, now=T0, t=None):
    return Q.settle(qdir, qid(n), t or trace(n), META, 1, "Server error (400): x", now=now)


def removed(rows):
    return [(r["trace_id"], r["reason"]) for r in rows if r["event"] == "learn_removed"]


def test_dead_keeps_at_most_200_files_oldest_leaves_first(qdir):
    rows = []
    for i in range(1, 203):
        rows += reject(qdir, i, now=T0 + i)
    assert len(dead(qdir)) == 200
    assert removed(rows) == [(qid(1), "dead_full"), (qid(2), "dead_full")]


def test_dead_keeps_at_most_50_mib(qdir):
    blob = "y" * int(4.9 * 1024 * 1024)
    rows = []
    for i in range(1, 13):
        rows += reject(qdir, i, now=T0 + i, t=dict(trace(i), blob=blob))
    assert sum(p.stat().st_size for p in (qdir / "dead").glob("*.json")) <= 50 * 1024 * 1024
    assert removed(rows) == [(qid(1), "dead_full"), (qid(2), "dead_full")]


def test_dead_age_removal_is_logged_by_a_replay_and_by_a_send_without_one(qdir):
    reject(qdir, 1)
    rows = Q.replay(qdir, lambda e: (0, STORED), now=T0 + 7 * 24 * H + 1, token_mtime=None)
    assert removed(rows) == [(qid(1), "dead_age")] and dead(qdir) == []
    reject(qdir, 2)
    # a held login runs no replay: the next write to dead/ enforces the bounds
    assert removed(reject(qdir, 3, now=T0 + 8 * 24 * H)) == [(qid(2), "dead_age")]
    assert dead(qdir) == [qid(3) + ".json"]


# ---------- doctor ----------

def test_doctor_line_shows_unsent_age_and_entries_near_the_window(tmp_path):
    q = tmp_path / "trace-queue"
    q.mkdir(parents=True)
    proof = {"attempts": 1, "next_at": T0, "unsent": [1, T0]}  # null alone is not "never sent"
    for n, age, sent_age, more in ((1, 72 * H, None, proof), (2, 22 * H, 21 * H, {}), (3, H, H, {}),
                                   (4, 22 * H, None, dict(proof, attempts=2))):
        (q / (qid(n) + ".json")).write_text(json.dumps(
            dict(more, created_at=T0 - age, sent_at=None if sent_age is None else T0 - sent_age)))
    assert Q.doctor_line(q, tmp_path, now=T0) == (
        "delivery queue 4 · oldest 3d · 7d replayed 0 · dead 0 · expired 0 · unsent oldest 3d · near 23h 2")


# ---------- SessionStart resume | clear | compact replays the queue (and does nothing else) ----------

def test_session_start_replay_arg_only_spawns_the_replay(monkeypatch, capsys):
    monkeypatch.syspath_prepend(str(E.PLUGIN / "shared-hooks"))
    import ace_env
    import ace_install_cli
    calls = []
    monkeypatch.setattr(ace_env, "read_event", lambda: {"session_id": "s1", "source": "resume"})
    monkeypatch.setattr(Q, "spawn_replay", lambda **k: calls.append(k))
    monkeypatch.setattr(ace_install_cli, "startup", lambda *a: pytest.fail("startup ran"))
    monkeypatch.setattr(ace_install_cli, "sweep_orphans", lambda *a: pytest.fail("sweep ran"))
    monkeypatch.setattr(sys, "argv", ["ace_install_cli.py", "--replay"])
    assert ace_install_cli.main() == 0
    assert len(calls) == 1 and capsys.readouterr().out == ""


# ---------- stored:false = the server could not store (e.g. a database deadline): keep, a fresh key each time ----------

SERVER_COULD_NOT_STORE = 'ace_trace_response {"status":202,"stored":false}'


def test_202_stored_false_is_kept_for_days_under_fresh_keys(qdir):
    Q.settle(qdir, qid(1), trace(1), META, 6, SERVER_COULD_NOT_STORE, now=T0)
    keys = []
    for h in range(1, 6 * 24, 12):
        keys += replay(qdir, h, SERVER_COULD_NOT_STORE)
    assert entries(qdir) and not dead(qdir)
    assert keys == [qid(1) + "-r%d" % n for n in range(1, len(keys) + 1)] and len(keys) == 12
    on_disk = json.loads((qdir / (qid(1) + ".json")).read_text())
    assert on_disk["next_at"] - (T0 + 133 * H) == 12 * H
    assert on_disk["key_gen"] <= 3, "8.4.9 dead-letters an entry with key_gen > 3 as invalid"
    assert replay(qdir, 6 * 24 + 13) == [qid(1) + "-r13"] and not entries(qdir)


def test_202_stored_false_ends_in_dead_after_7_days(qdir):
    Q.settle(qdir, qid(1), trace(1), META, 6, SERVER_COULD_NOT_STORE, now=T0)
    assert replay(qdir, 8 * 24) == [] and dead(qdir)


# ---------- an older replayer beside this one copies sent_at through ----------

@pytest.mark.parametrize("attempts_up", [1, 0], ids=["failed", "in-progress-wait"])
def test_an_entry_an_older_plugin_touched_counts_as_possibly_delivered(qdir, attempts_up):
    first_send(qdir, REFUSED)
    p = qdir / (qid(1) + ".json")
    e = json.loads(p.read_text())
    e.update(attempts=e["attempts"] + attempts_up, next_at=e["next_at"] + 300)  # what 8.4.9 rewrites after its send
    p.write_text(json.dumps(e))
    assert replay(qdir, 24) == [] and dead(qdir)


# ---------- the 403 cap counts 403 answers, not attempts ----------

Q403 = ANSWER % json.dumps({"status": 403})


def test_a_403_after_a_long_outage_does_not_drop_the_trace(qdir):
    first_send(qdir, REFUSED)
    for h in range(1, 72, 13):
        replay(qdir, h, REFUSED)
    replay(qdir, 80, Q403)
    replay(qdir, 93, Q403)
    assert entries(qdir) and not dead(qdir)
    replay(qdir, 106, Q403)
    assert dead(qdir) and json.loads((qdir / "dead" / (qid(1) + ".json")).read_text())["last_error"] == "no_access"


# ---------- dead/ ----------

def test_a_401_that_may_have_been_delivered_is_not_revived_after_23_h(qdir):
    Q.settle(qdir, qid(1), trace(1), META, 1, RETRY % (2, "504") + ANSWER % json.dumps({"status": 401}), now=T0)
    assert Q.revive_dead_auth(str(qdir), Q.load_key(qdir), T0 + 23 * H, T0 + H) == [] and dead(qdir)
    assert Q.revive_dead_auth(str(qdir), Q.load_key(qdir), T0 + 22 * H, T0 + H)


def test_reviving_does_not_verify_entries_that_died_for_another_reason(qdir, monkeypatch):
    for n in (1, 2, 3):
        reject(qdir, n)
    loaded = []
    real = Q._load
    monkeypatch.setattr(Q, "_load", lambda *a: loaded.append(a[1]) or real(*a))
    assert Q.revive_dead_auth(str(qdir), Q.load_key(qdir), T0 + H, T0 + H + 10 ** 9) == [] and loaded == []


def test_an_expiry_another_replayer_claimed_first_leaves_no_copy_and_no_row(qdir, monkeypatch):
    first_send(qdir, DEAD_504)
    real = Q._load

    def claimed_elsewhere(path, name, key):
        out = real(path, name, key)
        (qdir / name).rename(qdir / ("taken-" + name + ".bak"))
        return out

    monkeypatch.setattr(Q, "_load", claimed_elsewhere)
    assert Q.replay(qdir, lambda e: (0, STORED), now=T0 + 24 * H, token_mtime=None) == []
    assert not dead(qdir)


def test_null_sent_at_without_the_new_code_s_proof_counts_as_possibly_delivered(qdir):
    first_send(qdir, REFUSED)
    p = qdir / (qid(1) + ".json")
    e = json.loads(p.read_text())
    e.pop("unsent", None)
    p.write_text(json.dumps(e))
    assert replay(qdir, 24) == [] and dead(qdir)


def test_a_retry_line_that_cannot_be_parsed_counts_as_possibly_delivered(qdir):
    first_send(qdir, RETRY % (2, "socket hang up\nECONNREFUSED") + Q429)
    assert replay(qdir, 24) == [] and dead(qdir)


def test_a_dead_entry_rewritten_while_trimming_stays(qdir, monkeypatch):
    reject(qdir, 1)
    real = Q._read_raw

    def rewritten(path, *a):  # revived and rejected again between the listing and the unlink
        os.utime(path, (T0 + 8 * 24 * H, T0 + 8 * 24 * H))
        return real(path, *a)

    monkeypatch.setattr(Q, "_read_raw", rewritten)
    assert Q._trim_dead(str(qdir), T0 + 8 * 24 * H) == [] and dead(qdir) == [qid(1) + ".json"]
