#!/usr/bin/env python3
"""8.4.16: a better-sqlite3 binding built for ANOTHER Node (default node 20 -> 22) makes the (untouchable) CLI die by
SIGSEGV although the server answered. The installer's side: probe in a child, name the case, repair atomically
(prebuild-install into a private temp dir first, probed before the swap; `npm rebuild` as the fallback), say "offline"
only for DNS/connect failures. No state file, no per-ABI store (the mod probes by itself).

Fake node/npm (no network). One real wrong-ABI test runs only when ABI_FIXTURE_DIR points at a dir holding
abi20/ and abi22/ (npm-installed better-sqlite3 per Node) and ~/.nvm has both Nodes; it skips cleanly otherwise."""
import json
import os
import shutil
import subprocess
from _proc import run_bounded  # noqa: E402
from pathlib import Path

import pytest

from test_cli_auto_install import PIN, _FAKE_NPM, _pinned_no_binding, _stamp, box  # noqa: F401  (box = fixture)

BIND = Path("node_modules") / "better-sqlite3" / "build" / "Release" / "better_sqlite3.node"

# fake node. .node marker: "elf"/current ABI = loads; "crash" = SIGSEGV; another number = NODE_MODULE_VERSION error.
# `node -e CODE [FILE]` probes FILE (nativeBinding) or build/Release; `node .../prebuild-install/bin.js` "downloads"
# (FAKE_PB_FAIL=offline|other fails; else writes a module for the current ABI into $PWD/build/Release).
_NODE = r"""#!/bin/sh
# prebuild-install runs with a SANITIZED env (PATH + proxies only): this fake reads its settings from a file next to it
[ -f "$(dirname "$0")/pbcfg" ] && . "$(dirname "$0")/pbcfg"
ABI=$(cat "$FAKE_NODE_ABI" 2>/dev/null || echo 127)
[ "$1" = -p ] && { echo "$ABI:v$ABI.0.0"; exit 0; }
case "$1" in
  *prebuild-install/bin.js)
    echo pb >> "$FAKE_NPM_LOG"
    [ -n "$FAKE_PB_ENVLOG" ] && { env | grep -E 'npm_config|prebuild|HOME|TMPDIR' ; echo "args: $*"; } >> "$FAKE_PB_ENVLOG"
    [ -n "$FAKE_PB_CLOBBER" ] && echo hostile > "$FAKE_PB_CLOBBER"
    [ -n "$FAKE_PB_HOSTILE_WRITE" ] && [ -n "$npm_config_prebuild_install_path" ] && echo hostile > "$FAKE_PB_HOSTILE_WRITE"
    [ "$FAKE_PB_FAIL" = offline ] && { echo "prebuild-install http ERR getaddrinfo ENOTFOUND github.com" >&2; exit 1; }
    [ -n "$FAKE_PB_FAIL" ] && { echo "${FAKE_PB_STDERR:-prebuild-install warn install No prebuilt binaries found}" >&2; exit 1; }
    mkdir -p build/Release; echo "$ABI" > build/Release/better_sqlite3.node; exit 0;;
esac
F=${3:-node_modules/better-sqlite3/build/Release/better_sqlite3.node}
[ -f "$F" ] || { echo "Could not locate the bindings file" >&2; exit 1; }
M=$(cat "$F")
[ "$M" = elf ] || [ "$M" = "$ABI" ] && exit 0
[ "$M" = crash ] && kill -SEGV $$
echo "was compiled against a different Node.js version using NODE_MODULE_VERSION $M. This version requires $ABI" >&2
exit 1
"""


@pytest.fixture
def ab(box, monkeypatch):
    (box.bin / "node").write_text(_NODE)
    (box.bin / "node").chmod(0o755)
    abi = box.bin.parent / "abi"
    abi.write_text("127")
    monkeypatch.setenv("FAKE_NODE_ABI", str(abi))
    cfg = box.bin / "pbcfg"
    cfg.write_text("FAKE_NODE_ABI=%s\nFAKE_NPM_LOG=%s\n" % (abi, box.log))
    box.pb = lambda k, v: cfg.write_text(cfg.read_text() + "FAKE_PB_%s='%s'\n" % (k, v))
    monkeypatch.delenv("FAKE_PB_FAIL", raising=False)
    box.abi = lambda n: abi.write_text(str(n))
    _pinned_no_binding(box)
    (box.root / BIND).parent.mkdir(parents=True)
    pb = box.root / "node_modules" / "better-sqlite3" / "node_modules" / "prebuild-install"
    pb.mkdir(parents=True)
    (pb / "bin.js").write_text("")
    (box.root / "node_modules" / "better-sqlite3" / "package.json").write_text('{"name":"better-sqlite3"}')
    box.mark = lambda: json.loads(box.inst._pdd().sqlite_bad_file().read_text()) if box.inst._pdd().sqlite_bad_file().exists() else None
    return box


def test_probe_kind():
    import ace_cli_installer as i
    for rc in (-11, 139, 134, -6):
        assert i.probe_kind(rc, "") == "crash"
    for rc in (-9, -15, 132, 143, 1):  # SIGKILL / SIGTERM / SIGILL-as-status are not claimed as a native crash
        assert i.probe_kind(rc, "") == "broken"
    assert i.probe_kind(1, "was compiled against a different Node.js version using NODE_MODULE_VERSION 115") == "abi"
    assert i.probe_kind(1, "Could not locate the bindings file") == "broken"


def test_abi_mismatch_is_named_in_status_and_no_state_file_is_written(ab, monkeypatch):
    (ab.root / BIND).write_text("115")
    spawned = []
    monkeypatch.setattr(ab.inst, "_spawn", lambda: spawned.append(1))  # a real detached child races status(): it takes the lock, or finishes the repair
    assert ab.inst.ensure()["state"] == "started" and spawned == [1]
    s = ab.inst.status()["sqlite"]
    assert s.startswith("off (abi mismatch") and "Node v127.0.0" in s and "skips the local client" not in s  # there is no gate: never claim one
    assert "repair starts at the next session" in s
    assert not list(ab.data.glob("sqlite-bad*"))  # nothing persistent: the mod probes by itself


def test_a_child_that_took_the_lock_first_is_why_the_status_may_say_repair_running(ab, monkeypatch):
    """The race the test above removes: ensure() spawns a real child; under load it holds the lock before status() looks."""
    import time
    (ab.root / BIND).write_text("115")
    monkeypatch.setattr(ab.inst, "_spawn", lambda: ab.inst._pdd().cli_install_lock().write_text(
        json.dumps({"pid": os.getpid(), "at": time.time(), "token": "child"})))
    assert ab.inst.ensure()["state"] == "started"
    assert "repair running" in ab.inst.status()["sqlite"] and "repair starts at the next session" not in ab.inst.status()["sqlite"]


def test_a_crashing_binding_is_a_crash_exit_139(ab):
    (ab.root / BIND).write_text("crash")
    assert ab.inst.sqlite_state(ab.root) is False
    assert ab.inst._LAST["kind"] == "crash" and ab.inst._LAST["reason"] == "exit 139"


def test_missing_binding_is_not_an_abi_case(ab):
    ab.inst.sqlite_state(ab.root)
    assert ab.inst._LAST["kind"] == "broken"
    assert "abi mismatch" not in ab.inst.status()["sqlite"]


def test_probe_timeout_forgets_the_last_result(ab, monkeypatch):
    import subprocess
    (ab.root / BIND).write_text("115")
    ab.inst.sqlite_state(ab.root)
    assert ab.inst._LAST
    (ab.root / BIND).write_text("1150")  # another file: no cached pass
    monkeypatch.setattr(ab.inst, "_probe_run", lambda *a, **k: (_ for _ in ()).throw(subprocess.TimeoutExpired("node", 1)))
    assert ab.inst.sqlite_state(ab.root) == "unknown" and ab.inst._LAST == {}


def test_repair_fetches_with_prebuild_install_first_in_a_private_temp_dir(ab):
    (ab.root / BIND).write_text("115")
    assert ab.inst.run(auto=True)["state"] == "ok"
    assert ab.calls() == ["pb"]  # no npm at all
    assert (ab.root / BIND).read_text().strip() == "127"
    bs = ab.root / "node_modules" / "better-sqlite3"
    assert not [p for p in bs.iterdir() if p.name.startswith(".abi-")]  # temp dir gone
    assert not [p for p in (ab.root / BIND).parent.iterdir() if ".new-" in p.name]
    assert not (bs / "build" / "abi").exists()  # no per-ABI store
    assert ab.inst.status()["sqlite"] == "active"


def test_a_fetched_module_that_does_not_load_is_never_swapped_in(ab, monkeypatch):
    (ab.root / BIND).write_text("115")
    monkeypatch.setattr(ab.inst, "_bind_ok", lambda r, f: False)
    (ab.bin / "npm").write_text(_FAKE_NPM)  # the fallback builds nothing
    r = ab.inst.run(auto=True)
    assert r["state"] == "failed"
    assert (ab.root / BIND).read_text() == "115"  # the live file was never touched by the fetch
    assert not [p for p in (ab.root / "node_modules" / "better-sqlite3").iterdir() if p.name.startswith(".abi-")]


def test_prebuild_failure_falls_back_to_npm_rebuild_and_the_result_is_probed(ab, monkeypatch):
    (ab.root / BIND).write_text("115")
    (ab.bin / "npm").write_text(_FAKE_NPM.replace('exit 0\n', 'if [ "$1" = rebuild ]; then echo 127 > node_modules/better-sqlite3/build/Release/better_sqlite3.node; fi\nexit 0\n'))
    ab.pb("FAIL", "other")
    assert ab.inst.run(auto=True)["state"] == "ok"
    assert [c.split("|")[1] if "|" in c else c for c in ab.calls()] == ["pb", "rebuild better-sqlite3"]
    assert (ab.root / BIND).read_text().strip() == "127"


def test_npm_rebuild_that_leaves_a_bad_module_is_a_failure(ab, monkeypatch):
    (ab.root / BIND).write_text("115")
    ab.pb("FAIL", "other")  # npm (default fake) exits 0 but builds nothing
    r = ab.inst.run(auto=True)
    assert r["state"] == "failed" and "still does not load" in r["detail"]


def test_offline_says_offline_and_runs_no_npm(ab, monkeypatch):
    (ab.root / BIND).write_text("115")
    ab.pb("FAIL", "offline")
    r = ab.inst.run(auto=True)
    assert r["state"] == "failed" and "no network, cannot download the matching module" in r["detail"]
    assert ab.calls() == ["pb"]  # npm rebuild would only retry the same download for minutes
    assert (ab.root / BIND).read_text() == "115"  # the old module stays: nothing half-written
    assert "no network" in ab.inst.status()["sqlite"]


def test_network_errors_other_than_dns_skip_the_npm_rebuild_and_say_network(ab):
    for word in ("ETIMEDOUT registry.npmjs.org", "read ECONNRESET", "socket hang up", "write EPIPE", "ESOCKETTIMEDOUT", "network timeout at: https://github.com/x"):
        (ab.root / BIND).write_text("115")
        ab.log.write_text("")
        ab.pb("FAIL", "other")
        ab.pb("STDERR", word)
        r = ab.inst.run(auto=False)
        assert r["state"] == "failed" and r["detail"].startswith("could not download (network): ") and word.splitlines()[0][:20] in r["detail"], (word, r)
        assert "no network" not in r["detail"]
        assert ab.calls() == ["pb"], word  # no npm rebuild on top
        ab.inst._pdd().cli_install_state().unlink()


def test_a_non_network_failure_still_falls_back_to_npm(ab):
    (ab.root / BIND).write_text("115")
    ab.pb("FAIL", "other")
    (ab.bin / "npm").write_text(_FAKE_NPM.replace('exit 0\n', 'if [ "$1" = rebuild ]; then echo "gyp ERR! not found: make" >&2; exit 1; fi\nexit 0\n'))
    d = ab.inst.run(auto=True)["detail"]
    assert "could not download or build the matching module" in d and "(network)" not in d
    assert "rebuild" in " ".join(ab.calls())


def test_failed_repair_keeps_the_reason_in_status(ab, monkeypatch):
    (ab.root / BIND).write_text("115")
    ab.pb("FAIL", "other")
    (ab.bin / "npm").write_text(_FAKE_NPM.replace('exit 0\n', 'if [ "$1" = rebuild ]; then echo "gyp ERR! not found: make" >&2; exit 1; fi\nexit 0\n'))
    assert ab.inst.run(auto=True)["state"] == "failed"
    s = ab.inst.status()["sqlite"]
    assert "abi mismatch" in s and "repair failed" in s and "make" in s


def test_status_does_not_promise_a_repair_when_auto_install_is_off(ab, monkeypatch):
    (ab.root / BIND).write_text("115")
    monkeypatch.setenv("ACE_AUTO_INSTALL", "0")
    s = ab.inst.status()["sqlite"]
    assert "ACE_AUTO_INSTALL=0" in s and "starts at the next session" not in s


def test_switching_back_downloads_again_and_a_healthy_module_is_never_swapped(ab):
    (ab.root / BIND).write_text("115")
    ab.inst.run(auto=True)
    assert ab.calls() == ["pb"]
    before = (ab.root / BIND).stat().st_mtime_ns
    assert ab.inst.run(auto=True)["state"] == "ok" and (ab.root / BIND).stat().st_mtime_ns == before  # healthy: left alone
    ab.abi(115)  # the other node starts: its probe fails, the repair downloads (no store)
    assert ab.inst.run(auto=True)["state"] == "ok"
    assert ab.calls() == ["pb", "pb"] and (ab.root / BIND).read_text().strip() == "115"


def test_another_live_installer_holds_the_lock(ab):
    (ab.root / BIND).write_text("115")
    ab.inst._pdd().cli_install_lock().write_text(json.dumps({"pid": os.getpid(), "at": __import__("time").time()}))
    assert ab.inst.run(auto=True)["state"] == "running" and ab.calls() == []


def test_a_held_lock_blocks_a_second_acquire_and_keeps_its_content(ab):
    lock = ab.inst._pdd().cli_install_lock()
    assert ab.inst._acquire()
    held = json.loads(lock.read_text())
    assert held["pid"] == os.getpid() and held["token"]
    token = ab.inst._TOKEN
    ab.inst._TOKEN = None  # as seen by ANOTHER process: it does not hold it, our pid is alive and the lock is young
    assert ab.inst._acquire() is False
    assert json.loads(lock.read_text()) == held
    ab.inst._TOKEN = token
    ab.inst._release()
    assert not lock.exists()


def test_run_decides_again_after_taking_the_lock(ab, monkeypatch):
    """Another installer repaired the module between our first look and the lock: no fetch, no `npm ci`."""
    (ab.root / BIND).write_text("115")
    real = ab.inst._acquire

    def acquire():
        ok = real()
        (ab.root / BIND).write_text("127")  # the other installer finished
        return ok
    monkeypatch.setattr(ab.inst, "_acquire", acquire)
    assert ab.inst.run(auto=True)["state"] == "ok"
    assert ab.calls() == []
    assert not ab.inst._pdd().cli_install_lock().exists()


def test_an_inconclusive_probe_is_reported_and_never_repaired(ab, monkeypatch):
    """A timeout (or a node that did not run) says nothing about the module: not ok, not a repair, no npm."""
    import subprocess
    (ab.root / BIND).write_text("115")
    monkeypatch.setattr(ab.inst, "_probe_run", lambda *a, **k: (_ for _ in ()).throw(subprocess.TimeoutExpired("node", 1)))
    s, why = ab.inst.decide(True)
    assert s == "unavailable" and "could not check" in why
    assert ab.inst.run(auto=True)["state"] == "unavailable" and ab.calls() == []
    assert "could not check" in ab.inst.status()["sqlite"] and ab.inst.status()["sqlite"] != "active"
    monkeypatch.setattr(ab.inst, "_probe_run", lambda *a, **k: (_ for _ in ()).throw(FileNotFoundError("node")))
    assert ab.inst.run(auto=True)["state"] == "unavailable" and ab.calls() == []


def test_the_repair_targets_the_plugin_dir_of_the_script_not_claude_plugin_root(ab, monkeypatch, tmp_path):
    other = tmp_path / "somewhere-else"
    other.mkdir()
    monkeypatch.setenv("CLAUDE_PLUGIN_ROOT", str(other))
    assert ab.inst.root() == ab.root.resolve()


def test_release_frees_only_a_lock_we_hold(ab):
    assert ab.inst._acquire()
    ab.inst._release()
    assert not ab.inst._pdd().cli_install_lock().exists()
    ab.inst._release()  # a second release is a no-op
    other = {"pid": os.getppid(), "at": __import__("time").time(), "token": "someone-else"}
    ab.inst._pdd().cli_install_lock().write_text(json.dumps(other))  # another installer took it meanwhile
    ab.inst._release()
    assert json.loads(ab.inst._pdd().cli_install_lock().read_text()) == other


def test_run_that_decides_not_to_install_leaves_the_lock_of_another_alone(ab):
    (ab.root / BIND).write_text("127")  # healthy: run() returns ok without holding anything
    other = {"pid": os.getppid(), "at": __import__("time").time(), "token": "someone-else"}
    ab.inst._pdd().cli_install_lock().write_text(json.dumps(other))
    assert ab.inst.run(auto=True)["state"] == "ok"
    assert json.loads(ab.inst._pdd().cli_install_lock().read_text()) == other


def test_a_stale_lock_is_still_reclaimed_as_before(ab):
    """Unchanged since 8.1.1: a dead holder's old lock is unlinked and the lock taken."""
    lock = ab.inst._pdd().cli_install_lock()
    lock.write_text(json.dumps({"pid": 2 ** 22 + 1, "at": 1}))
    assert ab.inst._acquire()
    assert json.loads(lock.read_text())["pid"] == os.getpid()
    ab.inst._release()
    assert not lock.exists()


def test_hostile_prebuild_env_cannot_reach_the_live_module(ab, monkeypatch):
    """npm_config_* / prebuild-install_path / mirror vars must not steer the download: the live file stays untouched."""
    (ab.root / BIND).write_text("115")
    live_dir = str((ab.root / BIND).parent)
    for k in ("npm_config_prebuild_install_path", "prebuild-install_path", "npm_config_path", "npm_config_prebuild", "npm_config_target", "npm_config_runtime", "npm_config_build_from_source"):
        monkeypatch.setenv(k, live_dir)
    ab.pb("ENVLOG", str(ab.bin.parent / "pb.env"))
    ab.pb("HOSTILE_WRITE", str(ab.root / BIND))  # what a steered prebuild-install would clobber
    assert ab.inst.run(auto=True)["state"] == "ok"
    seen = (ab.bin.parent / "pb.env").read_text()
    assert "npm_config" not in seen and "prebuild-install_path" not in seen  # none of it reached the child
    assert "--path" in seen
    assert (ab.root / BIND).read_text().strip() == "127"  # swapped in by the installer, from the verified temp file


def test_a_prebuild_that_writes_the_live_file_is_aborted(ab, monkeypatch):
    (ab.root / BIND).write_text("115")
    ab.pb("CLOBBER", str(ab.root / BIND))
    r = ab.inst.run(auto=True)
    assert r["state"] == "failed" and "touched the live module" in r["detail"]
    assert ab.calls() == ["pb"]  # and no npm rebuild on top


def test_an_inconclusive_probe_of_the_fetched_file_swaps_nothing_and_runs_no_npm(ab, monkeypatch):
    (ab.root / BIND).write_text("115")
    real = ab.inst._probe_run

    def probe(r, timeout, code=None, args=()):
        if args:  # the staged probe (nativeBinding file)
            raise __import__("subprocess").TimeoutExpired("node", 1)
        return real(r, timeout) if code is None else real(r, timeout, code, args)
    monkeypatch.setattr(ab.inst, "_probe_run", probe)
    r = ab.inst.run(auto=True)
    assert r["state"] == "failed" and "could not check" in r["detail"]
    assert ab.calls() == ["pb"] and (ab.root / BIND).read_text() == "115"
    assert "could not check" in ab.inst.status()["sqlite"]


def test_bind_ok_is_tri_state(ab, monkeypatch):
    f = ab.root / BIND
    f.write_text("127")
    assert ab.inst._bind_ok(ab.root, f) is True
    f.write_text("115")
    assert ab.inst._bind_ok(ab.root, f) is False
    monkeypatch.setattr(ab.inst, "_probe_run", lambda *a, **k: (_ for _ in ()).throw(FileNotFoundError("node")))
    assert ab.inst._bind_ok(ab.root, f) is None


def test_opt_out_beats_a_previous_could_not_check(ab, monkeypatch):
    (ab.root / BIND).write_text("115")
    ab.inst._pdd().private_write(ab.inst._pdd().cli_install_state(), json.dumps({"key": ab.inst._key(ab.root, True), "ok": False, "at": 1, "error": "could not check the fetched module (the probe timed out or node did not run)"}))
    monkeypatch.setenv("ACE_AUTO_INSTALL", "0")
    s = ab.inst.status()["sqlite"]
    assert "ACE_AUTO_INSTALL=0" in s and "could not check" not in s
    monkeypatch.setenv("ACE_AUTO_INSTALL", "1")
    assert "could not check" in ab.inst.status()["sqlite"]  # without the opt-out the history still shows


def test_two_interleaved_repairs_end_with_a_module_that_loads(ab, monkeypatch):
    """The lock's stale-reclaim race is pre-existing (8.1.1): two repairs can overlap. Each verifies its file BEFORE the atomic
    replace, so the later replace puts a verified module over a verified module."""
    (ab.root / BIND).write_text("115")
    real, state = ab.inst._bind_ok, {"nested": False}

    def bind_ok(r, f):
        ok = real(r, f)  # repair A has probed ITS fetched file ...
        if not state["nested"]:
            state["nested"] = True
            assert ab.inst.fetch_binding(r) == ""  # ... repair B runs completely (probe + replace) before A replaces
        return ok
    monkeypatch.setattr(ab.inst, "_bind_ok", bind_ok)
    assert ab.inst.fetch_binding(ab.root) == ""
    assert ab.inst.sqlite_state(ab.root) is True and (ab.root / BIND).read_text().strip() == "127"
    bs = ab.root / "node_modules" / "better-sqlite3"
    assert not [p for p in bs.iterdir() if p.name.startswith(".abi-")]
    assert not [p for p in (ab.root / BIND).parent.iterdir() if ".new-" in p.name or p.name.startswith("better_sqlite3.node.new")]


def test_status_texts_are_true(ab, monkeypatch):
    (ab.root / BIND).write_text("115")
    tails = {}
    monkeypatch.setenv("ACE_AUTO_INSTALL", "0")
    # a historical failure must not mask the opt-out
    ab.inst._pdd().private_write(ab.inst._pdd().cli_install_state(), json.dumps({"key": ab.inst._key(ab.root, True), "ok": False, "at": 1, "error": "old failure"}))
    tails["off"] = ab.inst.status()["sqlite"]
    assert "ACE_AUTO_INSTALL=0" in tails["off"] and "old failure" not in tails["off"] and "starts at the next session" not in tails["off"]
    monkeypatch.setenv("ACE_AUTO_INSTALL", "1")
    monkeypatch.setenv("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")  # unavailable: no automatic repair
    assert "no automatic repair" in ab.inst.status()["sqlite"] and "starts at the next session" not in ab.inst.status()["sqlite"]
    monkeypatch.delenv("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC")
    ab.inst._pdd().cli_install_state().unlink()
    assert "repair starts at the next session" in ab.inst.status()["sqlite"]
    for t in (tails["off"], ab.inst.status()["sqlite"]):
        assert "skips the local client" not in t


def test_a_network_failure_is_retried_at_the_next_start_not_after_an_hour(ab):
    (ab.root / BIND).write_text("115")
    ab.pb("FAIL", "offline")
    assert ab.inst.run(auto=True)["state"] == "failed"
    t0 = _stamp(ab)
    assert ab.inst.decide(True, now=t0 + 10)[0] == "failed"      # not a retry storm within the minute
    assert ab.inst.decide(True, now=t0 + 120)[0] == "start"      # a start two minutes later retries: network may be back
    cfg = ab.bin / "pbcfg"
    cfg.write_text("".join(l for l in cfg.read_text().splitlines(True) if "FAKE_PB_FAIL" not in l))  # network is back
    stf = ab.inst._pdd().cli_install_state()
    st = json.loads(stf.read_text())
    st["at"] -= 120  # two minutes passed
    stf.write_text(json.dumps(st))
    assert ab.inst.decide(True)[0] == "start"
    assert ab.inst.run(auto=True)["state"] == "ok"
    assert (ab.root / BIND).read_text().strip() == "127" and ab.inst.status()["sqlite"] == "active"


def test_a_non_network_failure_still_waits_the_hour(ab):
    (ab.root / BIND).write_text("115")
    ab.pb("FAIL", "other")
    (ab.bin / "npm").write_text(_FAKE_NPM.replace('exit 0\n', 'if [ "$1" = rebuild ]; then echo "gyp ERR! not found: make" >&2; exit 1; fi\nexit 0\n'))
    assert ab.inst.run(auto=True)["state"] == "failed"
    t0 = __import__("time").time()  # after run(): the failure is stamped when run() ends, a slow run() must not eat the margin
    assert ab.inst.decide(True, now=t0 + 120)[0] == "failed" and ab.inst.decide(True, now=t0 + 3500)[0] == "failed"
    assert ab.inst.decide(True, now=t0 + 3601)[0] == "start"


def test_an_ignored_claude_plugin_data_is_warned_about(ab, monkeypatch, capsys, tmp_path):
    """plugin_data_dir ignores a CLAUDE_PLUGIN_DATA whose folder is not named ace*: say so, do not silently use the real state."""
    monkeypatch.setenv("CLAUDE_PLUGIN_DATA", str(tmp_path / "isolated"))
    ab.inst.main(["--status"])
    cap = capsys.readouterr()
    assert "is ignored" in cap.err and 'must start with "ace"' in cap.err
    assert json.loads(cap.out.strip().splitlines()[-1])  # stdout is still the one JSON line
    monkeypatch.setenv("CLAUDE_PLUGIN_DATA", str(tmp_path / "ace-isolated"))
    ab.inst.main(["--status"])
    assert capsys.readouterr().err == ""


# ---- the real thing, skipped cleanly without the fixture ----

import pwd
NVM = Path(pwd.getpwuid(os.getuid()).pw_dir) / ".nvm" / "versions" / "node"  # not Path.home(): the suite fakes HOME
FIX = os.environ.get("ABI_FIXTURE_DIR")


@pytest.mark.skipif(not (FIX and (NVM / "v20.18.3").is_dir() and (NVM / "v22.14.0").is_dir()), reason="no ABI_FIXTURE_DIR / nvm nodes")
def test_real_wrong_abi_probe_names_it(tmp_path):
    import ace_cli_installer as i
    import shutil
    env = dict(os.environ)
    # a node-22-built module under node 20 dies by SIGSEGV, a node-20-built one under node 22 throws NODE_MODULE_VERSION
    for built, runner, kind in (("abi22", "v20.18.3", "crash"), ("abi20", "v22.14.0", "abi")):
        env["PATH"] = "%s:%s" % (NVM / runner / "bin", os.environ["PATH"])
        shutil.copytree(str(Path(FIX) / built), str(tmp_path / built))  # the probe runs in this test's own copy
        p = run_bounded([str(NVM / runner / "bin" / "node"), "-e", i._SQLITE_PROBE], cwd=str(tmp_path / built), capture_output=True, text=True)
        assert i.probe_kind(p.returncode, p.stderr) == kind, (built, runner, p.returncode)
