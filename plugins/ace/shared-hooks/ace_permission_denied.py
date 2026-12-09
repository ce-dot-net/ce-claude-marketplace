#!/usr/bin/env python3
"""ACE PermissionDenied → boundary-signal trace (v6.5.0 Item #15).

Per ACE-SDK-team guidance (Q2 answers):
- agent_type: "permission_gate" (filterable in searchPatterns + listTraces, requires ace-cli >= 2.16)
- no `domains` field (round 6: not a field of the trace request schema)
- result: end-outcome-2 as the Stop (success true, failed_steps 0, denied_steps 1; no harmful_delta — Curator decides)
- Client-side debounce: max 1 trace per (tool_name) per 60s

Why this exists:
- CC auto-mode classifier denies tool calls (e.g., dangerous bash). ACE captures
  these as "user-boundary" patterns so the Curator can learn org-specific limits.
- NOT a learning-from-mistake signal — the agent didn't choose poorly, the
  permission system blocked execution. Treat as configuration intent.

Best-effort: any failure is swallowed silently. Hook MUST NOT block CC turns.
"""

from __future__ import annotations

import json
import re
import os
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # ace_after_task: the Stop's outcome rule
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "utils"))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "utils"))


DEBOUNCE_SECONDS = 60

# ---------------------------------------------------------------------------
# Classifier infra-abort detection
# ---------------------------------------------------------------------------

# Exact lowercase phrases that appear ONLY in classifier infrastructure failures
# (not in genuine policy denies).  Long enough to never false-match real denials.
# FIX 1: removed the redundant + over-broad "auto mode cannot determine the safety of"
# (substring of marker 1, short enough to risk false-matches).
_INFRA_MARKERS: tuple[str, ...] = (
    "is temporarily unavailable, so auto mode cannot determine the safety",
    "could not evaluate this action and is blocking it for safety",
    "classifier transcript exceeded context window",
)

# Marker that names the specific tool in the text: "…the safety of <TOOL> right now".
# Requires tool-name correlation (FIX 3).
_TOOL_NAMING_MARKER = "is temporarily unavailable, so auto mode cannot determine the safety"


_TAIL_BYTES = 262144  # FIX 2: seek-based read; 256 KB since §16 P9 (2.1.300+ records api-request lines after the denial)
_API_REQUEST = re.compile(r'"type"\s*:\s*"api-request')


def _read_transcript_tail(path, max_entries: int = 12) -> list:
    """Best-effort: return the last *max_entries* parsed JSON objects from a JSONL file.

    FIX 2: Uses a seek-based read of the last _TAIL_BYTES bytes so that multi-MB
    transcripts are never loaded into memory in full.  A partial first line (when
    we didn't start at byte 0) is dropped before parsing.

    Returns [] on any error (falsy path, missing file, unreadable, …).
    Malformed lines are skipped silently.
    """
    if not path:
        return []
    try:
        with open(path, "rb") as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            start = max(0, size - _TAIL_BYTES)
            f.seek(start)
            chunk = f.read()
        text = chunk.decode("utf-8", errors="replace")
        lines = text.splitlines()
        # Drop a possibly-partial first line when we didn't read from byte 0
        if start > 0 and lines:
            lines = lines[1:]
        lines = [l for l in lines if not _API_REQUEST.search(l[:80])]  # P9: bulky, never a tool_result
    except (OSError, ValueError):
        return []
    candidate_lines = lines[-max_entries:] if len(lines) > max_entries else lines
    result = []
    for line in candidate_lines:
        line = line.strip()
        if not line:
            continue
        try:
            result.append(json.loads(line))
        except (json.JSONDecodeError, ValueError):
            pass
    return result


def _extract_tool_result_texts(entry: dict) -> list[str]:
    """Extract all candidate text strings from a single JSONL entry.

    Handles:
    - message.content as list of blocks with type=="tool_result" whose
      "content" field is either a str or a list of {type,text} sub-blocks.
    - message.content as a plain str (entire message text).
    - entry-level "toolUseResult" as a str.
    """
    texts: list[str] = []
    try:
        msg = entry.get("message") or {}
        content = msg.get("content") if isinstance(msg, dict) else None

        if isinstance(content, list):
            for block in content:
                if not isinstance(block, dict):
                    continue
                if block.get("type") != "tool_result":
                    continue
                blk_content = block.get("content")
                if isinstance(blk_content, str):
                    texts.append(blk_content)
                elif isinstance(blk_content, list):
                    # list of {type:text, text:...} sub-blocks
                    for sub in blk_content:
                        if isinstance(sub, dict) and sub.get("type") == "text":
                            t = sub.get("text")
                            if isinstance(t, str):
                                texts.append(t)
        elif isinstance(content, str):
            texts.append(content)

        # Also check entry-level toolUseResult (a str in real transcripts)
        tor = entry.get("toolUseResult")
        if isinstance(tor, str):
            texts.append(tor)
    except Exception:
        pass
    return texts


def _is_classifier_infra_denial(event) -> bool:
    """Return True iff the PermissionDenied was caused by a classifier infra abort.

    v8: the documented `reason` field wins when present (cc_hooks_reference.md:2414/2435):
    "Classifier unavailable" or "Auto mode could not evaluate this action..." = infra abort;
    a "[Rule Name]" verdict is a genuine deny. The transcript tail is read ONLY when `reason`
    is absent (older CC builds, v7.1.14 behaviour below).

    FIX 3: scans the tail NEWEST→OLDEST and takes the FIRST entry that has
    tool_result text (= the current denial's result).  Only THAT text is checked —
    older tool_results are ignored to prevent cross-event contamination.

    Correlation guard for _TOOL_NAMING_MARKER: the temporarily-unavailable marker
    includes the tool name ("…the safety of <TOOL> right now").  When the event
    provides a non-empty tool_name, require it to appear in the text; if it doesn't,
    the marker belongs to a different tool's denial → return False.

    The other two markers do not name a specific tool → accept on marker presence
    alone regardless of tool_name.

    Best-effort — any exception returns False.
    """
    try:
        if not isinstance(event, dict):
            return False
        reason = event.get("reason")
        if isinstance(reason, str) and reason.strip():
            low = reason.lower()
            return ("classifier unavailable" in low
                    or any(m in low for m in _INFRA_MARKERS))
        transcript_path = event.get("transcript_path")
        if not transcript_path:
            return False
        entries = _read_transcript_tail(transcript_path, max_entries=12)
        tool_name = (event.get("tool_name") or "").strip()

        # Scan newest → oldest; stop at the first entry that has tool_result text.
        for entry in reversed(entries):
            texts = _extract_tool_result_texts(entry)
            if not texts:
                continue
            # Found the current denial's entry — check ONLY these texts.
            for text in texts:
                lowered = text.lower()
                for marker in _INFRA_MARKERS:
                    if marker not in lowered:
                        continue
                    # Tool-name correlation for the marker that names the tool.
                    if marker == _TOOL_NAMING_MARKER and tool_name:
                        if tool_name.lower() not in lowered:
                            # Marker names a different tool — not our denial.
                            return False
                    return True
            # First entry with tool_result found but no marker — genuine deny.
            return False
    except Exception:
        pass
    return False


def _read_event() -> dict:
    try:
        return json.loads(sys.stdin.read() or "{}")
    except (json.JSONDecodeError, OSError):
        return {}


_PROJECT_ID = None  # set by main() from the hook cwd; keeps the 2-arg debounce helpers stable


def _debounce_dir(session_id: str) -> Path:
    """Per-session debounce dir under plugin data (DESIGN §4), never /tmp."""
    from plugin_data_dir import session_dir
    # Own subdir: the sweep in _record_debounce must never touch the shared session
    # dir (patterns-used-*.json, disabled.flag, locks, tools.db live there).
    d = session_dir(_PROJECT_ID, session_id or "default") / "permission-denied"
    try:
        d.mkdir(parents=True, exist_ok=True)
    except OSError:
        pass
    return d


def _is_debounced(tool_name: str, session_id: str) -> bool:
    """Return True if we've sent a denial for this tool within DEBOUNCE_SECONDS."""
    if not tool_name:
        return False
    stamp = _debounce_dir(session_id) / f"{tool_name}.ts"
    if not stamp.exists():
        return False
    try:
        age = time.time() - stamp.stat().st_mtime
        return age < DEBOUNCE_SECONDS
    except OSError:
        return False


def _record_debounce(tool_name: str, session_id: str) -> None:
    if not tool_name:
        return
    dbg_dir = _debounce_dir(session_id)
    stamp = dbg_dir / f"{tool_name}.ts"
    try:
        stamp.touch()
    except OSError:
        pass

    # PR-review I5: opportunistic cleanup of siblings older than 10× TTL.
    # the session dir would otherwise grow unbounded on long-running
    # CC sessions that never restart (web/Linear variants).
    try:
        cutoff = time.time() - (DEBOUNCE_SECONDS * 10)
        for sibling in dbg_dir.iterdir():
            try:
                if sibling.stat().st_mtime < cutoff:
                    sibling.unlink()
            except OSError:
                pass
    except OSError:
        pass


def _structural_fingerprint(tool_name: str, tool_input) -> str:
    """Redacted fingerprint of tool_input.

    The user explicitly did NOT approve this call — we must never ship the
    payload off-box (could contain credentials, API keys, sensitive code).
    Send only structural info: tool verb (Bash) or input key shape (Edit/Write).
    """
    if not isinstance(tool_input, dict):
        return "input=non-dict"

    if tool_name == "Bash":
        # round 6: the command family as the main trace shows it (ace_after_task.visible_family: env assignments such as
        # API_KEY=... are no family, every word must survive redaction, else 'unknown'); never the raw first token
        cmd = str(tool_input.get("command", ""))
        try:
            from ace_after_task import visible_family
            verb = visible_family(cmd) if cmd else ""
        except Exception:
            verb = "unknown"
        return f"verb={verb!r}"

    # For Edit/Write/etc., expose only the *keys* present (file_path, new_string, …)
    keys = sorted(k for k in tool_input.keys() if isinstance(k, str))
    return f"input_keys={keys}"


def _render_variant(session_id, with_path=False):
    """§31: the variant stored at render time ('budget'|'full'); without one, the conversation's arm (server request).
    with_path: (variant, render_path), render_path = the chain that rendered ('mod' while the mod is active)."""
    variant, path = None, 'python'
    try:
        from patterns_used_state import load_state
        from ace_pattern_render import trace_render_variant
        import plugin_data_dir
        if plugin_data_dir.is_mod_active(_PROJECT_ID, session_id):
            path = 'mod'
        stored = load_state(session_id, None, 'Stop', project_id=_PROJECT_ID).get('render_variant')
        variant = trace_render_variant(stored, session_id, mod=path == 'mod')
    except Exception:
        pass
    return (variant, path) if with_path else variant


def _stored_control_pct(session_id):
    """The control share the mod stored in the task state next to render_variant, else None."""
    try:
        from patterns_used_state import load_state
        return load_state(session_id, None, 'Stop', project_id=_PROJECT_ID).get('render_control_pct')
    except Exception:
        return None


def _render_layout(session_id):
    """The layout-a value ('a' | 'a+hint') the task's state carries, else None."""
    try:
        from patterns_used_state import load_state
        from ace_pattern_render import LAYOUT_A_VALUES
        v = load_state(session_id, None, 'Stop', project_id=_PROJECT_ID).get('render_layout')
        return v if v in LAYOUT_A_VALUES else None
    except Exception:
        return None


def _build_trace(event: dict) -> dict:
    """Build ExecutionTrace shape per SDK-team guidance."""
    tool_name = event.get("tool_name", "unknown")
    tool_input = event.get("tool_input", {})
    # round 6: the deny reason is never sent (hook / policy reasons echo the denied command); 'denied' only
    session_id = event.get("session_id", "")

    # Compact task line — server filters trivial tasks (<learningMinTokens=100),
    # so this becomes telemetry-only. Acceptable per Q2.
    task = f"PermissionDenied: {tool_name}"

    # SECURITY: never ship raw tool_input. The user just denied this call,
    # which means by definition we should not exfiltrate its payload.
    # Use a structural fingerprint instead (PR-review B1).
    trajectory = [{
        "step": 1,
        "tool": tool_name,
        "action": f"Attempt {tool_name} ({_structural_fingerprint(tool_name, tool_input)})",
        "result": "denied",
    }]

    # end-outcome-2, the Stop's rule (ace_after_task.task_outcome, shared fixture case "PermissionDenied trace: one denied
    # call"): the lone denied call counts in denied_steps and fails nothing. The input stays local (only its keys matter).
    from ace_after_task import OUTCOME_RULE, task_outcome
    denial = json.dumps({"error": "Permission to use %s has been denied." % tool_name})
    success, failed_steps, _aborted, denied_steps = task_outcome(
        [(tool_name, json.dumps(tool_input if isinstance(tool_input, dict) else {}), denial)])
    trace = {
        "task": task,
        "trajectory": trajectory,
        "result": {
            "success": success,
            "failed_steps": failed_steps,  # 8.1.3 contract: always present
            "denied_steps": denied_steps,
            "output": "denied",
        },
        "playbook_used": [],
        "agent_type": "permission_gate",
        "chain": "python",  # round 5 C5: as ace_after_task, never omitted
        # no session_id: the CC conversation id must never be sent as one (see ace_after_task); conversation_id below
    }
    from ace_trace_meta import stamp
    stamp(trace, OUTCOME_RULE)  # 8.1.4: result.plugin_version + result.outcome_rule (end-outcome-2, as the Stop)
    if session_id:  # §31: the stable CC session id; never send ''
        trace["conversation_id"] = str(session_id)[:512]
    variant, path = _render_variant(session_id, with_path=True)
    if variant:  # §31: omitted when unknown; 8.2.1: render_path only next to it
        trace["render_variant"] = variant
        trace["render_path"] = path
        try:
            from ace_pattern_render import trace_control_pct
            trace["render_control_pct"] = trace_control_pct(_stored_control_pct(session_id))
        except Exception:
            trace["render_control_pct"] = 0
    layout = _render_layout(session_id)
    if layout:  # layout-a arm: only when the stored state carries it
        trace["render_layout"] = layout
    return trace


def _send_to_cli(trace: dict) -> bool:
    """Send the trace through the shared ace_cli.run_learn (P-18 single timeout source, errors logged).
    No ACE project -> nothing sent (ace-cli would attribute it to its global default project)."""
    if not _PROJECT_ID:
        return False
    try:
        from ace_cli import run_learn
        from ace_project_context import get_context
        ctx = get_context() or {}
        res, _ms = run_learn(trace, org=ctx.get("org"), project=_PROJECT_ID, timeout=60,
                             hook_event_name="PermissionDenied")
        return res is not None
    except Exception as e:
        _log_err(e)
        return False


def _log_err(e):
    try:
        from ace_relevance_logger import log_error
        log_error("PermissionDenied", "ace_permission_denied.main", error=e)
    except Exception:
        pass


def main() -> int:
    from ace_env import client_id, resolve_ids
    from plugin_data_dir import is_disabled
    event = _read_event()
    if not event:
        return 0
    global _PROJECT_ID
    session_id, project_id = resolve_ids(event)
    _PROJECT_ID = project_id
    if is_disabled(project_id, session_id):  # session or project flag (P-26)
        return 0
    os.environ["ACE_CLIENT_ID"] = client_id()  # was _ace_env.sh in the v7 shim
    tool_name = event.get("tool_name", "")

    # FIX 4: debounce check runs BEFORE the transcript read so that bursts of
    # genuine denies for the same tool do NOT re-read (potentially large) transcripts.
    if _is_debounced(tool_name, session_id):
        return 0

    # Classifier infra-abort: not a genuine permission-boundary verdict -> do NOT learn.
    # Infra path returns WITHOUT recording debounce.
    if _is_classifier_infra_denial(event):
        return 0

    _send_to_cli(_build_trace(event))  # silently fire-and-forget on any error
    _record_debounce(tool_name, session_id)
    return 0


if __name__ == "__main__":
    # Always exit 0 — hook must never block CC operation.
    try:
        sys.exit(main())
    except Exception as _e:
        _log_err(_e)
        sys.exit(0)
