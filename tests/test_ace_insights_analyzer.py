#!/usr/bin/env python3
"""
TDD RED Phase: Tests for ACE Insights Analyzer.

Tests the session-level analysis module at:
  plugins/ace/shared-hooks/utils/ace_insights_analyzer.py

The module analyses ACE relevance data logged to:
  .claude/data/logs/ace-relevance.jsonl

Three event types are logged:
  - search   (UserPromptSubmit hook)
  - domain_shift (PreToolUse hook)
  - execution (Stop hook)

Functions under test:
  1. analyze_sessions(entries, hours=24) -> dict
  2. calculate_helpfulness(entries) -> dict
  3. get_top_patterns(entries, limit=10) -> list
  4. calculate_trends(entries, current_hours=24, previous_hours=24) -> dict
  5. format_insights_report(sessions, helpfulness, top_patterns, trends) -> str

Run with: pytest tests/test_ace_insights_analyzer.py -v
"""
from __future__ import annotations

import sys
from pathlib import Path


# ---------------------------------------------------------------------------
# Path setup -- the utils directory has no __init__.py
# ---------------------------------------------------------------------------
PROJECT_ROOT = Path(__file__).parent.parent
sys.path.insert(0, str(PROJECT_ROOT / "plugins" / "ace" / "shared-hooks"))
sys.path.insert(0, str(PROJECT_ROOT / "plugins" / "ace" / "shared-hooks" / "utils"))




# =========================================================================
# Fixtures -- realistic JSONL entries matching ACERelevanceLogger output
# =========================================================================


# -- Previous-period fixtures (for trend tests) --


# =========================================================================
# 1. analyze_sessions() tests
# =========================================================================


# =========================================================================
# 2. calculate_helpfulness() tests
# =========================================================================


# =========================================================================
# 3. get_top_patterns() tests
# =========================================================================


# =========================================================================
# 4. calculate_trends() tests
# =========================================================================


# =========================================================================
# 5. format_insights_report() tests
# =========================================================================


# =========================================================================
# 6. format_insights_html() tests
# =========================================================================


# =========================================================================
# TestAgentType -- agent_type field in sessions and HTML
# =========================================================================


# =========================================================================
# TestAgentTypeEdgeCases -- additional coverage for agent_type
# =========================================================================


# =========================================================================
# TestLoggerAgentType -- unit tests for ACERelevanceLogger agent_type
# =========================================================================

class TestLoggerAgentType:
    """Unit tests for ACERelevanceLogger writing agent_type to JSONL."""

    def test_log_search_metrics_includes_agent_type(self, tmp_path):
        """log_search_metrics() must write agent_type to the JSONL entry."""
        import json
        sys.path.insert(0, str(Path(__file__).parent.parent / "plugins" / "ace" / "shared-hooks" / "utils"))
        from ace_relevance_logger import ACERelevanceLogger

        logger = ACERelevanceLogger(log_dir=str(tmp_path))
        logger.log_search_metrics(
            hook="UserPromptSubmit",
            session_id="ses-logger-001",
            user_prompt="Test prompt",
            search_query="test",
            patterns_returned=[{"id": "ctx-1"}],
            patterns_injected=[{"id": "ctx-1", "confidence": 0.8}],
            domains=["test"],
            agent_type="tdd",
        )

        log_file = tmp_path / "ace-relevance.jsonl"
        assert log_file.exists(), "Log file should be created"
        entry = json.loads(log_file.read_text().strip())
        assert entry["agent_type"] == "tdd"

    def test_log_search_metrics_agent_type_defaults_to_main(self, tmp_path):
        """log_search_metrics() with agent_type=None writes 'main'."""
        import json
        from ace_relevance_logger import ACERelevanceLogger

        logger = ACERelevanceLogger(log_dir=str(tmp_path))
        logger.log_search_metrics(
            hook="UserPromptSubmit",
            session_id="ses-logger-002",
            user_prompt="Test",
            search_query="test",
            patterns_returned=[],
            patterns_injected=[],
            domains=[],
            agent_type=None,
        )

        entry = json.loads((tmp_path / "ace-relevance.jsonl").read_text().strip())
        assert entry["agent_type"] == "main"

    def test_log_execution_metrics_includes_agent_type(self, tmp_path):
        """log_execution_metrics() must write agent_type to the JSONL entry."""
        import json
        from ace_relevance_logger import ACERelevanceLogger

        logger = ACERelevanceLogger(log_dir=str(tmp_path))
        logger.log_execution_metrics(
            session_id="ses-logger-003",
            patterns_used=["ctx-1", "ctx-2"],
            tools_executed=10,
            state_changing_tools=5,
            success=True,
            execution_time_seconds=25.0,
            learning_sent=True,
            agent_type="coder",
        )

        entry = json.loads((tmp_path / "ace-relevance.jsonl").read_text().strip())
        assert entry["agent_type"] == "coder"

    def test_log_execution_metrics_agent_type_defaults_to_main(self, tmp_path):
        """log_execution_metrics() with no agent_type writes 'main'."""
        import json
        from ace_relevance_logger import ACERelevanceLogger

        logger = ACERelevanceLogger(log_dir=str(tmp_path))
        logger.log_execution_metrics(
            session_id="ses-logger-004",
            patterns_used=[],
            tools_executed=3,
            state_changing_tools=1,
            success=False,
            execution_time_seconds=5.0,
            learning_sent=False,
            # agent_type not passed -- should default
        )

        entry = json.loads((tmp_path / "ace-relevance.jsonl").read_text().strip())
        assert entry["agent_type"] == "main"

    def test_log_search_metrics_empty_string_agent_type_becomes_main(self, tmp_path):
        """log_search_metrics() with agent_type='' writes 'main' (falsy default)."""
        import json
        from ace_relevance_logger import ACERelevanceLogger

        logger = ACERelevanceLogger(log_dir=str(tmp_path))
        logger.log_search_metrics(
            hook="UserPromptSubmit",
            session_id="ses-logger-005",
            user_prompt="Test",
            search_query="test",
            patterns_returned=[],
            patterns_injected=[],
            domains=[],
            agent_type="",
        )

        entry = json.loads((tmp_path / "ace-relevance.jsonl").read_text().strip())
        assert entry["agent_type"] == "main"


# =========================================================================
# TestAceInsightsCommand -- command markdown format validation
# =========================================================================


# =========================================================================
# BUG FIX TESTS: Duration formatting, patterns_used aggregation
# =========================================================================
# These tests were added after analyzing raw JSONL data from the production
# ace-relevance.jsonl log. The analysis revealed:
#
# BUG A: Duration formatting only uses m/s, never hours or days.
#        A session spanning 33 days shows as "47350m 39s" instead of "32d 21h".
#
# BUG B: patterns_used takes only the LAST execution event's count,
#        ignoring all prior executions in the same session.
#        A session with 18 execution events (some with patterns_used_count=40)
#        shows "0 used" because the last event happened to have 0.
# =========================================================================


# =========================================================================
# TestDeduplicateEvents -- Step 1: Remove near-duplicate execution events
# =========================================================================


# =========================================================================
# TestExtractPatternNames -- Step 2: Build pattern_id → name mapping
# =========================================================================


# =========================================================================
# TestSplitIntoTasks -- Step 3: Time-gap task splitting
# =========================================================================


# =========================================================================
# TestGetTopPatternsWithNames -- Step 4: pattern_name field
# =========================================================================


# =========================================================================
# TestFormatInsightsHtmlV2 -- Step 5: New task-based HTML layout
# =========================================================================


# =========================================================================
# TestComputeAceEngagement -- Per-task ACE engagement scoring
# =========================================================================


# =========================================================================
# TestAceCoverage -- Meaningful helpfulness: ACE context vs no context
# =========================================================================


# =========================================================================
# TestDailyBreakdown -- Daily task summary in v2 report
# =========================================================================


# =========================================================================
# TestRecentTasksLimit -- Only show most recent tasks
# =========================================================================


# =====================================================================
# TestExtractTaskDataForEvaluation  (8 tests)
# =====================================================================


# =========================================================================
# TestGenerateEvaluatedHtml -- LLM-evaluated HTML report
# =========================================================================


# ---------------------------------------------------------------------------
# ACE Status Command – jq template field validation (Issue: flat vs nested)
# ---------------------------------------------------------------------------
