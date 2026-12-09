"""S3: one learning chain per seat, for a whole session (PostToolBatch, SubagentStop, Stop) run as hooks.json routes them.

- normal seat (the mod runs and its classic.* hooks fire and claim each stop first): the Python chain sends NO trace;
  the mod's turn.complete sends the one trace, chain "mod" (plugins/ace/mod/tests/turn.test.ts, "S3: ...").
- guarded seat (managed-settings guard filters the mod's classic.* hooks: mod-active fresh, no mod-classic): the Python
  Stop / SubagentStop learn, one trace each, chain "python"; the mod's turn.complete sends none (turn.test.ts).
- crashed or unloaded mod (its markers went stale): the Python chain learns, one trace per Stop, chain "python".
"""
import os

import pytest

from test_e2e_r3a import World, _seed_work  # noqa: F401  (same sandbox and fake ace-cli)

pytestmark = pytest.mark.skipif(os.environ.get("ACE_E2E") != "1", reason="e2e target tests: set ACE_E2E=1")


@pytest.fixture
def w():
    world = World()
    yield world
    import shutil
    shutil.rmtree(str(world.root), ignore_errors=True)


def _session(w, mod_claims=False):
    """One task with a subagent: tool batch, the subagent's stop, the main stop. Returns the learn calls.
    mod_claims: the mod's classic.SubagentStop / classic.Stop claim each stop before the Python hook (S3)."""
    import ace_e2e_harness as H
    for ev in (w.event("PostToolBatch"), w.event("SubagentStop", agent_type="general-purpose"), w.event("Stop")):
        if mod_claims and ev["hook_event_name"] != "PostToolBatch":
            H.mod_claim(w.session_dir, ev)
        for _h, rc, _o, se, _t in w.run(ev):
            assert rc == 0, se
    return w.cli_calls("learn")


def test_normal_seat_session_sends_no_python_trace(w):
    w.marker(1)  # as the mod leaves them: classic.Stop / classic.SubagentStop rewrite both right before the Python hook
    assert _session(w, mod_claims=True) == [], "normal seat: only the mod learns"


def test_guarded_seat_session_learns_through_python_once_per_stop(w):
    w.marker(1, classic=False)
    learns = _session(w)
    assert [(c["trace"]["agent_type"], c["trace"]["chain"]) for c in learns] == \
        [("general-purpose", "python"), ("main", "python")], learns


def test_crashed_mod_session_learns_through_python(w):
    w.marker(300)  # older than every handoff window: the mod stopped writing
    learns = _session(w)
    assert [(c["trace"]["agent_type"], c["trace"]["chain"]) for c in learns] == \
        [("general-purpose", "python"), ("main", "python")], learns
