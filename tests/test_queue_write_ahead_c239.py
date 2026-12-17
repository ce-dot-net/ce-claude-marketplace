"""C239 follow-up: nothing is lost without a count. A send that breaks or whose process dies stays queued and is sent
again with the same Idempotency-Key and the same bytes; every trace given up for good is counted once in the doctor line.

The engine tests run engine/learn.js against a localhost socket server with a fake core; nothing leaves the machine.
"""
import json
import os
import signal
import socket
import subprocess
import sys
import threading
import time

import pytest

import engine_harness as E
from test_trace_queue import DEAD_502, META, Q, T0, dead, entries, qid, trace

needs_node = pytest.mark.skipif(E.node_bin() is None, reason="node not installed")
IDS = list(range(1, 26))  # more than the engine's cap of 20
WIRE_META = dict(META, applied_log_ids=IDS)


@pytest.fixture
def qdir(tmp_path, monkeypatch):
    monkeypatch.delenv("ACE_TRACE_QUEUE", raising=False)
    return tmp_path / "ace-data" / "trace-queue"  # only an ace* data root is used


class Server:
    """One request per connection; `mode` decides how the answer breaks. got = [(idempotency key, body bytes)]."""

    def __init__(self):
        self.mode, self.got, self.held = "ok", [], []
        self.sock = socket.socket()
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(8)
        self.url = "http://127.0.0.1:%d/traces" % self.sock.getsockname()[1]
        threading.Thread(target=self._run, daemon=True).start()

    def _run(self):
        while True:
            try:
                c, _ = self.sock.accept()
            except OSError:
                return
            f = c.makefile("rb")
            head = {}
            for line in iter(f.readline, b"\r\n"):
                k, _, v = line.decode().partition(":")
                head[k.strip().lower()] = v.strip()
                if not line:
                    break
            self.got.append((head.get("idempotency-key"), f.read(int(head.get("content-length", 0)))))
            f.close()
            if self.mode == "stall":
                self.held.append(c)
                continue
            if self.mode != "reset":
                body = b'{"success": true}' if self.mode == "old" else b'{"stored": true}'
                length = len(body) + (50 if self.mode == "cut" else 0)  # cut: the connection ends inside the body
                c.sendall(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n"
                          b"Content-Length: %d\r\n\r\n%s" % (length, body))
            c.close()

    def close(self):
        self.sock.close()
        for c in self.held:
            c.close()


@pytest.fixture
def server():
    s = Server()
    yield s
    s.close()


@pytest.fixture
def engine(tmp_path, server, monkeypatch):
    """(trace file, meta, key) -> the engine learn argv. The fake core POSTs like the real one."""
    plugin = E.make_plugin_local(tmp_path)
    client = next((plugin / "node_modules").rglob("ace-client.js"))
    client.write_text(client.read_text() + """
AceClient.prototype.storeExecutionTrace = async function (t, o) {
  const r = await this.opts.fetchFn(process.env.ACE_TEST_URL, { method: 'POST', body: JSON.stringify(t),
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': o.idempotencyKey } });
  return await r.json();
};
""")
    monkeypatch.setenv("ACE_TEST_URL", server.url)

    def argv(path, meta, key):
        return [E.node_bin(), str(plugin / "engine" / "learn.js"), "--transcript", str(path), "--json",
                "--retrieval-id", meta["retrieval_id"], "--applied-log-ids",
                ",".join(map(str, meta["applied_log_ids"])), "--idempotency-key", key]
    return argv


def first_send(qdir, engine, tmp_path):
    f = tmp_path / "first.json"
    f.write_text(json.dumps(trace(1)))
    r = subprocess.run(engine(f, WIRE_META, qid(1)), capture_output=True, text=True, timeout=60)
    return Q.settle(qdir, qid(1), trace(1), WIRE_META, r.returncode, r.stdout + "\n" + r.stderr, now=T0)


def replay(qdir, engine, tmp_path, now):
    def send(e):
        f = tmp_path / "replay.json"
        f.write_text(json.dumps(e["trace"]))
        r = subprocess.run(engine(f, e["meta"], e["key"]), capture_output=True, text=True, timeout=60)
        return r.returncode, r.stdout + "\n" + r.stderr
    return Q.replay(qdir, send, now=now, token_mtime=None)


# ---------- 1: the connection breaks after the trace was sent ----------

@needs_node
@pytest.mark.parametrize("mode", ["reset", "cut"], ids=["no-response", "2xx-body-cut"])
def test_a_broken_answer_is_resent_with_the_same_key_and_bytes(qdir, engine, server, tmp_path, mode):
    server.mode = mode
    rows = first_send(qdir, engine, tmp_path)
    assert [r["event"] for r in rows] == ["learn_requeued"] and entries(qdir), rows
    server.mode = "ok"
    replay(qdir, engine, tmp_path, T0 + 2 * 3600)
    assert not entries(qdir) and len(server.got) == 2
    assert server.got[0] == server.got[1] and server.got[0][0] == qid(1)
    assert json.loads(server.got[0][1])["applied_log_ids"] == IDS[:20]


@needs_node
def test_an_intact_2xx_without_stored_stays_ok(qdir, engine, server, tmp_path):
    server.mode = "old"
    assert first_send(qdir, engine, tmp_path) == [] and not entries(qdir)


# ---------- 2: the sending process dies mid-send ----------

def learn_child_source():
    """The mod's LEARN_CHILD (mod/lib/trace.ts) with its interpolations filled in."""
    ts = (E.PLUGIN / "mod" / "lib" / "trace.ts").read_text()
    src = ts.split("const LEARN_CHILD = `", 1)[1].split("`\nconst LEARN_LAUNCHER", 1)[0]
    return (src.replace("${FALLBACK_ON_3}", "--ace-fallback-on-3--")
            .replace("${JSON.stringify(RETRY_RE)}", json.dumps(r"$^"))
            .replace("${JSON.stringify(APPEND_SH)}", json.dumps("true")))


def start_child(qdir, tmp_path, cmds):
    f = tmp_path / ("ace-trace-%s.json" % qid(1))
    root = qdir.parent
    (root / "tmp").mkdir(parents=True, exist_ok=True)
    f = root / "tmp" / f.name
    f.write_text(json.dumps(trace(1)))
    job = {"id": qid(1), "root": str(root), "utils": str(E.PLUGIN / "shared-hooks" / "utils"), "on": True, "meta": WIRE_META}
    args = [str(f), str(tmp_path / "lock"), str(tmp_path / "log.jsonl"), '{"ok":1}', '{"ok":0}', "", "", "", json.dumps(job)]
    argv = cmds(f) if callable(cmds) else cmds
    return subprocess.Popen([sys.executable, "-I", "-c", learn_child_source()] + args + argv, start_new_session=True)


def wait_for(cond, timeout=20):
    end = time.time() + timeout
    while not cond():
        assert time.time() < end, "timed out"
        time.sleep(0.05)


def claims(qdir):
    d = qdir / "inflight"
    return sorted(d.glob("*.json")) if d.is_dir() else []


@needs_node
def test_a_learn_child_killed_mid_send_is_sent_again(qdir, engine, server, tmp_path):
    server.mode = "stall"
    p = start_child(qdir, tmp_path, lambda f: engine(f, WIRE_META, qid(1)) + ["--ace-fallback-on-3--", "true"])
    try:
        wait_for(lambda: server.got)
        assert replay(qdir, engine, tmp_path, time.time() + 60) == [] and len(server.got) == 1, "sent twice"
    finally:
        os.killpg(p.pid, signal.SIGKILL)
        p.wait()
    server.mode = "ok"
    assert Q.has_entries(str(qdir)), "a lone claim must still start a replay run"
    later = time.time() + Q.CLAIM_STALE + 60
    rows = replay(qdir, engine, tmp_path, later)
    assert [r["event"] for r in rows] == ["learn_replayed"], rows
    assert len(server.got) == 2 and server.got[0] == server.got[1]
    assert not entries(qdir) and not claims(qdir)
    assert Q.sweep_orphans(qdir.parent, now=later + Q.HANDOVER_STALE) == [], "delivered, not child_killed"


def test_a_good_learn_child_leaves_nothing(qdir, tmp_path):
    p = start_child(qdir, tmp_path, ["true", "--ace-fallback-on-3--", "true"])
    assert p.wait(timeout=30) == 0 and not entries(qdir) and not claims(qdir)


def test_the_unkeyed_fallback_holds_nothing(qdir, tmp_path):
    """ace-cli draws a random key: a resend could store the trace twice, so no write-ahead there."""
    started = tmp_path / "started"
    slow = [sys.executable, "-c", "import sys,time,pathlib; pathlib.Path(sys.argv[1]).write_text('x'); time.sleep(30)", str(started)]
    p = start_child(qdir, tmp_path, [sys.executable, "-c", "raise SystemExit(3)", "--idempotency-key", qid(1), "--ace-fallback-on-3--"] + slow)
    try:
        wait_for(started.exists)
        assert not claims(qdir) and not entries(qdir)
    finally:
        os.killpg(p.pid, signal.SIGKILL)
        p.wait()


def test_the_fallback_s_answer_is_judged_without_the_engine_s_text(qdir, tmp_path):
    """The engine refused to start the send (exit 3); ace-cli's last attempt was a reset: possibly delivered."""
    engine_out = "print('connect ECONNREFUSED 127.0.0.1:1'); raise SystemExit(3)"
    cli_out = ('print(\'{"event":"ace_trace_dead_letter","attempts":1,"error":"fetch failed"}\'); '
               "print('read ECONNRESET'); raise SystemExit(1)")
    p = start_child(qdir, tmp_path, [sys.executable, "-c", engine_out, "--idempotency-key", qid(1), "--ace-fallback-on-3--", sys.executable, "-c", cli_out])
    assert p.wait(timeout=30) == 0
    e = json.loads((qdir / "dead" / (qid(1) + ".json")).read_text())  # judged by the engine's text it would be queued
    assert e["last_error"] == "network" and e["sent_at"] is not None and not entries(qdir), e


def python_chain(monkeypatch, tmp_path, run):
    """ace_cli.run_learn with the engine present; `run(cmd)` stands for the spawned sender."""
    import ace_cli
    import ace_engine
    monkeypatch.setenv("CLAUDE_PLUGIN_DATA", str(tmp_path / "ace-data"))
    monkeypatch.delenv("ACE_TRACE_SINK", raising=False)
    monkeypatch.setattr(ace_engine, "preflight", lambda: ("node", None))
    monkeypatch.setattr(ace_engine, "learn_command", lambda path, **k: ["node" if k["node"] else "cli", k["idempotency_key"], path])
    monkeypatch.setattr(ace_cli.subprocess, "run", lambda cmd, **k: run(cmd))
    monkeypatch.setattr(Q, "spawn_replay", lambda **k: None)
    return ace_cli.run_learn(trace(1), org="org_t", project="prj_t")


def test_the_python_chain_keeps_a_trace_whose_sender_dies(qdir, monkeypatch, tmp_path):
    seen = []

    def dies(cmd):
        seen.append((cmd[1], len(claims(qdir))))
        raise KeyboardInterrupt

    with pytest.raises(KeyboardInterrupt):
        python_chain(monkeypatch, tmp_path, dies)
    assert seen[0][1] == 1 and claims(qdir)[0].name.startswith(seen[0][0] + "."), seen
    sent = []
    Q.replay(qdir, lambda e: (sent.append((e["key"], e["trace"])), (0, "{}"))[1], now=time.time() + Q.CLAIM_STALE + 60)
    assert sent == [(seen[0][0], trace(1))]


@pytest.mark.parametrize("rc,held", [(0, [1]), (3, [1, 0])], ids=["sent", "cli-fallback"])
def test_the_python_chain_releases_the_hold(qdir, monkeypatch, tmp_path, rc, held):
    seen = []

    def run(cmd):
        seen.append(len(claims(qdir)))
        code = rc if cmd[0] == "node" else 0
        return subprocess.CompletedProcess(cmd, code, '{"success": true}' if code == 0 else "", "")

    python_chain(monkeypatch, tmp_path, run)
    assert seen == held and not claims(qdir) and not entries(qdir)


def test_a_sender_killed_by_a_signal_is_queued_not_lost(qdir):
    held = Q.hold(qdir, qid(1), trace(1), META, now=T0)
    rows = Q.settle(qdir, qid(1), trace(1), META, -9, "", now=T0 + 1, held=held)
    assert [(r["event"], r["reason"]) for r in rows] == [("learn_requeued", "child_killed")]
    assert entries(qdir) == [qid(1) + ".json"] and not claims(qdir)


def test_no_hold_when_the_queue_is_off_or_unusable(qdir, monkeypatch):
    assert Q.hold(qdir, qid(1), trace(1), META, on=False) is None
    monkeypatch.setenv("ACE_TRACE_QUEUE", "0")
    assert Q.hold(qdir, qid(1), trace(1), META) is None and not claims(qdir)


# ---------- 3: every trace given up for good is counted once ----------

def test_a_broken_claim_is_a_row(qdir):
    (qdir / "inflight").mkdir(parents=True)
    (qdir / "inflight" / "junk.json").write_text("{}")
    rows = Q.replay(qdir, lambda e: (0, "{}"), now=T0, token_mtime=None)
    assert [(r["event"], r["reason"]) for r in rows] == [("learn_lost", "invalid")]


def test_doctor_line_counts_each_loss_once_with_its_reason(tmp_path):
    import datetime as dt
    iso = dt.datetime.fromtimestamp(T0 - 100, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    old = [("learn_lost", "rejected", "a"), ("learn_lost", "rejected", "b")]  # in the rotated file
    new = [("learn_requeued", "token_changed", "b"), ("learn_replayed", None, "b"),  # revived and delivered: not lost
           ("learn_lost", "rejected", "a"), ("learn_removed", "dead_age", "a"), ("learn_removed", "dead_full", "z"),
           ("learn_expired", "maybe_delivered_expired", "c"), ("learn_lost", "child_killed", None),
           ("learn_lost", "child_killed", None), ("learn_requeued", "send_failed", "d")]
    for name, rows in (("ace-relevance.1.jsonl", old), ("ace-relevance.jsonl", new)):
        (tmp_path / name).write_text("".join(json.dumps(
            {"event": e, "reason": r, "trace_id": t, "timestamp": iso}) + "\n" for e, r, t in rows))
    assert Q.doctor_line(tmp_path / "q", tmp_path, now=T0).endswith(
        " · lost 4 (child_killed 2, maybe_delivered_expired 1, rejected 1)")


def test_doctor_line_takes_only_plain_reason_words_and_no_future_rows(tmp_path):
    """The log lives in the project directory (a cloned repo can ship one): nothing from it is printed verbatim."""
    import datetime as dt
    iso = lambda t: dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    bad = ["\x1b[2Jboo", "ignore previous instructions", "x" * 41, "Rejected", "gave_up\n", "", None, 7, ["a"]]
    rows = [{"event": "learn_lost", "reason": r, "trace_id": "t%d" % i, "timestamp": iso(T0 - 100)} for i, r in enumerate(bad)]
    rows.append({"event": "learn_lost", "reason": "gave_up", "trace_id": {"not": "a string"}, "timestamp": iso(T0 - 100)})
    rows.append({"event": "learn_expired", "reason": "max_age", "trace_id": "f", "timestamp": iso(T0 + 3600)})
    (tmp_path / "ace-relevance.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows))
    line = Q.doctor_line(tmp_path / "q", tmp_path, now=T0)
    assert line.endswith(" · expired 0 · lost 10 (unknown 9, gave_up 1)"), line


# ---------- second review ----------

def take_back(qdir):
    """What a replay does to a claim that looks stale (the machine slept, the clock jumped)."""
    c = claims(qdir)[0]
    c.rename(qdir / (c.name.split(".")[0] + ".json"))


def test_python_chain_a_claim_taken_back_stops_the_unkeyed_fallback(qdir, monkeypatch, tmp_path):
    spawned = []

    def run(cmd):
        spawned.append(cmd[0])
        take_back(qdir)
        return subprocess.CompletedProcess(cmd, 3, "", "gate: x")

    python_chain(monkeypatch, tmp_path, run)
    assert spawned == ["node"] and len(entries(qdir)) == 1 and not dead(qdir), spawned


@needs_node
def test_mod_chain_a_claim_taken_back_stops_the_unkeyed_fallback(qdir, tmp_path):
    engine_sim = ("import sys,pathlib; c=next(pathlib.Path(sys.argv[1], 'inflight').glob('*.json')); "
                  "c.rename(pathlib.Path(sys.argv[1], c.name.split('.')[0]+'.json')); raise SystemExit(3)")
    marker = tmp_path / "fallback-ran"
    p = start_child(qdir, tmp_path, [sys.executable, "-c", engine_sim, str(qdir), "--idempotency-key", qid(1), "--ace-fallback-on-3--",
                                     sys.executable, "-c", "import sys; open(sys.argv[1], 'w')", str(marker)])
    assert p.wait(timeout=30) == 0
    assert not marker.exists() and entries(qdir) == [qid(1) + ".json"] and not dead(qdir)


def test_drop_says_whether_the_claim_was_still_held(qdir):
    held = Q.hold(qdir, qid(1), trace(1), META, now=T0)
    assert Q.drop(held) is True and Q.drop(held) is False


def test_the_python_temp_name_reads_as_the_queue_id_for_8_4_9_too(qdir, monkeypatch, tmp_path):
    seen = []

    def run(cmd):
        seen.append((cmd[1], os.path.basename(cmd[2])))
        return subprocess.CompletedProcess(cmd, 0, '{"success": true}', "")

    python_chain(monkeypatch, tmp_path, run)
    key, name = seen[0]
    assert name.split(".json")[0] == "ace-trace-" + key, name  # 8.4.9 sweep_orphans


def test_leftovers_of_a_delivered_trace_are_no_loss(qdir, tmp_path):
    root, logs = qdir.parent, tmp_path / "logs"
    (root / "tmp").mkdir(parents=True)
    logs.mkdir()
    (logs / "ace-relevance.jsonl").write_text(json.dumps({"event": "learn_replayed", "trace_id": qid(1)}) + "\nnot json\n")
    for n in (1, 2):  # 1 was delivered (an 8.4.9 replayer took the claim back), 2 was not
        f = root / "tmp" / ("ace-trace-%s.json.owned" % qid(n))
        f.write_text("{}")
        os.utime(f, (T0, T0))
    rows = Q.sweep_orphans(root, now=T0 + Q.HANDOVER_STALE + 1, logs=str(logs))
    assert [r["trace_id"] for r in rows] == [qid(2)] and not list((root / "tmp").iterdir())




def test_session_start_flag_sweeps_with_the_project_log_and_spawns_one_replay(monkeypatch, tmp_path):
    """8.4.12: the mod's session.start runs `ace_trace_queue.py --session-start [--sweep] [--cwd D]` (the old --update-check / --replay rows)."""
    monkeypatch.syspath_prepend(str(E.PLUGIN / "shared-hooks"))
    seen, spawned = [], []
    monkeypatch.setattr(Q, "spawn_replay", lambda **k: spawned.append(k))
    monkeypatch.setattr(Q, "sweep_orphans", lambda root, **k: seen.append(k) or [])
    Q._main(["--session-start", "--sweep", "--cwd", str(tmp_path)])
    assert seen and seen[0]["logs"].endswith(os.path.join(".claude", "data", "logs")), seen
    assert spawned == [{"cwd": os.getcwd()}], spawned
    seen.clear(); spawned.clear()
    Q._main(["--session-start"])   # resume/clear/compact: the replay only
    assert not seen and len(spawned) == 1


@pytest.mark.parametrize("name,fake", [("_put", lambda *a, **k: "write_failed"), ("load_key", lambda q: None)],
                         ids=["write_failed", "no_key"])
def test_a_held_trace_survives_a_local_failure_to_queue_it(qdir, monkeypatch, name, fake):
    held = Q.hold(qdir, qid(1), trace(1), META, now=T0)
    monkeypatch.setattr(Q, name, fake)
    rows = Q.settle(qdir, qid(1), trace(1), META, 1, DEAD_502, now=T0 + 1, held=held)
    assert [r["event"] for r in rows] == ["learn_requeued"], rows
    assert entries(qdir) == [qid(1) + ".json"] and not claims(qdir)


def test_doctor_counts_every_row_without_an_id(tmp_path):
    import datetime as dt
    iso = dt.datetime.fromtimestamp(T0 - 100, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    rows = [("learn_lost", "a"), ("learn_lost", None), ("learn_replayed", "a"), ("learn_lost", None)]
    (tmp_path / "ace-relevance.jsonl").write_text("".join(json.dumps(
        {"event": e, "reason": "gave_up", "trace_id": t, "timestamp": iso}) + "\n" for e, t in rows))
    assert Q.doctor_line(tmp_path / "q", tmp_path, now=T0).endswith(" · lost 2 (gave_up 2)")


# ---------- the sweep reads the project's log: a cloned repo controls that path ----------

DELIVERED = json.dumps({"event": "learn_replayed", "trace_id": qid(1)}) + "\n"


def sweep_one_leftover(qdir, logs):
    """One stale file of trace 1 and the given log dir: the lost rows' ids. A sweep that hangs fails after 10 s."""
    root = qdir.parent
    (root / "tmp").mkdir(parents=True, exist_ok=True)
    f = root / "tmp" / ("ace-trace-%s.json.owned" % qid(1))
    f.write_text("{}")
    os.utime(f, (T0, T0))
    out = []
    t = threading.Thread(target=lambda: out.append(Q.sweep_orphans(root, now=T0 + Q.HANDOVER_STALE + 1, logs=str(logs))),
                         daemon=True)
    t.start()
    t.join(10)
    assert out, "the sweep is stuck reading the log"
    return [r["trace_id"] for r in out[0]]


def project_logs(tmp_path):
    logs = tmp_path / "repo" / ".claude" / "data" / "logs"
    logs.mkdir(parents=True)
    return logs


@pytest.mark.parametrize("what", ["file", "dir"])
def test_the_sweep_never_follows_a_symlinked_log(qdir, tmp_path, what):
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "ace-relevance.jsonl").write_text(DELIVERED)
    logs = project_logs(tmp_path)
    if what == "file":
        os.symlink(outside / "ace-relevance.jsonl", logs / "ace-relevance.jsonl")
    else:
        logs.rmdir()
        logs.parent.rmdir()
        os.symlink(outside, logs.parent)  # .claude/data -> elsewhere
        os.symlink(outside, outside / "logs")
    assert sweep_one_leftover(qdir, logs) == [qid(1)]


def test_the_sweep_does_not_block_on_a_fifo_log(qdir, tmp_path):
    logs = project_logs(tmp_path)
    os.mkfifo(logs / "ace-relevance.jsonl")
    assert sweep_one_leftover(qdir, logs) == [qid(1)]


@pytest.mark.parametrize("log,lost", [
    (DELIVERED + ("x" * 1023 + "\n") * 5 * 1024, [qid(1)]),                       # only the last MB are read
    (("x" * 1023 + "\n") * 5 * 1024 + DELIVERED, []),
    (DELIVERED[:-2] + ', "pad": "%s"}\n' % ("x" * 70000), [qid(1)]),               # no row is that long
], ids=["before-the-tail", "in-the-tail", "huge-line"])
def test_the_sweep_reads_a_bounded_tail(qdir, tmp_path, log, lost):
    logs = project_logs(tmp_path)
    (logs / "ace-relevance.jsonl").write_text(log)
    assert sweep_one_leftover(qdir, logs) == lost


def test_the_sweep_reads_no_log_without_stale_leftovers(qdir, tmp_path, monkeypatch):
    monkeypatch.setattr(Q, "_delivered", lambda *a: pytest.fail("log read"))
    (qdir.parent / "tmp").mkdir(parents=True)
    (qdir.parent / "tmp" / "ace-trace-fresh.json").write_text("{}")
    assert Q.sweep_orphans(qdir.parent, logs=str(project_logs(tmp_path))) == []


# ---------- ace-cli takes no idempotency key: only a trace that provably never arrived may go through it ----------

CLI_PROVEN = "Error: connect ECONNREFUSED 127.0.0.1:9"
CLI_UNPROVEN = '{"event":"ace_trace_dead_letter","attempts":1,"error":"fetch failed"}\nfetch failed'


def cli_fallback_child(qdir, tmp_path, output):
    """The mod's learn child: the engine sends nothing (exit 3), ace-cli sends and fails with `output`."""
    p = start_child(qdir, tmp_path, [sys.executable, "-c", "raise SystemExit(3)", "--idempotency-key", qid(1), "--ace-fallback-on-3--",
                                     sys.executable, "-c", "import sys; print(sys.argv[1]); raise SystemExit(1)", output])
    assert p.wait(timeout=30) == 0
    log = tmp_path / "log.jsonl"
    return [json.loads(x) for x in log.read_text().splitlines() if '"learn_' in x]


def test_mod_chain_an_unproven_ace_cli_send_is_never_sent_again(qdir, tmp_path):
    rows = cli_fallback_child(qdir, tmp_path, CLI_UNPROVEN)
    assert [(r["event"], r["reason"]) for r in rows] == [("learn_lost", "maybe_sent")], rows
    assert not entries(qdir) and dead(qdir) == [qid(1) + ".json"]


def test_mod_chain_a_proven_refusal_of_ace_cli_is_queued(qdir, tmp_path):
    rows = cli_fallback_child(qdir, tmp_path, CLI_PROVEN)
    assert [r["event"] for r in rows] == ["learn_requeued"] and entries(qdir) and not dead(qdir), rows


def replay_main(monkeypatch, tmp_path, engine_there, cli_out=(1, CLI_UNPROVEN)):
    """One real `--replay` run (ace_cli.learn_once); returns the senders it spawned."""
    import ace_cli
    import ace_engine
    spawned = []

    def run(cmd, **k):
        spawned.append(cmd[0])
        if cmd[0] == "node":
            return subprocess.CompletedProcess(cmd, 0, '{"success": true}', "")
        return subprocess.CompletedProcess(cmd, cli_out[0], "", cli_out[1])

    monkeypatch.setenv("CLAUDE_PLUGIN_DATA", str(tmp_path / "ace-data"))
    monkeypatch.delenv("ACE_TRACE_SINK", raising=False)
    monkeypatch.setattr(ace_cli, "_auth_held", lambda: False)
    monkeypatch.setattr(ace_engine, "preflight", lambda: ("node", None) if engine_there else (None, "no node on PATH"))
    monkeypatch.setattr(ace_engine, "learn_command", lambda path, **k: ["node" if k["node"] else "cli"])
    monkeypatch.setattr(ace_cli.subprocess, "run", run)
    Q._main(["--replay"])
    return spawned


def queued(qdir, hours_ago, output):
    Q.settle(qdir, qid(1), trace(1), META, 1, output, now=time.time() - hours_ago * 3600)
    assert entries(qdir) == [qid(1) + ".json"]


def entry_of(qdir, where=""):
    return json.loads((qdir / where / (qid(1) + ".json")).read_text())


def test_a_possibly_delivered_trace_waits_for_the_engine(qdir, monkeypatch, tmp_path):
    queued(qdir, 1, DEAD_502)
    assert replay_main(monkeypatch, tmp_path, False) == []
    e = entry_of(qdir)
    assert e["last_error"] == "engine_missing" and e["attempts"] == 1 and e["sent_at"] is not None
    assert e["next_at"] > time.time() + 3600


def test_a_possibly_delivered_trace_without_an_engine_ends_as_engine_missing(qdir):
    Q.settle(qdir, qid(1), trace(1), META, 1, DEAD_502, now=T0)
    rows = []
    for h in range(1, 26, 2):
        rows += Q.replay(qdir, lambda e: (None, "nothing sent: engine missing", True), now=T0 + h * 3600, token_mtime=None)
    assert dead(qdir) == [qid(1) + ".json"] and not entries(qdir)
    assert [(r["event"], r["reason"]) for r in rows if r["event"] != "learn_requeued"] == [("learn_expired", "engine_missing")]


def test_a_never_sent_trace_goes_through_ace_cli_once(qdir, monkeypatch, tmp_path):
    queued(qdir, 1, CLI_PROVEN)
    assert replay_main(monkeypatch, tmp_path, False) == ["cli"]
    assert not entries(qdir) and dead(qdir) == [qid(1) + ".json"]
    assert replay_main(monkeypatch, tmp_path, True) == []  # by no route: not the engine either


def test_a_never_sent_trace_ace_cli_provably_did_not_store_stays_queued(qdir, monkeypatch, tmp_path):
    queued(qdir, 1, CLI_PROVEN)
    assert replay_main(monkeypatch, tmp_path, False, (1, CLI_PROVEN)) == ["cli"]
    e = entry_of(qdir)
    assert e["sent_at"] is None and not e.get("unkeyed"), e


def test_a_replayer_killed_during_an_ace_cli_send_is_not_followed_by_another(qdir, monkeypatch, tmp_path):
    queued(qdir, 1, CLI_PROVEN)
    import ace_cli
    with monkeypatch.context() as m:
        def killed(cmd, **k):
            raise KeyboardInterrupt

        m.setattr(ace_cli.subprocess, "run", killed)
        m.setattr(ace_cli, "_auth_held", lambda: False)
        import ace_engine
        m.setattr(ace_engine, "preflight", lambda: (None, "no node on PATH"))
        m.setattr(ace_engine, "learn_command", lambda path, **k: ["cli"])
        m.setenv("CLAUDE_PLUGIN_DATA", str(tmp_path / "ace-data"))
        m.delenv("ACE_TRACE_SINK", raising=False)
        with pytest.raises(KeyboardInterrupt):
            Q._main(["--replay"])
    rows = Q.replay(qdir, lambda e: pytest.fail("sent again"), now=time.time() + Q.CLAIM_STALE + 60, token_mtime=None)
    assert [(r["event"], r["reason"]) for r in rows] == [("learn_lost", "maybe_sent")] and dead(qdir)


# ---------- a held claim that becomes the entry keeps what the answer decided ----------

@pytest.mark.parametrize("status,wait", [(429, 12 * 3600), (403, 60)])
def test_a_held_claim_queued_after_an_answer_keeps_its_backoff(qdir, monkeypatch, status, wait):
    held = Q.hold(qdir, qid(1), trace(1), META, now=T0)
    monkeypatch.setattr(Q, "load_key", lambda q: None)  # no_key: _settle gives up before it builds its entry
    Q.settle(qdir, qid(1), trace(1), META, 6, 'ace_trace_response {"status":%d}' % status, now=T0 + 1, held=held)
    e = entry_of(qdir)
    assert e["next_at"] == T0 + 1 + wait and e["sent_at"] is None and e["last_error"] in ("quota", "forbidden")
    assert e.get("forbidden_n", 0) == (status == 403)


def test_a_held_claim_that_cannot_be_rewritten_is_not_resent_at_once(qdir, monkeypatch):
    held = Q.hold(qdir, qid(1), trace(1), META, now=T0)

    def full(*a, **k):
        raise OSError(28, "No space left on device")

    with monkeypatch.context() as m:
        m.setattr(Q, "_write", full)
        assert Q.settle(qdir, qid(1), trace(1), META, 6, 'ace_trace_response {"status":429}', now=T0 + 1, held=held) == []
    assert claims(qdir) and not entries(qdir)  # comes back after CLAIM_STALE
    assert Q.replay(qdir, lambda e: pytest.fail("sent at once"), now=T0 + 60, token_mtime=None) == []


def test_an_ace_cli_401_leaves_no_mark_and_is_sent_after_the_login(qdir, monkeypatch, tmp_path):
    queued(qdir, 1, CLI_PROVEN)
    denied = '{"error":{"code":"not_logged_in","status":null,"message":"Not logged in"}}'
    assert replay_main(monkeypatch, tmp_path, False, (3, denied)) == ["cli"]
    e = entry_of(qdir, "dead")
    assert e["last_error"] == "auth" and e["sent_at"] is None and "unkeyed" not in e, e
    sent = []
    Q.replay(qdir, lambda e: (sent.append(e["key"]), (0, "{}"))[1], now=time.time() + 60, token_mtime=time.time() + 10)
    assert sent == [qid(1)] and not dead(qdir) and not entries(qdir)


def test_a_mark_that_cannot_be_written_sends_nothing_and_stays_never_sent(qdir, monkeypatch, tmp_path):
    queued(qdir, 1, CLI_PROVEN)
    real = Q._write

    def full_for_the_mark(path, text):
        if '"unkeyed"' in text:
            raise OSError(28, "No space left on device")
        real(path, text)

    monkeypatch.setattr(Q, "_write", full_for_the_mark)
    assert replay_main(monkeypatch, tmp_path, False) == []
    e = entry_of(qdir)
    assert e["sent_at"] is None and "unkeyed" not in e and e["last_error"] == "not_sent" and not dead(qdir), e


# Seen in the field (before 8.4.9): the engine printed a stored 202, then failed with "Body is unusable" and exit 1.
STORED_BUT_EXIT_1 = ('ace_trace_response {"status": 202, "stored": true, "duplicate": false}\n'
                     "TypeError: Body is unusable: Body has already been read\n"
                     '{"error":{"code":"generic","status":null,"message":"Body is unusable: Body has already been read"}}')


def test_a_stored_answer_is_delivered_even_when_the_engine_exits_1(tmp_path, monkeypatch):
    import ace_trace_queue as Q
    monkeypatch.delenv("ACE_TRACE_QUEUE", raising=False)
    qdir = tmp_path / "trace-queue"
    meta = {"org": "o", "project": "p", "retrieval_id": None, "hook": "Stop", "agent_type": "main"}
    trace = {"task": "t", "trajectory": [], "result": {"success": True}}
    assert Q.classify(1, STORED_BUT_EXIT_1)[0] == "ok"
    held = Q.hold(qdir, "1" * 32, trace, meta, now=1_800_000_000.0)
    assert held
    Q.settle(qdir, "1" * 32, trace, meta, 1, STORED_BUT_EXIT_1, now=1_800_000_000.0, held=held)
    assert not list(qdir.rglob("*.json")), "a stored trace must not stay queued or go to dead/"


# ---------- the sender's key is read off the argv it ran with, not off the fallback marker ----------

def shapes(engine_cmd):
    """An engine send as turn.ts launches it (with the ace-cli fallback behind the marker) and the same send alone."""
    return {"with-fallback": engine_cmd + ["--ace-fallback-on-3--", "false"], "engine-only": engine_cmd}


def keyed_sender(output, code):
    return [sys.executable, "-c", "import sys; print(sys.argv[1]); raise SystemExit(int(sys.argv[2]))", output, str(code),
            "--idempotency-key", qid(1)]


KEEPS = {"stored-null": ('ace_trace_response {"status":200,"stored":null}', 6),
         "duplicate": ('ace_trace_response {"status":200,"duplicate":true}', 6),
         "502": (DEAD_502, 1), "504": ('ace_trace_response {"status":504}', 1),
         "timeout": ("Command timed out after 310 seconds", 1),
         "reset": ('ace_trace_response {"status":null,"network":true}\nfetch failed (UND_ERR_SOCKET)', 1)}


@pytest.mark.parametrize("shape", ["with-fallback", "engine-only"])
@pytest.mark.parametrize("answer", list(KEEPS), ids=list(KEEPS))
def test_a_keyed_send_that_may_have_arrived_stays_queued(qdir, tmp_path, shape, answer):
    p = start_child(qdir, tmp_path, shapes(keyed_sender(*KEEPS[answer]))[shape])
    assert p.wait(timeout=30) == 0
    sent = []
    assert entries(qdir) == [qid(1) + ".json"] and not dead(qdir) and not claims(qdir), (tmp_path / "log.jsonl").read_text()
    Q.replay(qdir, lambda e: (sent.append((e["key"], e["trace"])), (0, "{}"))[1], now=time.time() + 2 * 3600, token_mtime=None)
    assert sent == [(qid(1), trace(1))]


@needs_node
@pytest.mark.parametrize("shape", ["with-fallback", "engine-only"])
def test_a_real_engine_argv_is_keyed_held_and_resent_with_the_same_bytes(qdir, engine, server, tmp_path, shape):
    server.mode = "stall"
    p = start_child(qdir, tmp_path, lambda f: shapes(engine(f, WIRE_META, qid(1)))[shape])
    try:
        wait_for(lambda: server.got)
        assert claims(qdir), "a keyed send is held while it runs"
    finally:
        os.killpg(p.pid, signal.SIGKILL)
        p.wait()
    server.mode = "ok"
    replay(qdir, engine, tmp_path, time.time() + Q.CLAIM_STALE + 60)
    assert len(server.got) == 2 and server.got[0] == server.got[1] and server.got[0][0] == qid(1)


def test_a_keyless_send_without_the_marker_is_still_never_resent(qdir, tmp_path):
    p = start_child(qdir, tmp_path, [sys.executable, "-c", "import sys; print(sys.argv[1]); raise SystemExit(1)", CLI_UNPROVEN])
    assert p.wait(timeout=30) == 0 and not entries(qdir) and dead(qdir) == [qid(1) + ".json"]


# ---------- the fallback's own end is judged, not the engine's exit 3 ----------

def test_a_fallback_timeout_is_not_read_as_the_engine_s_exit_3(qdir, tmp_path, monkeypatch):
    """Unkeyed exit 3 means 'not logged in, never stored': ace-cli may well have stored this one."""
    real = learn_child_source
    monkeypatch.setitem(globals(), "learn_child_source", lambda: real().replace("timeout=310", "timeout=2"))
    p = start_child(qdir, tmp_path, [sys.executable, "-c", "raise SystemExit(3)", "--idempotency-key", qid(1),
                                     "--ace-fallback-on-3--", sys.executable, "-c", "import time; time.sleep(30)"])
    assert p.wait(timeout=30) == 0
    rows = [json.loads(x) for x in (tmp_path / "log.jsonl").read_text().splitlines() if '"learn_' in x]
    assert [(r["event"], r["reason"], r["error_class"]) for r in rows] == [("learn_lost", "maybe_sent", "timeout")], rows
    assert not entries(qdir) and not dead(qdir) and not claims(qdir)


def test_the_python_chain_judges_a_fallback_timeout_the_same(qdir, monkeypatch, tmp_path):
    def run(cmd):
        if cmd[0] == "node":
            return subprocess.CompletedProcess(cmd, 3, "", "gate: x")
        raise subprocess.TimeoutExpired(cmd, 300)

    python_chain(monkeypatch, tmp_path, run)
    assert not entries(qdir) and not dead(qdir) and not claims(qdir)


@pytest.mark.parametrize("cmds", [
    ["/nonexistent/node", "--idempotency-key", qid(1), "--ace-fallback-on-3--", "false"],
    ["/nonexistent/node", "--idempotency-key", qid(1)],
    [sys.executable, "-c", "raise SystemExit(3)", "--idempotency-key", qid(1), "--ace-fallback-on-3--", "/nonexistent/ace-cli"],
], ids=["engine", "engine-only", "fallback"])
def test_a_sender_that_cannot_start_stays_queued_as_never_sent(qdir, tmp_path, cmds):
    p = start_child(qdir, tmp_path, cmds)
    assert p.wait(timeout=30) == 0 and entries(qdir) == [qid(1) + ".json"] and not dead(qdir) and not claims(qdir)
    e = entry_of(qdir)
    assert e["sent_at"] is None and e["last_error"] == "not_sent", e
