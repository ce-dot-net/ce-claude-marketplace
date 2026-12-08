"""8.4.6 (a): git.session_commits from HEAD at TASK start (the task's UserPromptSubmit) and HEAD at Stop, never from Bash stdout.

session_commits = `git rev-list --reverse <start>..<end>` when start is an ancestor of end; start None (no repo / unborn
HEAD at start) = [end] (HEAD was made in the session); start == end = [] (never the predecessor's SHA); start not an
ancestor (rebase / reset) = None (no list). Both chains run the same scenarios on real repos: Python
git_utils.session_commits and the mod's sessionCommits (io/spawn.ts, through bun). The start record is the task state's
`start_head` (patterns-used-main.json; '' = no HEAD at task start), written by the prompt of that task in either chain."""
import json
import os
import shutil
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
    return subprocess.run(["git", *a], cwd=d, env=GIT_ENV, check=True, capture_output=True, text=True).stdout.strip()


def _commit(d, name):
    (Path(d) / name).write_text(name)
    _git(d, "add", name)
    _git(d, "commit", "-qm", "c " + name)
    return _git(d, "rev-parse", "HEAD")


def _repo(d, branch="main"):
    _git(d, "init", "-q", "-b", branch)
    return _commit(d, "base")


# each scenario: (repo dir) -> (start, want); `start` is what the task start recorded (git_utils.head_sha)
def s_dot_branch(d):
    _repo(d, "release/8.4.5")
    start = git_utils.head_sha(str(d))
    return start, [_commit(d, "a"), _commit(d, "b")]


def s_root_commit(d):
    _git(d, "init", "-q")
    start = git_utils.head_sha(str(d))
    assert start is None  # unborn HEAD
    return start, [_commit(d, "root")]


def s_no_repo_at_start(d):
    start = git_utils.head_sha(str(d))
    assert start is None
    _repo(d)
    return start, [_git(d, "rev-parse", "HEAD")]


def s_detached(d):
    _repo(d)
    _git(d, "checkout", "-q", "--detach")
    start = git_utils.head_sha(str(d))
    return start, [_commit(d, "a")]


def s_out_of_band(d):  # a subagent / skill commits: nothing in the main Bash stdout, HEAD moved anyway
    _repo(d)
    start = git_utils.head_sha(str(d))
    subprocess.run(["sh", "-c", "echo x > sub && git add sub && git commit -qm sub"], cwd=d, env=GIT_ENV, check=True)
    return start, [_git(d, "rev-parse", "HEAD")]


def s_no_commit(d):
    _repo(d)
    _commit(d, "older")  # HEAD has a predecessor: it must never be reported
    return git_utils.head_sha(str(d)), []


def s_not_ancestor(d):  # reset to the parent and commit anew: start is no ancestor of end
    _repo(d)
    start = _commit(d, "a")
    _git(d, "reset", "-q", "--hard", "HEAD~1")
    _commit(d, "b")
    return start, None


def s_unrelated(d):  # an orphan branch: no merge base at all
    _repo(d)
    start = git_utils.head_sha(str(d))
    _git(d, "checkout", "-q", "--orphan", "other")
    _commit(d, "o")
    return start, None


SCENARIOS = [s_dot_branch, s_root_commit, s_no_repo_at_start, s_detached, s_out_of_band, s_no_commit, s_not_ancestor, s_unrelated]


@pytest.mark.parametrize("scenario", SCENARIOS, ids=[s.__name__ for s in SCENARIOS])
def test_python_session_commits(tmp_path, scenario):
    start, want = scenario(tmp_path)
    end = git_utils.head_sha(str(tmp_path))
    assert git_utils.session_commits(str(tmp_path), start, end) == want


def test_python_no_end_head_is_none(tmp_path):
    assert git_utils.session_commits(str(tmp_path), None, None) is None


def test_ts_python_parity_on_real_repos(tmp_path):
    bun = shutil.which("bun")
    if not bun:
        pytest.skip("bun not installed") if os.environ.get("ACE_ALLOW_NO_BUN") == "1" else pytest.fail("bun missing: the TS/Python parity tests must run (ACE_ALLOW_NO_BUN=1 skips them locally)")
    cases = []
    for s in SCENARIOS:
        d = tmp_path / s.__name__
        d.mkdir()
        start, want = s(d)
        cases.append({"dir": str(d), "start": start, "end": git_utils.head_sha(str(d)), "want": want})
    (tmp_path / "in.json").write_text(json.dumps(cases))
    (tmp_path / "f.ts").write_text(
        "import { headSha, sessionCommits } from '%s'\n"
        "const $ = { process: { run: async (argv: string[], init: any = {}) => { const p = Bun.spawnSync(argv, { cwd: init.cwd });"
        " return { exitCode: p.exitCode, stdout: p.stdout.toString(), stderr: '' } } } }\n"
        "const cases = JSON.parse(require('fs').readFileSync('%s', 'utf8'))\n"
        "const out = []\n"
        "for (const c of cases) out.push({ head: await headSha($, c.dir), list: (await sessionCommits($, c.dir, c.start, c.end)) ?? null })\n"
        "console.log(JSON.stringify(out))\n" % (REPO / "plugins/ace/mod/io/spawn.ts", tmp_path / "in.json"))
    p = subprocess.run([bun, str(tmp_path / "f.ts")], capture_output=True, text=True, timeout=60, env=GIT_ENV)
    assert p.returncode == 0, p.stderr
    got = json.loads(p.stdout)
    assert [g["head"] for g in got] == [c["end"] for c in cases]
    assert [g["list"] for g in got] == [c["want"] for c in cases]


def test_the_stdout_regex_is_gone_from_both_chains():
    py = (REPO / "plugins/ace/shared-hooks/utils/git_utils.py").read_text()
    after = (REPO / "plugins/ace/shared-hooks/ace_after_task.py").read_text()
    ts = (REPO / "plugins/ace/mod/lib/trace.ts").read_text() + (REPO / "plugins/ace/mod/handlers/turn.ts").read_text()
    for src in (py, after, ts):
        assert "detect_commits_in_session" not in src and "[a-f0-9]{7,40}" not in src
    assert "commit?:" not in (REPO / "plugins/ace/mod/lib/evidence.ts").read_text()  # ToolRec.commit (the stdout scrape) is gone


# ---- Python chain wiring: the prompt records the task's start HEAD, the Stop trace carries that task's list ----

def test_the_prompt_records_start_head_in_the_task_state(tmp_path):
    from test_stop_v8 import Box
    from test_rejection_downvote import _prompt
    box = Box(tmp_path)
    head = _repo(box.project)
    _prompt(box, "s-ups", "please refactor the parser module so it handles nested quotes")
    st = json.loads((box.session_dir("s-ups") / "patterns-used-main.json").read_text())
    assert st["start_head"] == head


def test_the_prompt_outside_a_repo_records_an_empty_start_head(tmp_path):
    from test_stop_v8 import Box
    from test_rejection_downvote import _prompt
    box = Box(tmp_path)
    _prompt(box, "s-ups2", "please refactor the parser module so it handles nested quotes")
    st = json.loads((box.session_dir("s-ups2") / "patterns-used-main.json").read_text())
    assert st["start_head"] == ""


def _stop(box, sid, start_head, work, bash_stdout="[main abc1234f] x\n 1 file changed"):
    from test_stop_v8 import ORG_ID, PROJECT_ID
    extra = {"retrieval_id": "11111111-2222-4333-8444-555555555555"}
    if start_head is not None:
        extra["start_head"] = start_head
    box.write_state(sid, "main", task_session_id="own-%d" % len(box.cli_calls("learn")), user_prompt="refactor the parser module", **extra)
    work(box.project)
    box.seed_tools(sid, [("Edit", {"file_path": "src/app.py", "old_string": "a", "new_string": "b"}, {"success": True}),
                         ("Bash", {"command": "git commit -m x"}, {"stdout": bash_stdout, "stderr": ""})])
    p = box.run_after_task(box.stop_event(sid), ACE_PROJECT_ID=PROJECT_ID, ACE_ORG_ID=ORG_ID)
    assert p.returncode == 0, p.stderr
    return box.cli_calls("learn")[-1]["trace"]


def _box(tmp_path):
    from test_stop_v8 import Box
    box = Box(tmp_path)
    _repo(box.project)
    return box


def test_stop_trace_lists_the_task_commits_not_the_bash_stdout(tmp_path):
    box, made = _box(tmp_path), []
    trace = _stop(box, "s-sc", _git(box.project, "rev-parse", "HEAD"), lambda p: made.extend([_commit(p, "a"), _commit(p, "b")]),
                  bash_stdout="[release/8.4.5 abc1234f] x")
    assert trace["git"]["session_commits"] == made and trace["git"]["commit_hash"] == made[-1]
    # every task trace names its search and its task / conversation (the server links vote -> retrieval_id -> this trace)
    assert trace["retrieval_id"] == "11111111-2222-4333-8444-555555555555" and trace["session_id"] == "own-0"
    assert trace["conversation_id"] == "s-sc"


def test_two_tasks_the_second_lists_only_its_own_commits(tmp_path):
    box = _box(tmp_path)
    first = []
    t1 = _stop(box, "s-two", _git(box.project, "rev-parse", "HEAD"), lambda p: first.append(_commit(p, "a")))
    second = []
    t2 = _stop(box, "s-two", _git(box.project, "rev-parse", "HEAD"), lambda p: second.append(_commit(p, "b")))
    assert t1["git"]["session_commits"] == first and t2["git"]["session_commits"] == second


def test_stop_trace_without_a_commit_has_an_empty_list(tmp_path):
    box = _box(tmp_path)
    _commit(box.project, "older")
    assert _stop(box, "s-none", _git(box.project, "rev-parse", "HEAD"), lambda p: None)["git"]["session_commits"] == []


def test_stop_trace_root_commit_in_the_task(tmp_path):
    from test_stop_v8 import Box
    box = Box(tmp_path)
    _git(box.project, "init", "-q")
    made = []
    assert _stop(box, "s-root", "", lambda p: made.append(_commit(p, "root")))["git"]["session_commits"] == made


def test_stop_trace_without_start_head_has_no_list(tmp_path):
    box = _box(tmp_path)
    g = _stop(box, "s-old", None, lambda p: _commit(p, "a"))["git"]
    assert "commit_hash" in g and "session_commits" not in g


def test_stop_trace_start_not_an_ancestor_has_no_list(tmp_path):
    box = _box(tmp_path)
    g = _stop(box, "s-amend", _git(box.project, "rev-parse", "HEAD"), lambda p: _git(p, "commit", "-q", "--amend", "-m", "rewritten"))["git"]
    assert "session_commits" not in g
