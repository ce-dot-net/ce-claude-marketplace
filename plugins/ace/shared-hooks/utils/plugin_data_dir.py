#!/usr/bin/env python3
"""v8 state layout (DESIGN §4, contract C3, §10 P-19) — the ONLY way to compute state paths.

Project ids are the server `prj_...` ids from ace_project_context (single scheme).
Root = $CLAUDE_PLUGIN_DATA (exported to hook processes) else the real CC data dir.
"""
from __future__ import annotations

import os
from pathlib import Path
from typing import Optional

# ═══════════════════════════════════════════════════════════════════════════
# v8 state layout (DESIGN §4, contract C3) — the ONLY way to compute state paths.
# Root = $CLAUDE_PLUGIN_DATA (exported to hook processes, cc_hooks_reference.md:480)
# else ~/.claude/plugins/data/ace (cc_plugins_reference.md:559).
# Helpers never raise: a mkdir failure just leaves the path uncreated and the
# caller's own write fails (and is swallowed there).
# ═══════════════════════════════════════════════════════════════════════════
import re as _re


def _mk(path: Path, private: bool = False) -> Path:
    try:
        path.mkdir(parents=True, exist_ok=True)
        if private:  # §24: holds prompts / traces
            os.chmod(path, 0o700)
    except OSError:
        pass
    return path


def private_dir(path: Path) -> Path:
    return _mk(Path(path), private=True)


def private_write(path, text: str) -> None:
    """Atomic create+rename, mode 0600 (mkstemp), dir 0700 (§24: traces and state hold user prompts)."""
    import tempfile
    path = Path(path)
    private_dir(path.parent)
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=".w-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w") as f:
            f.write(text)
        os.replace(tmp, path)
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def project_log_unsafe(path, base=None) -> bool:
    """§24: <cwd>/.claude/data/logs is repo-controlled. True when writing `path` could leave the project: a symlinked
    component of a relative path (or the target), or a resolved dir outside cwd. An absolute dir (an explicit
    log_dir) only must not itself be, or hold the target as, a symlink."""
    path = Path(path)
    if path.is_symlink():
        return True
    if path.is_absolute() and base:  # 8.1.0: logs keyed to the repo root: the same walk, from that root
        try:
            path = path.relative_to(base)
        except ValueError:
            return True
    elif path.is_absolute():
        return path.parent.is_symlink()
    base = Path(base or os.getcwd())
    cur = base
    for part in path.parent.parts:
        cur = cur / part
        if cur.is_symlink():
            return True
    try:
        (base / path).parent.resolve().relative_to(base.resolve())
    except (ValueError, OSError):
        return True
    return False


def open_project_log(path, append: bool = True, base=None):
    """Open a <cwd>/.claude/data/logs file for writing without following a symlinked target (O_NOFOLLOW),
    or None when project_log_unsafe. Creates the dir."""
    path = Path(path)
    if project_log_unsafe(path, base):
        return None
    path.parent.mkdir(parents=True, exist_ok=True)
    if project_log_unsafe(path, base):  # re-check after mkdir: nothing may have been swapped in
        return None
    flags = os.O_WRONLY | os.O_CREAT | (os.O_APPEND if append else os.O_TRUNC) | getattr(os, "O_NOFOLLOW", 0)
    return os.fdopen(os.open(str(path), flags, 0o600), "a" if append else "w")  # 0600: rows carry prompts


def data_root() -> Path:
    explicit = os.environ.get("CLAUDE_PLUGIN_DATA")
    # §16 P5: other plugins export THEIR CLAUDE_PLUGIN_DATA into the shared CLAUDE_ENV_FILE; ours is ace-*.
    if explicit and Path(explicit).name.startswith("ace"):
        return Path(explicit)
    return _fallback_root()


def _fallback_root() -> Path:
    """Non-hook consumers have no CLAUDE_PLUGIN_DATA. Order (P-19): CC's real dir
    ~/.claude/plugins/data/<plugin>-<marketplace> (derived from CLAUDE_PLUGIN_ROOT
    .../cache/<marketplace>/<plugin>/<ver>, else ace-ce-dot-net-marketplace) when it
    exists, else $XDG_DATA_HOME/ace, else the real dir."""
    base = Path.home() / ".claude" / "plugins" / "data"
    real = base / "ace-ce-dot-net-marketplace"
    root = os.environ.get("CLAUDE_PLUGIN_ROOT")
    if root:
        parts = Path(root).parts
        if "cache" in parts:
            i = len(parts) - 1 - parts[::-1].index("cache")
            if len(parts) > i + 2:
                real = base / ("%s-%s" % (parts[i + 2], parts[i + 1]))
    xdg = os.environ.get("XDG_DATA_HOME")
    if xdg and not real.is_dir():
        return Path(xdg) / "ace"
    return real


def _file(path: Path) -> Path:
    _mk(path.parent)
    return path


def cli_version_file() -> Path:
    return _file(data_root() / "cli_version.json")


def errors_log() -> Path:
    return _file(data_root() / "logs" / "ace-hook-errors.log")


RENDER_FULL_PCT_MAX_AGE = 7 * 86400


def full_steps_file(org, project) -> Path:
    """Round 5: the server's full-steps kill switch (search response `full_steps`) as the mod stores it PER PROJECT (mod lib/cohort.ts
    switchFileFor): full-steps-<sha256(org NUL project), 16 hex>.json, {"on": bool, "at": <epoch>, "org", "project"}; no org = ''."""
    import hashlib
    h = hashlib.sha256(("%s\0%s" % (org or "", project or "")).encode("utf-8")).hexdigest()[:16]
    return data_root() / ("full-steps-%s.json" % h)


def stored_full_steps(org, project) -> bool:
    """The server may only switch full steps OFF: False only for a stored {"on": false} of THIS org / project younger than 7 days;
    a missing, broken, stale, non-bool or other-binding file keeps them on (mod lib/cohort.ts storedFullSteps + io/state.ts readSwitch)."""
    try:
        import json, time
        d = json.loads(full_steps_file(org, project).read_text())
        if (d.get("org") or None) != (org or None) or d.get("project") != project:
            return True
        at = d.get("at")
        return not (d.get("on") is False and isinstance(at, (int, float)) and not isinstance(at, bool) and time.time() - at < RENDER_FULL_PCT_MAX_AGE)
    except Exception:
        return True


def full_steps_enabled(org, project) -> bool:
    """Full steps unless ACE_TRACE_FULL_STEPS is 0/false/off/no (any case; mod lib/switches.ts switchOff, always wins) or the
    server's full_steps:false is stored for this org / project (stored_full_steps). The queue replay asks per queued entry."""
    if str(os.environ.get("ACE_TRACE_FULL_STEPS", "")).strip().lower() in ("0", "false", "off", "no"):
        return False
    return stored_full_steps(org, project)


def cli_install_lock() -> Path:
    return _file(data_root() / "cli-install.lock")


def cli_install_state() -> Path:
    return _file(data_root() / "cli-install.json")


def sqlite_probe_file() -> Path:
    return _file(data_root() / "sqlite-probe.json")


def pin_backoff_file() -> Path:
    return _file(data_root() / "pin-backoff")


ERRORS_LOG_MAX = 5 * 1024 * 1024


def append_error(line: str) -> None:
    """Append one line to logs/ace-hook-errors.log (0600: it can hold server text); rotate (1 backup) at 5 MB. Never raises."""
    try:
        p = errors_log()
        if p.exists() and p.stat().st_size > ERRORS_LOG_MAX:
            os.replace(p, str(p) + ".1")
        with os.fdopen(os.open(str(p), os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600), "a") as f:
            os.chmod(str(p), 0o600)  # an older 0644 file too
            f.write(line.rstrip("\n") + "\n")
    except Exception:
        pass
