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


ACTION_PRIVACY = ("with full steps on, the search during work sends the redacted command, up to 400 characters; "
                  "with full steps off it sends the command's first word and the beginning of the task text, as before; "
                  "never the rest of the command")


def test_readme_privacy_names_the_command_text_of_the_action_search():
    privacy = README.split("## Privacy", 1)[1].split("\n## ", 1)[0]
    assert ACTION_PRIVACY in " ".join(privacy.split()).lower()


def test_readme_and_architecture_say_what_the_search_during_work_sends():
    for doc in (README, ARCH):
        flat = " ".join(doc.split())
        assert "first 80 characters" not in flat
        assert "never the rest of the command" in flat
        assert "a home-rooted session" in flat
        assert "dot segment" in flat


def test_readme_and_architecture_state_the_trivial_rule():
    for doc in (README, ARCH):
        flat = " ".join(doc.split())
        assert "nothing but one ace command or `/plugin` line is skipped" in flat
        assert "a brief that mentions one is not skipped by this rule" in flat


def _work_bullet():
    return " ".join(README.split("- **The search during work**", 1)[1].split("\n- **", 1)[0].split())


def test_readme_says_the_first_command_is_sent_whether_or_not_the_task_is_learned():
    b = _work_bullet()
    assert "sends the redacted first command of a task whether or not that task is later learned" in b
    for case in ("skipped as trivial", "no substantial work", "parked"):
        assert case in b, case


def test_docs_say_what_the_first_word_is_and_name_every_file_tool():
    for flat in (_work_bullet(), " ".join(ARCH.split())):
        assert "a lowercase program name at the start" in flat
        assert "only the word `run`" in flat
        assert "Read, Edit, Write, MultiEdit, NotebookEdit" in flat
        assert "with full steps on no task text is sent" in flat.lower()
        assert "without a readable account home no file path is sent" in flat
