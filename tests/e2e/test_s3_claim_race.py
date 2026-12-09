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


@pytest.mark.parametrize("pair", [("python", "mod"), ("mod", "python")])
def test_a_stale_claim_and_two_racers_exactly_one_wins(tmp_path, pair):
    """A claim of this very stop older than the 600 s bound counts as absent: unlink + one exclusive create; the loser of
    that create applies the rules to the winner's claim."""
    sys.path.insert(0, str(UTILS))
    import plugin_data_dir as pdd
    root = tmp_path / "ace-plugin-data"
    for n in range(ROUNDS):
        sid = "race-stale"
        ev = {"session_id": sid, "hook_event_name": "Stop", "prompt_id": "q-%d" % n, "last_assistant_message": "done"}
        sdir = root / "projects" / "prj_race" / "sessions" / sid
        sdir.mkdir(parents=True, exist_ok=True)
        stale = sdir / ("stop-claim-main-%s.json" % pdd.stop_claim_id(ev))
        stale.write_text(json.dumps({"id": pdd.stop_claim_id(ev), "chain": pair[1], "at": time.time() - 700}))
        os.utime(stale, (time.time() - 700, time.time() - 700))
        wins = _round(root, sid, ev, pair)
        assert wins.count(True) == 1, "round %d: %s -> %s" % (n, pair, wins)
