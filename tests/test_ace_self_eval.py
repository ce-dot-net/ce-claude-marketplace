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








class TestStatuslineReadsReview:
    """Statusline reads evaluation result."""

    def test_reads_review_file(self):
        content = STATUSLINE.read_text()
        assert 'ace-review-result.json' in content

    def test_shows_quality_pct(self):
        content = STATUSLINE.read_text()
        assert 'quality_pct' in content


