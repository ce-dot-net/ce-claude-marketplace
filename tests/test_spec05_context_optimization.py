#!/usr/bin/env python3
"""TDD RED: spec-05 Phase 1 — Context Injection Optimization.

Tests for:
  A1: Skip empty injection when pattern_count == 0
  A2: Strip internal metadata fields from patterns before injection
  A3: Compact JSON (no indent)
  B1: sessionTitle in UserPromptSubmit hookSpecificOutput
  B3: refreshInterval in statusline setup
  A5: Log pattern content (truncated) in top_patterns
"""

import re
from pathlib import Path


PLUGIN_ROOT = Path(__file__).parent.parent / 'plugins' / 'ace'
BEFORE_TASK = PLUGIN_ROOT / 'shared-hooks' / 'ace_before_task.py'
RELEVANCE_LOGGER = PLUGIN_ROOT / 'shared-hooks' / 'utils' / 'ace_relevance_logger.py'
STATUSLINE_SETUP = PLUGIN_ROOT / 'commands' / 'ace-statusline-setup.md'

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _read_source(path: Path) -> str:
    """Read a source file and return its text."""
    assert path.exists(), f"Source file not found: {path}"
    return path.read_text()


# Fields that MUST be stripped before injection (internal / server-only metadata)
FIELDS_TO_STRIP = {
    'created_at', 'updated_at', 'last_used', 'impressions',
    'retrieval_count', 'source',
    'source_project_id', 'source_project_name', 'local_helpful',
    'local_harmful', 'match_factors', 'observations', 'name',
}

# Fields that MUST survive stripping (essential for Claude context)
# root_cause and error_context are conditionally kept (only when non-empty)
FIELDS_TO_KEEP = {
    'id', 'domain', 'content', 'confidence', 'helpful', 'harmful',
    'section', 'evidence', 'root_cause', 'error_context',
}


# ===========================================================================
# A1: Skip empty injection when count == 0
# ===========================================================================


# ===========================================================================
# A2: Strip internal metadata from patterns before injection
# ===========================================================================


# ===========================================================================
# A3: Compact JSON (no indent)
# ===========================================================================


# ===========================================================================
# B1: sessionTitle in UserPromptSubmit output
# ===========================================================================


# ===========================================================================
# B3: refreshInterval in statusline setup
# ===========================================================================

class TestRefreshInterval:
    """The statusline setup command should configure refreshInterval
    in the statusLine settings."""

    def test_refresh_interval_in_statusline_setup(self):
        """ace-statusline-setup.md should mention refreshInterval."""
        source = _read_source(STATUSLINE_SETUP)

        has_refresh_interval = 'refreshInterval' in source
        assert has_refresh_interval, (
            "ace-statusline-setup.md should mention 'refreshInterval' "
            "in the statusLine settings configuration."
        )

    def test_refresh_interval_in_jq_config(self):
        """The jq command that writes settings.json should include refreshInterval."""
        source = _read_source(STATUSLINE_SETUP)

        has_refresh_in_jq = bool(
            re.search(r"python3 - ~/.claude/settings.json set.*'refreshInterval': 5", source, re.DOTALL)
        )
        assert has_refresh_in_jq, (
            "The jq command in ace-statusline-setup.md should set "
            "refreshInterval in the statusLine config."
        )


# ===========================================================================
# A5: Log pattern content (truncated) in top_patterns
# ===========================================================================
