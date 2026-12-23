"""engine/show_receipt.js against a LOCAL HTTP stub (127.0.0.1, random port). The installed @ace-sdk/core (found through the global ace-cli, engine/resolve.js) is
used for real; it is pointed at the stub with ACE_SERVER_URL / ACE_API_TOKEN / ACE_CONFIG_PATH, env names the core already reads (no product flag).
A real POST: method, path, body exactly {"shown_log_ids":[...]}, headers; exit 0 on 200, 4 on 404 / 422 (never retried), 1 on 503 and on a refused connection."""
import json
import os
import shutil
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parent.parent / "engine" / "show_receipt.js"
RID = "11111111-2222-4333-8444-555555555555"
# the hermetic conftest puts a fake ace-cli (no core behind it) first on PATH: the real one is looked up without it
REAL_PATH = os.pathsep.join(p for p in os.environ.get("PATH", "").split(os.pathsep) if "fake-bin" not in p)
pytestmark = [pytest.mark.real_ace_cli, pytest.mark.skipif(not shutil.which("ace-cli", path=REAL_PATH) or not shutil.which("node", path=REAL_PATH), reason="needs node and a global ace-cli (its @ace-sdk/core)")]


class Stub:
    def __init__(self, statuses, raw=None):
        self.statuses, self.seen, self.raw = list(statuses), [], raw
        outer = self

        class H(BaseHTTPRequestHandler):
            def _do(self):
                n = int(self.headers.get("content-length") or 0)
                body = self.rfile.read(n).decode() if n else ""
                if self.path.endswith("/shown"):
                    outer.seen.append({"method": self.command, "path": self.path, "body": body, "headers": {k.lower(): v for k, v in self.headers.items()}})
                    st = outer.statuses.pop(0) if len(outer.statuses) > 1 else outer.statuses[0]
                    out = {"retrieval_id": RID, "shown": 2} if st == 200 else {"detail": "x"}
                else:  # the core's config call
                    st, out = 200, {"search_threshold": 0.5, "runtime_settings": {}}
                data = outer.raw if (outer.raw is not None and self.path.endswith('/shown')) else json.dumps(out).encode()
                self.send_response(st)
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

    def close(self):
        self.srv.shutdown()


def send(url, ids=(1, 2), rid=RID, tmp=None):
    env = {**os.environ, "PATH": REAL_PATH, "ACE_SERVER_URL": url, "ACE_API_TOKEN": "ace_user_testtoken", "ACE_CONFIG_PATH": str(Path(tmp or "/tmp") / "nocfg.json")}
    return subprocess.run(["node", str(SCRIPT)], input=json.dumps({"retrieval_id": rid, "shown_log_ids": list(ids), "org": "org_x", "project": "prj_x"}),
                          env=env, capture_output=True, text=True, timeout=60)


def test_200_exit_0_and_the_exact_request(tmp_path):
    st = Stub([200])
    try:
        r = send(st.url, tmp=tmp_path)
    finally:
        st.close()
    assert r.returncode == 0, r.stderr
    assert len(st.seen) == 1
    q = st.seen[0]
    assert (q["method"], q["path"]) == ("POST", "/retrieval/%s/shown" % RID)
    assert json.loads(q["body"]) == {"shown_log_ids": [1, 2]} and list(json.loads(q["body"])) == ["shown_log_ids"]
    assert q["headers"].get("authorization", "").startswith("Bearer ")
    assert q["headers"].get("x-ace-org") == "org_x" and q["headers"].get("x-ace-project") == "prj_x"


def test_empty_list_is_sent_as_nothing_shown(tmp_path):
    st = Stub([200])
    try:
        r = send(st.url, ids=(), tmp=tmp_path)
    finally:
        st.close()
    assert r.returncode == 0 and json.loads(st.seen[0]["body"]) == {"shown_log_ids": []}


@pytest.mark.parametrize("code", [404, 422])
def test_404_and_422_exit_4_and_are_not_retried(tmp_path, code):
    st = Stub([code])
    try:
        r = send(st.url, tmp=tmp_path)
    finally:
        st.close()
    assert r.returncode == 4, r.stderr
    assert 'ace_receipt_response {"status":%d}' % code in r.stderr
    assert len(st.seen) == 1


def test_503_exit_1_then_a_second_run_succeeds(tmp_path):
    st = Stub([503, 200])
    try:
        a = send(st.url, tmp=tmp_path)
        b = send(st.url, tmp=tmp_path)
    finally:
        st.close()
    assert a.returncode == 1 and b.returncode == 0


def test_connection_refused_exit_1(tmp_path):
    st = Stub([200]); url = st.url; st.close(); st.srv.server_close()
    r = send(url, tmp=tmp_path)
    assert r.returncode == 1


def test_a_non_uuid_is_never_sent(tmp_path):
    st = Stub([200])
    try:
        r = send(st.url, rid="ret-tiny", tmp=tmp_path)
    finally:
        st.close()
    assert r.returncode == 4 and st.seen == []


def test_a_2xx_whose_body_is_no_json_is_still_done(tmp_path):
    """the POST returned 200, the SDK may throw on the body: the status is what counts"""
    st = Stub([200], raw=b"<html>ok</html>")
    try:
        r = send(st.url, tmp=tmp_path)
    finally:
        st.close()
    assert len(st.seen) == 1 and r.returncode == 0, r.stderr
