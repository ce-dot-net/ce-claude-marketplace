#!/usr/bin/env python3
"""The client name every request of this plugin carries starts with "claude-code-plugin/" followed by the plugin's version.
A server may read that prefix to tell this client from others, so the three places that build it are pinned here:
the node engine's header (engine/resolve.js clientHeaders), the mod's session value that the command-line path exports
as ACE_CLIENT_ID (mod/io/state.ts), and the Python helper (shared-hooks/utils/ace_env.py)."""
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

PLUGIN = Path(__file__).resolve().parent.parent / "plugins" / "ace"
PREFIX = "claude-code-plugin/"
VERSION = json.loads((PLUGIN / ".claude-plugin" / "plugin.json").read_text())["version"]


def test_the_version_is_a_plain_version():
    assert re.fullmatch(r"\d+\.\d+\.\d+", VERSION)


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_engine_header_starts_with_the_prefix_and_carries_the_version():
    out = subprocess.run(
        ["node", "-e", "process.stdout.write(JSON.stringify(require(process.argv[1]).clientHeaders()))",
         str(PLUGIN / "engine" / "resolve.js")], capture_output=True, text=True, timeout=30)
    assert out.returncode == 0, out.stderr
    assert json.loads(out.stdout) == {"X-ACE-Client": PREFIX + VERSION}


def test_mod_session_value_is_built_from_the_prefix_and_the_manifest_version():
    src = (PLUGIN / "mod" / "io" / "state.ts").read_text()
    assert "clientId: `" + PREFIX + "${manifest?.version ?? '0.0.0'}`" in src
    # the command-line path exports exactly that value
    assert "ACE_CLIENT_ID: s.clientId" in (PLUGIN / "mod" / "io" / "spawn.ts").read_text()


def test_python_helper_value_starts_with_the_prefix_and_carries_the_version():
    sys.path.insert(0, str(PLUGIN / "shared-hooks" / "utils"))
    try:
        import ace_env
        assert ace_env.client_id() == PREFIX + VERSION
    finally:
        sys.path.pop(0)
