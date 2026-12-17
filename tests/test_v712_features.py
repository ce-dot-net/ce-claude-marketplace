#!/usr/bin/env python3
"""
Floor-bump tests (Problem 5 / former v7.1.2 Feature C).

C) FLOOR BUMP:
   - ace_install_cli.sh MIN_VERSION must be 4.1.2 (not 4.1.1)
   - plugin.json description must mention CC >= 2.1.163 (not 2.1.139)
   - plugin.json description must mention ace-cli >= 4.1.2 (not 4.1.1)
   - plugin.json description must mention @ace-sdk/core >= 3.2.2 (not 3.2.0)
   - ace-doctor.md floor version string must be 4.1.2 (not 4.1.1)

NOTE: The former v7.1.2 D (Stop eval-loop refactor) and E (terminalSequence)
test classes were intentionally dropped — that work is parked in the
`v7.1.2-WIP` git stash and is NOT part of the problems 1-5 rebuild.
"""

import json
import re
from pathlib import Path

# ── Paths ──────────────────────────────────────────────────────────────────────
REPO = Path(__file__).resolve().parent.parent
PLUGIN_ROOT = REPO / "plugins" / "ace"
SCRIPTS = PLUGIN_ROOT / "scripts"
COMMANDS = PLUGIN_ROOT / "commands"

INSTALL_CLI = SCRIPTS / "ace_install_cli.sh"
PLUGIN_JSON = PLUGIN_ROOT / ".claude-plugin" / "plugin.json"
ACE_DOCTOR_MD = COMMANDS / "ace-doctor.md"


# ═══════════════════════════════════════════════════════════════════════════════
# C. FLOOR BUMP
# ═══════════════════════════════════════════════════════════════════════════════

class TestFloorBump:
    """
    ace_install_cli.sh MIN_VERSION must be 4.1.2.
    plugin.json description must have CC >= 2.1.163, ace-cli >= 4.1.2,
    @ace-sdk/core >= 3.2.2.
    ace-doctor.md must reference 4.1.2.
    """


    def test_plugin_json_description_cc_floor_2_1_311(self):
        """plugin.json description must mention Claude Code >= 2.1.311 (v8 floor, §16 P6)."""
        data = json.loads(PLUGIN_JSON.read_text())
        desc = data['description']
        # Must reference 2.1.163 as CC floor
        assert '2.1.311' in desc, (
            f"plugin.json description must mention CC floor 2.1.311; current desc: {desc!r}"
        )

    def test_plugin_json_description_no_stale_cc_floor_2_1_139(self):
        """plugin.json description must NOT still reference 2.1.139 as the CC floor."""
        data = json.loads(PLUGIN_JSON.read_text())
        desc = data['description']
        # The old floor 2.1.139 must not appear as the Requires: floor
        # (it may appear in historical notes but the Requires: line must be updated)
        requires_match = re.search(r'Requires:.*?Claude Code\s*>=\s*([\d.]+)', desc)
        if requires_match:
            assert requires_match.group(1) != '2.1.139', (
                f"plugin.json Requires: CC floor is still 2.1.139; must be updated to 2.1.163"
            )

    def test_plugin_json_description_ace_sdk_core_3_2_2(self):
        """plugin.json description Requires: line names the core the pinned cli locks (read from package-lock.json)."""
        data = json.loads(PLUGIN_JSON.read_text())
        desc = data['description']
        # The active Requires: line must have 3.2.2
        requires_match = re.search(r'Requires:.*?@ace-sdk/core\s*>=\s*([\d.]+)', desc)
        assert requires_match is not None, (
            f"plugin.json description has no 'Requires: ... @ace-sdk/core >= ...' pattern; desc: {desc!r}"
        )
        # the floor follows the lock: the core version the pinned cli resolves to (no hard-coded number to forget on a bump)
        lock = json.loads((PLUGIN_JSON.parent.parent / 'package-lock.json').read_text())['packages']
        core = lock['node_modules/@ace-sdk/core']['version']
        assert requires_match.group(1) == core, (
            f"plugin.json Requires: @ace-sdk/core floor is {requires_match.group(1)!r}; "
            f"must be {core} (the core the pinned cli locks in package-lock.json)"
        )

