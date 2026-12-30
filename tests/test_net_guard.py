"""The network guard (plugins/ace/engine/net_guard.cjs), preloaded with `node --require`: only the configured ACE server is reachable.

Two in-process listeners on ephemeral ports (tests/local_listeners.py): one is "the configured server" (ACE_NET_ALLOW), the other "a
foreign host". A node child tries each target through the three network paths (global fetch, http.request, a raw net.connect) and prints
what happened. No real network: every target is 127.0.0.1 / localhost, and a name that is not ours is refused before any lookup.
Red: without the guard the foreign listener answers (the first test), and the earlier fetch-only guard let http.request and net.connect through.
"""
import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

from local_listeners import Listener

REPO = Path(__file__).resolve().parents[1]
GUARD = REPO / "plugins" / "ace" / "engine" / "net_guard.cjs"
NODE = shutil.which("node")
pytestmark = pytest.mark.skipif(NODE is None, reason="node not installed: the guard is a node preload")

# argv[1] = JSON list of [label, url]; prints {label: {fetch, http, net}}; each path ends "ok:<status>" or "err:<code>"
PROBE = r"""
const http = require('http'), net = require('net');
const viaFetch = async (u) => { try { const r = await fetch(u); await r.text(); return 'ok:' + r.status; } catch (e) { return 'err:' + ((e.cause && e.cause.code) || e.message); } };
const viaHttp = (u) => new Promise((res) => { const q = http.request(u, (r) => { r.resume(); r.on('end', () => res('ok:' + r.statusCode)); }); q.on('error', (e) => res('err:' + e.code)); q.end(); });
const viaNet = (u) => new Promise((res) => { const x = new URL(u); const s = net.connect(Number(x.port), x.hostname); s.on('connect', () => { s.destroy(); res('ok'); }); s.on('error', (e) => res('err:' + e.code)); });
(async () => {
  const out = {};
  for (const [label, u] of JSON.parse(process.argv[1])) out[label] = { fetch: await viaFetch(u), http: await viaHttp(u), net: await viaNet(u) };
  if (process.env.PROBE_BARE) { const s = net.connect(Number(process.env.PROBE_BARE), '127.0.0.1'); s.unref(); }  // no 'error' listener at all
  await new Promise((r) => setImmediate(r));
  process.stdout.write(JSON.stringify(out));
})();
"""


def probe(targets, allow=None, guard=True, out=None, **env):
    e = {k: v for k, v in os.environ.items() if not k.startswith(("ACE_NET_", "NODE_OPTIONS"))}
    if allow is not None:
        e["ACE_NET_ALLOW"] = allow
    if out is not None:
        e["ACE_NET_GUARD_OUT"] = str(out)
    e.update(env)
    argv = [NODE, *(["--require", str(GUARD)] if guard else []), "-e", PROBE, json.dumps(targets)]
    r = subprocess.run(argv, capture_output=True, text=True, env=e, timeout=60)
    assert r.returncode == 0, r.stderr[-2000:]
    return json.loads(r.stdout)


@pytest.fixture
def pair():
    with Listener() as cfg, Listener() as foreign:
        yield cfg, foreign


def count(path):
    return json.loads(Path(path).read_text())


def test_without_the_guard_the_foreign_listener_answers_on_all_three_paths(pair):
    _, foreign = pair
    r = probe([["foreign", foreign.url + "/x"]], guard=False)
    assert r["foreign"] == {"fetch": "ok:200", "http": "ok:200", "net": "ok"}


def test_under_the_guard_the_foreign_host_is_refused_on_all_three_paths_and_counted(pair, tmp_path):
    cfg, foreign = pair
    out = tmp_path / "guard.json"
    r = probe([["foreign", foreign.url + "/x"]], allow=cfg.url, out=out)
    assert r["foreign"] == {"fetch": "err:ECONNREFUSED", "http": "err:ECONNREFUSED", "net": "err:ECONNREFUSED"}
    assert foreign.requests == []
    assert count(out) == {"refused": 3, "hosts": [f"127.0.0.1:{foreign.port}"], "loaded": True}
    assert oct(out.stat().st_mode & 0o777) == "0o600"


def test_under_the_guard_the_configured_server_passes_on_all_three_paths(pair, tmp_path):
    cfg, _ = pair
    out = tmp_path / "guard.json"
    r = probe([["cfg", cfg.url + "/api/v1/config"]], allow=cfg.url, out=out)
    assert r["cfg"] == {"fetch": "ok:200", "http": "ok:200", "net": "ok"}
    assert [q["path"] for q in cfg.requests] == ["/api/v1/config", "/api/v1/config"]
    assert count(out) == {"refused": 0, "hosts": [], "loaded": True}  # written at load: the guard ran, nothing refused


def test_a_refused_socket_without_an_error_listener_is_no_crash(pair, tmp_path):
    cfg, foreign = pair
    out = tmp_path / "guard.json"
    r = probe([["cfg", cfg.url + "/"]], allow=cfg.url, out=out, PROBE_BARE=str(foreign.port))
    assert r["cfg"]["fetch"] == "ok:200"
    assert count(out)["refused"] == 1


@pytest.mark.parametrize("form", ["ipv4_explicit_port", "localhost", "path_prefix"])
def test_the_configured_server_in_each_form_passes_and_the_foreign_one_stays_refused(pair, tmp_path, form):
    cfg, foreign = pair
    allow, target = {
        "ipv4_explicit_port": (f"http://127.0.0.1:{cfg.port}", f"http://127.0.0.1:{cfg.port}/a"),
        "localhost": (f"http://localhost:{cfg.port}", f"http://localhost:{cfg.port}/a"),
        "path_prefix": (f"http://localhost:{cfg.port}/proxy/ace/", f"http://localhost:{cfg.port}/proxy/ace/a"),
    }[form]
    out = tmp_path / "guard.json"
    r = probe([["cfg", target], ["foreign", foreign.url + "/x"]], allow=allow, out=out)
    assert r["cfg"] == {"fetch": "ok:200", "http": "ok:200", "net": "ok"}
    assert set(r["foreign"].values()) == {"err:ECONNREFUSED"}
    assert count(out)["refused"] == 3


def test_a_host_that_only_starts_with_the_configured_name_is_refused_before_any_lookup(tmp_path):
    out = tmp_path / "guard.json"
    r = probe([["evil", "http://server.example.evil:8443/x"]], allow="http://server.example:8443", out=out)
    assert set(r["evil"].values()) == {"err:ECONNREFUSED"}  # a lookup would have said ENOTFOUND
    assert count(out) == {"refused": 3, "hosts": ["server.example.evil:8443"], "loaded": True}


def test_another_port_on_the_configured_host_is_refused(pair, tmp_path):
    cfg, foreign = pair  # both are 127.0.0.1: only the port tells them apart
    r = probe([["foreign", foreign.url + "/x"]], allow=f"http://127.0.0.1:{cfg.port}", out=tmp_path / "g.json")
    assert set(r["foreign"].values()) == {"err:ECONNREFUSED"}


def test_no_valid_server_given_refuses_everything(pair, tmp_path):
    cfg, _ = pair
    out = tmp_path / "guard.json"
    r = probe([["cfg", cfg.url + "/"]], allow="not a url", out=out)
    assert set(r["cfg"].values()) == {"err:ECONNREFUSED"}
    assert cfg.requests == []


# ---------------------------------------------------------------- the installed program (read or run only if present)
NM = REPO / "plugins" / "ace" / "node_modules"
CLI = NM / "@ace-sdk" / "cli" / "dist" / "cli.js"
need_cli = pytest.mark.skipif(not CLI.exists(), reason=f"the installed program is absent ({CLI}): nothing to read or run")


def _pkg(name):
    for d in (NM / "@ace-sdk" / "cli" / "node_modules" / name, NM / name):
        if (d / "package.json").exists():
            return d
    return None


@pytest.mark.skipif(_pkg("cross-fetch") is None, reason="cross-fetch (the language library's client) is not installed with the program")
def test_cross_fetch_the_language_library_client_is_refused_and_counted(pair, tmp_path):
    cfg, foreign = pair
    out = tmp_path / "guard.json"
    js = ("const f = require(process.argv[1]); (async () => { const r = {};"
          " for (const [k, u] of [['cfg', process.argv[2]], ['foreign', process.argv[3]]]) {"
          " try { const x = await f(u); await x.text(); r[k] = 'ok:' + x.status; } catch (e) { r[k] = 'err:' + (e.code || e.errno || e.message); } }"
          " process.stdout.write(JSON.stringify(r)); })();")
    e = {k: v for k, v in os.environ.items() if not k.startswith(("ACE_NET_", "NODE_OPTIONS"))}
    e.update(ACE_NET_ALLOW=cfg.url, ACE_NET_GUARD_OUT=str(out))
    r = subprocess.run([NODE, "--require", str(GUARD), "-e", js, str(_pkg("cross-fetch")), cfg.url + "/a", foreign.url + "/x"],
                       capture_output=True, text=True, env=e, timeout=60)
    assert r.returncode == 0, r.stderr[-2000:]
    assert json.loads(r.stdout) == {"cfg": "ok:200", "foreign": "err:ECONNREFUSED"}
    assert foreign.requests == []
    assert count(out) == {"refused": 1, "hosts": [f"127.0.0.1:{foreign.port}"], "loaded": True}


# Every host named in the program's code (cli, core, the language library), read from the installed files. A new version that adds
# a host fails here, so the guard's list is looked at again. Fetched: the default server, the language library's raw host, the
# update check (TTY only, never with --json), the `config` command's local suggestion. Only printed: ace-ai.app, github.com, nodejs.org.
EXPECTED_HOSTS = {"ace-api.code-engine.app", "raw.githubusercontent.com", "registry.npmjs.org", "localhost:9000",
                  "ace-ai.app", "github.com", "nodejs.org"}


@need_cli
def test_the_hosts_the_installed_program_names_are_pinned():
    import re
    roots = [NM / "@ace-sdk" / "cli" / "dist", NM / "@ace-sdk" / "core" / "dist", (_pkg("linguist-js") or NM / "linguist-js") / "dist"]
    found = set()
    for root in roots:
        for f in root.rglob("*.js"):
            found |= set(re.findall(r"https?://([A-Za-z0-9.-]+(?::\d+)?)", f.read_text(errors="replace")))
    assert found == EXPECTED_HOSTS


@need_cli
def test_an_expired_login_refreshes_against_the_configured_server_under_the_guard(tmp_path):
    from datetime import datetime, timedelta, timezone
    iso = lambda d: (datetime.now(timezone.utc) + d).strftime("%Y-%m-%dT%H:%M:%SZ")  # noqa: E731
    with Listener(expire=True) as srv:
        xdg = tmp_path / "xdg"
        (xdg / "ace").mkdir(parents=True)
        (xdg / "ace" / "config.json").write_text(json.dumps({"serverUrl": srv.url, "auth": {
            "token": "ace_user_EXPIRED_0000", "refresh_token": "rfk_FAKE", "user_id": "u_fake", "email": "t@example.invalid",
            "organizations": [{"org_id": "org_fake", "name": "Fake", "role": "owner"}], "authenticated_at": iso(timedelta(hours=-1)),
            "expires_at": iso(timedelta(minutes=-1)), "refresh_expires_at": "2099-01-01T00:00:00Z", "absolute_expires_at": "2099-01-01T00:00:00Z"}}))
        proj = tmp_path / "proj"
        (proj / "src").mkdir(parents=True)
        (proj / "src" / "a.js").write_text("export async function f() {\n  try {\n    await g()\n  } catch (e) {\n    throw e\n  }\n}\n")
        out = tmp_path / "guard.json"
        e = {"HOME": str(tmp_path), "PATH": os.environ["PATH"], "XDG_CONFIG_HOME": str(xdg), "ACE_NO_UPDATE_CHECK": "1",
             "ACE_NET_ALLOW": srv.url, "ACE_NET_GUARD_OUT": str(out), "NODE_OPTIONS": f'--require "{GUARD}"'}
        # the plugin's search engine on the installed core (engine/search.js): the client that refreshes an expired login
        r = subprocess.run([NODE, str(REPO / "plugins" / "ace" / "engine" / "search.js")], input=json.dumps({"query": "q", "org": "org_fake", "project": "prj_fake"}),
                           capture_output=True, text=True, env={**e, "ACE_SERVER_URL": srv.url}, cwd=tmp_path, timeout=120)
        paths = [q["path"].split("?")[0] for q in srv.requests]
        assert "/api/v1/auth/refresh" in paths, (paths, r.stderr[-1500:])
        after = [q for q in srv.requests[paths.index("/api/v1/auth/refresh") + 1:]]
        assert after and all("FAKEREFRESHED" in q["headers"].get("Authorization", "") for q in after)
        assert r.returncode == 0, r.stderr[-1500:]
        assert count(out) == {"refused": 0, "hosts": [], "loaded": True}  # nothing else was tried: no refusal
