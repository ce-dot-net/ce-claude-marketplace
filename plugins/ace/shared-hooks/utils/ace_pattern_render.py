#!/usr/bin/env python3
"""
ace_pattern_render - what the Python chain still needs of the render arms: the arm / control share helpers, the trace
render_variant label and the layout (a) label. The render itself (budget block, layout (a)) is the mod's (mod/lib/render.ts);
the Python renderers went with the Python UserPromptSubmit / SubagentStart hooks (S1, S1b, S2).
"""

import hashlib
import os
from typing import Optional, Tuple


# ---------------------------------------------------------------------------
# A/B cohort split — DORMANT BY DEFAULT (100% budget-verbatim unless enabled)
#
# Env knobs (both default to 0 → 100% budget-verbatim = no experiment):
#   ACE_AB_CONTROL_PCT   int 0–100  (default 0)
#   ACE_AB_COMPACT_PCT   int 0–100  (default 0)
#
# Budget-verbatim share = 100 - CONTROL_PCT - COMPACT_PCT.
# Bad values (non-int, negative, sum > 100) → silently default to 0/0 = all budget.
# ---------------------------------------------------------------------------

def _control_raw() -> str:
    """ACE_AB_CONTROL_PCT if set (tests/override) > the server's `render_control_pct` (render-control-pct.json, < 7 days) > 0."""
    raw = os.environ.get("ACE_AB_CONTROL_PCT")
    if raw is not None:
        return raw
    try:
        import plugin_data_dir
        server = plugin_data_dir.stored_render_control_pct()
    except Exception:
        server = None
    return "0" if server is None else str(server)


def _read_ab_pcts():
    """Read and validate the control share (_control_raw) / ACE_AB_COMPACT_PCT.

    Returns (control_pct, compact_pct) as ints, or (0, 0) on any invalid input.
    """
    try:
        ctrl = int(_control_raw())
        compact = int(os.environ.get("ACE_AB_COMPACT_PCT", "0"))
    except (TypeError, ValueError):
        return 0, 0
    # Clamp and validate
    if ctrl < 0 or compact < 0:
        return 0, 0
    ctrl = min(ctrl, 100)
    compact = min(compact, 100)
    if ctrl + compact > 100:
        return 0, 0
    return ctrl, compact


def render_control_pct() -> int:
    """The control share the client applies (trace field render_control_pct); 0 = off."""
    return _read_ab_pcts()[0]


def trace_control_pct(stored=None) -> int:
    """render_control_pct for a trace: the share the mod stored in the task state next to render_variant (the share that
    decided the arm; valid = int 0..100, not bool), else the learn-time value. Same rule as mod/handlers/turn.ts."""
    if isinstance(stored, int) and not isinstance(stored, bool) and 0 <= stored <= 100:
        return stored
    return render_control_pct()


def full_pct_source() -> Tuple[int, str]:
    """The §31 full share and its source: env ACE_RENDER_FULL_PCT if set (invalid -> 0) > the server's
    `render_full_pct` (render-full-pct.json, < 7 days) > default 50."""
    raw = os.environ.get("ACE_RENDER_FULL_PCT")
    if raw is not None:
        try:
            return max(int(raw), 0), "env"
        except (TypeError, ValueError):
            return 0, "env"
    try:
        import plugin_data_dir
        server = plugin_data_dir.stored_render_full_pct()
    except Exception:
        server = None
    return (server, "server") if server is not None else (50, "default")


def render_arm(session_id: Optional[str]) -> str:
    """The A/B arm of a conversation (DESIGN §31), shared with the mod's renderCohort (parity test).

    Arms in bucket order: control, compact, full (full_pct_source: env > server render_full_pct > 50), rest budget.
    bucket = sha256("render:" + session_id)[:8 hex] % 100, where session_id is the STABLE Claude Code
    session id = conversation_id (subagents share it), never the per-task pin. No id -> 'budget'.
    """
    ctrl_pct, compact_pct = _read_ab_pcts()
    full_pct = min(full_pct_source()[0], 100 - ctrl_pct - compact_pct)
    if not session_id:
        return "budget"
    bucket = int(hashlib.sha256(("render:" + session_id).encode()).hexdigest()[:8], 16) % 100
    if bucket < ctrl_pct:
        return "control"
    if bucket < ctrl_pct + compact_pct:
        return "compact"
    if bucket < ctrl_pct + compact_pct + full_pct:
        return "full"
    return "budget"


def render_cohort(session_id: Optional[str]) -> str:
    """What the PYTHON chain renders for this conversation: 'control' | 'compact' | 'budget'.

    The Python chain has no full renderer (10K cap), so the full arm renders budget-verbatim and is labelled
    'budget' (render_variant names what was actually rendered). Default env -> 'budget'.
    """
    arm = render_arm(session_id)
    return "budget" if arm == "full" else arm


def normalize_render_variant(value) -> Optional[str]:
    """The trace label is 'budget', 'full' or 'control' (stripped, lowercase); anything else is unknown -> None (omit)."""
    v = value.strip().lower() if isinstance(value, str) else None
    return v if v in ("budget", "full", "control") else None


def trace_render_variant(stored: Optional[str], session_id: Optional[str] = None, mod: bool = False) -> Optional[str]:
    """render_variant for a trace (§31): the variant stored at render time, normalized. Without one (no search
    before this trace), the conversation's arm as the active chain renders it (server request 2026-11-02): the
    mod renders the full arm as full, the Python chain as budget. compact or no conversation -> None (omit)."""
    v = normalize_render_variant(stored)
    if v or not session_id:
        return v
    return normalize_render_variant(render_arm(session_id) if mod else render_cohort(session_id))


def applied_control_pct() -> int:
    """The control share as the mod applies it (lib/cohort.ts appliedControlPct): an int, < 0 -> 0, capped at 100; the
    retired compact share (8.4.5) plays no part."""
    try:
        ctrl = int(_control_raw())
    except (TypeError, ValueError):
        return 0
    return 0 if ctrl < 0 else min(ctrl, 100)


_ABSENT = object()


def _read_arm(path):
    """readArm (mod/io/state.ts): (label, control_pct); None for an existing but broken file (fails closed, never replaced);
    _ABSENT when there is no file."""
    import json
    try:
        a = json.loads(path.read_text())
    except FileNotFoundError:
        return _ABSENT
    except (OSError, ValueError):
        return None
    if not isinstance(a, dict) or a.get("arm") not in ("control", "compact", "full", "budget"):
        return None
    pct = a.get("control_pct")
    return ("control" if a["arm"] == "control" else "budget",
            pct if isinstance(pct, int) and not isinstance(pct, bool) and 0 <= pct <= 100 else 0)


def frozen_arm(project_ids, session_id):
    """(label, control_pct) of the conversation's render arm as the mod keeps it: <sdir>/render-arm.json {arm, control_pct},
    decided once and never recomputed (mod/io/state.ts conversationArm / readArm); an existing file is never replaced (a
    broken one = no label). No file: the main state's legacy label; none when the conversation already injected
    (full-injected.json); else drawn once from the control share and created exclusively (the loser reads the winner's).
    None = no label. project_ids: where the session dir can be (the first one gets a new file)."""
    import json
    import plugin_data_dir
    from patterns_used_state import load_state
    if not session_id:
        return None
    dirs = [plugin_data_dir.session_dir(p, session_id, create=False) for p in dict.fromkeys(project_ids)]
    for d in dirs:
        a = _read_arm(d / "render-arm.json")
        if a is not _ABSENT:
            return a  # never replaced, a broken one included (no label, as the mod)
    main = load_state(session_id, None, "Stop")
    prior = main.get("render_variant")
    if prior in ("control", "compact", "full", "budget"):
        pct = main.get("render_control_pct")
        rec = {"arm": "control" if prior == "control" else "budget",
               "control_pct": pct if isinstance(pct, int) and not isinstance(pct, bool) else 0}
    elif any((d / "full-injected.json").exists() for d in dirs):
        return None
    else:
        ctrl = applied_control_pct()
        bucket = int(hashlib.sha256(("render:" + session_id).encode()).hexdigest()[:8], 16) % 100
        rec = {"arm": "control" if bucket < ctrl else "budget", "control_pct": ctrl}
    path = dirs[0] / "render-arm.json"
    r = plugin_data_dir.create_exclusive(json.dumps(rec, separators=(",", ":")), path)
    if r == "exists":  # the mod froze it meanwhile: its arm stands
        a = _read_arm(path)
        return None if a is _ABSENT else a
    return (rec["arm"], rec["control_pct"]) if r == "ok" else None  # unwritable: the mod fails closed too


def trace_render_label(stored, stored_pct, project_ids, session_id):
    """(render_variant or None, render_control_pct) of a Python trace, the mod's rule (handlers/turn.ts learn): the label
    stored at render wins (a legacy 'compact' sends none); else the conversation's frozen arm and the share frozen with it."""
    legacy = stored.strip().lower() if isinstance(stored, str) else ""
    v = normalize_render_variant(stored)
    if v or legacy == "compact":
        return v, trace_control_pct(stored_pct)
    arm = frozen_arm(project_ids, session_id)
    if not arm:
        return None, trace_control_pct(stored_pct)
    valid = isinstance(stored_pct, int) and not isinstance(stored_pct, bool) and 0 <= stored_pct <= 100
    return arm[0], stored_pct if valid else arm[1]


LAYOUT_A_VALUES = ("a", "a+hint")  # the render_layout values (state, trace, log label): without / with the format hint


def layout_a_label(value) -> str:
    """relevance-log suffix of a stored render_layout: '+layout_a' / '+layout_a+hint', '' for anything else."""
    return "+layout_" + value if value in LAYOUT_A_VALUES else ""


