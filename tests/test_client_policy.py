"""8.1.4 client_policy (DORMANT until the server sends it; DESIGN "Trace delivery" / "client_policy").

A search response MAY carry a top-level object `client_policy` {min_plugin_version, recommended_plugin_version, message,
url} (all optional strings; versions x.y.z; url https only; bounded, no control characters). It is stored like
render_full_pct (7 days, atomic, private); an invalid one is dropped and logged. Below recommended: one doctor line.
Below min: one line (band / SessionStart message) "ACE <version> ist zu alt, bitte /plugin update ausführen". ACE never
turns itself off and keeps learning. Cases: tests-fixtures/client-policy/cases.json (shared with the mod suite).
"""
import importlib
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parent.parent
PLUGIN = REPO / "plugins" / "ace"
FIX = PLUGIN / "tests-fixtures" / "client-policy" / "cases.json"
TS = PLUGIN / "mod" / "tests" / "fixtures" / "client_policy_cases.ts"
sys.path.insert(0, str(PLUGIN / "shared-hooks" / "utils"))
CASES = json.loads(FIX.read_text())
import engine_harness as E  # noqa: E402


def test_ts_wrapper_matches_the_shared_fixture():
    text = TS.read_text()
    assert json.loads(text[text.index("= ") + 2:].strip()) == CASES


@pytest.mark.skipif(E.node_bin() is None, reason="node not installed")
def test_engine_search_passes_client_policy_through(tmp_path, monkeypatch):
    """engine/search.js captures client_policy from the raw /patterns/search body (like render_full_pct)."""
    monkeypatch.setenv("ACE_FAKE_CORE_MODE", "raw_old")
    monkeypatch.setenv("ACE_FAKE_CORE_LOG", str(tmp_path / "core.log"))
    bin_dir = E.make_prefix(tmp_path)
    p = subprocess.run([E.node_bin(), str(E.ENGINE / "search.js")], input=json.dumps({"query": "q", "org": "o", "project": "p"}),
                       capture_output=True, text=True, timeout=60, env=dict(os.environ, PATH=E.path_with(bin_dir)))
    assert p.returncode == 0, p.stderr
    assert json.loads(p.stdout.strip().splitlines()[-1])["client_policy"] == {"min_plugin_version": "8.1.0"}
