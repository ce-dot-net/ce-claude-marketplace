#!/usr/bin/env python3
"""R3c RED — DESIGN §14 engine contract: search.js / learn.js stdin-stdout + wire behavior.

search.js: stdin JSON {query, project, org, session_id?, top_k?} -> stdout EXACTLY the
  `ace-cli search --json` object (the core searchPatterns result), exit 0. Uses the core's
  createContext + AceClient (NO config request, no threshold, no section: the server applies
  its own threshold, the core fills the section ->
  searchPatterns with session_id for the server-side stamp, include_metadata, expandNeighbors).
  Never opens sessions.db. X-ACE-Client: claude-code-plugin/<plugin.json version>.
  Gate failure -> exit 3 (no stdout JSON); runtime/server failure -> exit 1, error on stderr.
learn.js: `node learn.js --transcript F --json [--retrieval-id R] [--applied-log-ids a,b]
  [--verbosity V] [--timeout MS] [--no-stream]` performs the same requests as
  `ace-cli learn --no-stream` (GET /api/v1/config, POST /traces; storeExecutionTrace, never the
  stream), prints the CLI's --json success object, exits non-zero on 401/500 with the error on stderr.

Fake-core tests run anywhere with node; real-core tests use the installed @ace-sdk/core against a
localhost fake server (tests/engine_fake_server.py) with a fake config + localhost fetch guard.
"""
import json
import os
import subprocess

import pytest

import engine_harness as E

pytestmark = pytest.mark.skipif(E.node_bin() is None, reason="node not installed")
def needs_real(f):  # out of the default gate (conftest): real core subprocesses are load-sensitive
    return pytest.mark.real_engine(pytest.mark.skipif(E.real_core_dir() is None, reason="real ace-cli/@ace-sdk/core not installed")(f))


def _search_js(bin_dir, payload, **env):
    e = dict(os.environ, PATH=E.path_with(bin_dir))
    e.pop("ACE_CLIENT_ID", None)
    e.update(env)
    return subprocess.run([E.node_bin(), str(E.ENGINE / "search.js")], input=json.dumps(payload),
                          capture_output=True, text=True, env=e, timeout=30)


# ---------------------------------------------------------------- fake core (contract)

@pytest.fixture
def fake_core(tmp_path):
    bin_dir = E.make_prefix(tmp_path)
    return bin_dir, tmp_path / "core.log"


def test_search_stdout_is_exactly_the_core_result(fake_core):
    bin_dir, log = fake_core
    r = _search_js(bin_dir, {"query": "fix hook json", "org": "org_a", "project": "prj_b"},
                   ACE_FAKE_CORE_LOG=str(log))
    assert r.returncode == 0, r.stderr
    assert json.loads(r.stdout) == E.CORE_RESPONSE


def test_search_uses_the_core_result_switches_as_is(fake_core):
    """core >= 3.4.0 passes render_full_pct/feedback_downvote through: the result wins over the raw wrap."""
    bin_dir, log = fake_core
    r = _search_js(bin_dir, {"query": "q", "org": "o", "project": "p"}, ACE_FAKE_CORE_MODE="raw_new")
    assert r.returncode == 0, r.stderr
    out = json.loads(r.stdout)
    assert (out["feedback_downvote"], out["render_full_pct"]) == (True, 0)


def test_search_recovers_switches_from_the_raw_body_on_older_core(fake_core):
    bin_dir, log = fake_core
    r = _search_js(bin_dir, {"query": "q", "org": "o", "project": "p"}, ACE_FAKE_CORE_MODE="raw_old")
    assert r.returncode == 0, r.stderr
    out = json.loads(r.stdout)
    assert (out["feedback_downvote"], out["render_full_pct"]) == (False, 9)


def test_search_recovers_followup_judging_from_the_raw_body_on_older_core(fake_core):
    """8.4.3: followup_judging ("shadow" or true) rides the same capture list as feedback_downvote."""
    bin_dir, log = fake_core
    r = _search_js(bin_dir, {"query": "q", "org": "o", "project": "p"}, ACE_FAKE_CORE_MODE="raw_old")
    assert r.returncode == 0, r.stderr
    assert json.loads(r.stdout)["followup_judging"] == "shadow"


def test_search_recovers_feedback_unresolved_from_the_raw_body_on_older_core(fake_core):
    """8.4.3: feedback_unresolved (exactly true = on) rides the same capture list."""
    bin_dir, log = fake_core
    r = _search_js(bin_dir, {"query": "q", "org": "o", "project": "p"}, ACE_FAKE_CORE_MODE="raw_old")
    assert r.returncode == 0, r.stderr
    assert json.loads(r.stdout)["feedback_unresolved"] is True


def test_search_passes_query_session_topk_and_context_without_threshold_or_config(fake_core):
    bin_dir, log = fake_core
    r = _search_js(bin_dir, {"query": "fix hook json", "org": "org_a", "project": "prj_b",
                             "session_id": "tsid-42", "top_k": 8}, ACE_FAKE_CORE_LOG=str(log))
    assert r.returncode == 0, r.stderr
    rows = E.read_jsonl(log)
    ctx = [x for x in rows if x["op"] == "context"]
    assert ctx and ctx[0]["org"] == "org_a" and ctx[0]["project"] == "prj_b"
    s = [x for x in rows if x["op"] == "search"][0]["params"]
    assert s["query"] == "fix hook json"
    assert s["session_id"] == "tsid-42"
    assert s["top_k"] == 8
    # no threshold and no section from the engine (the server applies its own threshold, the core fills the section), and no config request
    assert s.get("threshold") is None and s.get("section") is None
    assert not [x for x in rows if x["op"] == "config"]
    assert s.get("include_metadata") is True


def test_search_without_topk_sends_no_top_k(fake_core):
    """8.4.12: the plugin sends no fixed top_k: without one in the input the server's adaptive default decides (the config's search_top_k = 100 is not forwarded)."""
    bin_dir, log = fake_core
    r = _search_js(bin_dir, {"query": "q", "org": "o", "project": "p"}, ACE_FAKE_CORE_LOG=str(log))
    assert r.returncode == 0, r.stderr
    s = [x for x in E.read_jsonl(log) if x["op"] == "search"][0]["params"]
    assert "top_k" not in s or s["top_k"] is None
    assert not s.get("session_id")


def test_search_sets_x_ace_client_plugin_version(fake_core):
    """§14: X-ACE-Client = claude-code-plugin/<version> (ace-cli hard-codes `cli`, m3 V1)."""
    bin_dir, log = fake_core
    r = _search_js(bin_dir, {"query": "q", "org": "o", "project": "p"}, ACE_FAKE_CORE_LOG=str(log))
    assert r.returncode == 0, r.stderr
    ctor = [x for x in E.read_jsonl(log) if x["op"] == "ctor"][0]
    assert ctor["customHeaders"]["X-ACE-Client"] == "claude-code-plugin/" + E.plugin_version()


def test_search_runtime_failure_exits_1_with_stderr(fake_core):
    bin_dir, log = fake_core
    r = _search_js(bin_dir, {"query": "q", "org": "o", "project": "p"}, ACE_FAKE_CORE_LOG=str(log),
                   ACE_FAKE_CORE_MODE="throw")
    assert r.returncode == 1
    assert "500" in r.stderr
    assert not r.stdout.strip()


def test_search_gate_failure_exits_3(tmp_path):
    bin_dir = E.make_prefix(tmp_path, version="3.1.0")
    r = _search_js(bin_dir, {"query": "q", "org": "o", "project": "p"})
    assert r.returncode == 3
    assert not r.stdout.strip()


def test_search_rejects_bad_stdin(fake_core):
    bin_dir, _ = fake_core
    assert (E.ENGINE / "search.js").is_file()
    e = dict(os.environ, PATH=E.path_with(bin_dir))
    r = subprocess.run([E.node_bin(), str(E.ENGINE / "search.js")], input="not json",
                       capture_output=True, text=True, env=e, timeout=30)
    assert r.returncode != 0 and not r.stdout.strip()


def _learn_js(bin_dir, args, **env):
    e = dict(os.environ, PATH=E.path_with(bin_dir), ACE_ORG_ID="o", ACE_PROJECT_ID="p")
    e.update(env)
    return subprocess.run([E.node_bin(), str(E.ENGINE / "learn.js")] + args, capture_output=True,
                          text=True, env=e, timeout=30)


def _trace(tmp_path):
    p = tmp_path / "trace.json"
    p.write_text(json.dumps({"task": "fix the hook", "trajectory": [], "result": {"success": True},
                             "playbook_used": [], "timestamp": "2026-11-02T00:00:00Z"}))
    return p


def test_learn_uses_sync_post_and_f080_fields(fake_core, tmp_path):
    bin_dir, log = fake_core
    r = _learn_js(bin_dir, ["--transcript", str(_trace(tmp_path)), "--json", "--verbosity", "detailed",
                            "--retrieval-id", "ret-9", "--applied-log-ids", "101,102"],
                  ACE_FAKE_CORE_LOG=str(log))
    assert r.returncode == 0, r.stderr
    rows = E.read_jsonl(log)
    assert not [x for x in rows if x["op"] == "learn_stream"], "learn must be --no-stream (sync POST)"
    t = [x for x in rows if x["op"] == "learn"][0]["trace"]
    assert t["task"] == "fix the hook"
    assert t["retrieval_id"] == "ret-9"
    assert t["applied_log_ids"] == [101, 102]
    out = json.loads(r.stdout)
    assert out["success"] is True and out["task"] == "fix the hook"
    assert out["message"] == "Execution trace stored successfully"


def test_learn_caps_applied_log_ids_at_20(fake_core, tmp_path):
    """Server 5.15.8: > 20 applied_log_ids = 'all shown' -> the trace falls to COLD. The engine keeps the first 20."""
    bin_dir, log = fake_core
    r = _learn_js(bin_dir, ["--transcript", str(_trace(tmp_path)), "--json",
                            "--applied-log-ids", ",".join(str(i) for i in range(1, 26))], ACE_FAKE_CORE_LOG=str(log))
    assert r.returncode == 0, r.stderr
    t = [x for x in E.read_jsonl(log) if x["op"] == "learn"][0]["trace"]
    assert t["applied_log_ids"] == list(range(1, 21))
    p = tmp_path / "t2.json"
    p.write_text(json.dumps(dict(json.loads(_trace(tmp_path).read_text()), applied_log_ids=list(range(30)))))
    log.write_text("")
    assert _learn_js(bin_dir, ["--transcript", str(p), "--json"], ACE_FAKE_CORE_LOG=str(log)).returncode == 0
    assert [x for x in E.read_jsonl(log) if x["op"] == "learn"][0]["trace"]["applied_log_ids"] == list(range(20))


def _posted(fake_core, tmp_path, trace_extra, args):
    bin_dir, log = fake_core
    p = tmp_path / "ae.json"
    p.write_text(json.dumps(dict(json.loads(_trace(tmp_path).read_text()), **trace_extra)))
    r = _learn_js(bin_dir, ["--transcript", str(p), "--json"] + args, ACE_FAKE_CORE_LOG=str(log))
    assert r.returncode == 0, r.stderr
    return [x for x in E.read_jsonl(log) if x["op"] == "learn"][0]["trace"]


def test_learn_prunes_applied_evidence_to_the_posted_ids(fake_core, tmp_path):
    """trace.applied_evidence names exactly the applied_log_ids that are POSTED: a key outside them is dropped before the request."""
    ev = {"101": "declared", "102": "token", "999": "mentioned"}
    t = _posted(fake_core, tmp_path, {"applied_evidence": ev}, ["--applied-log-ids", "101,102"])
    assert t["applied_log_ids"] == [101, 102]
    assert t["applied_evidence"] == {"101": "declared", "102": "token"}


def test_learn_applied_evidence_follows_the_20_cut(fake_core, tmp_path):
    ev = {str(i): "token" for i in range(1, 26)}
    t = _posted(fake_core, tmp_path, {"applied_evidence": ev}, ["--applied-log-ids", ",".join(str(i) for i in range(1, 26))])
    assert t["applied_log_ids"] == list(range(1, 21))
    assert sorted(t["applied_evidence"], key=int) == [str(i) for i in range(1, 21)]


def test_learn_without_applied_evidence_posts_none(fake_core, tmp_path):
    t = _posted(fake_core, tmp_path, {}, ["--applied-log-ids", "101"])
    assert "applied_evidence" not in t


def test_learn_forwards_unknown_top_level_trace_fields(fake_core, tmp_path):
    """The trace body goes to the server verbatim (render_variant, conversation_id, the per-source counters)."""
    bin_dir, log = fake_core
    extra = {"used_ids_model": 2, "used_ids_tokens": 3, "render_variant": "full", "conversation_id": "c-1"}
    p = tmp_path / "t3.json"
    p.write_text(json.dumps(dict(json.loads(_trace(tmp_path).read_text()), **extra)))
    assert _learn_js(bin_dir, ["--transcript", str(p), "--json", "--applied-log-ids", "5"], ACE_FAKE_CORE_LOG=str(log)).returncode == 0
    t = [x for x in E.read_jsonl(log) if x["op"] == "learn"][0]["trace"]
    assert {k: t[k] for k in extra} == extra and t["applied_log_ids"] == [5]


def test_learn_forwards_user_messages_and_omitted_count_verbatim(fake_core, tmp_path):
    """8.4.21 C515: trace.user_messages (+ user_messages_omitted) are unknown keys to the engine: they reach storeExecutionTrace unchanged;
    a trace without them has neither key (the engine adds nothing)."""
    bin_dir, log = fake_core
    um = [{"after_step": 3, "text": "no, use the other file", "truncated": False, "ts": "2026-12-21T10:00:00.000Z"}]
    p = tmp_path / "t_um.json"
    p.write_text(json.dumps(dict(json.loads(_trace(tmp_path).read_text()), user_messages=um, user_messages_omitted=2)))
    assert _learn_js(bin_dir, ["--transcript", str(p), "--json"], ACE_FAKE_CORE_LOG=str(log)).returncode == 0
    t = [x for x in E.read_jsonl(log) if x["op"] == "learn"][-1]["trace"]
    assert t["user_messages"] == um and t["user_messages_omitted"] == 2
    q = tmp_path / "t_plain.json"
    q.write_text(_trace(tmp_path).read_text())
    assert _learn_js(bin_dir, ["--transcript", str(q), "--json"], ACE_FAKE_CORE_LOG=str(log)).returncode == 0
    t = [x for x in E.read_jsonl(log) if x["op"] == "learn"][-1]["trace"]
    assert "user_messages" not in t and "user_messages_omitted" not in t


def test_learn_server_error_exits_nonzero(fake_core, tmp_path):
    bin_dir, log = fake_core
    r = _learn_js(bin_dir, ["--transcript", str(_trace(tmp_path)), "--json"], ACE_FAKE_CORE_LOG=str(log),
                  ACE_FAKE_CORE_MODE="throw")
    assert r.returncode not in (0, 3)
    assert "500" in r.stderr
    assert '"success": true' not in r.stdout and '"success":true' not in r.stdout


def test_learn_gate_failure_exits_3_before_any_request(tmp_path):
    bin_dir = E.make_prefix(tmp_path, no_export=True)
    log = tmp_path / "core.log"
    r = _learn_js(bin_dir, ["--transcript", str(_trace(tmp_path)), "--json"], ACE_FAKE_CORE_LOG=str(log))
    assert r.returncode == 3
    assert not [x for x in E.read_jsonl(log) if x["op"] == "learn"]


# ---------------------------------------------------------------- real core vs localhost fake server

@pytest.fixture
def real(tmp_path):
    srv = E.FakeServer(tmp_path)
    (tmp_path / "pfx").mkdir()
    bin_dir = E.make_prefix(tmp_path / "pfx", core="real")
    yield bin_dir, srv, E.sdk_env(tmp_path, srv)
    srv.stop()


@needs_real
def test_real_core_search_headers_and_session_stamp(real, tmp_path):
    bin_dir, srv, env = real
    env["PATH"] = E.path_with(bin_dir)
    r = subprocess.run([E.node_bin(), str(E.ENGINE / "search.js")],
                       input=json.dumps({"query": "hook json", "org": "org_fake", "project": "prj_fake",
                                         "session_id": "tsid-real", "top_k": 5}),
                       capture_output=True, text=True, env=env, timeout=60)
    assert r.returncode == 0, r.stderr
    assert json.loads(r.stdout)["retrieval_id"] == "ret-fake-1"
    reqs = srv.requests()
    post = [q for q in reqs if q["path"].startswith("/patterns/search")]
    assert len(post) == 1
    assert post[0]["body"]["session_id"] == "tsid-real"
    assert post[0]["body"]["top_k"] == 5
    for q in reqs:
        if q["path"].startswith(("/patterns/search", "/api/v1/config")):
            assert q["headers"].get("X-ACE-Client") == "claude-code-plugin/" + E.plugin_version(), q
            assert q["headers"].get("User-Agent", "").startswith("ace-sdk/"), q
    assert not (tmp_path / "home" / ".ace-cache" / "sessions.db").exists(), "engine must never open sessions.db"


@needs_real
@pytest.mark.parametrize("extra", [{"interactive": False, "human_prompt_count": 0}, {"interactive": True, "human_prompt_count": 3},
                                   {"interactive": True}, {}])
def test_real_core_search_body_carries_the_headless_fields(real, tmp_path, extra):
    """8.2.3: the real core's searchPatterns body is a plain object; the engine adds the two fields, each only when sent."""
    bin_dir, srv, env = real
    env["PATH"] = E.path_with(bin_dir)
    r = subprocess.run([E.node_bin(), str(E.ENGINE / "search.js")],
                       input=json.dumps({"query": "hook json", "org": "org_fake", "project": "prj_fake", **extra}),
                       capture_output=True, text=True, env=env, timeout=60)
    assert r.returncode == 0, r.stderr
    body = [q["body"] for q in srv.requests() if q["path"].startswith("/patterns/search")][0]
    assert {k: body[k] for k in ("interactive", "human_prompt_count") if k in body} == extra
    assert body["pattern"]["content"] == "hook json"


SWITCHES_843 = {"followup_judging": "shadow", "feedback_unresolved": True, "feedback_downvote": True, "feedback_upvote": False,
                "render_full_pct": 40, "render_control_pct": 10, "client_policy": {"min_plugin_version": "8.1.0"}, "full_steps": False}


@needs_real
def test_real_ace_cli_search_json_passes_every_server_switch_through(tmp_path):
    """8.4.3 (deep check of the CLI fallback): the INSTALLED `ace-cli search --stdin --json` (its own @ace-sdk/core) prints every
    top-level server switch of the /patterns/search answer unchanged, so the mod treats a CLI answer like an engine answer."""
    srv = E.FakeServer(tmp_path, FAKE_SEARCH_EXTRA=json.dumps(SWITCHES_843))
    try:
        cli = subprocess.run([E.real_cli_path(), "search", "--stdin", "--json"], input="hook json",
                             capture_output=True, text=True, env=E.sdk_env(tmp_path, srv), timeout=60)
        assert cli.returncode == 0, cli.stderr
        out = json.loads(cli.stdout)
        assert {k: out.get(k, "<missing>") for k in SWITCHES_843} == SWITCHES_843
    finally:
        srv.stop()


@needs_real
def test_real_core_search_parity_with_ace_cli_on_fake_server(real, tmp_path):
    """Same server answer -> engine JSON == `ace-cli search --json` JSON (hermetic parity)."""
    bin_dir, srv, env = real
    cli = subprocess.run([E.real_cli_path(), "search", "--stdin", "--json"], input="hook json",
                         capture_output=True, text=True, env=env, timeout=60)
    assert cli.returncode == 0, cli.stderr
    env["PATH"] = E.path_with(bin_dir)
    lib = subprocess.run([E.node_bin(), str(E.ENGINE / "search.js")],
                         input=json.dumps({"query": "hook json", "org": "org_fake", "project": "prj_fake"}),
                         capture_output=True, text=True, env=env, timeout=60)
    assert lib.returncode == 0, lib.stderr
    out = json.loads(lib.stdout)
    switches = {k: out.pop(k) for k in ("feedback_downvote", "render_full_pct") if k in out}
    cli_out = json.loads(cli.stdout)
    for k in switches:  # a CLI on core >= 3.4.0 (the pinned 4.4.4) passes them through too, an older one drops them
        assert cli_out.pop(k, switches[k]) == switches[k]
    assert out == cli_out  # parity, plus the server switches an older core (and so the CLI) drops
    assert switches == {"feedback_downvote": True, "render_full_pct": 0}
    bodies = [q["body"] for q in srv.requests() if q["path"].startswith("/patterns/search")]
    for body in bodies:  # searchPatterns generates these two per call (temp_search_<Date.now()>)
        del body["pattern"]["id"], body["pattern"]["created_at"]
    # 8.4.12: the engine sends no fixed top_k; the pinned CLI (not ours to change) adds the config's search_top_k = 100 itself
    assert len(bodies) == 2 and bodies[1] == {k: v for k, v in bodies[0].items() if k != "top_k"} and bodies[0]["top_k"] == 100, "same search request body as the CLI, minus its own top_k"


def _learn_pair(real, tmp_path, mode_env=None):
    bin_dir, srv, env = real
    tr = _trace(tmp_path)
    flags = ["--transcript", str(tr), "--json", "--retrieval-id", "ret-77", "--applied-log-ids", "5,6"]
    cli = subprocess.run([E.real_cli_path(), "learn"] + flags + ["--no-stream"], capture_output=True,
                         text=True, env=env, timeout=60)
    n_cli = len(srv.requests())
    env = dict(env, PATH=E.path_with(bin_dir))
    lib = subprocess.run([E.node_bin(), str(E.ENGINE / "learn.js")] + flags, capture_output=True,
                         text=True, env=env, timeout=60)
    reqs = srv.requests()
    return cli, lib, reqs[:n_cli], reqs[n_cli:]


@needs_real
def test_real_core_learn_equals_ace_cli_no_stream(real, tmp_path):
    cli, lib, rc, rl = _learn_pair(real, tmp_path)
    assert cli.returncode == 0, cli.stderr
    assert lib.returncode == 0, lib.stderr
    # only the trace POSTs are compared: the CLI's cached GET /api/v1/config makes the full list order-dependent
    rl, rc = [q for q in rl if q["path"] == "/traces"], [q for q in rc if q["path"] == "/traces"]
    assert [(q["method"], q["path"]) for q in rl] == [(q["method"], q["path"]) for q in rc]
    assert ("POST", "/traces") in [(q["method"], q["path"]) for q in rl]
    bc = [q["body"] for q in rc if q["path"] == "/traces"][0]
    bl = [q["body"] for q in rl if q["path"] == "/traces"][0]
    assert bl == bc, "trace body byte-equal to ace-cli learn --no-stream"
    assert bl["retrieval_id"] == "ret-77" and bl["applied_log_ids"] == [5, 6]
    assert json.loads(lib.stdout) == json.loads(cli.stdout)
    hdr = [q for q in rl if q["path"] == "/traces"][0]["headers"]
    assert hdr.get("X-ACE-Client") == "claude-code-plugin/" + E.plugin_version()


@needs_real
@pytest.mark.parametrize("mode", ["401", "500"])
def test_real_core_learn_nonzero_on_server_error(tmp_path, mode):
    srv = E.FakeServer(tmp_path, mode=mode)
    try:
        (tmp_path / "pfx").mkdir()
        bin_dir = E.make_prefix(tmp_path / "pfx", core="real")
        env = E.sdk_env(tmp_path, srv, PATH=E.path_with(bin_dir))
        r = subprocess.run([E.node_bin(), str(E.ENGINE / "learn.js"), "--transcript", str(_trace(tmp_path)),
                            "--json"], capture_output=True, text=True, env=env, timeout=60)
        assert r.returncode != 0
        assert "Cannot find module" not in r.stderr, r.stderr[:300]
        assert any(x in r.stderr for x in ("401", "expired", "500")), r.stderr[:300]
        assert '"success"' not in r.stdout
        assert [q for q in srv.requests() if q["path"] == "/traces"], "the trace POST was attempted"
    finally:
        srv.stop()


@needs_real
def test_stalled_graph_refresh_does_not_hold_the_search_result(tmp_path, monkeypatch):
    """The result is on stdout before the core's background edge refresh; a stalled refresh must not
    outlive the hook budget (subprocess.run would time out and discard the printed patterns)."""
    monkeypatch.setenv("FAKE_GRAPH_DELAY", "40")
    srv = E.FakeServer(tmp_path)
    try:
        (tmp_path / "pfx").mkdir()
        env = E.sdk_env(tmp_path, srv, PATH=E.path_with(E.make_prefix(tmp_path / "pfx", core="real")))
        r = subprocess.run([E.node_bin(), str(E.ENGINE / "search.js")],
                           input=json.dumps({"query": "hook json", "org": "org_fake", "project": "prj_fake"}),
                           capture_output=True, text=True, env=env, timeout=25)
        assert r.returncode == 0, r.stderr
        assert json.loads(r.stdout)["retrieval_id"] == "ret-fake-1"
        assert any("graph" in q["path"] for q in srv.requests()), "the refresh must really have started"
    finally:
        srv.stop()


def test_learn_without_applied_flag_sends_an_empty_list(fake_core, tmp_path):
    bin_dir, log = fake_core
    r = _learn_js(bin_dir, ["--transcript", str(_trace(tmp_path)), "--json"], ACE_FAKE_CORE_LOG=str(log))
    assert r.returncode == 0, r.stderr
    t = [x for x in E.read_jsonl(log) if x["op"] == "learn"][0]["trace"]
    assert t["applied_log_ids"] == []



@needs_real
def test_real_core_search_passes_the_server_switches_through(real, tmp_path):
    """The core rebuilds its search result from a fixed field list; the engine must keep the server's
    feedback_downvote and render_full_pct (the downvote gate and the full kill switch)."""
    bin_dir, srv, env = real
    env["PATH"] = E.path_with(bin_dir)
    r = subprocess.run([E.node_bin(), str(E.ENGINE / "search.js")],
                       input=json.dumps({"query": "hook json", "org": "org_fake", "project": "prj_fake"}),
                       capture_output=True, text=True, env=env, timeout=60)
    assert r.returncode == 0, r.stderr
    out = json.loads(r.stdout)
    assert out["feedback_downvote"] is True and out["render_full_pct"] == 0


# ---- 8.4.12: the applied_log_ids cap, ONE rule (mod/lib/evidence.ts coveredBy) mirrored in learn.js; the same cases run in mod/tests/applied_cap.test.ts ----
CAP_FIX = json.loads((E.ENGINE.parent / "tests-fixtures" / "applied-cap" / "cases.json").read_text())


def test_applied_cap_mod_fixture_is_in_sync():
    wrapper = (E.ENGINE.parent / "mod" / "tests" / "fixtures" / "applied_cap_cases.ts").read_text()
    assert json.loads(wrapper.split("CAP_JSON = ", 1)[1].strip()) == json.dumps(CAP_FIX["cases"])


def _cap_trace(tmp_path, c, via):
    # via "flag" (production): the trace file carries the mod's own (already cut) list, the full list reaches learn.js through --applied-log-ids;
    # via "file": the whole list sits in the transcript file and there is no flag
    t = dict(json.loads(_trace(tmp_path).read_text()), applied_log_ids=c["applied"][:20] if via == "flag" else c["applied"])
    if c["shown"] is not None:  # the production field names: shown_by_retrieval [{retrieval_id, shown_log_ids}]
        t["shown_by_retrieval"] = c["shown"]
    p = tmp_path / "cap.json"
    p.write_text(json.dumps(t))
    return p


def _cap_args(c, via):
    return ["--applied-log-ids", ",".join(map(str, c["applied"]))] if via == "flag" else []


VIA = pytest.mark.parametrize("via", ["flag", "file"])


@VIA
@pytest.mark.parametrize("c", CAP_FIX["cases"], ids=[c["name"] for c in CAP_FIX["cases"]])
def test_learn_applied_cap_rule_matches_the_mod(fake_core, tmp_path, c, via):
    bin_dir, log = fake_core
    assert _learn_js(bin_dir, ["--transcript", str(_cap_trace(tmp_path, c, via)), "--json"] + _cap_args(c, via), ACE_FAKE_CORE_LOG=str(log)).returncode == 0
    t = [x for x in E.read_jsonl(log) if x["op"] == "learn"][0]["trace"]
    assert t["applied_log_ids"] == c["expect"]
    assert t.get("shown_by_retrieval") == c["shown"]  # the field itself reaches the sender, untouched


@needs_real
@VIA
@pytest.mark.parametrize("c", CAP_FIX["cases"], ids=[c["name"] for c in CAP_FIX["cases"]])
def test_real_core_post_body_carries_the_capped_applied_log_ids(real, tmp_path, c, via):
    """P2a: through the real core's HTTP POST /traces (the body the server gets), production field names."""
    bin_dir, srv, env = real
    env = dict(env, PATH=E.path_with(bin_dir))
    r = subprocess.run([E.node_bin(), str(E.ENGINE / "learn.js"), "--transcript", str(_cap_trace(tmp_path, c, via)), "--json"] + _cap_args(c, via), capture_output=True, text=True, env=env, timeout=60)  # the production flag override
    assert r.returncode == 0, r.stderr
    body = [q["body"] for q in srv.requests() if q["path"] == "/traces"][0]
    assert body["applied_log_ids"] == c["expect"]
    assert body.get("shown_by_retrieval") == c["shown"], "shown_by_retrieval survives in the POST body"
