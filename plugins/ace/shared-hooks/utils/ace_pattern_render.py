#!/usr/bin/env python3
"""
ace_pattern_render — Central pure render helper for ACE pattern injection.

Server-team validated contract (ACE-1.5-native, v7.1.11+):
  - bandit_rank + semantic_score hoisted from match_factors to top-level
  - NO quality gate / NO drop: at-risk and reward<0 patterns RETAINED
  - Sort by bandit_rank ASC; missing/None bandit_rank → tail (stable)
  - BUDGET-VERBATIM-NO-TAIL: greedily include patterns verbatim from the top
    until the total additionalContext string (including XML wrapper + header)
    would exceed the budget (default 9500 chars).  DROP tail entirely — no
    compact index, no one-liners, no ranked_index.
  - EDGE CASE: if even the single top-1 pattern verbatim alone exceeds the
    budget, include it TRUNCATED so the total still fits — never emit empty,
    never exceed.
  - Header: shown="N" of="M" in the opening XML tag.
  - BLOAT DROPPED from rendered JSON: domains_summary, expanded, threshold.
  - F-080: retrieval_log_map + injected_pattern_ids cover ONLY the injected
    top-N (what the model actually sees). bool retrieval_log_id rejected.
  - retrieval_id preserved at top-level.
  - Budget is a parameter (default 9500).

render_patterns_dict — unchanged: returns ALL processed patterns with no budget
applied. Used by strip_and_gate (domain-shift, ≤8 patterns always fit).

Wired into all 3 injection sites:
  1. (retired in S1b) the mod's prompt.submit renders <ace-patterns agent-type="...">
  2. (retired in S1) the mod's agent.spawn renders <ace-patterns-subagent agent-type="...">
  3. patterns_used_state.py  — strip_and_gate / --strip-and-gate (domain-shift bash paths)
"""

import hashlib
import json
import os
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

# Ensure validation module is importable
_PLUGIN_UTILS = Path(__file__).resolve().parent.parent.parent / "utils"
if str(_PLUGIN_UTILS) not in sys.path:
    sys.path.insert(0, str(_PLUGIN_UTILS))
from validation import is_valid_pattern_id  # noqa: E402

# ---------------------------------------------------------------------------
# Default budget (chars) for the full returned additionalContext string.
# CC hard-caps hook additionalContext at 10,000 chars; we stay comfortably
# below that so the model always gets the full injection (never a 2KB preview).
# ---------------------------------------------------------------------------
_DEFAULT_BUDGET = 9500

# ---------------------------------------------------------------------------
# Fields kept in each pattern after stripping server-internal metadata.
# bandit_rank and semantic_score are NOT in this set — they are hoisted from
# match_factors and added explicitly.
# ---------------------------------------------------------------------------
_KEEP_FIELDS = frozenset({
    'id', 'domain', 'content', 'section', 'evidence',
    'root_cause', 'error_context',
    'cumulative_v15_reward', 'n_hot_pos', 'n_hot_neg', 'isAtRisk',
    # Kept for display / sessionTitle (confidence/helpful/harmful used by
    # build_session_title and _format_bullet_token callers)
    'confidence', 'helpful', 'harmful',
})

# Top-level response fields that are BLOAT and must be dropped from the
# rendered JSON payload (save chars, no value to the model).
_DROP_TOP_LEVEL = frozenset({'domains_summary', 'expanded', 'threshold'})
# Allow-list (cli 4.3.0 passes every server field through): only these reach the model. Parity: mod KEEP_TOP.
_KEEP_TOP_LEVEL = frozenset({'retrieval_id', 'count'})


def _sort_deep(v: Any) -> Any:
    """Dict keys sorted at every depth (== json.dumps(sort_keys=True), the mod's pyDumps(v, true)); list order kept."""
    if isinstance(v, dict):
        return {k: _sort_deep(v[k]) for k in sorted(v)}
    if isinstance(v, list):
        return [_sort_deep(x) for x in v]
    return v


def _hoist_and_strip(pattern: Dict[str, Any]) -> Dict[str, Any]:
    """Strip server-internal fields, hoist bandit_rank + semantic_score, cap evidence.

    Returns a new dict with:
      - only _KEEP_FIELDS (plus hoisted bandit_rank/semantic_score when not None)
      - evidence capped to first 2 items
      - match_factors and all other internal fields removed
      - bandit_rank OMITTED when None (consistent with semantic_score behavior)
      - semantic_score OMITTED when None
    """
    mf = pattern.get('match_factors') or {}
    bandit_rank = mf.get('bandit_rank') if isinstance(mf, dict) else None
    semantic_score = mf.get('semantic_score') if isinstance(mf, dict) else None

    result: Dict[str, Any] = {}
    for k in _KEEP_FIELDS:
        if k == 'evidence':
            ev = pattern.get('evidence')
            if ev:
                result['evidence'] = ev[:2]
        elif k in ('root_cause', 'error_context'):
            v = pattern.get(k)
            if v:  # skip empty strings
                result[k] = v
        else:
            if k in pattern:
                result[k] = pattern[k]

    # Hoist bandit_rank and semantic_score to top-level — OMIT when None
    # (consistent behavior: both fields absent when not available, not set to null)
    if bandit_rank is not None:
        result['bandit_rank'] = bandit_rank
    if semantic_score is not None:
        result['semantic_score'] = semantic_score

    # Keys SORTED: _KEEP_FIELDS is a frozenset, so its iteration order follows PYTHONHASHSEED.
    # Sorted = the mod's byte form (pyDumps(p, true)) and the committed goldens.
    return _sort_deep(result)


def _extract_retrieval_log_id(pattern: Dict[str, Any]) -> Optional[int]:
    """Extract retrieval_log_id from match_factors; reject bool, require int."""
    mf = pattern.get('match_factors')
    if not isinstance(mf, dict):
        return None
    rlid = mf.get('retrieval_log_id')
    if rlid is None:
        return None
    # bool is a subclass of int — must be rejected
    if isinstance(rlid, bool):
        return None
    if isinstance(rlid, int):
        return rlid
    return None


def _build_retrieval_log_map_for_raw(raw_patterns: List[Dict[str, Any]]) -> Dict[str, int]:
    """Build retrieval_log_map from a list of raw (un-stripped) patterns."""
    retrieval_log_map: Dict[str, int] = {}
    for p in raw_patterns:
        pid = p.get('id')
        if not pid:
            continue
        rlid = _extract_retrieval_log_id(p)
        if rlid is not None:
            retrieval_log_map[pid] = rlid
    return retrieval_log_map


def render_patterns_dict(
    patterns_response: Dict[str, Any],
    *,
    tier_k: int = 15,
) -> Tuple[Dict[str, Any], List[str], Dict[str, int]]:
    """Process ACE patterns into a stripped, sorted, structured dict.

    NO budget applied here — returns ALL processed patterns.  Used by
    strip_and_gate (domain-shift, ≤8 patterns always fit in budget anyway).

    Performs the core processing pipeline:
      - Sort by bandit_rank ASC; None bandit_rank → stable tail
      - Extract F-080 retrieval_log_map from FULL set (before strip)
      - Hoist bandit_rank + semantic_score, strip server-internal fields
      - Drop expanded array + other bloat (domains_summary, threshold)
      - Collect ALL valid injected_pattern_ids

    The output_response_dict['similar_patterns'] contains ALL processed patterns
    (hoisted, sorted, no gate, expanded+bloat dropped) — NOT budget-limited.

    count is set to len(processed) — the FULL injected set.

    Args:
        patterns_response: Raw server response dict with 'similar_patterns' list.
        tier_k: Accepted for API compatibility but does NOT affect the dict output.

    Returns:
        3-tuple:
          (output_response_dict,   # stripped/sorted/hoisted; similar_patterns = FULL set
           injected_pattern_ids,   # ALL valid ids from the full processed set
           retrieval_log_map)      # {pattern_id: retrieval_log_id (int)}, full set

    Key contract points:
      - NO quality gate: all patterns retained regardless of isAtRisk/reward
      - Sort by bandit_rank ASC; None bandit_rank → stable tail
      - bandit_rank OMITTED from pattern when None (consistent with semantic_score)
      - domains_summary, expanded, threshold dropped
      - count = len(processed) (full set)
      - retrieval_log_map covers FULL set
    """
    patterns = (patterns_response.get('similar_patterns') or [])

    # ── Step 1: Sort by bandit_rank ASC; None → tail (stable) ────────────────
    def _sort_key(p):
        mf = p.get('match_factors') or {}
        rank = mf.get('bandit_rank') if isinstance(mf, dict) else None
        if rank is None:
            return (1, 0)   # tail group, preserve input order via stable sort
        return (0, rank)    # ranked group, ascending

    sorted_patterns = sorted(patterns, key=_sort_key)

    # ── Step 2: Extract F-080 retrieval_log_map from FULL set (before strip) ─
    retrieval_log_map: Dict[str, int] = _build_retrieval_log_map_for_raw(sorted_patterns)

    # ── Step 3: Hoist + strip each pattern ───────────────────────────────────
    processed = [_hoist_and_strip(p) for p in sorted_patterns]

    # ── Step 4: Collect ALL valid injected_pattern_ids ────────────────────────
    injected_pattern_ids: List[str] = [
        p.get('id')
        for p in processed
        if p.get('id') and is_valid_pattern_id(p.get('id'))
    ]

    # ── Step 5: Build output response dict ───────────────────────────────────
    # Copy top-level fields, drop bloat fields
    output_response: Dict[str, Any] = {}
    for k, v in patterns_response.items():
        if k not in _KEEP_TOP_LEVEL:
            continue
        output_response[k] = v

    # similar_patterns = FULL processed set (not tiered, not budget-limited)
    output_response['similar_patterns'] = processed
    # count = FULL injected set
    output_response['count'] = len(processed)

    return output_response, injected_pattern_ids, retrieval_log_map


def render_patterns(
    patterns_response: Dict[str, Any],
    *,
    tag: str,
    attrs: str = "",
    tier_k: int = 15,
    budget: int = _DEFAULT_BUDGET,
) -> Tuple[str, List[str], str, Dict[str, int]]:
    """Render ACE patterns into context string with BUDGET-VERBATIM-NO-TAIL format.

    Delegates to render_patterns_dict for core sort/strip/hoist/bloat-drop (DRY),
    then applies budget-greedy selection and XML wrapping.

    New contract (v7.1.11+):
      1. Sort by bandit_rank ASC; None → stable tail (via render_patterns_dict).
      2. Greedily include patterns VERBATIM from the top, accumulating rendered
         char count.  STOP before the total additionalContext string (including
         XML wrapper + shown/of header) would exceed `budget`.
      3. DROP tail entirely — no compact index, no one-liners, no ranked_index.
      4. Drop domains_summary, expanded, threshold from rendered JSON (via dict).
      5. Header: shown="N" of="M" in the opening XML tag.
      6. HARD GUARANTEE: total returned string ≤ budget chars.
      7. EDGE CASE: if even top-1 alone exceeds budget, include it TRUNCATED
         so the total still fits — never emit empty, never exceed.
      8. F-080: retrieval_log_map + injected_pattern_ids cover ONLY injected top-N.

    Args:
        patterns_response: Raw server response dict with 'similar_patterns' list.
        tag: XML element name (e.g. 'ace-patterns' or 'ace-patterns-subagent').
        attrs: Additional XML attributes string (e.g. 'agent-type="main"').
        tier_k: Accepted for API compat; no longer controls injection (budget does).
        budget: Maximum chars for the full returned additionalContext string.
                Default 9500.

    Returns:
        4-tuple:
          (additional_context_string,
           injected_pattern_ids,        # valid ids for patterns ACTUALLY RENDERED
           _reserved,                   # empty string (reserved for compat)
           retrieval_log_map)           # {pattern_id: retrieval_log_id} INJECTED only
    """
    # ── Core processing delegated to render_patterns_dict (DRY) ──────────────
    # This gives us: sorted+stripped+hoisted patterns (all of them), all ids,
    # and the full retrieval_log_map (covers all). We then apply budget on top.
    output_dict, _all_ids, _full_rl_map = render_patterns_dict(
        patterns_response, tier_k=tier_k
    )

    # The sorted+processed list (all patterns, no budget yet)
    all_processed = output_dict['similar_patterns']
    total_count = output_dict['count']

    # Base response dict (bloat already dropped by render_patterns_dict)
    # We'll use its top-level fields for the JSON body.
    base_response: Dict[str, Any] = {
        k: v for k, v in output_dict.items()
        if k not in ('similar_patterns', 'count')
    }

    # We also need raw patterns for retrieval_log_id extraction (injected set).
    # Since render_patterns_dict drops match_factors, we need to re-extract from
    # the original response. We stored them in _full_rl_map already; we'll
    # filter that map to only injected patterns below.

    # ── Build tag helpers ─────────────────────────────────────────────────────
    tag_close = f'</{tag}>'

    def _build_tag_open(n_shown: int) -> str:
        shown_attr = f'shown="{n_shown}" of="{total_count}"'
        if attrs:
            return f'<{tag} {shown_attr} {attrs}>'
        return f'<{tag} {shown_attr}>'

    # ── Estimate overhead ─────────────────────────────────────────────────────
    # Final string shape: <tag shown="N" of="M" [attrs]>\n{JSON}\n</tag>
    # Overhead = tag_open + "\n" + base_response_json_with_empty_list + "\n" + tag_close
    _sample_open = _build_tag_open(total_count)  # worst case: all fit
    _base_json_empty = json.dumps(dict(base_response, similar_patterns=[], count=total_count))
    _fixed_overhead = len(_sample_open) + 1 + len(_base_json_empty) + 1 + len(tag_close)
    available = budget - _fixed_overhead

    # ── Greedy verbatim inclusion ─────────────────────────────────────────────
    injected_processed: List[Dict[str, Any]] = []
    injected_pattern_ids: List[str] = []
    retrieval_log_map: Dict[str, int] = {}

    # Track running size of the similar_patterns JSON array.
    # JSON array: "[" + items + "]" = 2 chars baseline, each item adds len(json) + comma.
    list_chars = 2  # for "[]"

    for processed_pat in all_processed:
        item_json = json.dumps(processed_pat)
        if injected_processed:
            cost = len(item_json) + 2  # +2 for ", " (json.dumps default separator)
        else:
            cost = len(item_json)      # first item: no leading comma

        if list_chars + cost <= available:
            # Pattern fits — include verbatim
            injected_processed.append(processed_pat)
            list_chars += cost
            pid = processed_pat.get('id')
            if pid and is_valid_pattern_id(pid):
                injected_pattern_ids.append(pid)
                if pid in _full_rl_map:
                    retrieval_log_map[pid] = _full_rl_map[pid]
        else:
            # Pattern doesn't fit.
            if not injected_processed:
                # EDGE CASE: first pattern — must include even if truncated.
                pat_copy = dict(processed_pat)
                # Try without evidence first
                pat_copy.pop('evidence', None)
                item_json = json.dumps(pat_copy)
                cost = len(item_json)
                if list_chars + cost <= available:
                    injected_processed.append(pat_copy)
                    list_chars += cost
                else:
                    # Still too big — truncate content to fit
                    content = pat_copy.get('content', '')
                    # How many chars can content occupy?
                    # item_json chars = cost; content occupies len(json.dumps(content)) chars
                    # within that. We need to shave off (cost - available + list_chars) chars.
                    excess = (list_chars + cost) - available
                    content_json_len = len(json.dumps(content))
                    # Trim content_json_len by excess (plus 1 for safety)
                    new_content_json_len = max(4, content_json_len - excess - 1)
                    # new_content_json_len chars of JSON string = approximately
                    # new_content_json_len - 2 chars of actual string (minus quotes)
                    max_content_chars = max(1, new_content_json_len - 2)
                    pat_copy['content'] = content[:max_content_chars]
                    item_json = json.dumps(pat_copy)
                    # Final safety: if still over, keep trimming
                    while list_chars + len(item_json) > available and len(pat_copy.get('content', '')) > 1:
                        pat_copy['content'] = pat_copy['content'][:-10]
                        item_json = json.dumps(pat_copy)
                    if list_chars + len(item_json) > available:
                        pat_copy['content'] = pat_copy.get('content', '')[:1]
                        item_json = json.dumps(pat_copy)
                    injected_processed.append(pat_copy)
                    list_chars += len(item_json)
                pid = pat_copy.get('id')
                if pid and is_valid_pattern_id(pid):
                    injected_pattern_ids.append(pid)
                    if pid in _full_rl_map:
                        retrieval_log_map[pid] = _full_rl_map[pid]
            # Tail is DROPPED — no compact index, no more patterns
            break

    # ── Build final serialised output ─────────────────────────────────────────
    n_shown = len(injected_processed)
    tag_open = _build_tag_open(n_shown)

    output_response: Dict[str, Any] = dict(base_response)
    output_response['similar_patterns'] = injected_processed
    output_response['count'] = total_count  # total retrieved (not just shown)

    body_json = json.dumps(output_response)
    additional_context = f"{tag_open}\n{body_json}\n{tag_close}"

    # ── Hard budget guarantee ─────────────────────────────────────────────────
    # Safety valve: should never trigger (the greedy loop maintains the invariant),
    # but if it does, drop whole trailing patterns and re-serialize — NEVER
    # raw-byte-truncate body_json (that produces invalid JSON).
    if len(additional_context) > budget:
        # Drop patterns from the tail one by one until the body fits.
        while injected_processed and len(additional_context) > budget:
            injected_processed.pop()
            # Also remove the trailing id / rl_map entry if present.
            if injected_pattern_ids:
                dropped_id = injected_pattern_ids[-1]
                # Only pop if the last id belongs to the dropped pattern.
                if injected_processed and injected_processed[-1].get('id') == dropped_id:
                    pass  # still in the injected list — don't pop yet
                else:
                    injected_pattern_ids.pop()
                    retrieval_log_map.pop(dropped_id, None)
            # Re-build tag + body with the reduced list.
            n_shown = len(injected_processed)
            tag_open = _build_tag_open(n_shown)
            output_response['similar_patterns'] = injected_processed
            body_json = json.dumps(output_response)
            additional_context = f"{tag_open}\n{body_json}\n{tag_close}"
        # Rebuild injected_pattern_ids and retrieval_log_map from the final list
        # to ensure perfect consistency after the drop loop.
        injected_pattern_ids = [
            p['id'] for p in injected_processed
            if p.get('id') and is_valid_pattern_id(p.get('id'))
        ]
        retrieval_log_map = {
            pid: _full_rl_map[pid]
            for pid in injected_pattern_ids
            if pid in _full_rl_map
        }

    return additional_context, injected_pattern_ids, "", retrieval_log_map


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


RENDER_VARIANTS = ("control", "compact", "full", "budget")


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


def render_compact_all(
    patterns_response: Dict[str, Any],
    *,
    tag: str,
    attrs: str = "",
    budget: int = _DEFAULT_BUDGET,
) -> Tuple[str, List[str], str, Dict[str, int]]:
    """Render ALL patterns as compact one-liners within the given budget.

    Each pattern becomes a single line:
        #<rank> [<domain>] r=<reward> <content_snippet>

    The per-line content snippet length is sized dynamically so the total
    additionalContext string stays ≤ budget chars.  If even minimal snippets
    would overflow (extremely unlikely with ≤ 100 patterns), trailing lines
    are dropped as a last resort and the output is rebuilt — never emit
    invalid or over-budget output.

    Header attributes: shown="N" of="N" mode="compact"

    F-080: retrieval_log_map + injected_ids cover ALL rendered (= all) patterns
    that have a valid pattern id, in bandit_rank ASC order.

    Returns:
        4-tuple:
          (additional_context_string,
           injected_pattern_ids,        # all valid ids (compact = all patterns)
           _reserved,                   # "" (API compat with render_patterns)
           retrieval_log_map)           # {pattern_id: retrieval_log_id} all rendered
    """
    # ── Sort + extract retrieval data (reuse shared helpers) ─────────────────
    output_dict, _all_ids, _full_rl_map = render_patterns_dict(patterns_response)
    all_processed = output_dict["similar_patterns"]
    total_count = output_dict["count"]

    # ── Build tag helpers ─────────────────────────────────────────────────────
    tag_close = f"</{tag}>"

    def _build_tag_open(n_shown: int) -> str:
        shown_attr = f'shown="{n_shown}" of="{total_count}" mode="compact"'
        if attrs:
            return f"<{tag} {shown_attr} {attrs}>"
        return f"<{tag} {shown_attr}>"

    if not all_processed:
        tag_open = _build_tag_open(0)
        ctx = f"{tag_open}\n{tag_close}"
        return ctx, [], "", {}

    # ── Build compact lines ───────────────────────────────────────────────────
    # Format: #<rank> [<domain>] r=<reward> <content_snippet>
    def _compact_line(p: Dict[str, Any], snippet_len: int) -> str:
        rank = p.get("bandit_rank", "?")
        domain = p.get("domain", "")
        reward = p.get("cumulative_v15_reward", 0)
        content = p.get("content", "")
        snippet = content[:snippet_len] if snippet_len > 0 else ""
        return f"#{rank} [{domain}] r={reward:.1f} {snippet}"

    # Fixed overhead: tag_open + "\n" + tag_close
    _sample_open = _build_tag_open(total_count)
    _fixed_overhead = len(_sample_open) + 1 + len(tag_close)  # open + \n + close
    available_for_lines = budget - _fixed_overhead

    n = len(all_processed)

    # Estimate snippet length: distribute available chars across all lines.
    # Each line: base part (rank/domain/reward prefix) + "\n" (separator).
    # Compute base cost for each line first, then allocate remaining chars.
    base_parts: List[str] = []
    for p in all_processed:
        rank = p.get("bandit_rank", "?")
        domain = p.get("domain", "")
        reward = p.get("cumulative_v15_reward", 0)
        base_parts.append(f"#{rank} [{domain}] r={reward:.1f} ")

    total_base_cost = sum(len(b) for b in base_parts)
    # Each line also needs a "\n" separator (all lines joined by \n)
    total_sep_cost = n  # n newline characters (one per line, incl. final before close)
    total_fixed_line_cost = total_base_cost + total_sep_cost

    remaining_for_snippets = available_for_lines - total_fixed_line_cost
    snippet_len = max(0, remaining_for_snippets // n) if n > 0 else 0

    # Build all lines with the computed snippet length
    def _build_lines(processed: List[Dict[str, Any]], snip_len: int) -> List[str]:
        return [_compact_line(p, snip_len) for p in processed]

    lines = _build_lines(all_processed, snippet_len)
    lines_block = "\n".join(lines)
    tag_open = _build_tag_open(n)
    ctx = f"{tag_open}\n{lines_block}\n{tag_close}"

    # Safety: if still over budget, drop trailing lines one by one
    if len(ctx) > budget:
        rendered_processed = list(all_processed)
        while rendered_processed and len(ctx) > budget:
            rendered_processed.pop()
            lines = _build_lines(rendered_processed, snippet_len)
            lines_block = "\n".join(lines)
            tag_open = _build_tag_open(len(rendered_processed))
            ctx = f"{tag_open}\n{lines_block}\n{tag_close}"
        all_processed = rendered_processed

    # ── Collect injected ids + retrieval_log_map ─────────────────────────────
    injected_pattern_ids: List[str] = [
        p.get("id")
        for p in all_processed
        if p.get("id") and is_valid_pattern_id(p.get("id"))
    ]
    retrieval_log_map: Dict[str, int] = {
        pid: _full_rl_map[pid]
        for pid in injected_pattern_ids
        if pid in _full_rl_map
    }

    return ctx, injected_pattern_ids, "", retrieval_log_map


# ---------------------------------------------------------------------------
# Layout (a) arm: a second, orthogonal A/B arm ("layout_a").  The envelope is today's
# <tag shown= of= ...>; the body is ONE compact JSON header {"retrieval_id","count","fields"}
# and then ONE line per pattern: a compact JSON array of the values in the fixed field order
# (missing -> null).  Same source/allow-list/sanitize/rank as render_patterns; the budget loop
# prices THIS layout (newline separators, no ", ").  Mod parity: mod/lib/render.ts renderLayout*.
# Assignment: sha256("layout:" + conversation id) % 100 < pct, own salt (orthogonal to "render:").
# ---------------------------------------------------------------------------
LAYOUT_A_DEFAULT_PCT = 0  # THE one place that decides default on/off (0 = off until the server sends render_layout_a_pct > 0); env ACE_RENDER_LAYOUT_A_PCT overrides
LAYOUT_A_FIELDS = sorted(_KEEP_FIELDS | {'bandit_rank', 'semantic_score'})
LAYOUT_A_HINT = ('Format: line 1 is a JSON header; "fields" names the columns. Each following line is one pattern '
                 'as a JSON array holding the values in exactly that order; null means the field is absent. '
                 'Patterns are ordered best first (bandit_rank ascending). evidence is a list of strings.')  # optional, ACE_RENDER_LAYOUT_A_HINT=1
_LC = (',', ':')
LAYOUT_A_VALUES = ("a", "a+hint")  # the render_layout values (state, trace, log label): without / with the format hint


def layout_a_value(hint=None) -> str:
    return "a+hint" if (layout_a_hint_on() if hint is None else hint) else "a"


def layout_a_label(value) -> str:
    """relevance-log suffix of a stored render_layout: '+layout_a' / '+layout_a+hint', '' for anything else."""
    return "+layout_" + value if value in LAYOUT_A_VALUES else ""



def layout_a_pct(env=None, server=None) -> int:
    """Layout-a share: env ACE_RENDER_LAYOUT_A_PCT (not an integer -> 0; < 0 -> 0; clamped to 100) > the server's
    `render_layout_a_pct` (render-layout-a-pct.json, < 7 days) > LAYOUT_A_DEFAULT_PCT. env=None reads os.environ and the
    stored server file; an explicit env dict reads only itself plus the explicit `server` (pure, for the parity table)."""
    if env is None:
        env = os.environ
        if server is None:
            try:
                import plugin_data_dir
                server = plugin_data_dir.stored_render_layout_a_pct()
            except Exception:
                server = None
    raw = env.get("ACE_RENDER_LAYOUT_A_PCT")
    if raw is None:
        return server if server is not None else LAYOUT_A_DEFAULT_PCT
    import re  # strict like the mod: ASCII digits, optional sign, outer blanks (no '5_0', no fullwidth digits)
    if not re.fullmatch(r"[ \t\n\r]*[+-]?[0-9]+[ \t\n\r]*", str(raw)):
        return 0
    return min(max(int(raw), 0), 100)


def layout_a_member(session_id: Optional[str], env=None, server=None) -> bool:
    if not session_id:
        return False
    return int(hashlib.sha256(("layout:" + session_id).encode()).hexdigest()[:8], 16) % 100 < layout_a_pct(env, server)


def layout_a_applies(session_id: Optional[str], env=None, server=None) -> bool:
    """Layout (a) renders only where patterns render verbatim: arms budget and full. control (nothing injected) and
    compact (one-liners) never get it, whatever the layout bucket says."""
    return render_arm(session_id) in ("budget", "full") and layout_a_member(session_id, env, server)


def layout_a_hint_on(env=None) -> bool:
    return (os.environ if env is None else env).get("ACE_RENDER_LAYOUT_A_HINT") == "1"


def _la_row(p: Dict[str, Any]) -> str:
    return json.dumps([p.get(f) for f in LAYOUT_A_FIELDS], separators=_LC, sort_keys=True)  # sorted nested keys: parity with the mod (JS puts integer keys first)


def _la_head(base: Dict[str, Any], count: int) -> str:
    return json.dumps(dict(base, count=count, fields=LAYOUT_A_FIELDS), separators=_LC)


def _la_open(tag, shown, total, attrs):
    return f'<{tag} shown="{shown}" of="{total}"' + (f' {attrs}' if attrs else '') + '>'


def _la_assemble(open_, head, rows, close, hint):
    return '\n'.join([open_] + ([LAYOUT_A_HINT] if hint else []) + [head] + rows + [close])


def _la_credit(picked, rlog):
    ids = [p['id'] for p in picked if p.get('id') and is_valid_pattern_id(p['id'])]
    return ids, {i: rlog[i] for i in ids if i in rlog}


def render_layout_a(patterns_response, *, tag, attrs="", budget=_DEFAULT_BUDGET, hint=None):
    """Layout (a), budget arm: top-N until the whole string fits `budget` (never over, whole patterns, valid JSON per line)."""
    hint = layout_a_hint_on() if hint is None else hint
    out, _ids, rlog = render_patterns_dict(patterns_response)
    allp, total = out['similar_patterns'], out['count']
    base = {k: v for k, v in out.items() if k not in ('similar_patterns', 'count')}
    close = f'</{tag}>'
    avail = budget - len(_la_assemble(_la_open(tag, total, total, attrs), _la_head(base, total), [], close, hint))
    picked, chars = [], 0
    for p in allp:
        cost = len(_la_row(p)) + 1
        if chars + cost <= avail:
            picked.append(p)
            chars += cost
            continue
        if not picked:  # even top-1 alone is too big: no evidence, content cut to fit; never empty
            c = dict(p)
            c.pop('evidence', None)
            size = lambda: len(_la_row(c)) + 1  # noqa: E731
            if chars + size() > avail:
                content = str(c.get('content') or '')
                excess = chars + size() - avail
                c['content'] = content[:max(1, max(4, len(json.dumps(content)) - excess - 1) - 2)]
                while chars + size() > avail and len(c['content']) > 1:
                    c['content'] = c['content'][:-10]
                if chars + size() > avail:
                    c['content'] = content[:1]
            picked.append(c)
        break
    while True:
        ctx = _la_assemble(_la_open(tag, len(picked), total, attrs), _la_head(base, total), [_la_row(p) for p in picked], close, hint)
        if len(ctx) <= budget or not picked:
            break
        picked.pop()
    ids, rl = _la_credit(picked, rlog)
    return ctx, ids, "", rl


def render_layout_a_full(patterns_response, *, tag, attrs="", cap=95000, hint=None):
    """Layout (a), full arm (mod only): ALL patterns, whole tail patterns dropped until <= cap; count follows the shown set."""
    hint = layout_a_hint_on() if hint is None else hint
    out, _ids, rlog = render_patterns_dict(patterns_response)
    pats, total = list(out['similar_patterns']), out['count']
    base = {k: v for k, v in out.items() if k not in ('similar_patterns', 'count')}
    rows = [_la_row(p) for p in pats]
    n = len(pats)
    while True:
        ctx = _la_assemble(_la_open(tag, n, total, attrs), _la_head(base, n), rows[:n], f'</{tag}>', hint)
        if len(ctx) <= cap or n == 0:
            break
        n -= 1
    ids, rl = _la_credit(pats[:n], rlog)
    return ctx, ids, "", rl


def render_layout_a_domain_shift(stripped: Dict[str, Any], domain: str, cap: int = 10000, hint=None) -> Optional[str]:
    """Layout (a) for the domain-shift tag. `stripped` = render_patterns_dict's dict; like the mod domain-shift context it is
    trimmed to the injected set (count follows); None when not even zero patterns fit."""
    import html
    hint = layout_a_hint_on() if hint is None else hint
    base = {k: v for k, v in stripped.items() if k not in ('similar_patterns', 'count')}
    pats = stripped.get('similar_patterns') or []
    attr = html.escape(domain, quote=True)
    rows = [_la_row(p) for p in pats]
    n = len(pats)
    while True:
        ctx = _la_assemble(f'<ace-patterns-domain-shift domain="{attr}">', _la_head(base, n), rows[:n],
                           '</ace-patterns-domain-shift>', hint)
        if len(ctx) <= cap:
            stripped['similar_patterns'] = pats[:n]
            stripped['count'] = n
            return ctx
        if n == 0:
            return None
        n -= 1
