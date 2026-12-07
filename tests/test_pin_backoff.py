#!/usr/bin/env python3
"""Fake ace-cli fixture (ACE_FAKE_PIN_MODE) shared by test_auth_guard. S2: the run_search pin-drop/backoff tests went with run_search.

WP-G RED — DESIGN §11 A1: run_search pin-drop + backoff (replaces the §8 pinned retry).

p2 (SYNTHESIS §0.1): `ace-cli search --pin-session X` exits 1 with EMPTY stdout and
`SqliteError: database is locked` while the no-pin search succeeds; the lock is held
for hours, so re-running the PINNED command can never succeed. Required:
- pinned spawn + (rc != 0 with 'database is locked' in stderr OR empty stdout)
  -> immediately ONE re-spawn WITHOUT --pin-session; relevance row `pin_failed: true`;
  touch <root>/pin-backoff.
- pin-backoff younger than ACE_PIN_BACKOFF_MIN (default 30) min -> no --pin-session up
  front, relevance row `pin_skipped: "backoff"`.
- --pin-session stays primary when healthy; run_learn never pins.

A real fake `ace-cli` executable (first on PATH) logs argv per call; nothing hits the network.
"""
import importlib
import json
import os
import sys
import time
from pathlib import Path

import pytest

from wpd_harness import HookEnv, flag_value

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO / "plugins" / "ace" / "shared-hooks" / "utils"))

PATTERN = {"id": "ctx-1234567890-abcd", "content": "use jq -n --arg for hook JSON",
           "section": "strategies", "confidence": 0.9, "helpful": 3, "harmful": 0,
           "cumulative_v15_reward": 1.0, "isAtRisk": False,
           "match_factors": {"bandit_rank": 1, "retrieval_log_id": 7}}
RESPONSE = {"count": 1, "similar_patterns": [PATTERN], "retrieval_id": "ret-pin-1"}

# mode via env ACE_FAKE_PIN_MODE: locked | empty | auth | ok
_FAKE = r'''#!%(py)s
import json, os, sys
argv = sys.argv[1:]
data = sys.stdin.read() if "--stdin" in argv else ""
with open(os.environ["ACE_FAKE_CLI_LOG"], "a") as f:
    f.write(json.dumps({"argv": argv, "stdin": data,
                        "client_id": os.environ.get("ACE_CLIENT_ID")}) + "\n")
mode = os.environ.get("ACE_FAKE_PIN_MODE", "ok")
if argv[:1] == ["search"] and "--pin-session" in argv:
    if mode == "slowlock":
        import time; time.sleep(2.5)
        sys.stderr.write("SqliteError: database is locked\n")
        sys.exit(1)
    if mode == "hang":
        import time; time.sleep(6)
    if mode == "locked":
        sys.stderr.write("SqliteError: database is locked\n    at SessionStorage.cleanupExpiredSessions\n")
        sys.exit(1)
    if mode == "empty":
        sys.exit(0)
    if mode == "auth":
        sys.stderr.write("Error: Not logged in\n")
        sys.exit(1)
if argv[:1] == ["search"]:
    sys.stdout.write(%(resp)r)
else:
    sys.stdout.write("{}")
'''


@pytest.fixture
def fake(tmp_path, monkeypatch):
    b = tmp_path / "bin"
    b.mkdir()
    cli = b / "ace-cli"
    cli.write_text(_FAKE % {"py": sys.executable, "resp": json.dumps(RESPONSE)})
    cli.chmod(0o755)
    monkeypatch.setenv("PATH", str(b) + os.pathsep + os.environ["PATH"])
    log = tmp_path / "calls.jsonl"
    monkeypatch.setenv("ACE_FAKE_CLI_LOG", str(log))
    monkeypatch.setenv("CLAUDE_PLUGIN_DATA", str(tmp_path / "ace-pd"))
    monkeypatch.delenv("ACE_PIN_BACKOFF_MIN", raising=False)
    monkeypatch.chdir(tmp_path)
    import plugin_data_dir
    importlib.reload(plugin_data_dir)
    import ace_relevance_logger
    ace_relevance_logger._logger = None
    import ace_cli
    mod = importlib.reload(ace_cli)

    class F:
        cli = mod
        pdd = plugin_data_dir

        @staticmethod
        def calls():
            if not log.exists():
                return []
            return [json.loads(l) for l in log.read_text().splitlines() if l.strip()]

        @staticmethod
        def rows():
            p = tmp_path / ".claude" / "data" / "logs" / "ace-relevance.jsonl"
            return [json.loads(l) for l in p.read_text().splitlines() if l.strip()] if p.exists() else []

    return F


def _search(f):
    return [c for c in f.calls() if c["argv"][:1] == ["search"]]




















# ── end to end through the UPS shim (fake ace-cli on PATH, hermetic tmp dirs) ──











