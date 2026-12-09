"""S3 handover: exactly ONE learning chain per Stop, whichever hook runs first and however long the gap between them.

Real order (Claude Code hook chain, types/claude-code index.d.ts ClassicEventOf: "The chain is [managed settings hooks,
...hooks modules, the other settings hooks as core]"): the mod's classic.Stop runs first and reaches the plugin's
hooks.json Stop (a settings hook) through next(e). The claim makes it order-independent anyway: whichever chain sees
the Stop first claims it (stop-claim-<key>.json, keyed by the Stop's own fields); the other steps aside.

The Python side is the real hook as hooks.json routes it; the mod side is lib/state.ts stopClaim (the function the mod's
classic.Stop calls) run under node. A mod claim means the mod's turn.complete learns this Stop.
"""
import json
import os
import shutil
import subprocess
import time
from pathlib import Path

import pytest

from test_e2e_r3a import World, _seed_work  # noqa: F401
from test_mod_render_parity import _strip_types_ok

HERE = Path(__file__).resolve().parent
NODE = shutil.which("node")
pytestmark = [pytest.mark.skipif(os.environ.get("ACE_E2E") != "1", reason="e2e target tests: set ACE_E2E=1"),
              pytest.mark.skipif(not _strip_types_ok(NODE), reason="node >= 22.6 with --experimental-strip-types required")]
GAP = 20  # seconds between the two hooks: more than the old 15 s handoff window


@pytest.fixture
def w():
    world = World()
    yield world
    shutil.rmtree(str(world.root), ignore_errors=True)


def _mod_classic_stop(w, ev, now):
    """What the mod's classic.Stop does at `now`: claim (unless the Python Stop already did) and touch its markers."""
    key_probe = _node(ev, None, now)
    path = w.session_dir / ("stop-claim-%s.json" % key_probe["key"])
    r = _node(ev, path.read_text() if path.exists() else None, now)
    if r["write"] is not None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(r["write"])
    if r["remove"]:
        path.unlink()
    w.marker(time.time() - now)
    return r["own"]


def _node(ev, raw, now):
    p = subprocess.run([NODE, "--experimental-strip-types", "--no-warnings", "--import", str(HERE / "ts_resolve.mjs"),
                        str(HERE / "stop_claim_node.mjs")], input=json.dumps({"event": ev, "raw": raw, "now": now}),
                       capture_output=True, text=True, timeout=60)
    assert p.returncode == 0, p.stderr[-800:]
    return json.loads(p.stdout)


def _main_transcript_with_work(w):
    """The main transcript as Claude Code writes it: the prompt, then the turn's tool calls (Write + Bash)."""
    w._write(w.transcript, [
        {"type": "user", "message": {"role": "user", "content": "Refactor the auth login flow"}},
        {"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "tool_use", "id": "toolu_m1", "name": "Write", "input": {"file_path": str(w.proj / "a.py"), "content": "x"}},
            {"type": "tool_use", "id": "toolu_m2", "name": "Bash", "input": {"command": "pytest -q"}}]}},
        {"type": "user", "message": {"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": "toolu_m1", "content": "File created", "is_error": False},
            {"type": "tool_result", "tool_use_id": "toolu_m2", "content": "1 passed", "is_error": False}]}},
        {"type": "assistant", "message": {"role": "assistant", "content": [{"type": "text", "text": "Done."}]}}])


def _python_stop(w, ev):
    for _h, rc, _o, se, _t in w.run(ev):
        assert rc == 0, se
    return len(w.cli_calls("learn"))


def _stop_event(w, sub):
    if sub:
        return w.event("SubagentStop", agent_type="general-purpose", prompt_id=w.prompt_id)
    return w.event("Stop", prompt_id=w.prompt_id)


@pytest.mark.parametrize("sub", [False, True], ids=["Stop", "SubagentStop"])
@pytest.mark.parametrize("gap", [0, GAP], ids=["no-gap", "gap-20s"])
def test_mod_first_one_chain(w, sub, gap):
    w.marker(1)
    _seed_work(w)
    _main_transcript_with_work(w)
    ev = _stop_event(w, sub)
    mod = _mod_classic_stop(w, ev, time.time() - gap)  # the mod's classic.Stop ran `gap` seconds before the Python hook
    py = _python_stop(w, ev)
    assert (int(mod), py) == (1, 0), "exactly one chain: the mod claimed this Stop first"


@pytest.mark.parametrize("sub", [False, True], ids=["Stop", "SubagentStop"])
@pytest.mark.parametrize("gap", [0, GAP], ids=["no-gap", "gap-20s"])
def test_python_first_one_chain(w, sub, gap):
    w.marker(1 + gap)  # the mod's last marker write (prompt / tool call) was 1 + gap seconds ago
    _seed_work(w)
    _main_transcript_with_work(w)
    ev = _stop_event(w, sub)
    py = _python_stop(w, ev)
    mod = _mod_classic_stop(w, ev, time.time() + gap)  # the mod's classic.Stop comes `gap` seconds after the Python hook
    assert int(mod) + py == 1, "exactly one chain per Stop (python %d, mod %d)" % (py, int(mod))


def test_a_new_stop_is_not_covered_by_the_previous_claim(w):
    """The mod claimed the previous Stop, then crashed: the next Stop (another prompt) is the Python chain's."""
    w.marker(1)
    _seed_work(w)
    _main_transcript_with_work(w)
    _mod_classic_stop(w, w.event("Stop", prompt_id="prompt-before-the-crash"), time.time() - 5)
    w.marker(300)  # the mod stopped writing
    assert _python_stop(w, _stop_event(w, False)) == 1


@pytest.mark.parametrize("sub", [False, True], ids=["Stop", "SubagentStop"])
def test_two_identical_stops_mod_handles_the_first_then_is_gone_python_learns_the_second(w, sub):
    """Codex P1: the same session/hook/agent/prompt/answer twice inside 600 s. The mod claims the first and the Python hook
    steps aside (consuming the claim); the mod is gone; the second, identical stop is the Python chain's: one trace."""
    w.marker(1)
    _seed_work(w)
    _main_transcript_with_work(w)
    ev = _stop_event(w, sub)
    assert _mod_classic_stop(w, ev, time.time() - 2) is True
    assert _python_stop(w, ev) == 0
    w.marker(300)  # the mod stopped writing
    assert _python_stop(w, ev) == 1, "the second identical stop must not be taken for the mod's"
