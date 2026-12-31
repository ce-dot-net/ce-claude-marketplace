#!/usr/bin/env python3
"""Round 3d RED: text + repo-tooling parts of DESIGN §15, §16 (P5, P6, P9, P11), §18, §19, §20, §23."""
import json
import re
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parent.parent
PLUGIN = REPO / "plugins" / "ace"
COMMANDS = PLUGIN / "commands"
DOCTOR = COMMANDS / "ace-doctor.md"
INSTALL = COMMANDS / "ace-install-cli.md"
GRAPH = COMMANDS / "ace-graph.md"
CLEANUP = COMMANDS / "ace-cleanup.md"
README = PLUGIN / "README.md"
ADR = PLUGIN / "docs" / "technical" / "ADR-001-language.md"
CHANGELOG = PLUGIN / "CHANGELOG.md"
RM = REPO / ".claude" / "agents" / "release-manager.md"
WATCH = REPO / ".github" / "workflows" / "ace-cli-watch.yml"
TESTS_YML = REPO / ".github" / "workflows" / "tests.yml"


def _changelog_800():
    m = re.search(r"^## \[8\.0\.0\][^\n]*\n(.*?)(?=^## \[)", CHANGELOG.read_text(), re.S | re.M)
    assert m
    return m.group(1)


# ── §19 /ace:ace-install-cli: short repair command ──────────────────────────────────────









# ── §20.3 C4 docs (the npm install -g hints are in test_docs_no_stale_mechanics.py) ─────

def test_c4_docs_are_marked_historical():
    """§20.3: C4-Documentation/ describes the v7 layout and wrongly says SessionStart auto-installs."""
    missing = [p.name for p in sorted((REPO / "C4-Documentation").glob("*.md"))
               if not re.search(r"historical|v7 layout", "\n".join(p.read_text(errors="replace").splitlines()[:8]), re.I)]
    assert missing == []


# ── §15 / §18 / §23 doctor: one screen a remote user can paste back ─────────────────────













# ── P6 floor text ───────────────────────────────────────────────────────────────────────



def test_ci_validates_with_the_pinned_version():
    # 8.4.1: CI pins the tested Claude Code (2.1.332); the manifest floor (>= 2.1.311) is unchanged
    assert "claude-code@2.1.332" in TESTS_YML.read_text()


def test_ci_floor_job_validates_and_tests_the_mod_on_the_floor():
    """8.4.2: a separate ubuntu job runs validate --strict and the mod tests on the manifest floor (2.1.311), next to 2.1.332."""
    t = TESTS_YML.read_text()
    assert "claude-code@2.1.311" in t and "claude-code@2.1.332" in t
    floor = t[t.index("\n  floor:"):]
    assert "runs-on: ubuntu-latest" in floor and 'python-version: "3.15"' in floor
    assert floor.index("claude-code@2.1.311") < floor.index("claude plugin validate plugins/ace --strict") < floor.index("claude plugin test plugins/ace")
    assert "claude-code@2.1.332" not in floor


def test_troubleshooting_documents_old_cc_behavior():
    """§15: what an older CC does with entries it does not know, and that ACE pauses itself."""
    t = (PLUGIN / "docs" / "guides" / "TROUBLESHOOTING.md").read_text()
    assert re.search(r"older Claude Code", t, re.I) and "paused" in t


# ── P11 text ────────────────────────────────────────────────────────────────────────────



def test_adr_user_prompt_expansion_evaluated_not_deferred():
    t = ADR.read_text()
    assert "- `UserPromptExpansion` for matching slash-command names." not in t
    assert re.search(r"UserPromptExpansion.*not useful", t)


def test_adr_async_rewake_rejected():
    assert re.search(r"asyncRewake.*(?:rejected|wakes the model)", ADR.read_text())




def test_adr_render_variant_reaches_the_server():
    assert re.search(r"render_variant[^\n]*(?:reaches|forwarded)", ADR.read_text())


def test_adr_effort_is_stored_not_evaluated():
    # round 6: server inventory (types.py:354): stored, not evaluated (the old "dropped server-side" was wrong)
    # next version: the mod no longer sends them; the ADR keeps the history and says so
    t = ADR.read_text()
    assert re.search(r"effort_(?:level|weight)[^\n]*stored them without evaluating[^\n]*no longer sent", t)
    assert not re.search(r"effort_(?:level|weight)[^\n]*dropped server-side", t)


def test_adr_states_ace_cli_4_1_2_flag_complete_and_section_23():
    t = ADR.read_text()
    assert re.search(r"4\.1\.2[^\n]*flag-complete", t)
    assert "package-lock.json" in t


def test_changelog_never_claims_client_id_attribution():
    assert not re.search(r"ACE_CLIENT_ID[^\n]*(?:attribut|identif)", _changelog_800().replace("never reaches", ""))


@pytest.mark.parametrize("needle", [
    "2.1.311",                     # P6
    "package-lock.json",           # §23 delivery
    "/ace:ace-install-cli",        # §19
    "SubagentHandback",            # P1
    "learn_deferred",              # P2 + accepted edge
    "parent_agent_id",             # P3
    "fork",                        # P7
    "Windows",                     # P11
])
def test_changelog_8_0_0_mentions(needle):
    assert needle in _changelog_800(), needle


def test_changelog_drops_the_parent_agent_id_accepted_loss():
    losses = _changelog_800().split("### Accepted losses", 1)[-1]
    assert "parent_agent_id" not in losses


def test_changelog_states_deferral_accepted_edge():
    losses = _changelog_800().split("### Accepted losses", 1)[-1]
    assert re.search(r"new human prompt[^\n]*(?:notification|deferred)", losses, re.I)


# ── §23 (b) ace-cli-watch workflow ──────────────────────────────────────────────────────

def _watch():
    assert WATCH.is_file(), "no .github/workflows/ace-cli-watch.yml"
    return WATCH.read_text()


def test_watch_is_daily():
    assert re.search(r"schedule:\s*\n\s*- cron:", _watch()) and "workflow_dispatch" in _watch()


def test_watch_compares_npm_with_the_pin():
    t = _watch()
    assert "npm view @ace-sdk/cli version" in t and "plugins/ace/package.json" in t


def test_watch_regenerates_the_lock_with_ignore_scripts():
    assert "npm install --package-lock-only --ignore-scripts" in _watch()


def test_watch_runs_suite_and_contract_test_against_the_new_pin():
    t = _watch()
    assert "npm ci --ignore-scripts" in t
    assert "test_cli_contract" in t or re.search(r"pytest tests\b", t)


def test_watch_opens_one_pr_never_merges():
    t = _watch()
    assert "pull-requests: write" in t and "contents: write" in t
    assert "gh pr create" in t or "create-pull-request" in t
    assert "GITHUB_TOKEN" in t or "github.token" in t
    assert "gh pr list" in t or "create-pull-request" in t, "one PR: no duplicate per day"
    for bad in ("--auto", "gh pr merge", "automerge", "auto-merge"):
        assert bad not in t, bad


def test_watch_uses_no_other_secret():
    assert set(re.findall(r"secrets\.(\w+)", _watch())) <= {"GITHUB_TOKEN"}


def _jobs():
    t = _watch()
    head, rest = t.split("\n  test:\n", 1)
    test_job, pr_job = rest.split("\n  pr:\n", 1)
    return head, test_job, pr_job


def test_watch_failing_tests_are_not_reported_as_success():
    """`a | tee f || RC=1` only sees tee's status under bash -e (GitHub's default shell): needs pipefail."""
    _h, test_job, _pr = _jobs()
    step = test_job.split("name: Suite and contract test", 1)[1].split("- name:", 1)[0]
    assert re.search(r"^\s+shell: bash\b", step, re.M) or "set -o pipefail" in step
    assert "continue-on-error: true" in step and "RC=1" in step


def test_watch_pr_body_shows_suite_and_contract_tails():
    _h, _t, pr_job = _jobs()
    assert "contract.txt" in pr_job and "suite.txt" in pr_job


def test_watch_package_code_never_runs_next_to_a_write_token():
    head, test_job, pr_job = _jobs()
    assert re.search(r"^permissions:\s*\n\s+contents: read\s*$", head, re.M), "workflow default is read-only"
    assert "contents: write" not in head + test_job and "pull-requests: write" not in head + test_job
    assert "persist-credentials: false" in test_job
    assert "GH_TOKEN" not in test_job.split("- name: One PR per version", 1)[0], "no token before the one read step"
    suite = test_job.split("name: Suite and contract test", 1)[1]
    assert "GH_TOKEN" not in suite
    assert "contents: write" in pr_job and "pull-requests: write" in pr_job
    for cmd in ("npm ci", "npm install", "npm rebuild", "npx ", "node -", "pytest", "python3 -", "python -m"):
        assert cmd not in pr_job, "the write job executes no package or repo test code: " + cmd
    assert "git diff" in test_job and "bump.patch" in test_job
    assert "git apply" in pr_job


def test_watch_survives_a_branch_without_a_pr_and_names_the_repo_setting():
    _h, _t, pr_job = _jobs()
    assert "git ls-remote" in pr_job and "--head" in pr_job
    assert "Allow GitHub Actions to create and approve pull requests" in _watch()


def _newer():
    import importlib.util
    spec = importlib.util.spec_from_file_location("ace_cli_newer", REPO / ".github" / "scripts" / "ace_cli_newer.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m.newer


@pytest.mark.parametrize("latest,pin,want", [
    ("4.2.3", "4.2.2", True), ("4.3.0", "4.2.2", True), ("5.0.0", "4.2.2", True), ("4.10.0", "4.9.0", True),
    ("4.2.2", "4.2.2", False), ("4.1.9", "4.2.2", False), ("3.9.9", "4.2.2", False),
    ("4.2.1", "4.2.2", False), ("4.3.0-beta.1", "4.2.2", False), ("", "4.2.2", False), ("latest", "4.2.2", False),
])
def test_watch_version_compare(latest, pin, want):
    assert _newer()(latest, pin) is want


def test_watch_uses_the_compare_script():
    assert "ace_cli_newer.py" in _watch()


# ── §23 (a)/(c), §18 CI ─────────────────────────────────────────────────────────────────

def test_ci_installs_the_pinned_cli_so_the_contract_test_runs():
    t = TESTS_YML.read_text()
    assert "npm ci --ignore-scripts" in t and "plugins/ace" in t


def test_ci_rebuilds_sqlite_so_the_pinned_contract_case_runs():
    assert "npm rebuild better-sqlite3" in TESTS_YML.read_text()


def test_ci_setup_node_comes_before_the_suite():
    t = TESTS_YML.read_text()
    assert t.index("setup-node") < t.index("rstest tests")


def test_ci_runs_on_the_release_branch():
    assert "v8-modernize" in TESTS_YML.read_text()


def test_release_manager_pin_rule():
    t = RM.read_text()
    assert "package-lock" in t and "test_cli_contract" in t
    assert re.search(r"pin bump.*plugin version bump|plugin version bump.*pin", t, re.S)
    assert re.search(r"Requires[^\n]*package\.json", t)


def test_docs_describe_section_23_delivery():
    t = (PLUGIN / "docs" / "technical" / "ARCHITECTURE.md").read_text()
    assert "node_modules/@ace-sdk/cli" in t and "package-lock.json" in t


def test_plugin_root_gitignore_keeps_node_modules_out():
    root_ignore = (REPO / ".gitignore").read_text()
    assert "node_modules/" in root_ignore
