#!/usr/bin/env python3
"""ACE CLI Subprocess Wrapper - Calls ace-cli with --stdin pattern

v8 (DESIGN §5 C2): one send = ONE engine or ace-cli spawn.
No --version probe, no whoami pre-check; both return (result_or_None, duration_ms).
The search cache lives in the mod (`mod/io/spawn.ts`).

v8 (DESIGN §14): when the ace_engine gate passes they spawn the in-process core engine
instead, and fall back to the ace-cli path below.
"""

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional, Dict, Any, Tuple


_utils_dir = str(Path(__file__).resolve().parent)
if _utils_dir not in sys.path:
    sys.path.insert(0, _utils_dir)
import ace_engine  # noqa: E402


# ace-cli's own update notifier (4.2.2 dist/utils/version-checker.js): a pinned CLI says it whenever npm is ahead.
_NOTIFIER = re.compile(r'Update available: v|Run: npm install -g @ace-sdk')


def _plugin_root() -> Path:
    """Where THIS code lives, never the environment: other plugins export their CLAUDE_PLUGIN_ROOT into the
    shared env file (§16 P5), and a foreign root would hide the plugin-local CLI and the version floor.
    The env root is honoured only when it is an ACE plugin root too (a copy, a symlinked checkout)."""
    env = os.environ.get('CLAUDE_PLUGIN_ROOT')
    if env and (Path(env) / 'shared-hooks' / 'utils' / 'ace_cli.py').is_file():
        return Path(env)
    return Path(__file__).resolve().parents[2]


def _pin():
    """The exact ace-cli version this plugin version was tested with (package.json, DESIGN §23)."""
    try:
        v = json.loads((_plugin_root() / 'package.json').read_text())['dependencies']['@ace-sdk/cli']
        return v if re.fullmatch(r'\d+\.\d+\.\d+', v) else None
    except Exception:
        return None


def _tup(v):
    return tuple(int(x) for x in v.split('.'))


def _global_below_pin(path) -> bool:
    """True only when SessionStart's cli_version.json cache says this very binary is older than the pin.
    No cache / unknown version = accepted (never spawn a probe here; never disable on unknown)."""
    try:
        pin, real = _pin(), os.path.realpath(path)
        c = json.loads(_plugin_dir().cli_version_file().read_text())
        return bool(pin and c.get('path') == real and c.get('mtime') == os.stat(real).st_mtime
                    and c.get('version') and _tup(c['version']) < _tup(pin))
    except Exception:
        return False


def global_cli():
    """Path of an `ace-cli` on PATH, or None (the fallback; version floor is applied by _resolve)."""
    return shutil.which('ace-cli')


def _resolve():
    """(argv prefix, source): plugin-local [node, cli.js] -> global [ace-cli] (>= pin) -> (None, None).
    The ONE place that locates ace-cli. No spawn. Plugin-local is found next to this file."""
    node = shutil.which('node')
    if node:
        js = _plugin_root() / 'node_modules' / '@ace-sdk' / 'cli' / 'dist' / 'cli.js'
        if js.is_file():
            return [node, str(js)], 'plugin-local'
    g = global_cli()
    if g and not _global_below_pin(g):
        return ['ace-cli'], 'global'  # by name: the child resolves it on the same PATH
    return None, None


def cli_argv():
    return _resolve()[0]


def _cmd(*args):
    argv = cli_argv()
    if not argv:
        raise FileNotFoundError('ace-cli')
    return argv + list(args)


def clean_stderr(text) -> str:
    """Drop ace-cli's own 'Update available ... npm install -g' notifier lines (DESIGN §20.2)."""
    return '\n'.join(l for l in (text or '').splitlines() if not _NOTIFIER.search(l)).strip()


_ERR_CODE = re.compile(r'"code"\s*:\s*"([a-z0-9_]{1,40})"')
_ERR_STATUS = re.compile(r'"status"\s*:\s*(\d{3})\b')


def _closed(text) -> dict:
    """C744: what the log keeps of a server or ace-cli text: its length, and the structured error's class and HTTP status when the
    CLI printed one ({"error":{"code","status"}}); never the text (the log sits in the user's repository)."""
    t = _text(text) if not isinstance(text, str) else text
    c, st = _ERR_CODE.search(t or ''), _ERR_STATUS.search(t or '')
    return {"chars": len(t or ''), "error_class": c.group(1) if c else None, "http_status": int(st.group(1)) if st else None}


def _log_cli_error(location: str, returncode: int, stdout_sample: str, stderr_sample: str,
                    query: str = None, project_id: str = None, extra: dict = None,
                    hook_event_name: str = "UserPromptSubmit") -> None:
    """Log ace-cli failures to the canonical telemetry stream (UTC 'Z' timestamps)."""
    try:
        entry = {
            "timestamp": datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z'),
            "event": "error",
            "hook": hook_event_name,
            "location": location,
            "project_id": project_id,
            "returncode": returncode,
            "stdout_chars": len(stdout_sample or ''),
            "stderr_chars": len(stderr_sample or ''),
            "query_chars": len(query or ''),
        }
        both = _closed((stdout_sample or '') + '\n' + (stderr_sample or ''))
        entry["error_class"], entry["http_status"] = both["error_class"], both["http_status"]
        if extra:
            entry.update(extra)
        import sys as _sys
        _u = str(Path(__file__).resolve().parent)
        if _u not in _sys.path:
            _sys.path.insert(0, _u)
        from ace_relevance_logger import ACERelevanceLogger
        ACERelevanceLogger()._write_log(entry)  # shares the one rotation scheme
    except Exception:
        pass  # Logging must not fail the caller


def _text(b) -> str:
    if not b:
        return ''
    return b.decode('utf-8', errors='replace') if isinstance(b, bytes) else b


def _ids(org, project):
    """--org/--project for every spawn (8.1.0): the CLI never picks its own binding (4.3.4 reads settings.json)."""
    return (['--org', org] if org else []) + (['--project', project] if project else [])


def _env(org, project):
    env = os.environ.copy()
    for k, v in (('ACE_ORG_ID', org), ('ACE_PROJECT_ID', project)):  # the core's ids only: no leaked env reaches the CLI
        if v:
            env[k] = v
        else:
            env.pop(k, None)
    if not env.get('ACE_CLIENT_ID'):  # X-ACE-Client attribution for every search/learn
        try:
            from ace_env import client_id, plugin_version
            env['ACE_CLIENT_ID'] = client_id()
            env.setdefault('ACE_PLUGIN_VERSION', plugin_version())
        except Exception:
            pass
    return env


def _plugin_dir():
    """Import plugin_data_dir (same utils dir) lazily; None if unavailable."""
    try:
        import sys as _sys
        _u = str(Path(__file__).resolve().parent)
        if _u not in _sys.path:
            _sys.path.insert(0, _u)
        import plugin_data_dir
        return plugin_data_dir
    except Exception:
        return None


def _log_engine(engine, reason, hook_event_name, **fields) -> None:
    """Best-effort relevance row: which engine this spawn used and why (DESIGN §14)."""
    try:
        entry = {"timestamp": datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z'),
                 "event": "engine", "engine": engine, "reason": reason, "hook": hook_event_name}
        entry.update(fields)
        from ace_relevance_logger import ACERelevanceLogger
        ACERelevanceLogger()._write_log(entry)
    except Exception:
        pass


def _failure_reason(result) -> str:
    """exit code, error class, HTTP status and the length of stderr: never its text (C744)"""
    c = _closed(result.stderr)
    return "exit %s: %s status %s (%d chars)" % (result.returncode, c["error_class"] or "unknown", c["http_status"] or "-", c["chars"])


def _auth_fp() -> str:
    """sha256 of the global token file (never the token itself); 'none' without one. Mod twin: mod/io/spawn.ts authFp."""
    try:
        p = (os.environ.get('ACE_CONFIG_PATH')
             or os.path.join(os.environ.get('XDG_CONFIG_HOME') or os.path.join(os.path.expanduser('~'), '.config'),
                             'ace', 'config.json'))
        with open(p, 'rb') as f:
            return hashlib.sha256(f.read()).hexdigest()
    except Exception:
        return 'none'


def _auth_marker() -> Optional[Path]:
    pdd = _plugin_dir()
    return pdd.data_root() / 'auth-rejected' if pdd is not None else None


AUTH_HOLD_S = 30 * 60  # 8.4.1: self-heal, mod twin mod/io/auth.ts AUTH_HOLD_MS


def _auth_held() -> bool:
    """8.4.0: True after an auth failure until the token file changes: every engine / ace-cli call is a GET /config
    on the server (a dead token polled it 886 times a day), so none is made while held. 8.4.1: and only for AUTH_HOLD_S after
    the marker was written (a missing stat or a future mtime = expired); any other value ('ok' = released) is not held."""
    try:
        m = _auth_marker()
        if m.read_text().strip() != _auth_fp():
            return False
        age = time.time() - m.stat().st_mtime
        return 0 <= age < AUTH_HOLD_S
    except Exception:
        return False


def _ms(t0: float) -> int:
    return int((time.monotonic() - t0) * 1000)


# @ace-sdk/core >= 3.7.0: one stderr line per POST /traces retry (ace-cli --json wraps it in a JSON "message").
_RETRY_LINE = re.compile(r'\[ace\] trace retry attempt=(\d+)/(\d+) reason=(.*?) idempotency_key=([^\s"\\]+) at=([^\s"\\]+)')


def learn_retries(text, engine):
    """The retry lines of one learn's stderr as learn_retry fields."""
    if not isinstance(text, str):
        return []
    return [{"attempt": int(m.group(1)), "max_attempts": int(m.group(2)), "reason": m.group(3),
             "idempotency_key": m.group(4), "at": m.group(5), "engine": engine} for m in _RETRY_LINE.finditer(text)]


def _log_retries(retries, trace, hook_event_name, sent):
    """One learn_retry relevance row per retry (symlink-safe writer); never raises."""
    try:
        from ace_relevance_logger import log_event
        conv = trace.get('conversation_id') if isinstance(trace, dict) else None
        tsid = trace.get('session_id') if isinstance(trace, dict) else None
        for r in retries:
            log_event('learn_retry', hook=hook_event_name, session_id=conv, conversation_id=conv,
                      task_session_id=tsid, learning_sent=sent, **r)
    except Exception:
        pass


def learn_once(trace, *, retrieval_id=None, applied_log_ids=None, org=None, project=None, verbosity='detailed',
               timeout=60, hook_event_name="replay", idempotency_key=None, on_unkeyed=None):
    """One send for the queue replay, no queueing of its own: (exit_code_or_None, output, keyed)."""
    if (os.environ.get('ACE_TRACE_SINK') or '').strip():  # C5: a sink never sends (ace_trace_queue --replay skips anyway)
        return None, 'nothing sent: trace sink', False
    _p, _ms, code, out, keyed = _learn(trace, retrieval_id=retrieval_id, applied_log_ids=applied_log_ids, org=org,
                                project=project, verbosity=verbosity, timeout=timeout,
                                hook_event_name=hook_event_name, idempotency_key=idempotency_key, on_unkeyed=on_unkeyed)
    return code, out, keyed


def _vote_delivered(trace, result, keyed):
    """A feedback-only trace whose non-zero exit the queue classifies as vote_delivered (ace_trace_queue.classify)."""
    try:
        import ace_trace_queue as Q
        out = _text(result.stdout) + '\n' + _text(result.stderr)
        return Q.is_feedback_only(trace) and Q.classify(result.returncode, out, keyed=keyed, feedback_only=True) == ("ok", "vote_delivered")
    except Exception:
        return False


def _learn(trace, *, retrieval_id, applied_log_ids, org, project, verbosity, timeout, hook_event_name, idempotency_key,
           on_unkeyed=None):
    """(parsed_or_None, ms, exit_code_or_None, output, keyed) of one send; keyed = the engine sent it with
    idempotency_key (the CLI draws its own random key).

    The engine falls back to ace-cli only when it exited 3 (nothing sent) or could not spawn.
    The trace goes through a temp file (learn --stdin breaks above ~64KB pipe buffer); the file is removed
    only after the spawn returned (subprocess.run waits for the reader), never before."""
    t0 = time.monotonic()
    try:  # plugin-data tmp (S10), so a SIGKILLed learn leaves nothing in the system tmp
        import plugin_data_dir
        _tmp = str(plugin_data_dir.private_dir(plugin_data_dir.data_root() / 'tmp'))  # §24: traces hold prompts
    except Exception as e:  # never the system tmp: the trace holds the prompt (hard rule, §24)
        _log_engine("lib", "learn skipped: no private tmp dir: %s" % type(e).__name__, hook_event_name, ok=False, ms=_ms(t0))
        return None, _ms(t0), None, 'nothing sent: no private tmp dir', False
    # named by the queue id: the orphan sweep can tell a held or queued trace from a lost one
    # (".json." inside the name: <= 8.4.9 reads the id as what stands before the first ".json")
    fd, path = tempfile.mkstemp(prefix='ace-trace-%s.json.' % (idempotency_key or '').split('-r')[0], suffix='.json', dir=_tmp)
    retries, sent = [], False
    keyed = False
    try:
        with os.fdopen(fd, 'w') as f:
            json.dump(trace, f, default=str)
        def spawn(node, to):
            cmd = ace_engine.learn_command(path, retrieval_id=retrieval_id, applied_log_ids=applied_log_ids,
                                           verbosity=verbosity, timeout=timeout, node=node, cli=None if node else _cmd(),
                                           ids=_ids(org, project), idempotency_key=idempotency_key)
            r = subprocess.run(cmd, text=True, capture_output=True, timeout=to, env=_env(org, project))
            retries.extend(learn_retries(r.stderr, 'lib' if node else 'cli'))
            return r

        # A lock or server failure may occur after the server POST: retrying learn could
        # duplicate the trace / double F-080 credit, so learn never retries once it may have sent.
        result = None
        node, reason = ace_engine.preflight()
        if node:
            keyed = bool(idempotency_key)
            try:
                result = spawn(node, timeout)
            except subprocess.TimeoutExpired:  # the POST may have been sent: log, but no fallback
                _log_engine("lib", "timeout", hook_event_name, ok=False, ms=_ms(t0))
                raise
            except OSError as e:
                reason = "lib failed: spawn failed: %s" % type(e).__name__
                _log_engine("lib", reason, hook_event_name, ok=False, ms=_ms(t0))
            else:
                ok = result.returncode == 0
                voted = not ok and _vote_delivered(trace, result, keyed)  # exit 6 (202 stored:false) on a vote: the vote is booked, no failure
                _log_engine("lib", "ok" if ok else "vote_delivered" if voted else _failure_reason(result), hook_event_name, ok=ok or voted, ms=_ms(t0))
                if result.returncode == 3:
                    reason = "lib failed: " + _failure_reason(result)
                    result = None
        if result is None:
            why = on_unkeyed() if on_unkeyed else None  # asked before ace-cli's random key: a reason stops the send
            if why:
                return None, _ms(t0), None, why, True
            keyed = False
            _log_engine("cli", reason, hook_event_name)
            result = spawn(None, timeout)
        out = _text(result.stdout) + '\n' + _text(result.stderr)
        if result.returncode != 0:
            if not _vote_delivered(trace, result, keyed):  # a delivered vote is no failure: no error row (the queue writes vote_delivered)
                _log_cli_error("ace_cli_learn_nonzero_exit", result.returncode, _text(result.stdout),
                               clean_stderr(_text(result.stderr)), project_id=project, hook_event_name=hook_event_name)
            return None, _ms(t0), result.returncode, out, keyed
        try:
            parsed = json.loads(result.stdout)
            sent = True
            return parsed, _ms(t0), 0, out, keyed
        except (json.JSONDecodeError, TypeError) as _je:
            _log_cli_error("ace_cli_learn_json_parse_failed", result.returncode,
                           _text(result.stdout), _text(result.stderr), project_id=project,
                           hook_event_name=hook_event_name, extra={"parse_error": str(_je)[:200]})
            return None, _ms(t0), 0, out, keyed  # exit 0: the CLI says it sent; never queued
    except subprocess.TimeoutExpired:
        _log_cli_error("ace_cli_learn_timeout", -1, '', '', project_id=project,
                       hook_event_name=hook_event_name)
        return None, _ms(t0), None, 'timeout', keyed
    except FileNotFoundError:
        _log_cli_error("ace_cli_learn_not_found", -1, '', '', project_id=project,
                       hook_event_name=hook_event_name)
        return None, _ms(t0), None, 'cli_not_found', False
    finally:
        try:
            os.unlink(path)
        except Exception:
            pass
        _log_retries(retries, trace, hook_event_name, sent)
