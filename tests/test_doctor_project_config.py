#!/usr/bin/env python3
"""
TDD Tests for projectId configuration mismatch bugs.

Bug 1: ace-doctor Check 5 reads projectId from the WRONG location.
  - It should read ACE_PROJECT_ID from .claude/settings.json (env var),
    NOT projectId from ~/.config/ace/config.json (global config).
  - The correct jq pattern: '.env.ACE_PROJECT_ID // .projectId // empty'

Bug 2: ace_install_cli.sh SessionStart hook should warn about stale
  projectId in global config (~/.config/ace/config.json).

Run with: pytest tests/test_doctor_project_config.py -v
"""

import re
from pathlib import Path

import pytest

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

PROJECT_ROOT = Path(__file__).parent.parent
DOCTOR_PATH = PROJECT_ROOT / "plugins" / "ace" / "commands" / "ace-doctor.md"
INSTALL_CLI_PATH = PROJECT_ROOT / "plugins" / "ace" / "scripts" / "ace_install_cli.sh"


# ===========================================================================
# Bug 1: ace-doctor Check 5 reads wrong config
# ===========================================================================


