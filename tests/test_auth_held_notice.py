"""8.4.0: a rejected token must not go unseen. dead/ entries with last_error "auth" younger than 30 min raise ONE
notice per session (`ace_trace_queue.py --auth-held` is the check the mod's prompt.submit spawns); independent of the search.
"""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "plugins" / "ace" / "shared-hooks" / "utils"))
import ace_trace_queue as Q

REPO = Path(__file__).resolve().parent.parent
QUEUE = REPO / "plugins" / "ace" / "shared-hooks" / "utils" / "ace_trace_queue.py"
NOW = 1_800_000_000.0
MIN = 60


def put_dead(qdir, n, err="auth", age=5 * MIN, now=NOW):
    d = Path(qdir) / "dead"
    d.mkdir(parents=True, exist_ok=True)
    p = d / ("%032x.json" % n)
    p.write_text(json.dumps({"v": 1, "created_at": now - age, "attempts": 1, "last_error": err, "meta": {}, "trace": {}}))
    os.utime(p, (now - age, now - age))
    return p


# ---------- the queue check ----------

def test_recent_auth_entries_count(tmp_path):
    for i in range(3):
        put_dead(tmp_path, i, age=(i + 1) * MIN)
    assert Q.auth_held_count(tmp_path, NOW) == 3
    assert Q.auth_held_line(tmp_path, NOW) == (
        "ACE: nicht angemeldet, Traces werden NICHT gesendet (3 Traces wartend/abgelegt). Bitte `ace-cli login` ausführen.")


def test_count_includes_the_older_hours_when_one_is_recent(tmp_path):
    put_dead(tmp_path, 1, age=2 * MIN)
    put_dead(tmp_path, 2, age=5 * 3600)
    put_dead(tmp_path, 3, age=30 * 3600)  # outside the 24 h counting window
    assert Q.auth_held_count(tmp_path, NOW) == 2


def test_only_old_auth_entries_is_silent(tmp_path):
    put_dead(tmp_path, 1, age=31 * MIN)
    put_dead(tmp_path, 2, age=3 * 3600)
    assert Q.auth_held_count(tmp_path, NOW) == 0 and Q.auth_held_line(tmp_path, NOW) is None


def test_window_boundary_is_30_minutes(tmp_path):
    assert Q.AUTH_HELD_WINDOW_S == 1800
    put_dead(tmp_path, 1, age=30 * MIN)
    assert Q.auth_held_count(tmp_path, NOW) == 1
    put_dead(tmp_path, 1, age=30 * MIN + 1)
    assert Q.auth_held_count(tmp_path, NOW) == 0


@pytest.mark.parametrize("err", ["invalid", "4xx", "network", "gave_up", None])
def test_other_dead_reasons_are_silent(tmp_path, err):
    put_dead(tmp_path, 1, err=err)
    assert Q.auth_held_count(tmp_path, NOW) == 0


def test_other_reasons_are_not_counted(tmp_path):
    put_dead(tmp_path, 1)
    put_dead(tmp_path, 2, err="4xx")
    assert Q.auth_held_count(tmp_path, NOW) == 1


def test_empty_or_missing_dead_is_silent(tmp_path):
    assert Q.auth_held_count(tmp_path, NOW) == 0
    (tmp_path / "dead").mkdir()
    assert Q.auth_held_count(tmp_path, NOW) == 0


def test_broken_and_hostile_dead_files_are_ignored(tmp_path):
    put_dead(tmp_path, 1)
    d = tmp_path / "dead"
    (d / "junk.json").write_text("{not json")
    (d / "list.json").write_text("[1]")
    (d / ("%032x.json" % 9)).symlink_to(d / "junk.json")
    assert Q.auth_held_count(tmp_path, NOW) == 1


def test_a_successful_login_clears_it_when_the_dead_entries_age_out(tmp_path):
    put_dead(tmp_path, 1, age=10 * MIN)
    assert Q.auth_held_count(tmp_path, NOW) == 1
    assert Q.auth_held_count(tmp_path, NOW + 25 * MIN) == 0  # no new dead/auth: after the window nothing is shown


def test_cheap_path_parses_nothing_when_no_recent_file(tmp_path, monkeypatch):
    put_dead(tmp_path, 1, age=2 * 3600)
    monkeypatch.setattr(Q, "_read_raw", lambda *a, **k: pytest.fail("parsed a file although none is recent"))
    assert Q.auth_held_count(tmp_path, NOW) == 0


def test_cli_prints_the_line_or_nothing(tmp_path):
    def run():
        return subprocess.run([sys.executable, "-I", str(QUEUE), "--auth-held", "--data-root", str(tmp_path)],
                              capture_output=True, text=True, timeout=30)
    assert run().stdout == ""
    put_dead(tmp_path / "trace-queue", 1, now=time.time())
    r = run()
    assert r.returncode == 0
    assert r.stdout.strip() == Q.AUTH_HELD_LINE % 1


# ---------- 8.4.0: the local-sink notice (ACE_TRACE_SINK set: nothing is sent) ----------

SINK_LINE = "ACE: Traces gehen in die lokale Senke (ACE_TRACE_SINK), es wird NICHTS gesendet."


def test_sink_line_text_and_mod_parity():
    assert Q.SINK_LINE == SINK_LINE
    ts = (REPO / "plugins" / "ace" / "mod" / "handlers" / "prompt.ts").read_text()
    assert "export const SINK_LINE = %r" % SINK_LINE in ts or 'export const SINK_LINE = "%s"' % SINK_LINE in ts








