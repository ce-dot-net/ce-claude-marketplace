"""stale_check (mod/lib/stale.ts, log only) against a real git repository, run through bun like the session_commits parity test."""
import json
import os
import shutil
import subprocess

import pytest

from test_session_commits import GIT_ENV, REPO, _commit, _git, _repo


def _run(tmp_path, cases):
    bun = shutil.which("bun")
    if not bun:
        pytest.skip("bun not installed") if os.environ.get("ACE_ALLOW_NO_BUN") == "1" else pytest.fail("bun missing (ACE_ALLOW_NO_BUN=1 skips locally)")
    (tmp_path / "in.json").write_text(json.dumps(cases))
    (tmp_path / "f.ts").write_text(
        "import { staleCheck } from '%s'\n"
        "const $ = { clock: { now: async () => Date.now() }, process: { run: async (argv: string[], init: any = {}) => {"
        " const p = Bun.spawnSync(argv, { cwd: init.cwd, timeout: init.timeoutMs });"
        " return { exitCode: p.exitCode, stdout: p.stdout.toString(), stderr: '', isStdoutTruncated: false } } } }\n"
        "const out = []\n"
        "for (const c of JSON.parse(require('fs').readFileSync('%s', 'utf8'))) out.push(await staleCheck($, {}, c.cwd, c.head, Object.keys(c.lessons), c.lessons))\n"
        "console.log(JSON.stringify(out))\n" % (REPO / "plugins/ace/mod/lib/stale.ts", tmp_path / "in.json"))
    p = subprocess.run([bun, str(tmp_path / "f.ts")], capture_output=True, text=True, timeout=60, env=GIT_ENV)
    assert p.returncode == 0, p.stderr
    return json.loads(p.stdout)


def test_present_gone_and_never_existed_on_a_real_repo(tmp_path):
    d = tmp_path / "r"
    (d / "sub dir").mkdir(parents=True)
    _repo(d)
    (d / "pkg").mkdir()
    (d / "pkg" / "kept.py").write_text("def keptFunc(): pass\n")
    (d / "pkg" / "old.py").write_text("def removed_helper(): pass\n")
    _git(d, "add", "pkg")
    _git(d, "commit", "-qm", "add")
    _git(d, "rm", "-q", "pkg/old.py")
    _git(d, "commit", "-qm", "rm")
    head = _git(d, "rev-parse", "HEAD")
    _commit(d, "later_added.py")  # after the start HEAD: not there for this task
    lessons = {
        "kept": "`keptFunc` in pkg/kept.py and in kept.py",
        "gone": "`removed_helper` in old.py, also pkg/old.py",
        "never": "`never_there_name` in ghost.py",
        "late": "see later_added.py",
    }
    # from a subdirectory: names are still looked up in the whole tree and history
    (got, sub) = _run(tmp_path, [{"cwd": str(d), "head": head, "lessons": lessons}, {"cwd": str(d / "pkg"), "head": head, "lessons": lessons}])
    for r in (got, sub):
        r.pop("ms")
        assert r == {"lessons_checked": 4, "names_checked": 9, "names_missing": 6, "names_gone": 3,
                     "gone_ids": ["gone"], "missing_ids": ["never", "late"], "capped": False,
                     "names_missing_strict": 6, "missing_strict_ids": ["gone", "never", "late"], "unasked_ids": []}


def test_shallow_clone_and_not_a_repo(tmp_path):
    src = tmp_path / "src"
    src.mkdir()
    _repo(src)
    _commit(src, "a")
    _git(tmp_path, "clone", "-q", "--depth", "1", "file://" + str(src), "shallow")
    plain = tmp_path / "plain"
    plain.mkdir()
    lessons = {"x": "see ghost.py"}
    got = _run(tmp_path, [{"cwd": str(tmp_path / "shallow"), "head": _git(tmp_path / "shallow", "rev-parse", "HEAD"), "lessons": lessons},
                          {"cwd": str(plain), "head": "0" * 40, "lessons": lessons}])
    assert [g["reason"] for g in got] == ["shallow", "git_failed"]


def test_a_name_in_a_binary_file_is_present_and_a_partial_clone_is_not_searched(tmp_path):
    src = tmp_path / "src"
    src.mkdir()
    _repo(src)
    (src / "blob.bin").write_bytes(b"\x00\x01 bin_only_name \x00")
    _git(src, "add", "blob.bin")
    _git(src, "commit", "-qm", "bin")
    _git(src, "config", "uploadpack.allowFilter", "true")
    _git(tmp_path, "clone", "-q", "--filter=blob:none", "--no-checkout", "file://" + str(src), "partial")
    lessons = {"x": "`bin_only_name`"}
    got = _run(tmp_path, [{"cwd": str(src), "head": _git(src, "rev-parse", "HEAD"), "lessons": lessons},
                          {"cwd": str(tmp_path / "partial"), "head": _git(src, "rev-parse", "HEAD"), "lessons": lessons}])
    assert (got[0]["names_missing"], got[0]["gone_ids"], got[1].get("reason")) == (0, [], "partial")
