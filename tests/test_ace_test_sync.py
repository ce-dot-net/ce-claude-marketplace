"""
RED tests for the v7.1.5 "command de-stale + insights v15" change set.

Parts covered:
  1. ace-test.md: de-stale to ACE-1.5 / device-code model (mirrors test_ace_doctor_sync.py style)
  2. Part-2: ace_relevance_logger.py and ace_insights_analyzer.py carry v15 fields gracefully
  3. Part-3: 5 commands use env-first .env.ACE_PROJECT_ID // .projectId order
  4. Part-4 (this file IS the guard test)

Run with:
    python3 -m pytest tests/test_ace_test_sync.py -v
"""

import json
from pathlib import Path

# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------

REPO_ROOT = Path(__file__).parent.parent
COMMANDS_DIR = REPO_ROOT / "plugins" / "ace" / "commands"

ACE_TEST_MD = COMMANDS_DIR / "ace-test.md"
ACE_INSIGHTS_MD = COMMANDS_DIR / "ace-insights.md"

SHARED_UTILS = REPO_ROOT / "plugins" / "ace" / "shared-hooks" / "utils"
RELEVANCE_LOGGER_PY = SHARED_UTILS / "ace_relevance_logger.py"
INSIGHTS_ANALYZER_PY = SHARED_UTILS / "ace_insights_analyzer.py"

# Part-3 commands
PART3_COMMANDS = {
    "ace-clear.md": COMMANDS_DIR / "ace-clear.md",
    "ace-delta.md": COMMANDS_DIR / "ace-delta.md",
    "ace-export-patterns.md": COMMANDS_DIR / "ace-export-patterns.md",
    "ace-import-patterns.md": COMMANDS_DIR / "ace-import-patterns.md",
    "ace-learn.md": COMMANDS_DIR / "ace-learn.md",
}


# ===========================================================================
# Part 1 — ace-test.md de-stale assertions
# ===========================================================================


# ===========================================================================
# Part 2 — ace_relevance_logger.py: top_patterns includes v15 fields
# ===========================================================================


class TestRelevanceLoggerV15Fields:
    """top_patterns builder must include cumulative_v15_reward and isAtRisk."""

    def _load_module(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            "ace_relevance_logger", RELEVANCE_LOGGER_PY
        )
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod

    def _build_top_patterns(self, patterns):
        """Call the module's log_search_metrics and return what it would log."""
        import tempfile
        mod = self._load_module()
        with tempfile.TemporaryDirectory() as td:
            logger = mod.ACERelevanceLogger(log_dir=td)
            logger.log_search_metrics(
                hook="UserPromptSubmit",
                session_id="test-session",
                user_prompt="test prompt",
                search_query="test query",
                patterns_returned=patterns,
                patterns_injected=patterns,
                domains=["test"],
            )
            log_file = Path(td) / "ace-relevance.jsonl"
            entry = json.loads(log_file.read_text().strip())
            return entry["top_patterns"]

    def test_top_patterns_includes_cumulative_v15_reward_key(self):
        patterns = [
            {
                "id": "pat-001",
                "confidence": 0.9,
                "helpful": 2,
                "harmful": 0,
                "domain": "testing",
                "section": "strategies",
                "content": "test content",
                "cumulative_v15_reward": 1.5,
                "isAtRisk": False,
                "n_hot_pos": 1,
                "n_hot_neg": 0,
            }
        ]
        top = self._build_top_patterns(patterns)
        assert len(top) == 1
        assert "cumulative_v15_reward" in top[0], (
            "top_patterns entries do not include 'cumulative_v15_reward' — "
            "the v15 reward signal must be logged per pattern."
        )

    def test_top_patterns_includes_isAtRisk_key(self):
        patterns = [
            {
                "id": "pat-002",
                "confidence": 0.8,
                "helpful": 1,
                "harmful": 0,
                "domain": "testing",
                "section": "strategies",
                "content": "test",
                "cumulative_v15_reward": 0.5,
                "isAtRisk": False,
            }
        ]
        top = self._build_top_patterns(patterns)
        assert "isAtRisk" in top[0], (
            "top_patterns entries do not include 'isAtRisk' — "
            "the v15 risk flag must be logged per pattern."
        )

    def test_top_patterns_v15_fields_graceful_when_absent(self):
        """Must not raise KeyError when pattern dict lacks v15 fields (old log entries)."""
        patterns = [
            {
                "id": "pat-003",
                "confidence": 0.7,
                "helpful": 1,
                "harmful": 0,
                "domain": "testing",
                "section": "strategies",
                "content": "legacy pattern without v15 fields",
                # NO cumulative_v15_reward, NO isAtRisk
            }
        ]
        # Must not raise
        top = self._build_top_patterns(patterns)
        assert len(top) == 1
        # cumulative_v15_reward should be None or absent (not crash)
        # The key should still be present (using .get()), value may be None
        assert "cumulative_v15_reward" in top[0], (
            "top_patterns entry is missing 'cumulative_v15_reward' key even when "
            "pattern lacks the field — should be present with a default (e.g. None)."
        )
        assert top[0]["cumulative_v15_reward"] is None, (
            "cumulative_v15_reward should default to None when absent in pattern."
        )

    def test_top_patterns_n_hot_pos_included(self):
        patterns = [
            {
                "id": "pat-004",
                "confidence": 0.85,
                "helpful": 2,
                "harmful": 0,
                "domain": "testing",
                "section": "strategies",
                "content": "test",
                "cumulative_v15_reward": 1.0,
                "isAtRisk": False,
                "n_hot_pos": 3,
                "n_hot_neg": 1,
            }
        ]
        top = self._build_top_patterns(patterns)
        assert "n_hot_pos" in top[0], (
            "top_patterns does not include 'n_hot_pos'."
        )
        assert "n_hot_neg" in top[0], (
            "top_patterns does not include 'n_hot_neg'."
        )


# ===========================================================================
# Part 2 — ace_insights_analyzer.py: extract_task_data_for_evaluation
#           carries v15 fields and is graceful on old entries
# ===========================================================================


# ===========================================================================
# Part 2 — ace-insights.md: Step 2 must instruct evaluator to weight v15
# ===========================================================================


# ===========================================================================
# Part 3 — 5 commands must use env-first .env.ACE_PROJECT_ID // .projectId
# ===========================================================================
