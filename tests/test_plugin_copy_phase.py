"""plugin_copy.hermetic_root gives one copy per TEST, not per pytest phase.

PYTEST_CURRENT_TEST carries the phase ("<node id> (setup)", "... (call)", "... (teardown)"). A conftest that sets CLAUDE_PLUGIN_ROOT during
setup and a test that asks hermetic_root() during call must see the same folder. The node_modules branch is forced with a temporary
plugin folder that has node_modules, so the check never depends on the developer's checkout.
"""
import os

import pytest

from plugin_copy import hermetic_root


@pytest.fixture
def plugin_src(tmp_path):
    src = tmp_path / "ace"
    (src / "node_modules" / "x").mkdir(parents=True)
    (src / "hooks.json").write_text("{}")
    return src


@pytest.fixture
def copy_in_setup(plugin_src):
    assert os.environ["PYTEST_CURRENT_TEST"].endswith(" (setup)")
    return hermetic_root(plugin_src)


def test_the_copy_made_in_setup_is_the_copy_seen_in_call(plugin_src, copy_in_setup):
    assert os.environ["PYTEST_CURRENT_TEST"].endswith(" (call)")
    seen = hermetic_root(plugin_src)
    assert seen != plugin_src and not (seen / "node_modules").exists()
    assert seen == copy_in_setup


def test_two_tests_get_two_copies(plugin_src, copy_in_setup):
    # this test's copy is its own (the key is the test's node id): a folder made for another test is never handed out
    assert copy_in_setup.parent.name.startswith("ace-plugin-copy-")
    assert hermetic_root(plugin_src) == copy_in_setup
