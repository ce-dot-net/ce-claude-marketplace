#!/usr/bin/env python3
"""
TDD RED tests for plugin settings.json (v5.5.0).

Tests that .claude-plugin/settings.json exists with correct permission rules
and env defaults to eliminate the permission prompt storm.
"""

import json
import os
import unittest
from pathlib import Path


REPO = Path(__file__).parent.parent
SETTINGS_FILE = REPO / 'plugins' / 'ace' / '.claude-plugin' / 'settings.json'
RELEASE_MANAGER = REPO / '.claude' / 'agents' / 'release-manager.md'


class TestPluginSettingsRemoved(unittest.TestCase):
    """v8 (WP-A, critic T25): .claude-plugin/settings.json was dead config: only
    `agent`/`subagentStatusLine` are honored in a plugin settings.json, so the
    `Bash(ace-cli *)` allow-rules it carried never applied. Deleted.
    (Replaces the v5.5 tests that pinned its existence.)"""

    def test_settings_json_deleted(self):
        self.assertFalse(SETTINGS_FILE.exists(), f"{SETTINGS_FILE} must be deleted")


class TestReleaseManagerDoc(unittest.TestCase):
    """DESIGN §6 WP-A: release-manager = 3 manifests, CHANGELOG mandatory, no
    `claude plugin tag`, no plugin.local.json."""

    def setUp(self):
        self.doc = RELEASE_MANAGER.read_text()

    def test_no_plugin_local_json(self):
        self.assertNotIn('plugin.local.json', self.doc)

    def test_no_claude_plugin_tag(self):
        self.assertNotIn('claude plugin tag', self.doc)

    def test_changelog_mandatory(self):
        self.assertRegex(self.doc, r'(?i)CHANGELOG\.md[^\n]*\b(mandatory|must|required)\b')

    def test_three_manifests_listed(self):
        for m in ('.claude-plugin/plugin.json', 'plugin.template.json', 'marketplace.json'):
            self.assertIn(m, self.doc)




if __name__ == '__main__':
    unittest.main()
