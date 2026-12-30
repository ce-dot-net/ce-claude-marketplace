"""The mod's detached learn child (mod/lib/trace.ts LEARN_CHILD), run for real: the execution row it is handed (rowOk / rowFail, which carry the
local-only fields failed_keys / refused_keys) is appended to the local log and reaches nothing else. The sender is a made-up script that records
its argv, stdin, environment and the trace file it was given; no network, no node, no real waiting (the child has no sleep; the queue's next
attempt is reached by passing `now` to the in-process replay).
The parked / later-learned path: the queue entry the child leaves after a failed send holds the trace and meta only, and the queue's replay
hands a sender nothing else."""
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

import pytest

PLUGIN = Path(__file__).resolve().parents[1] / "plugins" / "ace"
UTILS = PLUGIN / "shared-hooks" / "utils"
sys.path.insert(0, str(UTILS))
import ace_trace_queue as Q  # noqa: E402
from test_queue_write_ahead_c239 import learn_child_source  # noqa: E402  (the existing extraction of LEARN_CHILD, reused)
from test_mod_log_rotation import _append_sh  # noqa: E402  (the existing extraction of APPEND_SH, reused)

K1, K2 = "c30347bb60dd", "9b9a8d05a7ec"
MARKS = ["failed_keys", "refused_keys", "fate", "held_gate", "held_seen", K1, K2]
ID = "%032x" % 7
TRACE = {"task": "t", "trajectory": [{"step": 1, "tool": "Bash", "status": "failed"}], "result": {"success": False}, "playbook_used": [], "timestamp": "x"}
META = {"org": "org_t", "project": "prj_t", "retrieval_id": "rid-1", "applied_log_ids": [], "hook": "Stop", "agent_type": "main", "session_id": "s"}


def child_source():
    """LEARN_CHILD as test_queue_write_ahead_c239 extracts it, with the REAL APPEND_SH (lib/sh.ts) put back in place of its stand-in `true`,
    so the log append is the mod's own."""
    src = learn_child_source()
    assert src.count(json.dumps("true")) == 1
    return src.replace(json.dumps("true"), json.dumps(_append_sh()))


def _sh_const(name):
    """a string constant of lib/sh.ts, read the way test_mod_log_rotation reads APPEND_SH"""
    src = (PLUGIN / "mod" / "lib" / "sh.ts").read_text()
    body = src[src.index("export const %s =" % name):]
    body = body[:body.index("\n\n")]
    lines = [l for l in body.split("\n") if not l.strip().startswith("//")]
    return "".join(re.findall(r"'((?:[^'\\]|\\.)*)'", "\n".join(lines)))


def row(ok):
    return json.dumps({"event": "execution", "learning_sent": ok, "failed_keys": [{"k": K1, "n": 2, "rec": True, "last": False}],
                       "refused_keys": [{"k": K2, "n": 1, "rec": False, "last": True, "by": {"rule": 1}}], "fate_marker": "held_gate held_seen"})


SENDER = """import json,os,sys
rec,code=sys.argv[1],int(sys.argv[2])
path=[a for a in sys.argv[3:] if a.endswith('.owned')]
body=open(path[0]).read() if path else None
with open(rec,'a') as f:
    f.write(json.dumps({'argv':sys.argv,'stdin':sys.stdin.read() if not sys.stdin.isatty() else '','env':dict(os.environ),'trace':body})+chr(10))
sys.stdout.write('connect ECONNREFUSED 127.0.0.1:1' if code else '{}')
raise SystemExit(code)
"""


def setup(tmp_path):
    proj = tmp_path / "proj"
    logs = proj / ".claude" / "data" / "logs"
    logs.mkdir(parents=True)
    root = tmp_path / "ace-data"
    (root / "tmp").mkdir(parents=True)
    trace = root / "tmp" / ("ace-trace-%s.json" % ID)
    body = json.dumps(TRACE)
    trace.write_text(body)
    sender = tmp_path / "sender.py"
    sender.write_text(SENDER)
    return proj, logs / "ace-relevance.jsonl", root, trace, body, sender


def run_child(tmp_path, proj, log, root, trace, cmds, queue=""):
    args = [str(trace), str(tmp_path / "lock"), str(log), row(True), row(False), "", "", str(proj), queue]
    env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": str(tmp_path / "home")}  # a made-up home: no real login, no real data root
    p = subprocess.run([sys.executable, "-I", "-c", child_source()] + args + cmds, env=env, timeout=60, stdin=subprocess.DEVNULL)
    assert p.returncode == 0


def records(tmp_path):
    f = tmp_path / "rec.jsonl"
    return [json.loads(x) for x in f.read_text().splitlines()] if f.exists() else []


def clean(text):
    return [m for m in MARKS if m in text]


def files_with_marks(tmp_path, but):
    out = []
    for p in tmp_path.rglob("*"):
        if p.is_file() and p != but and p.name not in ("sender.py",):
            if clean(p.read_text(errors="replace")):
                out.append(str(p.relative_to(tmp_path)))
    return out


def test_a_good_send_appends_the_ok_row_and_the_sender_sees_none_of_it(tmp_path):
    proj, log, root, trace, body, sender = setup(tmp_path)
    cmds = [sys.executable, str(sender), str(tmp_path / "rec.jsonl"), "0", "--transcript", str(trace), "--json"]
    run_child(tmp_path, proj, log, root, trace, cmds)
    rows = [json.loads(x) for x in log.read_text().splitlines()]
    assert [(r["event"], r["learning_sent"]) for r in rows] == [("execution", True)]
    assert rows[0]["failed_keys"][0]["k"] == K1 and rows[0]["refused_keys"][0]["k"] == K2
    (rec,) = records(tmp_path)
    assert set(rec) == {"argv", "stdin", "env", "trace"}
    assert clean(json.dumps(rec["argv"])) == [] and clean(rec["stdin"]) == [] and clean(json.dumps(rec["env"])) == []
    assert rec["trace"] == body  # the trace the sender reads is the file the mod wrote, unchanged
    assert files_with_marks(tmp_path, log) == []  # trace, lock and the result file are gone; nothing else holds them


def test_a_failed_send_appends_the_fail_row_queues_the_trace_and_a_later_replay_hands_the_sender_only_trace_and_meta(tmp_path):
    proj, log, root, trace, body, sender = setup(tmp_path)
    rec = str(tmp_path / "rec.jsonl")
    job = json.dumps({"id": ID, "root": str(root), "utils": str(UTILS), "log": str(log), "cwd": str(proj), "on": True, "meta": META})
    # the engine send (keyed: held in the queue first) exits 3 = nothing sent, so the fallback sender after the separator runs and fails
    cmds = [sys.executable, str(sender), rec, "3", "--transcript", str(trace), "--idempotency-key", ID, "--ace-fallback-on-3--",
            sys.executable, str(sender), rec, "1", "--transcript", str(trace)]
    run_child(tmp_path, proj, log, root, trace, cmds, queue=job)
    rows = [json.loads(x) for x in log.read_text().splitlines()]
    assert rows[-1]["event"] == "execution" and rows[-1]["learning_sent"] is False
    assert all(clean(json.dumps({k: v for k, v in r.items()})) == [] for r in rows[:-1])  # the queue's own rows carry none of it
    recs = records(tmp_path)
    assert len(recs) == 2  # the engine stand-in and the fallback
    for r in recs:
        assert clean(json.dumps(r["argv"])) == [] and clean(r["stdin"]) == [] and clean(json.dumps(r["env"])) == [] and r["trace"] == body
    qdir = root / "trace-queue"
    entries = sorted(p for p in qdir.rglob("*.json"))
    assert entries, "the failed send is queued (or kept as dead) for a later learn"
    for p in entries:
        assert clean(p.read_text()) == [], p  # the queue entry holds the trace and meta, no row
    assert files_with_marks(tmp_path, log) == []
    # the parked / later-learned path: the queue's replay; its sender sees the entry only
    seen = []

    def send(e):
        f = tmp_path / "replay.json.owned"  # the sender stand-in reads the file named *.owned (as the child names its claimed trace)
        f.write_text(json.dumps(e["trace"]))
        r = subprocess.run([sys.executable, str(sender), rec, "0", "--transcript", str(f)], capture_output=True, text=True, timeout=60,
                           env={"PATH": os.environ.get("PATH", "/usr/bin:/bin")})
        seen.append(json.dumps({k: v for k, v in e.items() if not callable(v)}, default=str))
        return r.returncode, r.stdout
    assert any(p.parent == qdir for p in entries), "requeued, not dead"
    Q.replay(qdir, send, now=time.time() + 2 * 3600, token_mtime=None)  # its next attempt is due: no real waiting
    assert len(seen) == 1 and clean(seen[0]) == [] and '"trace"' in seen[0] and '"meta"' in seen[0]
    assert len(records(tmp_path)) == 3 and all(clean(json.dumps(r)) == [] for r in records(tmp_path))
    assert files_with_marks(tmp_path, log) == []


# ---------- the data root's value (mod/io/fs.ts localValue): the same steps as the mod, in a real shell ----------
def create_value(root, value):
    """what the mod does when the data root has no local-salt: PRIVATE_WRITE_SH to a temp name beside it, `ln` (link(2): never replaces), remove the temp,
    then read back what is there"""
    key = root / "local-salt"
    tmp = "%s.%s.tmp" % (key, os.urandom(4).hex())
    subprocess.run(["/bin/sh", "-c", _sh_const("PRIVATE_WRITE_SH"), "sh", tmp], input=(value + "\n").encode(), check=True, timeout=10)
    subprocess.run(["ln", tmp, str(key)], timeout=10, stderr=subprocess.DEVNULL)  # exit code not trusted: the read decides
    os.unlink(tmp)
    return key.read_text().strip()


def test_the_salt_file_is_0600_and_a_lost_race_keeps_the_first(tmp_path):
    root = tmp_path / "ace-data"
    root.mkdir()
    a, b = "a" * 64, "b" * 64
    assert create_value(root, a) == a
    assert create_value(root, b) == a  # the second creator lost the link: it reads and uses the first value
    assert oct(os.stat(root / "local-salt").st_mode & 0o777) == "0o600"
    assert sorted(p.name for p in root.iterdir()) == ["local-salt"]


def test_the_mod_never_names_the_queue_s_key():
    """queue.key is the trace queue's integrity key; its only writer is the queue helper. No mod source (tests excluded) names it."""
    mod = PLUGIN / "mod"
    hits = [str(p.relative_to(mod)) for p in mod.rglob("*") if p.is_file() and "tests" not in p.relative_to(mod).parts and "node_modules" not in p.parts
            and "queue.key" in p.read_text(errors="replace")]
    assert hits == []
