"""TDD: ACE Fire-and-Forget Self-Evaluation.

Stop hook writes eval request to state file (no blocking, no "error").
Next UserPromptSubmit injects eval request via additionalContext (silent).
Claude evaluates previous task's patterns naturally in its response.
UserPromptSubmit parses ACE_REVIEW from last response and writes review file.
"""
from pathlib import Path

PLUGIN_ROOT = Path(__file__).parent.parent / 'plugins' / 'ace'
SCRIPTS_DIR = PLUGIN_ROOT / 'scripts'
SHARED_HOOKS = PLUGIN_ROOT / 'shared-hooks'
STATUSLINE = SCRIPTS_DIR / 'ace_statusline.sh'
STOP_WRAPPER = SHARED_HOOKS / 'ace_after_task.py'  # v8: Stop logic lives in Python (thin shim wrapper)
BEFORE_TASK = SHARED_HOOKS / 'ace_before_task.py'


class TestStopHookNoBlock:
    """Stop hook must NOT block — no decision:block, no error display."""

    def test_no_decision_block_in_executable_code(self):
        """Must NOT use decision:block (causes 'error' display)."""
        content = STOP_WRAPPER.read_text()
        exec_lines = [l for l in content.splitlines() if l.strip() and not l.strip().startswith('#')]
        exec_content = '\n'.join(exec_lines)
        assert '"block"' not in exec_content, \
            "Stop wrapper must NOT use decision:block"

    def test_stop_writes_eval_request(self):
        """Stop hook must write eval request data to state file for next task."""
        content = STOP_WRAPPER.read_text()
        assert 'ace-eval-request.json' in content, \
            "Stop wrapper must write eval request to ace-eval-request.json"

    def test_eval_request_includes_task_data(self):
        """Eval request must include patterns injected, relevance, domains, tools."""
        content = STOP_WRAPPER.read_text()
        assert any(p in content for p in ['patterns_injected', 'INJECTED', 'injected']), \
            "Eval request must include injection data"






class TestStatuslineReadsReview:
    """Statusline reads evaluation result."""

    def test_reads_review_file(self):
        content = STATUSLINE.read_text()
        assert 'ace-review-result.json' in content

    def test_shows_quality_pct(self):
        content = STATUSLINE.read_text()
        assert 'quality_pct' in content


class TestStateCleanup:
    """State files cleaned properly."""

    def test_sessionstart_cleans_stale_files(self):
        install_cli = SCRIPTS_DIR.parent / 'shared-hooks' / 'ace_install_cli.py'
        content = install_cli.read_text()
        assert 'ace-eval-request' in content or 'ace-review-result' in content

    def test_sessionend_cleans_eval_flag(self):
        # v8 (DESIGN §4): SessionEnd deletes only the session dir; the /tmp eval flag is gone
        sessionend = SCRIPTS_DIR.parent / 'shared-hooks' / 'ace_session_end.py'
        assert 'session_dir' in sessionend.read_text()
