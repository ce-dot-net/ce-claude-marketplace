#!/usr/bin/env python3
"""Server-supplied A/B CONTROL share: the search response MAY carry a top-level integer `render_control_pct` (0-100).
Every search persists the latest valid value to <plugin data>/render-control-pct.json ({"pct", "at"}, 0600), its OWN file.
Precedence: env ACE_AB_CONTROL_PCT if set > server value (file younger than 7 days) > 0 (control off).
Hash unchanged: bucket = sha256("render:" + conversation_id)[:8] % 100; buckets 0..pct-1 = control, before compact/full.
Traces carry render_variant 'control' and render_control_pct (the share applied, 0 when off).
"""
import hashlib
import json
import os
import stat
import sys
import time
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO / "plugins" / "ace" / "shared-hooks" / "utils"))

import ace_cli  # noqa: E402
import plugin_data_dir  # noqa: E402

VECTORS = json.loads((REPO / "plugins" / "ace" / "tests-fixtures" / "control-pct" / "vectors.json").read_text())


def _bucket(sid):
    return int(hashlib.sha256(("render:" + sid).encode()).hexdigest()[:8], 16) % 100


def _sid(pred):
    return next("cc-%d" % i for i in range(10000) if pred(_bucket("cc-%d" % i)))


@pytest.fixture
def env(monkeypatch, tmp_path):
    for k in ("ACE_AB_CONTROL_PCT", "ACE_AB_COMPACT_PCT", "ACE_RENDER_FULL_PCT"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(ace_cli.ace_engine, "preflight", lambda: (None, "test"))
    return monkeypatch


def _search(payload):
    """The server's answer reaches the stored switches (no Python search is left; the storage and its readers still are)."""
    plugin_data_dir.store_server_switches(payload)
    return payload


def _resp(**extra):
    return dict({"similar_patterns": [], "count": 0}, **extra)


def _file():
    return plugin_data_dir.data_root() / "render-control-pct.json"












@pytest.mark.parametrize("bad", [-1, 101, "10", 12.5, True, None, [10]])
def test_invalid_server_value_ignored(env, bad):
    _search(_resp(render_control_pct=10))
    _search(_resp(render_control_pct=bad))
    assert json.loads(_file().read_text())["pct"] == 10, "invalid value does not overwrite"
















# ---------- parity vectors shared with the mod (tests-fixtures/control-pct/vectors.json) ----------
