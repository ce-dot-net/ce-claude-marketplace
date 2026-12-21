#!/usr/bin/env python3
"""v8 Foundation contract C5 (DESIGN §4/§5): relevance logger.

- every event's timestamp is UTC ISO-8601 ending in 'Z' (v7 wrote '+00:00'
  from the logger and naive local time from ace_cli._log_cli_error)
- ace-relevance.jsonl stays in the project (.claude/data/logs) but is NOT moved
  to .prev on startup; the logger rotates by size only (>50 MB -> .1)
"""
import importlib
import json
import re
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO / "plugins" / "ace" / "shared-hooks" / "utils"))

Z_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$")


@pytest.fixture
def arl(monkeypatch, tmp_path):
    monkeypatch.chdir(tmp_path)
    import ace_relevance_logger
    mod = importlib.reload(ace_relevance_logger)
    mod._logger = None
    return mod


def _entries(tmp_path):
    p = tmp_path / ".claude" / "data" / "logs" / "ace-relevance.jsonl"
    return [json.loads(l) for l in p.read_text().splitlines() if l.strip()]


def test_log_event_uses_utc_z(arl, tmp_path):
    arl.log_event("learn_retry", session_id="s")
    e = _entries(tmp_path)[-1]
    assert e["event"] == "learn_retry" and Z_RE.match(e["timestamp"]), e


def test_a_small_log_is_not_rotated(arl, tmp_path):
    d = tmp_path / ".claude" / "data" / "logs"
    d.mkdir(parents=True)
    log = d / "ace-relevance.jsonl"
    log.write_text('{"event":"search"}\n')
    arl.ACERelevanceLogger(str(d))._rotate_if_needed()
    assert log.read_text() == '{"event":"search"}\n', "startup must NOT wipe the log"
    assert not (d / "ace-relevance.prev.jsonl").exists()
    assert not (d / "ace-relevance.1.jsonl").exists()


def test_rotates_by_size_only(arl, tmp_path):
    d = tmp_path / ".claude" / "data" / "logs"
    d.mkdir(parents=True)
    log = d / "ace-relevance.jsonl"
    with open(log, "wb") as f:
        f.truncate(50 * 1024 * 1024 + 1)  # sparse > 50 MB
    arl.ACERelevanceLogger(str(d))._rotate_if_needed()
    assert (d / "ace-relevance.1.jsonl").exists()
    assert not (d / "ace-relevance.prev.jsonl").exists()
    assert not log.exists() or log.stat().st_size == 0
