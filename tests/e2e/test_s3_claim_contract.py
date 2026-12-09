"""S3 stop claim, the cross-chain contract the race test does not cover:
- key and id are byte-identical in both chains (field order, separators, missing / non-string fields, unicode incl. a
  lone surrogate and the separator itself inside a field);
- an unwritable session dir: exactly one chain learns (the Python chain; the mod steps aside), never none, never both;
- two subagents of one session claim under their own keys (agent-<id>) and never cover each other.
Python = plugin_data_dir, mod = lib/state.ts under node (tests/e2e/stop_claim_node.mjs)."""
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from test_mod_render_parity import _strip_types_ok

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "plugins" / "ace" / "shared-hooks" / "utils"))
NODE = shutil.which("node")
pytestmark = pytest.mark.skipif(not _strip_types_ok(NODE), reason="node >= 22.6 with --experimental-strip-types required")

EVENTS = [
    {"session_id": "s1", "hook_event_name": "Stop", "prompt_id": "p1", "last_assistant_message": "done"},
    {"last_assistant_message": "done", "prompt_id": "p1", "hook_event_name": "Stop", "session_id": "s1"},  # other key order
    {"session_id": "s1", "hook_event_name": "Stop"},  # missing fields
    {"session_id": "s1", "hook_event_name": "Stop", "prompt_id": None, "last_assistant_message": 42, "agent_id": {"x": 1}},
    {"session_id": "s1", "hook_event_name": "SubagentStop", "agent_id": "a/../b c", "last_assistant_message": "Résumé ✓ 😀 漢字 é"},
    {"session_id": "s1", "hook_event_name": "SubagentStop", "agent_id": "", "last_assistant_message": "x"},
    {"session_id": "s1", "hook_event_name": "Stop", "last_assistant_message": "a\x1fb\x00c "},
    {"session_id": "s1", "hook_event_name": "Stop", "last_assistant_message": "lone \ud800 surrogate"},
    {"session_id": "s1", "hook_event_name": "Stop", "last_assistant_message": "é combining vs é"},
    {},
]


def _node(job):
    p = subprocess.run([NODE, "--experimental-strip-types", "--no-warnings", "--import", str(HERE / "ts_resolve.mjs"),
                        str(HERE / "stop_claim_node.mjs")], input=json.dumps(job), capture_output=True, text=True, timeout=60)
    assert p.returncode == 0, p.stderr[-800:]
    return json.loads(p.stdout)


@pytest.mark.parametrize("ev", EVENTS, ids=[str(i) for i in range(len(EVENTS))])
def test_key_and_id_are_byte_identical_in_both_chains(ev):
    import plugin_data_dir as pdd
    r = _node({"event": ev, "id_only": True})
    assert (r["key"], r["id"]) == (pdd.stop_claim_key(ev), pdd.stop_claim_id(ev))
    assert r["file"] == "stop-claim-%s-%s.json" % (pdd.stop_claim_key(ev), pdd.stop_claim_id(ev))


def test_order_and_missing_fields_change_nothing_but_content_does():
    import plugin_data_dir as pdd
    assert pdd.stop_claim_id(EVENTS[0]) == pdd.stop_claim_id(EVENTS[1])
    assert pdd.stop_claim_id(EVENTS[2]) == pdd.stop_claim_id(EVENTS[3])  # a non-string field counts as missing, in both chains
    rest = [e for i, e in enumerate(EVENTS) if i not in (1, 3)]
    assert len({pdd.stop_claim_id(e) for e in rest}) == len(rest)


EV_RO = {"session_id": "s-ro", "hook_event_name": "Stop", "prompt_id": "p", "last_assistant_message": "done"}


def _both(sdir, mod_first):
    import plugin_data_dir as pdd
    mod = lambda: _node({"dir": str(sdir), "event": EV_RO})["own"]
    py = lambda: pdd.stop_claim(["prj_ro"], "s-ro", EV_RO)
    if mod_first:
        m = mod()
        return m, py()
    p = py()
    return mod(), p


@pytest.mark.parametrize("mod_first", [True, False])
def test_unwritable_session_dir_exactly_one_chain_learns(tmp_path, monkeypatch, mod_first):
    """No claim can be written at all (a file stands where the session dir must be): the Python chain learns, the mod
    steps aside, in either order. Rule: a claim that cannot be taken never silences the Python fallback."""
    root = tmp_path / "ace-plugin-data"
    monkeypatch.setenv("CLAUDE_PLUGIN_DATA", str(root))
    sdir = root / "projects" / "prj_ro" / "sessions" / "s-ro"
    sdir.parent.mkdir(parents=True)
    sdir.write_text("not a dir")
    assert _both(sdir, mod_first) == (False, True)


@pytest.mark.skipif(os.geteuid() == 0, reason="root writes anywhere")
@pytest.mark.parametrize("mod_first", [True, False])
def test_read_only_session_dir_still_exactly_one_chain(tmp_path, monkeypatch, mod_first):
    """A read-only (0500) session dir: the mod cannot claim (steps aside); the Python writer restores its own dir to 0700
    (plugin_data_dir.private_dir) and claims. One chain either way."""
    root = tmp_path / "ace-plugin-data"
    monkeypatch.setenv("CLAUDE_PLUGIN_DATA", str(root))
    sdir = root / "projects" / "prj_ro" / "sessions" / "s-ro"
    sdir.mkdir(parents=True)
    sdir.chmod(0o500)
    try:
        assert _both(sdir, mod_first) == (False, True)
    finally:
        sdir.chmod(0o700)


def test_two_subagents_of_one_session_claim_apart(tmp_path, monkeypatch):
    import plugin_data_dir as pdd
    root = tmp_path / "ace-plugin-data"
    monkeypatch.setenv("CLAUDE_PLUGIN_DATA", str(root))
    sdir = root / "projects" / "prj_sub" / "sessions" / "s-sub"
    a = {"session_id": "s-sub", "hook_event_name": "SubagentStop", "agent_id": "agent-a", "last_assistant_message": "same"}
    b = dict(a, agent_id="agent-b")
    assert _node({"dir": str(sdir), "event": a})["own"] is True  # the mod claims a's stop only
    assert sorted(p.name for p in sdir.iterdir()) == ["stop-claim-agent-agent-a-%s.json" % pdd.stop_claim_id(a)]
    assert pdd.stop_claim(["prj_sub"], "s-sub", b) is True  # b's stop is not covered by a's claim: Python learns it
    assert pdd.stop_claim(["prj_sub"], "s-sub", a) is False  # a's: the mod's, consumed
    assert sorted(p.name for p in sdir.iterdir()) == ["stop-claim-agent-agent-b-%s.json" % pdd.stop_claim_id(b)]


# ── fourth review (R1, R2): the smaller protocol, no tomb, no same-chain overlap window ─────────────────────────

def test_python_only_seat_two_identical_stops_3_s_apart_both_learn(tmp_path, monkeypatch):
    """R1: a chain never blocks itself. Two identical consecutive stops of a Python-only seat: two traces."""
    import time
    import plugin_data_dir as pdd
    monkeypatch.setenv("CLAUDE_PLUGIN_DATA", str(tmp_path / "ace-plugin-data"))
    ev = {"session_id": "s-py", "hook_event_name": "Stop", "prompt_id": "p", "last_assistant_message": "Done."}
    t = time.time()
    assert pdd.stop_claim(["prj_py"], "s-py", ev, now=t) is True
    assert pdd.stop_claim(["prj_py"], "s-py", ev, now=t + 3) is True


def test_the_claim_file_name_carries_the_stop_id(tmp_path, monkeypatch):
    import plugin_data_dir as pdd
    monkeypatch.setenv("CLAUDE_PLUGIN_DATA", str(tmp_path / "ace-plugin-data"))
    ev = {"session_id": "s-n", "hook_event_name": "Stop", "prompt_id": "p", "last_assistant_message": "x"}
    pdd.stop_claim(["prj_n"], "s-n", ev)
    sdir = tmp_path / "ace-plugin-data" / "projects" / "prj_n" / "sessions" / "s-n"
    assert [p.name for p in sdir.iterdir()] == ["stop-claim-main-%s.json" % pdd.stop_claim_id(ev)]
    assert _node({"dir": str(sdir), "event": ev})["own"] is False  # the mod finds it under the same name


def test_no_tomb_and_no_overlap_window_left_in_either_chain():
    """R2: the rename-to-tomb / link-back protocol and the 10 s same-chain window are gone from both implementations."""
    root = HERE.parents[1] / "plugins" / "ace"
    for f in ("shared-hooks/utils/plugin_data_dir.py", "mod/lib/state.ts", "mod/io/state.ts"):
        text = (root / f).read_text()
        assert ".tomb-" not in text and "STOP_OVERLAP_S" not in text and "tomb" not in text, f
