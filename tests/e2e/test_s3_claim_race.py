"""S3 / Codex P2: claiming a stop is exclusive. Two claimants of the same stop started together (two real processes,
released by a shared start time) -> exactly one wins, every round: Python vs Python, mod vs mod, Python vs mod.
Python = plugin_data_dir.stop_claim, mod = lib/state.ts acquireStop under node (tests/e2e/stop_claim_node.mjs)."""
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

from test_mod_render_parity import _strip_types_ok

HERE = Path(__file__).resolve().parent
UTILS = HERE.parents[1] / "plugins" / "ace" / "shared-hooks" / "utils"
NODE = shutil.which("node")
pytestmark = pytest.mark.skipif(not _strip_types_ok(NODE), reason="node >= 22.6 with --experimental-strip-types required")
ROUNDS = 25
PY = ("import json, sys, time; sys.path.insert(0, sys.argv[1]); import plugin_data_dir as p; j = json.loads(sys.stdin.read())\n"
      "while time.time() < j['start']: pass\n"
      "print(json.dumps({'own': p.stop_claim([j['project']], j['session'], j['event'])}))")


def _claimant(kind, root, sid, ev, start):
    env = dict(os.environ, CLAUDE_PLUGIN_DATA=str(root))
    if kind == "python":
        job = {"project": "prj_race", "session": sid, "event": ev, "start": start}
        argv = [sys.executable, "-c", PY, str(UTILS)]
    else:
        job = {"dir": str(root / "projects" / "prj_race" / "sessions" / sid), "event": ev, "start": start}
        argv = [NODE, "--experimental-strip-types", "--no-warnings", "--import", str(HERE / "ts_resolve.mjs"),
                str(HERE / "stop_claim_node.mjs")]
    p = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
    p.stdin.write(json.dumps(job))
    p.stdin.close()
    return p


def _round(root, sid, ev, pair):
    start = time.time() + 1.5  # both processes are up (node takes longest) before the barrier opens
    procs = [_claimant(k, root, sid, ev, start) for k in pair]
    wins = []
    for p in procs:
        out, err = p.communicate(timeout=60)
        assert p.returncode == 0, err[-800:]
        wins.append(json.loads(out)["own"])
    return wins


# The two chains of one stop: exactly one wins. Two claimants of the SAME chain both own the stop by design (a chain never
# blocks itself: two invocations of one chain for the same stop are consecutive identical stops, not duplicates), so the
# same-chain pairs pin that rule instead of a single winner.
@pytest.mark.parametrize("pair", [("python", "python"), ("mod", "mod"), ("python", "mod")])
def test_two_claimants_of_one_stop(tmp_path, pair):
    root = tmp_path / "ace-plugin-data"
    for n in range(ROUNDS):
        sid = "race-session"
        ev = {"session_id": sid, "hook_event_name": "Stop", "prompt_id": "p-%d" % n, "last_assistant_message": "done"}
        wins = _round(root, sid, ev, pair)
        want = [True, True] if pair[0] == pair[1] else None
        assert wins == want if want else wins.count(True) == 1, "round %d: %s -> %s" % (n, pair, wins)


PY_ROUNDS = ("import json, sys, time; sys.path.insert(0, sys.argv[1]); import plugin_data_dir as p; j = json.loads(sys.stdin.read())\n"
             "owns = []\n"
             "for r in j['rounds']:\n"
             "    while time.time() < r['start']: pass\n"
             "    owns.append(p.stop_claim([r['project']], r['session'], r['event']))\n"
             "print(json.dumps({'owns': owns}))")


def _batch(kind, root, rounds):
    """One claimant process running every round at its own start time (both claimants share the schedule)."""
    env = dict(os.environ, CLAUDE_PLUGIN_DATA=str(root))
    if kind == "python":
        job, argv = {"rounds": rounds}, [sys.executable, "-c", PY_ROUNDS, str(UTILS)]
    else:
        job = {"rounds": [{"dir": str(root / "projects" / r["project"] / "sessions" / r["session"]), "event": r["event"],
                           "start": r["start"]} for r in rounds]}
        argv = [NODE, "--experimental-strip-types", "--no-warnings", "--import", str(HERE / "ts_resolve.mjs"),
                str(HERE / "stop_claim_node.mjs")]
    p = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
    p.stdin.write(json.dumps(job))
    p.stdin.close()
    return p


STALE_ROUNDS = int(os.environ.get("ACE_STALE_ROUNDS", "100"))


@pytest.mark.parametrize("load", [0, int(os.environ.get("ACE_STALE_LOAD", "4"))], ids=["idle", "busy"])
@pytest.mark.parametrize("pair", [("python", "mod"), ("mod", "python"), ("python", "python"), ("mod", "mod")])
def test_a_stale_claim_and_two_racers_exactly_one_wins(tmp_path, pair, load):
    """A claim of this very stop older than the 600 s bound (generation 0, aged by os.utime) plus two racers started at the
    same instant, in a fresh session dir per round: the chains of a stop -> exactly one winner; the same chain twice ->
    both own it (rule b). `load` busy processes compete for the CPU (the release run's failure showed only under load)."""
    sys.path.insert(0, str(UTILS))
    import plugin_data_dir as pdd
    root = tmp_path / "ace-plugin-data"
    t0 = time.time() + 3.0  # both processes are up before the first round
    rounds = []
    for n in range(STALE_ROUNDS):
        sid = "race-stale-%d" % n
        ev = {"session_id": sid, "hook_event_name": "Stop", "prompt_id": "q", "last_assistant_message": "done"}
        sdir = root / "projects" / "prj_race" / "sessions" / sid
        sdir.mkdir(parents=True)
        old = time.time() - 700  # generation 0, plus the 8.4.6-rc single name (the red run on the old protocol read that one)
        for name in ("stop-claim-main-%s.json" % pdd.stop_claim_id(ev), "stop-claim-main-%s.0.json" % pdd.stop_claim_id(ev)):
            (sdir / name).write_text(json.dumps({"id": pdd.stop_claim_id(ev), "chain": pair[1], "at": old}))
            os.utime(sdir / name, (old, old))
        rounds.append({"project": "prj_race", "session": sid, "event": ev, "start": t0 + n * 0.05})
    hogs = [subprocess.Popen([sys.executable, "-c", "while 1: pass"]) for _ in range(load)]
    try:
        procs = [_batch(k, root, rounds) for k in pair]
        outs = []
        for p in procs:
            out, err = p.communicate(timeout=600)
            assert p.returncode == 0, err[-800:]
            outs.append(json.loads(out)["owns"])
    finally:
        for h in hogs:
            h.kill()
    bad = [(n, a, b) for n, (a, b) in enumerate(zip(*outs)) if ([a, b] != [True, True] if pair[0] == pair[1] else [a, b].count(True) != 1)]
    assert bad == [], "%s: rounds with the wrong winners: %s" % (pair, bad[:10])
