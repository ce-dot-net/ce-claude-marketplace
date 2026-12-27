"""The privacy text says what is true per kind of refusal (measured on 8.4.30 with full steps on).

Only a refusal through the mod's tool.call `deny` (another plugin's function hook) sends no input, output or reason.
A PreToolUse command hook, a settings deny rule, the auto-mode check and Claude Code's own block reach the mod as a
tool error: a failed step that carries the redacted text. The README must not promise more than that.
"""
from pathlib import Path

PLUGIN = Path(__file__).resolve().parent.parent / "plugins" / "ace"
README = (PLUGIN / "README.md").read_text(encoding="utf-8")
ARCH = (PLUGIN / "docs" / "technical" / "ARCHITECTURE.md").read_text(encoding="utf-8")


def test_readme_drops_the_too_broad_promise():
    assert "A denied tool call sends none of its input or output and not the deny reason" not in README
    assert "never as failed steps" not in README


def test_readme_names_each_refusal_kind_as_a_failed_step_with_its_text():
    for kind in ("PreToolUse command hook", "settings deny rule", "auto-mode", "Blocked:"):
        assert kind in README, kind
    assert "another plugin's function hook" in README
    assert "redacted text" in README


def test_readme_says_full_steps_off_sends_no_text():
    assert "no refusal text is sent" in README


def test_architecture_names_the_tool_call_deny_not_every_permission_rule():
    assert "A permission denial is no failed step" not in ARCH
    assert "a step only denied by a permission rule is no failure" not in ARCH
    assert "PreToolUse command hook" in ARCH
