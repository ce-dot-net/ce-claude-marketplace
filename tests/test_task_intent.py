#!/usr/bin/env python3
"""
Tests for task_intent handling in run_search() and call sites.

Scope:
  1. run_search(query, ..., task_intent=None)
       - when task_intent is set, --task-intent <value> is appended to the ace-cli cmd
       - when task_intent is None (default), --task-intent is NOT appended
  2. LRU cache key includes task_intent so different intents never share a cache entry
  3. UserPromptSubmit call site (ace_before_task.py) does NOT hardcode task_intent;
     it omits the kwarg (or passes None) so the server classifies intent itself.

The run_search() plumbing still supports task_intent when explicitly passed (used by
callers that have a real intent); the change is only at the hardcoded call-site.
"""

import importlib
import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path
from unittest.mock import MagicMock, call, patch

import pytest

# ---------------------------------------------------------------------------
# Bootstrap paths — mirror the pattern used by test_f080_capture.py
# ---------------------------------------------------------------------------

REPO = Path(__file__).resolve().parent.parent
SHARED = REPO / "plugins" / "ace" / "shared-hooks"
SHARED_UTILS = SHARED / "utils"
PLUGIN_UTILS = REPO / "plugins" / "ace" / "utils"

sys.path.insert(0, str(SHARED_UTILS))
sys.path.insert(0, str(SHARED))
sys.path.insert(0, str(PLUGIN_UTILS))

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

CLI_CMD = "ace-cli"


def _load_ace_cli_module():
    """Load utils/ace_cli.py as an isolated module."""
    spec = importlib.util.spec_from_file_location(
        "ace_cli_issue26",
        str(SHARED_UTILS / "ace_cli.py"),
    )
    mod = importlib.util.module_from_spec(spec)
    # ace_cli.py only imports stdlib + its own utils; safe to exec directly.
    spec.loader.exec_module(mod)
    return mod


def _load_ace_before_task_module():
    """Load ace_before_task.py with heavy network/subprocess deps mocked out."""
    with patch.dict("sys.modules", {
        "ace_cli": MagicMock(),
        "ace_search_cache": MagicMock(),
        "ace_context": MagicMock(),
        "ace_relevance_logger": MagicMock(),
        "ace_event_logger": MagicMock(),
    }):
        spec = importlib.util.spec_from_file_location(
            "ace_before_task_issue26",
            str(SHARED / "ace_before_task.py"),
        )
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
    return mod


# ---------------------------------------------------------------------------
# 1+2. v8 (DESIGN §5 C2): run_search has NO task_intent plumbing and no
# in-process cache; argv is exactly [ace-cli, search, --stdin, --json,
# (--pin-session X)?, (--top-k N)?]. The disk cache key lives in
# tests/test_search_cache_v8.py.
# ---------------------------------------------------------------------------

class TestRunSearchNoTaskIntent:
    def test_run_search_has_no_task_intent_param(self):
        import inspect
        ace_cli = _load_ace_cli_module()
        assert "task_intent" not in inspect.signature(ace_cli.run_search).parameters

    def test_run_search_never_sends_task_intent(self):
        ace_cli = _load_ace_cli_module()
        captured_cmds = []

        def fake_run(cmd, **kwargs):
            captured_cmds.append(list(cmd))
            r = MagicMock()
            r.returncode = 0
            r.stdout = json.dumps({"similar_patterns": [], "count": 0}).encode()
            r.stderr = b""
            return r

        with patch.object(ace_cli.subprocess, "run", side_effect=fake_run):
            ace_cli.run_search("test query", hook_event_name="UserPromptSubmit")
        assert captured_cmds and "--task-intent" not in captured_cmds[0]


# ---------------------------------------------------------------------------
# 3. Call site — ace_before_task.py UserPromptSubmit must NOT hardcode task_intent
# ---------------------------------------------------------------------------

