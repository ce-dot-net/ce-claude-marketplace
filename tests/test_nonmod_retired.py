"""8.4.12 (3b-2): what a mod does is done by the mod ONLY. The replaced Python world is gone: no hooks/hooks.json, no wrapper shims, no
Python hooks, no markdown command with a mod twin, no dual-world marker/claim in the mod. What stays is exactly what the mod cannot do:
the detached learn child + queue (ace_trace_queue.py and its import closure), the installer, the two analyzers the mod spawns, the
manual dead-letter recovery, ace-cli / ace-python, the statusline and the engine scripts."""
import ast
import json
import shutil
import sys
from pathlib import Path

ACE = Path(__file__).resolve().parent.parent / "plugins" / "ace"
UTILS = ACE / "shared-hooks" / "utils"

# who needs each kept util (the import closure of the entry points the mod spawns / the user runs, see test_utils_are_the_closure)
ENTRY = ["ace_trace_queue", "ace_cli_installer", "ace_insights_analyzer", "ace_graph_builder", "ace_requeue_dead"]
KEPT_MD = ["ace-recap.md", "ace-statusline-setup.md"]
KEPT_SCRIPTS = ["ace-python", "ace_statusline.sh"]


# The INDEPENDENT inventory of the kept Python (hard-coded, never derived from the files present). Every module here must exist on disk, every .py on disk
# must be listed, and every import of every kept file must be stdlib or listed.
LOCAL = {"ace_trace_queue", "ace_cli_installer", "ace_insights_analyzer", "ace_graph_builder", "ace_requeue_dead", "ace_cli", "ace_engine", "ace_env",
         "ace_project_context", "ace_relevance_logger", "ace_stations", "plugin_data_dir", "trace_truncate"}


def _imported(path):
    """Every top-level module name a file imports (also inside functions)."""
    out = set()
    for n in ast.walk(ast.parse(Path(path).read_text())):
        if isinstance(n, ast.Import):
            out |= {a.name.split(".")[0] for a in n.names}
        elif isinstance(n, ast.ImportFrom) and n.level == 0 and n.module:
            out.add(n.module.split(".")[0])
        elif isinstance(n, ast.ImportFrom) and n.level:
            out |= {a.name for a in n.names}  # `from . import x`
    return out


def problems(root, inventory=LOCAL):
    """What is wrong with the kept Python under root: an inventory module missing on disk, a file on disk the inventory does not list, an import that is
    neither stdlib nor in the inventory, an import of an inventory module whose file is gone."""
    root = Path(root)
    on_disk = {p.stem for p in root.glob("*.py")}
    bad = [f"missing on disk: {m}" for m in sorted(inventory - on_disk)] + [f"not in the inventory: {m}" for m in sorted(on_disk - inventory)]
    for p in sorted(root.glob("*.py")):
        for m in sorted(_imported(p)):
            if m in sys.stdlib_module_names:
                continue
            if m not in inventory:
                bad.append(f"{p.name} imports {m}: not stdlib, not in the inventory")
            elif m not in on_disk:
                bad.append(f"{p.name} imports {m}: the file is gone")
    return bad


def _closure():
    seen, todo = set(), list(ENTRY)
    while todo:
        m = todo.pop()
        if m not in seen:
            seen.add(m)
            todo += sorted(_imported(UTILS / f"{m}.py") & LOCAL)
    return seen


def test_no_legacy_hooks_file_and_manifest_points_at_the_mod_only():
    assert not (ACE / "hooks").exists()
    for f in ("plugin.json", "plugin.template.json"):
        m = json.loads((ACE / ".claude-plugin" / f).read_text())
        assert m["hooks"] == "./mod/hooks.json"
        assert "fallback hooks" not in m["description"]
        assert "learn queue helper" in m["description"]


def test_no_python_hooks_and_no_wrapper_shims():
    assert sorted(p.name for p in (ACE / "shared-hooks").glob("*.py")) == []
    assert sorted(p.name for p in (ACE / "scripts").iterdir()) == sorted(KEPT_SCRIPTS)


def test_only_commands_without_a_mod_twin_stay_markdown():
    assert sorted(p.name for p in (ACE / "commands").glob("*.md")) == KEPT_MD


def test_the_kept_python_matches_the_independent_inventory():
    assert problems(UTILS) == []


def test_every_inventory_module_is_reached_from_an_entry_point():
    assert _closure() == LOCAL


def _planted(tmp_path):
    shutil.copytree(UTILS, tmp_path / "u", ignore=shutil.ignore_patterns("__pycache__"))
    return tmp_path / "u"


def test_planted_import_of_a_deleted_helper_is_caught(tmp_path):
    u = _planted(tmp_path)
    q = u / "ace_trace_queue.py"
    q.write_text(q.read_text() + "\nimport deleted_helper\nfrom patterns_used_state import load_playbook_used\n")
    bad = problems(u)
    assert any("deleted_helper" in b for b in bad) and any("patterns_used_state" in b for b in bad)


def test_planted_deleted_kept_module_is_caught(tmp_path):
    u = _planted(tmp_path)
    (u / "ace_project_context.py").unlink()  # the queue still imports it
    bad = problems(u)
    assert "missing on disk: ace_project_context" in bad and "ace_trace_queue.py imports ace_project_context: the file is gone" in bad


def test_planted_module_dropped_from_the_inventory_is_caught(tmp_path):
    u = _planted(tmp_path)
    bad = problems(u, LOCAL - {"ace_project_context"})
    assert "not in the inventory: ace_project_context" in bad and "ace_trace_queue.py imports ace_project_context: not stdlib, not in the inventory" in bad


def test_mod_has_no_dual_world_switch():
    src = "\n".join(p.read_text() for p in (ACE / "mod").rglob("*.ts") if "tests" not in p.parts and "node_modules" not in p.parts)
    for gone in ("mod-classic", "mod-compact", "touchClassic", "classicFresh", "stop-claim", "acquireStop", "refreshMarker"):
        assert gone not in src, gone
    assert "'mod-active'" not in src and "/mod-active" not in src


def test_register_ts_does_not_name_tool_judge():
    """Claude Code 2.1.311 (the manifest floor) has no `tool.judge` event; naming it in on() refuses the whole hooks module there. register.ts hears it
    through the `tool.*` glob (next.event) so one module loads on the floor and on current builds."""
    src = (ACE / "mod" / "register.ts").read_text()
    assert "on('tool.judge'" not in src and 'on("tool.judge"' not in src
    assert "on('tool.*'" in src and "next.event === 'tool.judge'" in src


# ---- 8.4.12: the historical backfill is deleted on both sides (server 5.15.161 drops /traces/backfill and the bootstrap_backfill capability) ----
def test_historical_backfill_is_gone():
    mod = ACE / "mod"
    gone = [ACE / "engine" / "backfill.js", mod / "io" / "backfill_io.ts", mod / "lib" / "ledger.ts"]
    gone += list((mod / "lib").glob("backfill*.ts")) + list((mod / "tests").glob("backfill*.test.ts")) + [mod / "tests" / "bootstrap_backfill.test.ts"]
    assert [str(p.relative_to(ACE)) for p in gone if p.exists()] == []
    # no source names it: the only place is the cleanup of an OLD run marker / capability file at session start (io/retired.ts)
    allowed = {mod / "io" / "retired.ts", mod / "types" / "index.d.ts"}  # the cleanup, and the two retired keys it must be allowed to clear
    srcs = [p for p in mod.rglob("*.ts") if "tests" not in p.parts and "node_modules" not in p.parts and p not in allowed]
    srcs += list((ACE / "engine").glob("*.js")) + list((ACE / "shared-hooks").rglob("*.py")) + list((ACE / "commands").glob("*.md"))
    assert [str(p.relative_to(ACE)) for p in srcs if "backfill" in p.read_text().lower()] == []
    assert "backfill" not in (ACE / "README.md").read_text().lower()  # README describes current behaviour only
    changelog = (ACE / "CHANGELOG.md").read_text()
    assert "historical backfill removed (server 5.15.161 drops /traces/backfill)" in changelog.split("\n## [8.4.11]")[0]


def test_every_state_key_the_cleanup_writes_is_declared_in_the_types_contract():
    """`claude plugin validate --strict` refuses a $.state key the manifest's PluginState does not declare: io/retired.ts clears two retired keys, so they stay declared."""
    import re
    keys = re.findall(r"key: '([a-z-]+)'", (ACE / "mod" / "io" / "retired.ts").read_text())
    assert keys, "retired.ts names its state keys as literals"
    types = (ACE / "mod" / "types" / "index.d.ts").read_text()
    assert [k for k in keys if f"'{k}'" not in types] == []
