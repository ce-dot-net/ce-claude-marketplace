"""In-process HTTP listeners on ephemeral ports for the network guard tests: no subprocess, no port file, no waiting.

`Listener()` binds 127.0.0.1:0 and serves in a daemon thread from the moment it is constructed (the socket listens before the
constructor returns). Every request is kept in `.requests` as {method, path, headers, body}. The answers are a small fake ACE
server: GET /api/v1/config, POST /api/v1/auth/refresh (new tokens), POST /bootstrap/stream (one SSE `done` event) and anything
else 200 {}; `status=500` answers every POST with 500; `expire=True` answers every request whose token is not the refreshed one
401 with X-ACE-Token-Expired (the refresh route excepted). Use it as a context manager (closed at exit).
"""
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

CONFIG = {"search_threshold": 0.5, "search_top_k": 10, "runtime_settings": {"learningEnabled": True, "patternDefaultSection": "general"}}
REFRESHED = {"access_token": "ace_user_FAKEREFRESHED_0001", "refresh_token": "rfk_FAKE_NEW", "expires_in": 172800, "refresh_expires_in": 2592000}


class Listener:
    def __init__(self, status=200, expire=False):
        self.requests = []
        self.status = status
        self.expire = expire
        outer = self

        class H(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *a):
                pass

            def _expired(self):
                if not outer.expire or self.path.startswith("/api/v1/auth/refresh") or "FAKEREFRESHED" in (self.headers.get("Authorization") or ""):
                    return False
                self._answer(401, {"message": "token expired"}, headers={"X-ACE-Token-Expired": "true"})
                return True

            def _answer(self, code, body, ctype="application/json", headers=None):
                b = body.encode() if isinstance(body, str) else json.dumps(body).encode()
                self.send_response(code)
                for k, v in (headers or {}).items():
                    self.send_header(k, v)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(b)))
                self.end_headers()
                self.wfile.write(b)

            def _keep(self, body):
                outer.requests.append({"method": self.command, "path": self.path, "headers": dict(self.headers.items()), "body": body})

            def do_GET(self):
                self._keep("")
                if self._expired():
                    return
                self._answer(200, CONFIG if self.path.startswith("/api/v1/config") else {})

            def do_POST(self):
                n = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(n).decode("utf-8", "replace") if n else ""
                self._keep(body)
                if self._expired():
                    return
                if outer.status != 200:
                    return self._answer(outer.status, {"message": "boom"})
                if self.path.startswith("/api/v1/auth/refresh"):
                    return self._answer(200, REFRESHED)
                if self.path.startswith("/bootstrap/stream"):
                    ev = {"stage": "done", "message": "done", "data": {"success": True, "patterns_extracted": 0}}
                    return self._answer(200, f"data: {json.dumps(ev)}\n\n", "text/event-stream")
                self._answer(200, {})

        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.srv.daemon_threads = True
        self.port = self.srv.server_address[1]
        self.url = f"http://127.0.0.1:{self.port}"
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def bodies(self) -> str:
        return "\n".join(r["body"] for r in self.requests)

    def close(self):
        self.srv.shutdown()
        self.srv.server_close()

    def __enter__(self):
        return self

    def __exit__(self, *a):
        self.close()
