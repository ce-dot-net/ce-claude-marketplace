"""Renderer parity harness: the mod's TypeScript renderer (plugins/ace/mod/lib/render.ts) vs the Python
chain (ace_pattern_render), per-pattern bytes of the sorted-key dump (DESIGN §13.1, §9 G9).

Runs on the committed synthetic fixtures (tests/e2e/fixtures/mod) and, when present, on the m1
prototype's real search captures (/tmp/ace-v8-dry/m1-mod-full-chain/fixtures, override with
ACE_MOD_M1_FIXTURES; never committed: real server data). Skips when node is missing.
"""
import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

import mod_reference as R
from ace_pattern_render import normalize_render_variant, render_cohort
from patterns_used_state import used_pattern_ids

NODE = shutil.which("node")
def _strip_types_ok(node):
    """The mod is TypeScript; these tests run it with node --experimental-strip-types (node >= 22.6).
    Users never need this (Claude Code runs the mod itself); only the test harness does."""
    if not node:
        return False
    try:
        return subprocess.run([node, "--experimental-strip-types", "-e", "0"], capture_output=True, timeout=30).returncode == 0
    except Exception:
        return False


pytestmark = pytest.mark.skipif(not _strip_types_ok(NODE), reason="node >= 22.6 with --experimental-strip-types required")
HERE = Path(__file__).resolve().parent
M1 = Path(os.environ.get("ACE_MOD_M1_FIXTURES", "/tmp/ace-v8-dry/m1-mod-full-chain/fixtures"))
FIXTURES = sorted(str(p) for p in R.FIX_JSON.glob("search_*.json")) + \
    (sorted(str(p) for p in M1.glob("search-*.json")) if M1.is_dir() else [])
SIDS = ["", "sess-1"] + [R._uuid(__import__("random").Random(i)) for i in range(300)]
ENVS = [{}, {"ACE_AB_CONTROL_PCT": "50"}, {"ACE_AB_CONTROL_PCT": "20", "ACE_AB_COMPACT_PCT": "30"},
        {"ACE_AB_CONTROL_PCT": "20", "ACE_AB_COMPACT_PCT": "30", "ACE_RENDER_FULL_PCT": "0"},
        {"ACE_RENDER_FULL_PCT": "40"}, {"ACE_RENDER_FULL_PCT": "bad"}, {"ACE_AB_CONTROL_PCT": "70", "ACE_AB_COMPACT_PCT": "40"},
        {"ACE_AB_CONTROL_PCT": "-1"}, {"ACE_AB_COMPACT_PCT": "100"}]
_C = "Refuse a planted symlink in the rotation chain before moving the relevance log — naïve café ☃ résumé."
_UC = json.loads((R.MOD / "tests" / "fixtures" / "used_cases.ts").read_text()[len("export default "):])
USED = [[c["ids"], c["contents"], c["message"], c["tool_inputs"]] for c in _UC]  # item H2 shared fixture
VARIANTS = ["full", " Budget\n", "FULL", "control", "compact", "", "fullish"]
ROOTS = [["/h", "/h/.claude/plugins/cache/ce-dot-net-marketplace/ace/8.0.0", "ace"],
         ["/h", "/repo/plugins/ace", "ace"]]


@pytest.fixture(scope="module")
def node_out():
    job = {"fixtures": FIXTURES, "sids": SIDS, "envs": ENVS, "roots": ROOTS, "learnJob": None, "used": USED,
           "variants": VARIANTS}
    p = subprocess.run([NODE, "--experimental-strip-types", "--no-warnings", "--import", str(HERE / "ts_resolve.mjs"), str(HERE / "mod_parity_node.mjs")],
                       input=json.dumps(job), capture_output=True, text=True, timeout=120)
    assert p.returncode == 0, "mod renderer did not run (plugins/ace/mod/lib/render.ts):\n" + p.stderr[-2000:]
    return json.loads(p.stdout)


def _resp(path):
    return R.load_response(Path(path).read_text())


def test_fixture_set_is_not_empty():
    assert len(FIXTURES) >= 4








def test_render_arm_python_ts_parity(node_out, monkeypatch):
    """§28: the mod's renderCohort equals the Python chain's RENDERED variant (render_cohort: same salt, control / compact
    knobs and order; a full bucket renders budget). 8.4.5: the mod has no full arm, so ACE_RENDER_FULL_PCT never matters there."""
    assert set(node_out["cohorts"][0]) <= {"budget"}  # no knobs: every conversation renders budget
    for env, got in zip(ENVS, node_out["cohorts"]):
        for k in ("ACE_AB_CONTROL_PCT", "ACE_AB_COMPACT_PCT", "ACE_RENDER_FULL_PCT"):
            monkeypatch.delenv(k, raising=False)
            if k in env:
                monkeypatch.setenv(k, env[k])
        if "ACE_AB_COMPACT_PCT" in env:  # 8.4.5: the mod has no compact arm (the retiring Python chain still reads the share)
            assert "compact" not in got, env
            continue
        assert got == [render_cohort(s or None) for s in SIDS], env


def test_used_pattern_ids_python_ts_parity(node_out):
    from patterns_used_state import tool_haystack
    assert node_out["used"] == [used_pattern_ids(i, c, m, tool_haystack(t)) for i, c, m, t in USED]
    assert node_out["used"] == [c["expected"] for c in _UC]


def test_normalize_variant_python_ts_parity(node_out):
    # 8.4.5 known difference: the mod omits a legacy 'full' label (no full arm); the retiring Python chain still accepts it
    assert [normalize_render_variant(v) for v in VARIANTS] == ["full", "budget", "full", "control", None, None, None]
    assert node_out["normalized"] == [None, "budget", None, "control", None, None, None]


def test_data_root_derives_from_plugin_root(node_out):
    assert node_out["roots"] == ["/h/.claude/plugins/data/ace-ce-dot-net-marketplace",
                                 "/h/.claude/plugins/data/ace-inline"]


