#!/usr/bin/env python3
"""The ONE installer of the plugin-local pinned ace-cli (8.1.1). Callers: SessionStart (both chains: `ensure`),
the mod's band button, the mod's /ace-install-cli confirm and the markdown fallback (`--run`).

Reads only this plugin's own package.json (the exact pin) and package-lock.json. `npm ci --ignore-scripts` from
the lockfile, then `npm rebuild better-sqlite3`; never `npm install`, never touches the lock, cwd = the plugin root
(never the user's project), registry = whatever the lockfile's resolved URLs say (replace-registry-host=never).
State under CLAUDE_PLUGIN_DATA: cli-install.lock (one installer at a time) and cli-install.json (last result).

CLI (always exit 0, one JSON line on stdout {"state": ...}):
  --ensure   decide; start a detached background `--run --auto` when due        (SessionStart)
  --wait     --ensure, then block (<= 400 s) until no installer holds the lock   (the mod's quiet window)
  --run      install now in the foreground; add --auto for the throttled/opt-out rules (the detached child)
  --status   what --ensure would see, no side effects                            (doctor)
states: ok | started | running | failed | off | unavailable

8.1.2: pinned CLI present but better-sqlite3's native binding missing/unloadable (`npm ci --ignore-scripts` without the
rebuild, a killed install, a Node switch): the SAME flow runs ONLY `npm rebuild better-sqlite3` (never `ci` again), same
lock, opt-out and hourly throttle (own state key). That failure is never a band: ACE runs RAM-only, and `--status`
carries `"sqlite": "active" | "off (reason)"` for the doctor.

8.4.16 (ABI crash fix; the CLI itself is untouched): a binding built for ANOTHER Node (default node 20 -> 22) makes the
CLI die by SIGSEGV (exit 139) although the server answered. The probe runs in a CHILD node (a crash cannot reach us):
a signal / exit 134 / 139 / NODE_MODULE_VERSION text = mismatch; a timeout or a node that did not run is INCONCLUSIVE
("could not check", never ok, never a repair). The repair (this script's own plugin dir, never CLAUDE_PLUGIN_ROOT)
fetches the matching prebuilt module with prebuild-install into a mkdtemp dir inside the module dir, probes THAT file with
the running node, and only then renames it over build/Release (atomic). `npm rebuild better-sqlite3` runs only when
prebuild-install is missing or failed for a reason other than the network; it works IN PLACE (node-gyp writes the live
build dir: not atomic), its result is probed. The lock's stale-reclaim race is the PRE-EXISTING 8.1.1 logic (kept on purpose): two
installers can then repair at once, which is harmless by construction: each verifies its fetched file with the running node BEFORE the
atomic os.replace, so the later replace puts a verified module over a verified module. NOT covered: a crash before the first repair completes (the first session
after a Node switch), the Python hook chain and other direct CLI spawns, two Nodes at once on one plugin dir (the later
start repairs again).
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import uuid
import time
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

RETRY_S = 3600           # after a failure: one attempt per plugin version per hour
NETWORK_RETRY_S = 60     # 8.4.16: ... except a NETWORK failure (offline, could not download): the next start with network retries
STEP_TIMEOUT_S = 240     # per npm step
LOCK_STALE_S = 900       # a live lock older than this is a hung installer's (ci 240 + rebuild 240 + margin)
WAIT_S = 400
_SEMVER = re.compile(r"\d+\.\d+\.\d+")


def _ace_cli():
    import ace_cli
    return ace_cli


def _pdd():
    import plugin_data_dir
    return plugin_data_dir


def root():
    """The plugin dir THIS script lives in (shared-hooks/utils/..): the repair never follows CLAUDE_PLUGIN_ROOT elsewhere."""
    return Path(__file__).resolve().parents[2]


def pin(r=None):
    try:
        v = json.loads(((r or root()) / "package.json").read_text())["dependencies"]["@ace-sdk/cli"]
        return v if _SEMVER.fullmatch(v) else None
    except Exception:
        return None


def installed_version(r=None):
    """Version of the plugin-local CLI if its entry point exists, else None."""
    r = r or root()
    try:
        base = r / "node_modules" / "@ace-sdk" / "cli"
        if not (base / "dist" / "cli.js").is_file():
            return None
        return json.loads((base / "package.json").read_text()).get("version")
    except Exception:
        return None


def _key(r, sqlite=False):
    return "%s:%s%s" % (r.name, pin(r), ":sqlite" if sqlite else "")  # <cache dir = plugin version>:<pin>


# better-sqlite3 loads its native addon lazily (in the constructor): `require` alone proves nothing, and a bare
# "does the .node file exist" misses a binary built for another Node (nvm/volta switch). So: really construct a
# Database. The first line out is the Node ABI (names a mismatch in the log).
_SQLITE_PROBE = "console.log(process.versions.modules);new (require('better-sqlite3'))(':memory:').close()"
_SQLITE_PROBE_AT = ("console.log(process.versions.modules);"
                    "new (require('better-sqlite3'))(':memory:',{nativeBinding:process.argv[1]}).close()")  # a .node file by path
SQLITE_PROBE_S = 10
CRASH_RC = {134: 134, 139: 139, -6: 134, -11: 139}  # SIGABRT / SIGSEGV as a shell status or a negative signal; nothing else is a native crash
_ABI_ERR = re.compile(r"NODE_MODULE_VERSION|compiled against a different Node", re.I)
_NETWORK = re.compile(r"ETIMEDOUT|ECONNRESET|ESOCKETTIMEDOUT|EPIPE|ENETDOWN|socket hang up|network timeout|network error|tunneling socket|timed out", re.I)  # network-ish but not DNS/refused: still no npm rebuild
_OFFLINE = re.compile(r"ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|getaddrinfo|offline", re.I)  # DNS / connect failures only
OFFLINE_MSG = "no network, cannot download the matching module; connect once or run /ace-install-cli"
_LAST = {}  # the last real probe of this process (status text only; nothing is stored): {"ok", "kind", "reason", "node"}


def probe_kind(rc, err):
    """'crash' (SIGSEGV / SIGABRT / exit 139 / 134) | 'abi' (names a Node ABI mismatch) | 'broken' (anything else)."""
    if rc in CRASH_RC:
        return "crash"
    return "abi" if _ABI_ERR.search(err or "") else "broken"


def _probe_run(r, timeout, code=_SQLITE_PROBE, args=()):
    """(rc, stderr) of the constructor probe in a child node; rc None = it could not run."""
    p = subprocess.run(["node", "-e", code] + list(args), cwd=str(r), capture_output=True, text=True, timeout=timeout)
    return p.returncode, p.stderr or ""


SYNC_PROBE_S = 0.8       # SessionStart's sync row: node slower than this = "unknown", never a wait
_UNKNOWN = "unknown"
_NODE_ID = "process.versions.modules+':'+process.version"


def _node_id(timeout):
    """ABI + version of the node that runs RIGHT NOW ('' if it cannot say). A Volta/asdf/mise/nodenv shim or an
    in-place node upgrade keeps the path, so the path alone cannot key the cache. Raises TimeoutExpired."""
    p = subprocess.run(["node", "-p", _NODE_ID], capture_output=True, text=True, timeout=timeout)
    return p.stdout.strip() if p.returncode == 0 else ""


def _probe_key(r, node_id):
    """None when there is no .node file or no node id (nothing to cache), else mtime+size of the file + node id."""
    try:
        st = (r / "node_modules" / "better-sqlite3" / "build" / "Release" / "better_sqlite3.node").stat()
        return "%d:%d:%s" % (st.st_mtime_ns, st.st_size, node_id) if node_id else None
    except OSError:
        return None


def sqlite_state(r=None, quick=False):
    """None = better-sqlite3 not installed (nothing to repair); True = binding loads; False = missing/broken;
    "unknown" = inconclusive: node did not answer in time (SYNC_PROBE_S quick / SQLITE_PROBE_S) or did not run at all.
    A passing probe is cached by the .node file's mtime/size + the running node's ABI/version: a healthy start
    costs one `node -p` (~40 ms), the constructor probe runs only after a change."""
    r = r or root()
    if not (r / "node_modules" / "better-sqlite3").is_dir():
        return None
    lim, t0 = (SYNC_PROBE_S if quick else SQLITE_PROBE_S), time.time()
    left = lambda: max(0.05, lim - (time.time() - t0))
    try:
        nid = _node_id(left())
        k = _probe_key(r, nid)
        f = _pdd().sqlite_probe_file()
        if k and _read(f).get("key") == k:
            _LAST.clear()
            _LAST.update(ok=True, kind="", node=k.split(":", 2)[2], reason="")
            return True
        rc, err = _probe_run(r, left())
        ok = rc == 0
        _LAST.clear()
        _LAST.update(ok=ok, kind="" if ok else probe_kind(rc, err), node=nid,
                     reason=("exit %s" % CRASH_RC.get(rc, rc)) if not ok else "")
    except Exception:  # a timeout or a node that did not run: INCONCLUSIVE, never "ok" and never a reason to repair
        _LAST.clear()
        return _UNKNOWN
    if ok and k:
        try:
            _pdd().private_write(f, json.dumps({"key": k}))
        except Exception:
            pass
    return ok


def _node_file(r):
    return r / "node_modules" / "better-sqlite3" / "build" / "Release" / "better_sqlite3.node"


def _bind_ok(r, node_file):
    """Does THIS .node file load under the running node? True / False (mismatch) / None (inconclusive: timeout, node did not run)."""
    try:
        return _probe_run(r, SQLITE_PROBE_S, _SQLITE_PROBE_AT, [str(node_file)])[0] == 0
    except Exception:
        return None


def _swap_in(r, src):
    """Atomic: copy next to the module under a private name, then rename over it (a loaded process keeps its old inode)."""
    dst = _node_file(r)
    dst.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix="better_sqlite3.node.new-", dir=str(dst.parent))
    os.close(fd)
    try:
        shutil.copy2(str(src), tmp)
        os.replace(tmp, str(dst))
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


_KEEP_ENV = ("PATH", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy")


def _sha(path):
    try:
        return hashlib.sha256(Path(path).read_bytes()).hexdigest()
    except OSError:
        return None


def _net_reason(err):
    """'' unless the failure is the network's: then the message (DNS / refused = "offline: ...", any other network error =
    "could not download (network): <short reason>"). Either way the npm rebuild fallback is skipped: it would retry the same download."""
    if _OFFLINE.search(err or ""):
        return "offline: " + OFFLINE_MSG
    if _NETWORK.search(err or ""):
        return "could not download (network): %s" % (err or "").strip().splitlines()[-1][:160]
    return ""


def fetch_binding(r):
    """Make the binding load under the RUNNING node (called under the installer lock). '' = done, else the short reason:
    "offline: ..." when DNS/connect failed, "could not check ..." when a probe was inconclusive (nothing is changed then),
    "could not download ..." for other fetch failures. prebuild-install runs with a SANITIZED env (PATH + proxy vars only,
    HOME/TMPDIR = its private dir: no npm_config_*, prebuild-install_path, mirror or .prebuild-installrc of ours applies),
    `--path` = that dir; the live file's hash is compared before/after as a belt-and-braces check. `npm rebuild
    better-sqlite3` is the fallback unless the network or an inconclusive probe is the problem."""
    bs = r / "node_modules" / "better-sqlite3"
    live = _node_file(r)
    err = ""
    pb = next((p for p in (bs / "node_modules" / "prebuild-install" / "bin.js", r / "node_modules" / "prebuild-install" / "bin.js") if p.is_file()), None)
    if pb:
        tmp = tempfile.mkdtemp(prefix=".abi-", dir=str(bs))
        try:
            shutil.copy2(str(bs / "package.json"), os.path.join(tmp, "package.json"))
            env = {k: os.environ[k] for k in _KEEP_ENV if k in os.environ}
            env.update(HOME=tmp, TMPDIR=tmp)
            before = _sha(live)
            p = subprocess.run(["node", str(pb), "--path", tmp], cwd=tmp, capture_output=True, text=True, timeout=STEP_TIMEOUT_S, env=env)
            if _sha(live) != before:
                return "prebuild-install touched the live module: aborted"
            new = Path(tmp) / "build" / "Release" / "better_sqlite3.node"
            if p.returncode == 0 and new.is_file():
                ok = _bind_ok(r, new)
                if ok is None:
                    return "could not check the fetched module (the probe timed out or node did not run)"
                if ok:
                    _swap_in(r, new)
                    q = sqlite_state(r)
                    return "" if q is True else "could not check the native module after the swap" if q == _UNKNOWN else "the fetched module does not load"
                err = "the fetched module does not load under this Node"
            else:
                err = (p.stderr or p.stdout or "prebuild-install exit %s" % p.returncode).strip()
                if _net_reason(err):
                    return _net_reason(err)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
    rc, out = _npm(["rebuild", "better-sqlite3"], r, False)
    if rc:
        if _net_reason(out):
            return _net_reason(out)
        return "could not download or build the matching module: %s" % ((out or err).strip()[-200:])
    q = sqlite_state(r)
    if q == _UNKNOWN:
        return "could not check the native module after npm rebuild (the probe timed out or node did not run)"
    if q is not True:
        return "npm rebuild better-sqlite3 exit 0 but the binding still does not load"
    return ""


def _read(path):
    try:
        d = json.loads(Path(path).read_text())
        return d if isinstance(d, dict) else {}
    except Exception:
        return {}


def _alive(pid):
    try:
        os.kill(int(pid), 0)
        return True
    except ProcessLookupError:
        return False
    except Exception:
        return True  # PermissionError etc.: it exists


_TOKEN = None  # the token of the lock WE hold (None = we hold none)


def lock_held(now=None):
    """Another live installer holds the lock (while WE hold it, run() re-decides and nobody else can)."""
    now = time.time() if now is None else now
    if _TOKEN:
        return False
    d = _read(_pdd().cli_install_lock())
    return bool(d) and now - float(d.get("at", 0)) < LOCK_STALE_S and _alive(d.get("pid", 0))


def _acquire():
    """UNCHANGED since 8.1.1 (O_EXCL create, a stale lock is unlinked and retried once); only the content gained a token."""
    global _TOKEN
    path = _pdd().cli_install_lock()
    for _ in range(2):
        try:
            fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600)
        except FileExistsError:
            if lock_held():
                return False
            try:
                path.unlink()
            except OSError:
                return False
            continue
        except OSError:
            return False
        token = uuid.uuid4().hex
        with os.fdopen(fd, "w") as f:
            f.write(json.dumps({"pid": os.getpid(), "at": time.time(), "token": token}))
        _TOKEN = token
        return True
    return False


def _release():
    """Release only a lock we hold (its token is ours): a second call, or a lock another installer took, is left alone."""
    global _TOKEN
    token, _TOKEN = _TOKEN, None
    if not token:
        return
    path = _pdd().cli_install_lock()
    try:
        if _read(path).get("token") == token:
            path.unlink()
    except OSError:
        pass


def _log(line):
    _pdd().append_error("%s cli_auto_install %s" % (time.strftime("%Y-%m-%dT%H:%M:%S"), line))


def _unsafe_node_modules(r):
    """node_modules a symlink that leaves the plugin dir: never install through it."""
    nm = r / "node_modules"
    if not nm.is_symlink():
        return False
    real, base = os.path.realpath(str(nm)), os.path.realpath(str(r))
    return os.path.commonpath([real, base]) != base


def _bad_lock(r):
    """No lockfile, or a resolved URL that is not https: refuse (the registry is what the lock says)."""
    try:
        pk = json.loads((r / "package-lock.json").read_text()).get("packages", {})
    except Exception:
        return True
    return any(isinstance(v, dict) and v.get("resolved") and not str(v["resolved"]).startswith("https://") for v in pk.values())


NODE_FLOOR_DEFAULT = 20
TOOLCHAIN_HINT = "installiere z.B. via nvm/apt, dann /ace-install-cli"


def node_floor(r=None):
    """The Node major the pinned CLI needs: its `engines.node` in package-lock.json (readable before any install)."""
    try:
        pk = json.loads(((r or root()) / "package-lock.json").read_text()).get("packages", {})
        m = re.search(r"(\d+)", str(pk.get("node_modules/@ace-sdk/cli", {}).get("engines", {}).get("node", "")))
        return int(m.group(1)) if m else NODE_FLOOR_DEFAULT
    except Exception:
        return NODE_FLOOR_DEFAULT


def toolchain_problem(r=None, version=True, timeout=5):
    """8.2.5: None when node and npm are on PATH and node is new enough, else the one line the person reads (band,
    /ace-install-cli, doctor, SessionStart). A node that does not answer in time is not judged (never a wait)."""
    floor = node_floor(r)
    if not shutil.which("npm") or not shutil.which("node"):
        return "npm/node fehlt (Node >= %d nötig): %s" % (floor, TOOLCHAIN_HINT)
    if not version:
        return None
    try:
        out = subprocess.run(["node", "-p", "process.versions.node"], capture_output=True, text=True, timeout=timeout).stdout
        m = re.search(r"(\d+)\.\d+\.\d+", out)
        if m and int(m.group(1)) < floor:
            return "node v%s zu alt (Node >= %d nötig): %s" % (m.group(0), floor, TOOLCHAIN_HINT)
    except Exception:
        pass
    return None


def decide(auto=True, now=None, env=None, quick=False):
    """(state, detail). `auto` = the SessionStart rules (opt-out, managed, throttle); manual skips those three.
    `quick` = the sync SessionStart row: the sqlite probe is bounded (SYNC_PROBE_S); node not answering = "start"
    (a background check), never a wait."""
    env = os.environ if env is None else env
    now = time.time() if now is None else now
    r = root()
    p = pin(r)
    if not p:
        return "unavailable", "no exact pin in package.json"
    sq = False  # repair mode: the CLI is the pinned one, only the sqlite binding is broken
    if installed_version(r) == p:
        q = sqlite_state(r, quick)
        if q in (None, True):
            return "ok", p
        if q == _UNKNOWN and not quick:  # the real (background) check could not tell: report it, repair nothing
            return "unavailable", "could not check the native module (the probe timed out or node did not run)"
        sq = True  # quick + unknown: the detached run does the real check
    if auto and env.get("ACE_AUTO_INSTALL") == "0":
        return "off", "ACE_AUTO_INSTALL=0"
    if auto and env.get("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"):
        return "unavailable", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC is set"
    tool = toolchain_problem(r, version=not sq, timeout=SYNC_PROBE_S if quick else 5)  # repair mode: node already runs the CLI
    if tool:
        return "unavailable", tool
    if _unsafe_node_modules(r):
        return "unavailable", "node_modules is a symlink leaving the plugin dir"
    if _bad_lock(r):
        return "unavailable", "package-lock.json missing or not https-only"
    if not os.access(str(r), os.W_OK):
        return "unavailable", "plugin dir is read-only"
    if lock_held(now):
        return "running", ""
    st = _read(_pdd().cli_install_state())
    net = str(st.get("error", "")).startswith(("offline:", "could not download (network)"))  # what fetch_binding names a network failure
    if auto and st.get("key") == _key(r, sq) and not st.get("ok") and now - float(st.get("at", 0)) < (NETWORK_RETRY_S if net else RETRY_S):
        return "failed", str(st.get("error", ""))
    return "start", "sqlite" if sq else ""


def _spawn():
    subprocess.Popen([sys.executable, os.path.abspath(__file__), "--run", "--auto"], cwd=str(root()),
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)


def ensure(now=None):
    """SessionStart / the mod: start the background install when due. Never blocks, never raises."""
    try:
        s, d = decide(True, now, quick=True)
        if s == "start":
            try:
                _spawn()
                return {"state": "started"}
            except OSError as e:
                return {"state": "failed", "detail": "spawn: %s" % e}
        return {"state": s, "detail": d}
    except Exception as e:
        return {"state": "unavailable", "detail": str(e)[:120]}


def _npm(args, cwd, ignore_scripts):
    env = dict(os.environ, npm_config_ignore_scripts="true" if ignore_scripts else "false",
               npm_config_replace_registry_host="never", npm_config_audit="false", npm_config_fund="false",
               npm_config_update_notifier="false")
    p = subprocess.run(["npm"] + args, cwd=str(cwd), env=env, capture_output=True, text=True, timeout=STEP_TIMEOUT_S)
    return p.returncode, (p.stderr or p.stdout or "").strip()


def run(auto=False):
    """Install now. Returns {"state": ok|running|failed|off|unavailable, "detail"}; records the result."""
    s, d = decide(auto)
    if s in ("off", "unavailable", "failed"):
        return {"state": s, "detail": d}
    if s == "ok":
        return {"state": "ok", "detail": d}
    if not _acquire():
        return {"state": "running", "detail": ""}
    r, t0, err, rebuild, sq = root(), time.time(), "", "", False
    try:
        s, d = decide(auto)  # re-decide under the lock: another installer may have finished (or run `ci`) since the first look
        if s != "start":
            return {"state": "ok" if s == "ok" else s if s in ("off", "unavailable", "failed") else "running", "detail": d}
        sq = d == "sqlite"
        if _unsafe_node_modules(r):  # re-check under the lock
            raise RuntimeError("node_modules is a symlink leaving the plugin dir")
        if sq:  # the CLI is fine: repair the binding only, never `ci` again
            why = fetch_binding(r)
            if why:
                raise RuntimeError(why)
        else:
            rc, out = _npm(["ci", "--ignore-scripts", "--no-audit", "--no-fund"], r, True)
            if rc:
                raise RuntimeError("npm ci exit %s: %s" % (rc, out[-300:]))
            rc, out = _npm(["rebuild", "better-sqlite3"], r, False)
            rebuild = "" if not rc else " (npm rebuild exit %s: ACE runs RAM-only until the next start's rebuild works)" % rc
            if installed_version(r) != pin(r):
                raise RuntimeError("installed %s, expected %s" % (installed_version(r), pin(r)))
    except subprocess.TimeoutExpired:
        err = "timeout after %ss" % STEP_TIMEOUT_S
    except Exception as e:
        err = str(e)[:400]
    finally:
        _release()
    ok = not err
    try:
        _pdd().private_write(_pdd().cli_install_state(), json.dumps({"key": _key(r, sq), "ok": ok, "at": time.time(), "error": err}))
    except Exception:
        pass
    _log("%s plugin=%s pin=%s secs=%d%s%s" % ("ok" if ok else "FAILED", r.name, pin(r), time.time() - t0,
                                                   " sqlite-rebuild" if sq else "",
                                                   (rebuild if ok else " " + err.replace("\n", " "))))
    if ok:  # the early pin failure's backoff (first prompt raced this install) is stale now
        try:
            _pdd().pin_backoff_file().unlink()
        except OSError:
            pass
    return {"state": "ok", "detail": pin(r)} if ok else {"state": "failed", "detail": err}


def status(now=None):
    """`state` is the CLI's (a missing sqlite binding never turns it into a failure); `sqlite` is the cache's."""
    s, d = decide(True, now)
    r = root()
    if installed_version(r) != pin(r):
        return {"state": "started" if s == "start" else s, "detail": d, "sqlite": "off (ace-cli not installed)"}
    q = sqlite_state(r)
    if q == _UNKNOWN:
        return {"state": "ok", "detail": pin(r), "sqlite": "off (could not check the native module: the probe timed out or node did not run)"}
    if q:
        return {"state": "ok", "detail": pin(r), "sqlite": "active"}
    if q is None:
        return {"state": "ok", "detail": pin(r), "sqlite": "off (better-sqlite3 not installed)"}
    if _LAST.get("kind") in ("abi", "crash"):  # 8.4.16: a binding built for another Node: named, with what the repair did
        run_ = re.search(r"v[\d.]+", _LAST.get("node", ""))
        head = "abi mismatch (%s, module does not match Node %s)" % (_LAST["reason"], run_.group(0) if run_ else "?")
        st = _read(_pdd().cli_install_state())  # this plugin version's own sqlite repair result, nothing else
        f = st.get("error", "") if st.get("key") == _key(r, True) and not st.get("ok") else ""
        if s == "off":  # the opt-out is evaluated FIRST and wins over any history: nothing repairs by itself
            tail = "auto-install is off (ACE_AUTO_INSTALL=0): run /ace-install-cli"
        elif f.startswith("could not check"):
            tail = f
        elif s == "unavailable":
            tail = "no automatic repair (%s): run /ace-install-cli" % d
        elif s == "running":
            tail = "repair running"
        elif s == "failed":
            tail = "last repair failed: %s; run /ace-install-cli" % d
        elif f:
            tail = "last repair failed: %s; retried at the next session, /ace-install-cli runs it now" % f
        else:
            tail = "repair starts at the next session; /ace-install-cli runs it now"
        return {"state": "ok", "detail": pin(r), "sqlite": "off (%s; %s)" % (head, tail)}
    why = {"failed": "last npm rebuild failed: %s" % d, "off": d, "unavailable": d,
           "running": "npm rebuild running"}.get(s, "npm rebuild better-sqlite3 pending, starts at the next session")
    return {"state": "ok", "detail": pin(r), "sqlite": "off (binding missing or does not load; %s; ACE runs RAM-only)" % why}


def wait():
    res = ensure()
    t0 = time.time()
    while res["state"] in ("started", "running") and time.time() - t0 < WAIT_S:
        time.sleep(1)
        if not lock_held():
            time.sleep(0.5)  # the child may not hold the lock yet right after the spawn
            if not lock_held():
                break
    s, d = decide(True)
    if installed_version(root()) == pin():  # the CLI itself is installed: a sqlite repair is not this call's business
        s, d = "ok", pin()
    return {"state": "ok" if s == "ok" else s if s in ("failed", "off", "unavailable") else "failed", "detail": d}


def _warn_ignored_data_dir():
    """CLAUDE_PLUGIN_DATA whose folder name does not start with "ace" is ignored by plugin_data_dir (another plugin's variable can leak
    in): the REAL state dir is used. Say so on stderr (stdout stays the one JSON line) so an isolated test is not run on real state."""
    explicit = os.environ.get("CLAUDE_PLUGIN_DATA")
    if explicit and not Path(explicit).name.startswith("ace"):
        sys.stderr.write("ace_cli_installer: CLAUDE_PLUGIN_DATA=%s is ignored (the folder name must start with \"ace\"); using %s\n" % (explicit, _pdd().data_root()))


def main(argv):
    _warn_ignored_data_dir()
    try:
        if "--run" in argv:
            out = run("--auto" in argv)
        elif "--wait" in argv:
            out = wait()
        elif "--status" in argv:
            out = status()
        else:
            out = ensure()
    except Exception as e:
        out = {"state": "unavailable", "detail": str(e)[:120]}
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
