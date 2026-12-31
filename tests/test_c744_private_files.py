"""C744: files that can hold server or pattern text are owner-only (0600), an older 0644 file too, and the error log is size-bounded:
logs/ace-hook-errors.log from the Python helper (plugin_data_dir.append_error) and from the mod's detached learn child (lib/trace.ts
LEARN_CHILD, run here for real but synchronously: the launcher's Popen of the child is swapped for run, so no waiting), and the /ace-graph page
(ace_graph_builder.main). Invented text only; no network.
"""
import json
import os
import shutil
import stat
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
UTILS = REPO / "plugins" / "ace" / "shared-hooks" / "utils"
sys.path.insert(0, str(UTILS))
BUN = shutil.which("bun")


def mode(p):
    return stat.S_IMODE(os.stat(p).st_mode)


def test_c744_append_error_is_owner_only_also_for_an_older_file(tmp_path, monkeypatch):
    import plugin_data_dir as P
    log = tmp_path / "logs" / "ace-hook-errors.log"
    log.parent.mkdir(parents=True)
    log.write_text("old line\n")
    os.chmod(log, 0o644)
    monkeypatch.setattr(P, "errors_log", lambda: log)
    P.append_error("x server said: invented-0000")
    assert mode(log) == 0o600 and log.read_text().endswith("invented-0000\n")
    log.unlink()
    P.append_error("y")
    assert mode(log) == 0o600


@pytest.mark.skipif(BUN is None, reason="bun builds the launcher argv from the mod's code")
def test_c744_the_learn_child_writes_its_error_log_owner_only(tmp_path):
    runner = tmp_path / "argv.ts"
    runner.write_text("const { detachedLearnArgv } = await import(process.argv[2]); process.stdout.write(JSON.stringify(detachedLearnArgv(JSON.parse(process.argv[3]))))")
    trace, errlog = tmp_path / "t.json", tmp_path / "logs" / "ace-hook-errors.log"
    trace.write_text("{}")
    errlog.parent.mkdir()
    errlog.write_text("old\n")
    os.chmod(errlog, 0o644)
    j = {"learnArgv": ["/bin/sh", "-c", "echo invented-server-text-0000; exit 1"], "trace": str(trace), "lock": str(tmp_path / "lock"),
         "log": str(tmp_path / "rel.jsonl"), "rowOk": "{}", "rowFail": "{}", "errLog": str(errlog), "python": sys.executable, "cwd": "", "queue": ""}
    r = subprocess.run([BUN, str(runner), str(REPO / "plugins" / "ace" / "mod" / "lib" / "trace.ts"), json.dumps(j)], capture_output=True, text=True, timeout=60)
    argv = json.loads(r.stdout)
    assert "subprocess.Popen(" in argv[3]
    argv[3] = argv[3].replace("subprocess.Popen(", "subprocess.run(", 1)  # the child runs in the foreground: no waiting
    subprocess.run(argv, timeout=60, capture_output=True)
    assert "invented-server-text-0000" in errlog.read_text()
    assert mode(errlog) == 0o600


def test_c744_the_graph_page_is_owner_only(tmp_path, monkeypatch):
    import ace_graph_builder as G
    out = tmp_path / "ace-graph.html"
    out.write_text("old")
    os.chmod(out, 0o644)
    monkeypatch.setattr(G, "resolve_graph_db", lambda *a: "db")
    monkeypatch.setattr(G, "load_graph", lambda *a, **k: {"nodes": [], "edges": [], "meta": {}})
    monkeypatch.setattr(G, "build_graph_html", lambda g, project_name=None: "<html>invented pattern text</html>")
    try:
        G.main(["--org", "o", "--project", "p", "--out", str(out)])
    except Exception:  # the summary print after the write may need more of a real graph; the page is what is checked
        pass
    assert out.read_text() == "<html>invented pattern text</html>"
    assert mode(out) == 0o600


def test_c744_the_graph_page_checks_its_library_and_says_when_it_cannot_load():
    """the outside script carries its sha384 (computed from the unpkg file and the npm tarball's dist/cytoscape.min.js, identical) and
    crossorigin; a failed or mismatched load writes a plain line into the page instead of leaving it empty. No network."""
    import ace_graph_builder as G
    page = G.build_graph_html({"nodes": [{"id": "p1", "domain": "d", "section": "s", "label": "l", "reward": 1.0, "degree": 0}], "edges": [],
                               "meta": {"total_patterns": 1, "total_edges": 0, "rendered_edges": 0, "truncated": False, "project": "prj_t", "org": "org_t"}})
    tag = next(l for l in page.splitlines() if 'src="https://unpkg.com/cytoscape@3.29.2/dist/cytoscape.min.js"' in l)
    assert 'integrity="sha384-vKDpbchiENJgrT4a9JrbKAaqX3EYX5V4ba/znU7XxBJgjdE/LyG/6McGtRdnDOnl"' in tag
    assert 'crossorigin="anonymous"' in tag
    assert "onerror=" in tag and "could not be loaded" in tag
