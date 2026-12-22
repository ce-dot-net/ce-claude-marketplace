#!/usr/bin/env python3
"""v8 Foundation (DESIGN §4, contract C3): plugin_data_dir helpers are the ONLY
way to compute ACE state paths. Root = $CLAUDE_PLUGIN_DATA (exported to every
hook process, cc_hooks_reference.md:480) else ~/.claude/plugins/data/ace
(cc_plugins_reference.md:559). Replaces /tmp/ace-* and .claude/data/logs state.
"""
import importlib
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO / "plugins" / "ace" / "shared-hooks" / "utils"))


@pytest.fixture
def pdd(monkeypatch, tmp_path):
    monkeypatch.setenv("CLAUDE_PLUGIN_DATA", str(tmp_path / "ace-pd"))
    monkeypatch.delenv("CLAUDE_CODE_SESSION_ID", raising=False)
    import plugin_data_dir
    return importlib.reload(plugin_data_dir)


def test_root_from_env(pdd, tmp_path):
    assert pdd.data_root() == tmp_path / "ace-pd"


REAL_DIR = "ace-ce-dot-net-marketplace"  # CC's data dir name for this plugin (p3, DESIGN §10 P-19)


def _reload_no_env(monkeypatch, tmp_path, xdg=None):
    for var in ("CLAUDE_PLUGIN_DATA", "CLAUDE_PLUGIN_ROOT", "XDG_DATA_HOME"):
        monkeypatch.delenv(var, raising=False)
    if xdg:
        monkeypatch.setenv("XDG_DATA_HOME", str(xdg))
    monkeypatch.setenv("HOME", str(tmp_path))
    import plugin_data_dir
    return importlib.reload(plugin_data_dir)


def test_root_default_is_real_cc_data_dir(monkeypatch, tmp_path):
    """DESIGN §10 P-19: CLAUDE_PLUGIN_DATA unset -> the real CC dir
    ~/.claude/plugins/data/ace-ce-dot-net-marketplace (not a made-up '.../ace')."""
    mod = _reload_no_env(monkeypatch, tmp_path)
    assert mod.data_root() == tmp_path / ".claude" / "plugins" / "data" / REAL_DIR


def test_root_falls_back_to_xdg_for_dev_runs(monkeypatch, tmp_path):
    """DESIGN §10 P-19: no CLAUDE_PLUGIN_DATA and no installed data dir -> $XDG_DATA_HOME/ace."""
    mod = _reload_no_env(monkeypatch, tmp_path, xdg=tmp_path / "xdg")
    assert mod.data_root() == tmp_path / "xdg" / "ace"


def test_root_prefers_existing_real_dir_over_xdg(monkeypatch, tmp_path):
    """DESIGN §10 P-19 order: the real CC dir first (when it exists), then XDG."""
    real = tmp_path / ".claude" / "plugins" / "data" / REAL_DIR
    real.mkdir(parents=True)
    mod = _reload_no_env(monkeypatch, tmp_path, xdg=tmp_path / "xdg")
    assert mod.data_root() == real


# ── session-id resolution: hook JSON → CLAUDE_CODE_SESSION_ID → "default" ──


# ── round 2 (DESIGN §9 G1, §10 P-19/P-26, §11 A1) ─────────────────────────

def test_v65_project_hash_scheme_removed(pdd):
    """DESIGN §10 P-19: ONLY the prj_ id from ace_context; the v6.5 hash scheme and
    its migration helpers are gone (two schemes = two dirs per project)."""
    for name in ("get_project_hash", "get_project_id", "get_project_data_dir",
                 "get_session_data_dir", "get_plugin_data_base", "lazy_migrate",
                 "archive_on_id_change", "write_metadata"):
        assert not hasattr(pdd, name), "%s must be removed (P-19)" % name


def test_no_v65_scheme_consumers_left():
    """DESIGN §10 P-19: no production module imports the removed helpers (insights
    _resolve_relevance_path reads the project log only); no ACE_MIGRATE_DATA path."""
    plugin = REPO / "plugins" / "ace"
    hits = []
    for f in list(plugin.rglob("*.py")) + list(plugin.rglob("*.sh")):
        if "/tests/" in str(f):
            continue
        t = f.read_text(errors="replace")
        for name in ("get_project_data_dir", "get_project_hash", "ACE_MIGRATE_DATA"):
            if name in t:
                hits.append((str(f.relative_to(plugin)), name))
    assert not hits, hits


def test_pin_backoff_file_at_root(pdd, tmp_path):
    """DESIGN §11 A1: <root>/pin-backoff marks a recent sessions.db lock."""
    p = pdd.pin_backoff_file()
    assert p == tmp_path / "ace-pd" / "pin-backoff"
    assert p.parent.is_dir()


def test_no_tmp_hook_debug_log_anywhere():
    """DESIGN §10 ACE_DEBUG_HOOKS: no /tmp/ace_hook_debug.log in production code; debug
    lines go to <root>/logs/ace-hook-errors.log (grep: 0 hits). Regression guard."""
    plugin = REPO / "plugins" / "ace"
    hits = [str(f.relative_to(plugin)) for ext in ("*.py", "*.sh", "*.json")
            for f in plugin.rglob(ext)
            if "/tests/" not in str(f) and "ace_hook_debug" in f.read_text(errors="replace")]
    assert not hits, hits


def test_live_server_session_pinning_script_deleted():
    """DESIGN §10: shared-hooks/test_session_pinning.py imported the deleted --version
    probe. Regression guard."""
    assert not (REPO / "plugins" / "ace" / "shared-hooks" / "test_session_pinning.py").exists()
