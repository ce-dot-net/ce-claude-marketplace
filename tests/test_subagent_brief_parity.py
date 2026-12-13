"""The two learn chains send the SAME task text for the same sub-agent brief. Shared fixture tests-fixtures/subagent-brief/parity.json
(a 3,000-character brief with a made-up password near character 1,800, and the expected task). The mod side (state.user_prompt ->
buildTrace task) is asserted against the same `task` in plugins/ace/mod/tests/agent_brief.test.ts (redaction cells); here the Python
chain's STEP 1 (ace_after_task.py: get_first_user_prompt_from_transcript -> redact -> 'User request: ' + cap_text) on a sub-agent
transcript whose first user message is the brief. The known difference classes are pinned below, one test each."""
import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / 'plugins/ace/shared-hooks'))
sys.path.insert(0, str(REPO / 'plugins/ace/shared-hooks/utils'))

import ace_after_task as at  # noqa: E402
from redact import redact  # noqa: E402

FIX = json.loads((REPO / 'tests-fixtures/subagent-brief/parity.json').read_text())
WRAPPER = REPO / 'plugins/ace/mod/tests/fixtures/brief_parity.ts'
MARKER = 'The computed task text follows:'


def transcript(tmp_path, first):
    p = tmp_path / 'agent.jsonl'
    rows = [{'type': 'user', 'isSidechain': True, 'message': {'role': 'user', 'content': first}},
            {'type': 'assistant', 'message': {'role': 'assistant', 'content': [{'type': 'text', 'text': 'working on it'}]}}]
    p.write_text(''.join(json.dumps(r) + '\n' for r in rows))
    return str(p)


def python_task(path):
    own = at.get_first_user_prompt_from_transcript(path)
    return 'User request: ' + at.cap_text('task', redact(own))


def test_wrapper_is_in_sync_with_the_fixture():
    t = WRAPPER.read_text()
    assert t.split('\n', 1)[1] == 'export default ' + json.dumps(FIX, ensure_ascii=False) + '\n'


def test_fixture_brief_shape():
    b = FIX['brief']
    assert len(b) == 3000 and b.index(FIX['secret']) == FIX['secret_at'] and 1700 < FIX['secret_at'] < 1900
    assert FIX['secret'] not in FIX['task'] and FIX['task'] == 'User request: ' + redact(b)


def test_same_task_text_byte_for_byte_without_a_secret(tmp_path):
    # mod side: agent_brief.test.ts sends task_clean for brief_clean
    assert python_task(transcript(tmp_path, FIX['brief_clean'])) == FIX['task_clean'] == 'User request: ' + FIX['brief_clean']


def test_with_the_password_both_are_secret_free_and_differ_only_by_one_more_redaction_pass(tmp_path):
    # difference class: the mod redacts the brief when it stores it and again when it builds the trace (8.4.8 does the same for the
    # main prompt); the Python transcript path redacts once. A password line redacts a bounded tail after the value, so the second
    # pass removes more text. Not fixable without changing the redaction or the send path; both texts are free of the secret.
    got = python_task(transcript(tmp_path, FIX['brief']))
    assert got == FIX['task'] and FIX['secret'] not in got and FIX['secret'] not in FIX['mod_task']
    assert FIX['mod_task'] == 'User request: ' + redact(got[len('User request: '):]) != got
    assert len(FIX['mod_task']) < len(got)


def test_same_task_text_from_a_text_block_list(tmp_path):
    assert python_task(transcript(tmp_path, [{'type': 'text', 'text': FIX['brief_clean']}])) == FIX['task_clean']


def test_system_reminder_blocks_are_stripped_so_the_texts_match(tmp_path):
    # Claude Code adds them to the transcript, not to the agent.spawn prompt the mod stores: stripping them restores parity
    first = '<system-reminder>project notes</system-reminder>\n' + FIX['brief_clean'] + '\n<system-reminder>more</system-reminder>'
    assert python_task(transcript(tmp_path, first)) == FIX['task_clean']


def test_python_fallback_on_the_stored_task_matches_the_mod_exactly():
    # no own transcript prompt: the Python chain uses the stored user_prompt, which the mod now writes whole (redacted on write);
    # redacted again for the trace, exactly as the mod does
    stored = redact(FIX['brief'])
    assert 'User request: ' + at.cap_text('task', redact(stored.strip())) == FIX['mod_task']


def test_difference_workflow_preamble_is_kept_by_the_python_transcript_path(tmp_path):
    # the mod drops everything up to the workflow marker; the Python chain reads the agent's first message as it is
    pre = 'You are one agent of a workflow. Keep to the plan and report back.\n' + MARKER + '\n'
    got = python_task(transcript(tmp_path, pre + FIX['brief_clean']))
    assert got != FIX['task_clean'] and got == 'User request: ' + pre + FIX['brief_clean']


def test_difference_injected_patterns_block_makes_python_skip_the_sub_agent_as_trivial(tmp_path):
    # the agent's first message is the rewritten prompt (brief + the lessons block the spawn appended); in the Python transcript path
    # that block matches the unanchored 'ace-patterns' trivial rule, so the Python chain skips such a sub-agent and never sends a task
    # for it (unchanged since 8.4.8). The mod stores the brief only and learns it.
    block = '<ace-patterns-subagent shown="1" of="1" agent-type="general-purpose">\n{}\n</ace-patterns-subagent>'
    own = at.get_first_user_prompt_from_transcript(transcript(tmp_path, FIX['brief_clean'] + '\n\n' + block))
    assert own.endswith('</ace-patterns-subagent>')
    assert at.is_trivial_task(own) and not at.is_trivial_task(FIX['brief_clean'])
