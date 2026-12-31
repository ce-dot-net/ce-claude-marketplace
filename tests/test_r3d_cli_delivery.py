#!/usr/bin/env python3
"""Round 3d RED: DESIGN §23 (FINAL on CLI delivery, overrides §21/§22), §19, §20.

Exact pin + committed lock, CC-native deps, resolution order plugin-local -> global -> none,
missing CLI never disables ACE, no npm view/install on any hook path, once-per-version sqlite
rebuild, ace-cli's stderr notifier never surfaces.

Contracts fixed here for GREEN:
- ace_cli.cli_argv() -> [node, <root>/node_modules/@ace-sdk/cli/dist/cli.js] | [<global ace-cli>] | None
  (no spawn: search/learn stay exactly one spawn; a global's version comes from the cli_version.json
  cache SessionStart writes). ace_cli._resolve()[1] -> "plugin-local" | "global" | None.
"""
import json
import re
from pathlib import Path

import pytest

from r3d_harness import PLUGIN, REPO, Box3d

PKG = PLUGIN / "package.json"
LOCK = PLUGIN / "package-lock.json"
PROD = sorted(list((PLUGIN / "shared-hooks").rglob("*.py")) + list((PLUGIN / "scripts").glob("*.sh")))


def _pkg():
    return json.loads(PKG.read_text())


def _lock():
    return json.loads(LOCK.read_text())


def _tup(v):
    return tuple(int(x) for x in v.split("."))


# ── §23: exact pin in package.json + committed lock ─────────────────────────────────────

def test_package_json_exact_pin_only():
    p = _pkg()
    assert p.get("private") is True
    assert list(p["dependencies"]) == ["@ace-sdk/cli"], p["dependencies"]
    assert re.fullmatch(r"\d+\.\d+\.\d+", p["dependencies"]["@ace-sdk/cli"]), "exact pin, no range"
    for key in ("devDependencies", "overrides", "optionalDependencies", "workspaces", "scripts"):
        assert key not in p, key


def test_lock_pin_equals_package_json_pin():
    lock = _lock()
    pin = _pkg()["dependencies"]["@ace-sdk/cli"]
    assert lock["lockfileVersion"] == 3
    assert lock["packages"][""]["dependencies"] == {"@ace-sdk/cli": pin}, "frozen resolution needs identical deps"
    assert lock["packages"]["node_modules/@ace-sdk/cli"]["version"] == pin


def test_lock_has_no_overrides_and_https_registry_only():
    lock = _lock()
    assert "overrides" not in lock and "overrides" not in lock["packages"][""]
    bad = [k for k, v in lock["packages"].items()
           if k and (v.get("link") or not str(v.get("resolved", "https://")).startswith("https://"))]
    assert bad == [], "CC skips the install on non-https / linked deps: %s" % bad[:5]


def test_pin_is_at_least_the_flag_complete_floor():
    assert _tup(_pkg()["dependencies"]["@ace-sdk/cli"]) >= (4, 1, 2)


def test_node_modules_is_git_ignored():
    # read the file, not `git check-ignore`: that exits 128 in a `git archive` export (no .git) - the §18 Linux gate
    lines = [l.strip() for l in (REPO / ".gitignore").read_text().splitlines()]
    assert any(l.rstrip("/") in ("node_modules", "**/node_modules", "plugins/ace/node_modules") for l in lines)


@pytest.mark.parametrize("rel", ["ace-cli-version.json", "shared-hooks/ace_cli_update.py"])
def test_superseded_section_21_22_artifacts_absent(rel):
    assert not (PLUGIN / rel).exists()


def test_no_latest_or_range_install_in_production():
    hits = [str(p) for p in PROD if re.search(r"@ace-sdk/cli@", p.read_text())]
    assert hits == []


# ── §23: resolution order ───────────────────────────────────────────────────────────────

def test_resolution_plugin_local_wins_over_global(tmp_path):
    b = Box3d(tmp_path, local=True, global_version="4.4.6")
    argv, source = b.resolve()
    assert source == "plugin-local"
    assert argv == [str(b.node), str(b.cli_js)]


def test_resolution_global_when_no_plugin_local(tmp_path):
    b = Box3d(tmp_path, global_version="4.4.6")
    argv, source = b.resolve()
    assert source == "global"
    assert len(argv) == 1 and Path(argv[0]).name == "ace-cli"


def test_resolution_none(tmp_path):
    assert tuple(Box3d(tmp_path).resolve()) == (None, None)


def test_resolution_plugin_local_without_node_falls_through_to_global(tmp_path):
    b = Box3d(tmp_path, local=True, global_version="4.4.6", node=False)
    assert b.resolve()[1] == "global"


def test_resolution_plugin_local_without_node_and_global_is_none(tmp_path):
    b = Box3d(tmp_path, local=True, node=False)
    assert tuple(b.resolve()) == (None, None)


def test_cli_argv_spawns_nothing(tmp_path):
    """Search/learn stay exactly ONE spawn (DESIGN §5 C2): no --version probe in the resolver."""
    b = Box3d(tmp_path, global_version="4.4.6")
    b.resolve()
    assert b.cli_calls() == []




def test_ace_activates_by_itself_once_the_cli_appears(tmp_path):
    """Restored (S1b): through the resolver: no restart, no flag to clear."""
    b = Box3d(tmp_path)
    b.session_start()
    assert tuple(b.resolve()) == (None, None)
    b.install_local()
    assert b.resolve()[1] == "plugin-local"




def test_run_learn_spawns_plugin_local(tmp_path):
    b = Box3d(tmp_path, local=True, global_version="4.4.6")
    b.py("import ace_cli; print(json.dumps(ace_cli._learn({'task': 't'}, retrieval_id=None, applied_log_ids=None, org='o', project='p', verbosity='detailed', timeout=300, hook_event_name='Stop', idempotency_key=None)[0]))")
    calls = b.cli_calls("learn")
    assert len(calls) == 1 and calls[0]["source"] == "plugin-local"
    assert "--no-stream" in calls[0]["argv"] and calls[0]["trace"] == {"task": "t"}






def test_one_helper_only_no_other_module_locates_the_cli():
    offenders = []
    for p in PROD:
        if p.name == "ace_cli.py":
            continue
        t = p.read_text()
        if re.search(r"which\(\s*['\"]ace-cli|CLI_CMD|\[\s*['\"]ace-cli['\"]|command -v ace-cli", t):
            offenders.append(p.name)
    assert offenders == [], "only ace_cli.cli_argv() may locate ace-cli: %s" % offenders


# ── §23 / §19: SessionStart presence check; a missing CLI NEVER disables ACE ────────────



















# ── §23 / §20.1: no npm on hook paths ───────────────────────────────────────────────────



def test_only_npm_spawn_in_production_is_the_installer():
    spawns = []
    for p in PROD:
        if p.name == "ace_cli_installer.py":  # 8.1.1: the one installer, asserted below
            continue
        for m in re.finditer(r"\[\s*['\"]npm['\"][^\]]*\]", p.read_text()):
            spawns.append((p.name, re.sub(r"\s+", " ", m.group(0))))
    assert spawns == [], "8.1.2: the sqlite rebuild is the installer's too (one place, one throttle): %s" % spawns


def test_the_installer_runs_only_ci_and_the_sqlite_rebuild():
    """The one npm user. `npm ci` from the lock + the rebuild (and, 8.1.2, the rebuild alone when only the binding is
    missing); never `npm install`; one place."""
    src = (PLUGIN / "shared-hooks" / "utils" / "ace_cli_installer.py").read_text()
    calls = re.findall(r"_npm\(\[([^\]]*)\]", src)
    assert [re.sub(r"\s+", " ", c) for c in calls] == ['"rebuild", "better-sqlite3"', '"ci", "--ignore-scripts", "--no-audit", "--no-fund"', '"rebuild", "better-sqlite3"'], calls
    assert not re.search(r"""['"]install['"]""", src)
    assert "replace_registry_host" in src and "never" in src
    others = [p.name for p in PROD if p.name != "ace_cli_installer.py" and "ace_cli_installer" in p.read_text() and "subprocess" in p.read_text() and '"npm"' in p.read_text()]
    assert others == [], others


def test_sync_sessionstart_never_touches_npm(tmp_path):
    for src in ("startup", "clear"):
        b = Box3d(tmp_path / src, local=True)
        b.session_start(source=src, FAKE_NODE_REQUIRE_RC=0)  # binding loads: nothing to repair
        assert b.npm_calls() == []




# ── §23 / §17: async once-per-plugin-version sqlite rebuild ─────────────────────────────

def _rebuilds(b):
    return [c for c in b.npm_calls() if c["argv"][:2] == ["rebuild", "better-sqlite3"]]
























# ── §23 / §20.2: ace-cli's own stderr notifier ──────────────────────────────────────────



def test_error_rows_keep_no_server_or_cli_text_only_its_length_and_class(tmp_path):
    """C744 (was: ..._filter_the_notifier_and_keep_the_real_error): the log sits in the user's repository, so an error row keeps the exit
    code, the error class, the HTTP status and the LENGTH of the program's text, never the text itself (an invented value in it)."""
    b = Box3d(tmp_path, local=True)
    err = 'boom password=Hunter2-invented-0000 {"error":{"code":"server_error","status":502,"message":"x"}}'
    b.py("import ace_cli; print(json.dumps(ace_cli._learn({'task': 't'}, retrieval_id=None, applied_log_ids=None, org='o', project='p', verbosity='detailed', timeout=300, hook_event_name='Stop', idempotency_key=None)[0]))",
         FAKE_CLI_NOTIFY=1, FAKE_CLI_RC=1, FAKE_CLI_STDERR=err)
    rows = [r for r in b.relevance() if r.get("location") == "ace_cli_learn_nonzero_exit"]
    assert rows, b.relevance()
    assert "Hunter2-invented-0000" not in json.dumps(b.relevance())
    assert "npm install -g" not in json.dumps(b.relevance())
    assert rows[-1]["returncode"] == 1 and rows[-1]["stderr_chars"] > 0
    assert rows[-1]["error_class"] == "server_error" and rows[-1]["http_status"] == 502


# ── the plugin root is where the code lives, not what the shared env file says ─────────────────

def test_foreign_plugin_root_does_not_hide_the_local_cli_or_the_floor(tmp_path):
    """§16 P5: other plugins export THEIR CLAUDE_PLUGIN_ROOT into the shared env file."""
    b = Box3d(tmp_path, local=True, global_version="4.4.6")
    foreign = tmp_path / "other-plugin"
    foreign.mkdir()
    assert b.resolve(CLAUDE_PLUGIN_ROOT=foreign)[1] == "plugin-local"
    assert b.py("import ace_cli; print(json.dumps(ace_cli._pin()))", CLAUDE_PLUGIN_ROOT=foreign) == b.pin


def test_no_plugin_root_env_still_finds_the_local_cli(tmp_path):
    b = Box3d(tmp_path, local=True)
    assert b.resolve(CLAUDE_PLUGIN_ROOT=None)[1] == "plugin-local"
