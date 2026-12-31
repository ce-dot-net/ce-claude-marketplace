"""C744: the changed files' names reach the learning trace only through the shared cleaning. A REAL temporary git repo (no network) gets a
commit adding docs/password=<invented>.md and AKIAINVENTED0000TEST/x.js; the mod's real gitContext/traceGit (io/spawn.ts) and buildTrace
(lib/trace.ts), run by bun on real disk, build the trace body exactly as handlers/turn.ts writes it to the file the launcher, the engine and the
queue read (pyDumps). Neither raw value may be in it; the ordinary name stays as it is.
Red: the same test against an export of the code before the change (C744_PLUGIN_ROOT): the raw names arrive.
"""
import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
PLUGIN = Path(os.environ.get("C744_PLUGIN_ROOT") or REPO / "plugins" / "ace")
BUN, GIT = shutil.which("bun"), shutil.which("git")
pytestmark = pytest.mark.skipif(BUN is None or GIT is None, reason="bun and git are needed: the mod's TypeScript runs on a real repo")

RUNNER = """
import { spawnSync } from 'node:child_process'
const [plugin, repo] = process.argv.slice(2)
const { traceGit } = await import(`${plugin}/mod/io/spawn.ts`)
const { buildTrace } = await import(`${plugin}/mod/lib/trace.ts`)
const { pyDumps } = await import(`${plugin}/mod/lib/pyjson.ts`)
const $ = { process: { run: async (argv, init = {}) => { const r = spawnSync(argv[0], argv.slice(1), { cwd: init.cwd, encoding: 'utf8' }); return { exitCode: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' } } } }
const git = await traceGit($, repo, '')
const { trace } = buildTrace({ userPrompt: 'p', tools: [], answer: '', playbookUsed: [], agentType: 'main', appliedLogIds: [], effort: 'normal', git })
process.stdout.write(pyDumps(trace))
"""
SECRETS = ("Hunter2-invented-0000", "AKIAINVENTED0000TEST")


def test_c744_changed_file_names_reach_the_trace_body_cleaned(tmp_path):
    repo = tmp_path / "repo"
    (repo / "docs").mkdir(parents=True)
    (repo / "AKIAINVENTED0000TEST").mkdir()
    env = {"PATH": os.environ["PATH"], "HOME": str(tmp_path), "GIT_CONFIG_NOSYSTEM": "1", "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.invalid",
           "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.invalid"}
    g = lambda *a: subprocess.run([GIT, "-C", str(repo), *a], check=True, capture_output=True, env=env)  # noqa: E731
    g("init", "-q")
    (repo / "README.md").write_text("# r\n")
    g("add", "-A"); g("commit", "-q", "-m", "init")
    (repo / "docs" / "password=Hunter2-invented-0000.md").write_text("# notes\n")
    (repo / "AKIAINVENTED0000TEST" / "x.js").write_text("export const x = 1\n")
    (repo / "plain.ts").write_text("export const y = 2\n")
    g("add", "-A"); g("commit", "-q", "-m", "add files")
    runner = tmp_path / "runner.ts"
    runner.write_text(RUNNER)
    r = subprocess.run([BUN, str(runner), str(PLUGIN), str(repo)], capture_output=True, text=True, timeout=120, cwd=tmp_path)
    assert r.returncode == 0, r.stderr[-2000:]
    body = r.stdout
    names = json.loads(body)["git"]["files_changed"]
    assert len(names) == 3 and "plain.ts" in names
    assert [s for s in SECRETS if s in body] == []


def test_c744_quoted_and_split_names_reach_the_trace_body_cleaned(tmp_path):
    """git quotes a name with non-ASCII or special characters (core.quotePath: octal escapes, a backslash before a quote); the mod reads the
    names NUL-separated, so the shared rule sees the real name. A key word in the folder and the value in the file name is read as one."""
    repo = tmp_path / "repo"
    repo.mkdir()
    env = {"PATH": os.environ["PATH"], "HOME": str(tmp_path), "GIT_CONFIG_NOSYSTEM": "1", "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.invalid",
           "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.invalid"}
    g = lambda *a: subprocess.run([GIT, "-C", str(repo), *a], check=True, capture_output=True, env=env)  # noqa: E731
    g("init", "-q")
    (repo / "README.md").write_text("# r\n")
    g("add", "-A"); g("commit", "-q", "-m", "init")
    (repo / "Schlüssel=Invented0000Wert.txt").write_text("x\n")
    (repo / 'password=Hunter2-invented-0000"q.txt').write_text("x\n")
    (repo / "password").mkdir()
    (repo / "password" / "Invented1111Split.txt").write_text("x\n")
    (repo / "plain.ts").write_text("export const y = 2\n")
    g("add", "-A"); g("commit", "-q", "-m", "add files")
    runner = tmp_path / "runner.ts"
    runner.write_text(RUNNER)
    r = subprocess.run([BUN, str(runner), str(PLUGIN), str(repo)], capture_output=True, text=True, timeout=120, cwd=tmp_path)
    assert r.returncode == 0, r.stderr[-2000:]
    body = r.stdout
    names = json.loads(body)["git"]["files_changed"]
    assert len(names) == 4 and "plain.ts" in names
    assert [s for s in ("Invented0000Wert", "Hunter2-invented-0000", "Invented1111Split") if s in body] == []
    assert not any(n.startswith('"') or "\\303" in n for n in names)  # decoded names, never git's quoted form
