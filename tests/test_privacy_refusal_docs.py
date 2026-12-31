"""The privacy text says what is true per kind of refusal (measured on 8.4.30 with full steps on; lib/refused.ts since).

A refusal by another plugin's function hook (its tool.call `deny`, or its tool.check verdict), a call a person declined
in the permission dialog (Claude Code's own fixed sentences, the stored `User rejected tool use`), and a call refused by
a party ACE cannot name send no input, output or reason, for every server. An ask nobody approved otherwise is a failed
step with its redacted text, marked `ask_unapproved` and counted as denied only with the server word.
A PreToolUse command hook, a settings deny rule, the auto-mode check and Claude Code's own block reach the mod as a
tool error: a step that carries the redacted text, marked with `refused_by` and counted as denied only when the server
announces that word. The README must not promise more than that.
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


ACTION_PRIVACY = ("with full steps on, the search while an action runs, for the next steps sends the redacted command, up to 400 characters; "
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
    return " ".join(README.split("- **The search while an action runs, for the next steps**", 1)[1].split("\n- **", 1)[0].split())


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


def _flat(doc):
    return " ".join(doc.split())


def test_readme_keeps_the_published_plugin_deny_sentence():
    assert ("A call refused by another plugin's function hook (its `tool.call` deny, with ACE's hook outside it) sends none "
            "of its input or output and not the reason: the step says `Denied <tool>` / `Error: denied`.") in _flat(README)


def test_readme_names_the_refusals_that_send_no_text_for_every_server():
    flat = _flat(README)
    assert "another plugin's function hook refuses the call at its permission check (`tool.check`)" in flat
    assert ("For every server, a call that a person declined in the permission dialog, when Claude Code reports the decline "
            "as an error with one of these signs, or that was refused by a party ACE cannot name, sends no input, output or "
            "reason either") in flat
    assert "Claude Code asked about and that was not approved" not in flat
    assert "an auto-mode check that gave no verdict" not in flat


def test_docs_say_how_a_persons_decline_is_recognised_and_what_an_unapproved_ask_sends():
    flat = _flat(README)
    signs = ("The signs, each found within the first 400 characters of the text: Claude Code's fixed refusal sentences, its "
             "stored result for a declined call (`User rejected tool use`), and the words `the user said:` (checked for Claude "
             "Code 2.1.311 and 2.1.358).")
    price = ("The price: a failed command whose own error text begins with one of these signs within its first 400 characters "
             "is sent without text too.")
    unapproved = ("An ask that nobody approved otherwise (for example in a session where nobody can be asked) is sent as before: "
                  "a failed step with the command and Claude Code's redacted text;")
    arch = _flat(ARCH)
    for doc in (flat, arch):
        for sentence in (signs, price, unapproved):
            assert sentence in doc, sentence
        assert "at the start of the text" not in doc
        assert "(a session without a person, a safety check)" not in doc
        assert "when Claude Code reports the decline as an error with one of these signs" in doc
    assert "only with `refused_by` announced it is marked `ask_unapproved` and counted as denied." in flat
    assert "marked `ask_unapproved` and counted as denied" in arch


def test_readme_and_architecture_put_the_marker_behind_the_server_word():
    flat = _flat(README)
    assert "Only when the server announces `refused_by`, such a step is also marked with who refused" in flat
    assert "counted as denied, not failed" in flat
    assert "A command that was allowed or approved and then failed stays a failed step with its text." in flat
    arch = _flat(ARCH)
    assert "only when the server announces `refused_by` it is a denied step with that text and `refused_by`" in arch
    assert "a `tool.check` deny that names a plugin, a call a person declined in the permission dialog" in arch
    assert "a call asked about and not approved" not in arch


def test_readme_states_the_limit_of_the_ran_and_failed_rule():
    flat = _flat(README)
    assert ("Where Claude Code does not report that the command ran before the call ends, a failure after a question that "
            "is not a person's decline is sent as a failed step with its text, as before.") in flat
    assert "a failure after a question is sent without text (the safe side)" not in flat


def test_readme_and_architecture_say_the_search_during_work_runs_before_the_decision():
    flat = _flat(README)
    assert ("The query is sent when the step starts, before Claude Code decides whether the command may run, so a command that "
            "is then refused, or that you decline, has still been sent as that redacted query (or, with full steps off, as its first word).") in flat
    assert ("This is about the step in the task trace: the search while an action runs, for the next steps, where the server offers it, has sent its query "
            "before that decision (see that bullet).") in flat
    assert ("starts before `next(e)`, so before the permission decision: a command that is then refused or declined has still been "
            "sent as its redacted query (with full steps off, as its first word).") in _flat(ARCH)
