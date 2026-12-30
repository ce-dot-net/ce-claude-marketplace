"""engine/origin.js: the whitelist of the search body's origin fields (8.4.25: /ace-test sends origin 'test')."""
import json
import os
import shutil
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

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


def search_body(body, origin):
    js = "const {searchBody:f}=require(process.argv[1]);const a=JSON.parse(process.argv[2]);process.stdout.write(JSON.stringify(f(a.body,a.origin)))"
    return json.loads(subprocess.run(["node", "-e", js, str(ORIGIN), json.dumps({"body": body, "origin": origin})], capture_output=True, text=True, check=True).stdout)


def test_search_body_drops_the_threshold_and_merges_the_origin_fields():
    b = {"pattern": {"content": "q"}, "threshold": 0.5, "top_k": 3}
    assert search_body(b, {"origin": "action", "arm": "control"}) == {"pattern": {"content": "q"}, "top_k": 3, "origin": "action", "arm": "control"}
    assert search_body({"pattern": {}}, {}) == {"pattern": {}}


def test_search_body_leaves_a_body_that_is_no_plain_object_untouched():
    js = "const {searchBody:f}=require(process.argv[1]);const s='raw';const a=[1];process.stdout.write(JSON.stringify([f(s,{origin:'x'}),f(a,{origin:'x'}),f(null,{}),f(undefined,{})]))"
    out = json.loads(subprocess.run(["node", "-e", js, str(ORIGIN)], capture_output=True, text=True, check=True).stdout)
    assert out == ["raw", [1], None, None]


# ---- engine/search.js itself, against a LOCAL HTTP stub (127.0.0.1, random port) with the installed core, as tests/test_show_receipt_http.py does
SEARCH_JS = Path(__file__).resolve().parent.parent / "engine" / "search.js"
REAL_PATH = os.pathsep.join(p for p in os.environ.get("PATH", "").split(os.pathsep) if "fake-bin" not in p)
ANSWER = {"similar_patterns": [], "count": 0, "retrieval_id": "11111111-2222-4333-8444-555555555555", "render_full_pct": 40, "client_policy": {"a": 1}, "server_ms": 5, "degraded": False}
needs_core = pytest.mark.skipif(not shutil.which("ace-cli", path=REAL_PATH) or not shutil.which("node", path=REAL_PATH), reason="needs node and a global ace-cli (its @ace-sdk/core)")


class Stub:
    def __init__(self):
        self.seen = []
        outer = self

        class H(BaseHTTPRequestHandler):
            def _do(self):
                n = int(self.headers.get("content-length") or 0)
                body = self.rfile.read(n).decode() if n else ""
                outer.seen.append((self.command, self.path, body))
                out = ANSWER if self.path.startswith("/patterns/search") else {"search_threshold": 0.5, "runtime_settings": {"patternDefaultSection": "general"}}
                data = json.dumps(out).encode()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            do_GET = do_POST = do_PUT = _do

            def log_message(self, *a):
                pass
        self.srv = HTTPServer(("127.0.0.1", 0), H)
        self.url = "http://127.0.0.1:%d" % self.srv.server_address[1]
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()


@needs_core
def test_a_search_makes_one_request_without_a_threshold_and_the_answer_passes_through(tmp_path):
    st = Stub()
    try:
        env = {**os.environ, "PATH": REAL_PATH, "HOME": str(tmp_path), "ACE_SERVER_URL": st.url, "ACE_API_TOKEN": "ace_user_testtoken", "ACE_CONFIG_PATH": str(tmp_path / "nocfg.json")}
        r = subprocess.run(["node", str(SEARCH_JS)], input=json.dumps({"query": "how do I x", "org": "org_x", "project": "prj_x", "session_id": "s1"}),
                           env=env, capture_output=True, text=True, timeout=60)
    finally:
        st.srv.shutdown()
    assert r.returncode == 0, r.stderr
    assert [(m, p.split("?")[0]) for m, p, _ in st.seen] == [("POST", "/patterns/search")]  # exactly one request, none to the config
    sent = json.loads(st.seen[0][2])
    assert "threshold" not in sent and sent["pattern"]["section"] == "general"
    out = json.loads(r.stdout)
    assert (out["server_ms"], out["degraded"], out["render_full_pct"], out["client_policy"]) == (5, False, 40, {"a": 1})
