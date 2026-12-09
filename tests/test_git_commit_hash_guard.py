"""The 422 trap: the server requires GitContext.commit_hash; a trace with `git` but no commit_hash is rejected whole.
Python chain: git_utils.get_git_context returns a context only with commit_hash; ace_after_task hangs session_commits only
onto an existing git context (never a git object made of session_commits alone). The other trace builders (permission
denied, backfill) never build a git object at all. Mod twin: plugins/ace/mod/tests/git_context.test.ts."""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO / "plugins" / "ace" / "shared-hooks" / "utils"))
sys.path.insert(0, str(REPO / "plugins" / "ace" / "shared-hooks"))
import git_utils  # noqa: E402

GIT_ENV = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.invalid", GIT_COMMITTER_NAME="t",
               GIT_COMMITTER_EMAIL="t@example.invalid", GIT_CONFIG_GLOBAL="/dev/null", GIT_CONFIG_NOSYSTEM="1")


def _git(d, *a):
    subprocess.run(["git", *a], cwd=d, env=GIT_ENV, check=True, capture_output=True)


def test_no_repo_is_none(tmp_path):
    assert git_utils.get_git_context(str(tmp_path)) is None


def test_repo_without_a_commit_is_none(tmp_path):
    _git(tmp_path, "init", "-q")
    assert git_utils.get_git_context(str(tmp_path)) is None


def test_failed_rev_parse_head_is_none(tmp_path, monkeypatch):
    _git(tmp_path, "init", "-q")
    (tmp_path / "f").write_text("x")
    _git(tmp_path, "add", "f")
    _git(tmp_path, "commit", "-qm", "c")
    real = subprocess.run

    def run(argv, *a, **k):
        if argv[:3] == ["git", "rev-parse", "HEAD"]:
            return subprocess.CompletedProcess(argv, 128, "", "fatal")
        return real(argv, *a, **k)
    monkeypatch.setattr(git_utils.subprocess, "run", run)
    assert git_utils.get_git_context(str(tmp_path)) is None


def test_repo_with_a_commit_has_commit_hash(tmp_path):
    _git(tmp_path, "init", "-q")
    (tmp_path / "f").write_text("x")
    _git(tmp_path, "add", "f")
    _git(tmp_path, "commit", "-qm", "c")
    ctx = git_utils.get_git_context(str(tmp_path))
    assert re.fullmatch(r"[0-9a-f]{40}", ctx["commit_hash"])


def _after_task_trace(tmp_path, init_repo):
    from test_stop_v8 import ORG_ID, PROJECT_ID, Box
    box = Box(tmp_path)
    if init_repo:
        _git(box.project, "init", "-q")  # a repo without any commit: no HEAD
    sid = "s-git"
    box.write_state(sid, "main", task_session_id="own", user_prompt="refactor the parser module")
    box.seed_tools(sid, [("Edit", {"file_path": "src/app.py", "old_string": "a", "new_string": "b"}, {"success": True}),
                         ("Bash", {"command": "git commit -m x"}, {"stdout": "[main abc1234f] x\n 1 file changed", "stderr": ""})])
    p = box.run_after_task(box.stop_event(sid), ACE_PROJECT_ID=PROJECT_ID, ACE_ORG_ID=ORG_ID)
    assert p.returncode == 0, p.stderr
    (learn,) = box.cli_calls("learn")
    return learn["trace"]


@pytest.mark.parametrize("init_repo", [False, True], ids=["no_repo", "repo_without_commit"])
def test_after_task_no_git_context_plus_session_commits_sends_no_git(tmp_path, init_repo):
    assert "git" not in _after_task_trace(tmp_path, init_repo)


# ---- 8.4.6 contract (server "144"): `git` only with a non-empty string commit_hash, else NO git key (not {}, not
# {session_commits: []}); real repos in a tmp dir, the task's start_head as the prompt records it ('' = no HEAD at task start)
def _commit(d, name):
    (Path(d) / name).write_text(name)
    _git(d, "add", name)
    _git(d, "commit", "-qm", "c " + name)
    return subprocess.run(["git", "rev-parse", "HEAD"], cwd=d, env=GIT_ENV, check=True, capture_output=True, text=True).stdout.strip()


def _stop_trace(tmp_path, setup, work):
    from test_stop_v8 import ORG_ID, PROJECT_ID, Box
    box = Box(tmp_path)
    start = setup(box.project)
    sid = "s-gc"
    box.write_state(sid, "main", task_session_id="own", user_prompt="refactor the parser module", start_head=start)
    made = work(box.project)
    box.seed_tools(sid, [("Edit", {"file_path": "src/app.py", "old_string": "a", "new_string": "b"}, {"success": True})])
    p = box.run_after_task(box.stop_event(sid), ACE_PROJECT_ID=PROJECT_ID, ACE_ORG_ID=ORG_ID)
    assert p.returncode == 0, p.stderr
    (learn,) = box.cli_calls("learn")
    return learn["trace"], made


def _unborn(d):
    _git(d, "init", "-q")
    return ""


def _based(d):
    _git(d, "init", "-q")
    return _commit(d, "base")


def test_stop_no_repo_sends_no_git_key(tmp_path):
    assert "git" not in _stop_trace(tmp_path, lambda d: "", lambda d: None)[0]


def test_stop_unborn_head_sends_no_git_key(tmp_path):
    assert "git" not in _stop_trace(tmp_path, _unborn, lambda d: None)[0]


def test_stop_task_with_commits_sends_commit_hash_and_its_commits(tmp_path):
    t, made = _stop_trace(tmp_path, _based, lambda d: [_commit(d, "a"), _commit(d, "b")])
    assert t["git"]["commit_hash"] == made[-1] and t["git"]["session_commits"] == made


def test_stop_task_without_commit_still_carries_commit_hash(tmp_path):
    t, _ = _stop_trace(tmp_path, _based, lambda d: None)
    assert isinstance(t["git"]["commit_hash"], str) and t["git"]["commit_hash"] and t["git"]["session_commits"] == []


def test_valid_git_context_is_the_one_guard():
    # ace_after_task's final assembly: whatever get_git_context returns, `git` goes out only with a non-empty string commit_hash
    for bad in (None, {}, {"session_commits": []}, {"commit_hash": ""}, {"commit_hash": None, "session_commits": []}, {"commit_hash": 42}):
        assert git_utils.valid_git_context(bad) is None, bad
    ok = {"commit_hash": "c1", "session_commits": []}
    assert git_utils.valid_git_context(ok) is ok


def test_ts_trace_git_on_real_repos(tmp_path):
    """Mod chain on real repos: io/spawn.ts traceGit (HEAD + session_commits at Stop) through lib/trace.ts buildTrace."""
    import shutil
    bun = shutil.which("bun")
    if not bun:
        pytest.skip("bun not installed") if os.environ.get("ACE_ALLOW_NO_BUN") == "1" else pytest.fail("bun missing: the TS/Python parity tests must run (ACE_ALLOW_NO_BUN=1 skips them locally)")
    cases = []
    for name, setup, work in [("norepo", lambda d: "", lambda d: None), ("unborn", _unborn, lambda d: None),
                              ("commits", _based, lambda d: [_commit(d, "a"), _commit(d, "b")]), ("none", _based, lambda d: None)]:
        d = tmp_path / name
        d.mkdir()
        start = setup(d)
        cases.append({"dir": str(d), "start": start, "made": work(d)})
    (tmp_path / "in.json").write_text(json.dumps(cases))
    (tmp_path / "f.ts").write_text(
        "import { traceGit } from '%s'\nimport { buildTrace } from '%s'\n"
        "const $ = { process: { run: async (argv: string[], init: any = {}) => { const p = Bun.spawnSync(argv, { cwd: init.cwd });"
        " return { exitCode: p.exitCode, stdout: p.stdout.toString(), stderr: '' } } } }\n"
        "const out = []\n"
        "for (const c of JSON.parse(require('fs').readFileSync('%s', 'utf8'))) {"
        " const t = buildTrace({ userPrompt: 'p', tools: [], answer: '', playbookUsed: [], agentType: 'main', appliedLogIds: [], effort: 'normal', git: await traceGit($, c.dir, c.start) }).trace;"
        " out.push('git' in t ? t.git : null) }\n"
        "console.log(JSON.stringify(out))\n" % (REPO / "plugins/ace/mod/io/spawn.ts", REPO / "plugins/ace/mod/lib/trace.ts", tmp_path / "in.json"))
    p = subprocess.run([bun, str(tmp_path / "f.ts")], capture_output=True, text=True, timeout=60, env=GIT_ENV)
    assert p.returncode == 0, p.stderr
    norepo, unborn, commits, none = json.loads(p.stdout)
    assert norepo is None and unborn is None
    made = cases[2]["made"]
    assert commits["commit_hash"] == made[-1] and commits["session_commits"] == made
    assert isinstance(none["commit_hash"], str) and none["commit_hash"] and none["session_commits"] == []


def test_permission_denied_trace_has_no_git():
    import ace_permission_denied as m
    assert "git" not in m._build_trace({"session_id": "c", "tool_name": "Bash", "tool_input": {"command": "git commit -m x"}})


def test_backfill_never_builds_a_git_object():
    for f in ("backfill.ts", "backfill_git.ts", "backfill_send.ts", "backfill_run.ts"):
        src = (REPO / "plugins/ace/mod/lib" / f).read_text()
        assert not re.search(r"\bgit\s*:\s*\{|\.git\s*=|commit_hash", src), f
    assert "commit_hash" not in (REPO / "plugins/ace/engine/backfill.js").read_text()


# ---- git minimisation (DSGVO): only commit_hash, timestamp, files_changed, insertions, deletions, commit_is_fix ----
ALLOWED = {"commit_hash", "commit_is_fix", "deletions", "files_changed", "insertions", "timestamp"}
SUBJECTS = [("Fix login bug", True), ("fix(8.2.7): x", True), ('Revert "x"', True), ("hotfix: y", True), ("FIXES #12", True), ("bugfix", True),
            ("prefix handling", False), ("fixture update", False), ("suffix", False), ("affix", False), ("Add feature", False), ("", False),
            ("äfix things", True)]


def test_minimised_git_context_has_only_the_allowed_keys(tmp_path):
    _git(tmp_path, "init", "-q")
    (tmp_path / "f").write_text("x")
    _git(tmp_path, "add", "f")
    _git(tmp_path, "commit", "-qm", "Fix login for ACME customer")
    ctx = git_utils.get_git_context(str(tmp_path))
    assert set(ctx) == ALLOWED and ctx["commit_is_fix"] is True
    assert "ACME" not in json.dumps(ctx) and "t@example.invalid" not in json.dumps(ctx)


@pytest.mark.parametrize("subject,want", SUBJECTS)
def test_commit_is_fix_python(subject, want):
    assert git_utils.commit_is_fix(subject) is want


def test_commit_is_fix_ts_python_parity(tmp_path):
    import shutil
    bun = shutil.which("bun")
    if not bun:
        pytest.skip("bun not installed") if os.environ.get("ACE_ALLOW_NO_BUN") == "1" else pytest.fail("bun missing: the TS/Python parity tests must run (ACE_ALLOW_NO_BUN=1 skips them locally)")
    (tmp_path / "in.json").write_text(json.dumps([s for s, _ in SUBJECTS]))
    (tmp_path / "f.ts").write_text("import { commitIsFix } from '%s'\nconsole.log(JSON.stringify(JSON.parse(require('fs').readFileSync('%s','utf8')).map((s: string) => commitIsFix(s))))\n"
                                   % (REPO / "plugins/ace/mod/io/spawn.ts", tmp_path / "in.json"))
    p = subprocess.run([bun, str(tmp_path / "f.ts")], capture_output=True, text=True, timeout=60)
    assert p.returncode == 0, p.stderr
    assert json.loads(p.stdout) == [git_utils.commit_is_fix(s) for s, _ in SUBJECTS] == [w for _, w in SUBJECTS]


def test_sent_trace_git_is_minimised(tmp_path):
    from test_stop_v8 import ORG_ID, PROJECT_ID, Box
    box = Box(tmp_path)
    _git(box.project, "init", "-q")
    (box.project / "f").write_text("x")
    _git(box.project, "add", "f")
    _git(box.project, "commit", "-qm", "hotfix: secret customer ACME")
    sid = "s-min"
    box.write_state(sid, "main", task_session_id="own", user_prompt="refactor the parser module")
    box.seed_tools(sid, [("Edit", {"file_path": "src/app.py", "old_string": "a", "new_string": "b"}, {"success": True})])
    p = box.run_after_task(box.stop_event(sid), ACE_PROJECT_ID=PROJECT_ID, ACE_ORG_ID=ORG_ID)
    assert p.returncode == 0, p.stderr
    (learn,) = box.cli_calls("learn")
    g = learn["trace"]["git"]
    assert set(g) <= ALLOWED | {"session_commits"} and g["commit_is_fix"] is True and "ACME" not in json.dumps(learn["trace"]["git"])
