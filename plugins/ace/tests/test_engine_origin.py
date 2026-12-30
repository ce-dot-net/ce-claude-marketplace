"""engine/origin.js: the whitelist of the search body's origin fields (8.4.25: /ace-test sends origin 'test')."""
import json
import os
import subprocess
from pathlib import Path

# ORIGIN_JS_UNDER_TEST (test-only) runs the same cases against another copy, e.g. the whitelist extracted from the old engine/search.js
ORIGIN = Path(os.environ.get("ORIGIN_JS_UNDER_TEST") or Path(__file__).resolve().parent.parent / "engine" / "origin.js")


def fields(inp):
    out = subprocess.run(["node", "-e", "const {originFields:f}=require(process.argv[1]);process.stdout.write(JSON.stringify(f(JSON.parse(process.argv[2]))))", str(ORIGIN), json.dumps(inp)],
                         capture_output=True, text=True, check=True).stdout
    return json.loads(out)


def test_test_and_action_pass_arm_only_with_action():
    assert fields({"origin": "test", "arm": "control"}) == {"origin": "test"}
    assert fields({"origin": "action", "arm": "control"}) == {"origin": "action", "arm": "control"}
    assert fields({"origin": "action", "arm": "x"}) == {"origin": "action"}


def test_everything_else_is_dropped():
    for bad in ["Test", "test ", " test", "ACTION", ["test"], {"a": 1}, "test" * 30, "", None, 7]:
        assert fields({"origin": bad}) == {}, bad


def test_interactive_and_count_unchanged():
    assert fields({"interactive": False, "human_prompt_count": 0}) == {"interactive": False, "human_prompt_count": 0}
    assert fields({"interactive": "yes", "human_prompt_count": -1}) == {}


def capture(raws):
    """engine/origin.js captureTop: the raw answers one after the other into ONE object (as search.js does); returns the object after each"""
    js = "const {captureTop:c}=require(process.argv[1]);const into={};process.stdout.write(JSON.stringify(JSON.parse(process.argv[2]).map(r=>{c(r,into);return {...into}})))"
    out = subprocess.run(["node", "-e", js, str(ORIGIN), json.dumps(raws)], capture_output=True, text=True, check=True).stdout
    return json.loads(out)


def test_capture_top_keeps_the_server_timing_names_and_nothing_unknown():
    got = capture([{"server_ms": 5, "degraded": False, "future_key": 1, "similar_patterns": []}])
    assert got == [{"server_ms": 5, "degraded": False}]


def test_capture_top_old_answer_captures_nothing():
    assert capture([{"similar_patterns": []}]) == [{}]


def test_capture_top_a_later_answer_without_the_name_does_not_keep_the_earlier_value():
    got = capture([{"server_ms": 5, "degraded": True, "render_full_pct": 3}, {"degraded": False}, {}])
    assert got == [{"server_ms": 5, "degraded": True, "render_full_pct": 3}, {"degraded": False}, {}]
