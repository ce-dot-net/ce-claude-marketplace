"""Release gate for the mod (DESIGN §13.1): `claude plugin validate plugins/ace --strict` is clean and
names the mod's hooks. The mod suite itself (`claude plugin test plugins/ace`) is its own CI step and is
not started from here: a Python run that starts it puts a dozen workers on top of its own.
Skips when the `claude` binary is missing (CI without Claude Code)."""
import shutil
import subprocess

import pytest

import mod_reference as R

CLAUDE = shutil.which("claude")
pytestmark = pytest.mark.skipif(not CLAUDE, reason="claude binary not installed")
MOD_HOOKS = ["session.start", "prompt.submit", "agent.spawn", "tool.call", "turn.start", "turn.complete",
             "session.end", "classic.UserPromptSubmit", "classic.Stop", "classic.SubagentStop"]


def _run(*args):
    # the 300 s limit tore down a green-but-slow suite on a host at load 100+ (the suite takes ~1 min idle): it is no assertion about
    # speed, only a hang guard, so it is generous. 8.4.20: 900 s (~15x the idle minute) stays below the 30-minute CI step limit
    return subprocess.run([CLAUDE, "plugin", *args], capture_output=True, text=True, timeout=900, cwd=str(R.REPO))


def test_validate_strict_is_clean_and_lists_the_mod_hooks():
    p = _run("validate", str(R.PLUGIN), "--strict")
    out = p.stdout + p.stderr
    assert p.returncode == 0, out[-3000:]
    assert "mod/hooks.json" in out, out[-3000:]
    line = next((l for l in out.splitlines() if "./register.ts hooks:" in l), "")
    for hook in MOD_HOOKS:
        assert hook in line, "validate does not see %s: %s" % (hook, line)
    assert "env reads:" in out and "CLAUDE_PLUGIN_DATA" not in next(
        (l for l in out.splitlines() if "env reads:" in l), ""), "F1: never read CLAUDE_PLUGIN_DATA"
