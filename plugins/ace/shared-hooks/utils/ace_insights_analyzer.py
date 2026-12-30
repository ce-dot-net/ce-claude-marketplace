#!/usr/bin/env python3
"""
ACE Insights / Recap: the text report over .claude/data/logs/ace-relevance.jsonl.

Spawned by the mod's /ace-insights (`--mode text`) and by commands/ace-recap.md; reads local logs only.
"""

import re
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any, Dict, List


def _parse_timestamp(ts_str: str) -> datetime:
    """Parse ISO-8601 timestamp string to datetime (UTC)."""
    # Handle Z suffix
    if ts_str.endswith("Z"):
        ts_str = ts_str[:-1] + "+00:00"
    return datetime.fromisoformat(ts_str).astimezone(timezone.utc)


# ---------------------------------------------------------------------------
# 8.4.17: "did the search results bring anything?" on the 8.4.x log schema (counts only, no text fields).
# Tasks = main searches / executions by task_session_id; the only validated metric is the USED share per task
# (tasks with >= 1 used lesson / tasks). patterns_used_count is the number SHOWN, not used. `success` is never read.
# ---------------------------------------------------------------------------
# closed sets: only these values are ever printed, anything else is 'other' (values come from the log, i.e. from outside)
_SKIP_REASONS = {"trivial_task", "no_substantial_work", "no_task_state", "state_unreadable", "turn_aborted", "turn_error", "machine_prompt",
                 "opt_out", "no_binding", "no_org", "locked", "claimed_by_other", "legacy_trivial_task", "legacy_no_substantial_work"}
_SOURCES = {"model", "tokens", "both", "none", "unknown"}
_SEARCH_SKIP = {"machine_prompt", "prompt_too_short", "fork_inherits_context", "ace_command", "redacted_empty", "opt_out", "no_binding", "no_org",
                "disabled", "unresolved_off", "permission_gate"}
_ENGINE_WHY = {"ok", "timeout", "auth_held", "cache_hit", "no engine"}
_CTX_SOURCE = {"repo_file", "settings_file", "none"}
_CTX_STATE = {"ok", "server_error", "not_logged_in", "unbound", "cli_missing", "unavailable", "off", "expired", "failed", "running", "started"}
_CACHE_MISS = {"absent", "expired", "used_by_this_agent", "empty", "schema"}


def _closed(v, allowed) -> str:
    return v if isinstance(v, str) and v in allowed else "other"


def _engine_label(v) -> str:
    if isinstance(v, str) and v.startswith("lib failed"):
        return "lib_failed"
    return _closed(v, _ENGINE_WHY).replace(" ", "_")


def _is_perm(e) -> bool:
    return e.get("hook") == "PermissionDenied" or e.get("agent_type") == "permission_gate"


def _row_sub(e) -> bool:
    return bool(e.get("agent_id")) or e.get("hook") in ("SubagentStart", "SubagentStop") or _is_sub(e)


def _classify(o) -> str:
    """one outcome class per task / run from its set of outcome labels"""
    # priority (8.4.18): real learn outcome (lost, sink_failed, dispatched, sinked, then a skip = a terminal learn decision) > replaced / session_end_pending > dropped
    # (turn_dropped is not an end: the state stays, so a later real end of the same task wins)
    cls = next((c for c in _OUT_PRIO[:4] if c in o), None) or next((c for c in sorted(o) if c.startswith("skipped:")), None) or next((c for c in _OUT_PRIO[4:] if c in o), None)
    return cls or ("deferred_never_finished" if "deferred" in o else "neither")
_GATE_MODES = ("rerank", "cosine_fallback")
_NUM_FIELDS = ("used_ids_count", "used_ids_model", "used_ids_tokens", "patterns_used_count", "rendered_n", "patterns_injected", "pool_n", "hidden_in_gaps_n")
_OUT_EVENT = {"learn_dispatched": "dispatched", "trace_sinked": "sinked", "learn_deferred": "deferred", "learn_deferred_lost": "lost",
              "learn_lost": "lost", "task_replaced": "replaced", "session_end_pending": "session_end_pending", "turn_dropped": "dropped"}
_OUT_PRIO = ("lost", "sink_failed", "dispatched", "sinked", "replaced", "session_end_pending", "dropped")


def _is_sub(e) -> bool:
    return (e.get("hook") in ("SubagentStart", "SubagentStop") or bool(e.get("agent_id"))
            or (e.get("agent_type") or "main") != "main")


_MAXN = 10 ** 9


def _int(v):
    """a count: an int within 0.._MAXN (bool, huge, negative or any other type is ignored)"""
    return v if isinstance(v, int) and not isinstance(v, bool) and 0 <= v <= _MAXN else None


def _used_of(e):
    """used count of an execution row: used_ids_count, else old rows model/tokens (max), else None (unknown)."""
    u = _int(e.get("used_ids_count"))
    if u is not None:
        return u
    old = [x for x in (_int(e.get("used_ids_model")), _int(e.get("used_ids_tokens"))) if x is not None]
    return max(old) if old else None


def _mean(v):
    return sum(v) / len(v) if v else None


def _median(v):
    v = sorted(v)
    n = len(v)
    return None if not n else (v[n // 2] if n % 2 else (v[n // 2 - 1] + v[n // 2]) / 2)


def _label(v) -> str:
    """Printable used_source: a member of the closed set, else 'other' (no free text ever reaches the relevance block)."""
    return v if isinstance(v, str) and v in _SOURCES else "other"


def _sid(v):
    return v if isinstance(v, str) and v else None


def _when(e):
    try:
        return _parse_timestamp(e.get("timestamp") or e.get("ts"))
    except Exception:
        return None


def _canon(row) -> str:
    """Bounded canonical form of a row for the sort tie-break: top-level keys, scalar values as str() capped at 200 chars,
    nested containers as type name and length (never a repr of a nested value: no recursion)."""
    out = []
    for k, v in row.items():
        try:
            if isinstance(v, (dict, list, tuple, set)):
                x = "%s:%d" % (type(v).__name__, len(v))
            else:
                x = str(v)[:200]
        except Exception:
            x = type(v).__name__
        out.append((str(k)[:200], x))
    return repr(sorted(out))


def _depth_over(v, limit=20) -> bool:
    """True when the JSON value nests deeper than `limit` (iterative, no recursion)."""
    stack = [(v, 0)]
    while stack:
        x, d = stack.pop()
        if isinstance(x, (dict, list)):
            if d >= limit:
                return True
            stack.extend((y, d + 1) for y in (x.values() if isinstance(x, dict) else x))
    return False


def _touch(unit, row):
    """a task / run keeps the minimum parsable time over ALL its rows (search, execution, outcome): its window"""
    tm = _when(row)
    if tm is not None and (unit["tmin"] is None or tm < unit["tmin"]):
        unit["tmin"] = tm


def _better_exec(old, new):
    """Two execution rows of one task / run: the LATER row wins (rows come in time order: a partial trace's row, then the final learn's row).
    Only rows of the same moment (equal or unreadable time: the same learn written twice) keep the old rule: the MAX used count wins
    (an unknown count loses), then the larger shown count, then the later row in the sort order."""
    if old is None:
        return new
    to, tn = _when(old), _when(new)
    if to is not None and tn is not None and tn != to:
        return new if tn > to else old
    uo, un = _used_of(old), _used_of(new)
    if uo != un:
        return old if (uo is not None and (un is None or uo > un)) else new
    so, sn = _int(old.get("patterns_used_count")) or 0, _int(new.get("patterns_used_count")) or 0  # same used count: the larger shown count, then the later row
    return old if so > sn else new


def _queued(t) -> bool:
    """8.4.18: a prompt that arrived inside a running turn (its search row says mid_turn true) and has no execution row: the plugin gives it
    no learn on purpose (its work lands in the running task), so it is not a task. mid_turn must be exactly True. A queued prompt that was promoted
    got its own turn: any outcome row of it that is not marked queued:true (exactly True) makes it a task (t["real"])."""
    return t["exec"] is None and isinstance(t["search"], dict) and t["search"].get("mid_turn") is True and not t["real"]


def _withheld(e):
    """8.4.18 withheld_zero of a search row: an integer 0..1e6 (anything else is ignored)"""
    v = e.get("withheld_zero") if isinstance(e, dict) else None
    return v if isinstance(v, int) and not isinstance(v, bool) and 0 <= v <= 1_000_000 else None


def _main_stats(tl) -> dict:
    """8.4.25: the headline numbers are over FULL traces only. A partial task (execution row partial: true, or joined through partial_trace_taken) has no
    self-eval, so its used count is tokens only and systematically low: it is counted apart (partial_*), and the old combined numbers stay as incl_*."""
    full = [t for t in tl if not t.get("partial")]
    part = [t for t in tl if t.get("partial")]
    m = _main_core(full)
    dd, dn = _main_core([t for t in full if t.get("deferred")]), _main_core([t for t in full if not t.get("deferred")])
    m.update({"deferred_tasks": dd["tasks"], "deferred_used_tasks": dd["used_tasks"], "deferred_known": dd["with_exec"] - dd["used_unknown"],
              "direct_tasks": dn["tasks"], "direct_used_tasks": dn["used_tasks"], "direct_known": dn["with_exec"] - dn["used_unknown"]})
    p, a = _main_core(part), _main_core(tl)
    m.update({"partial_tasks": p["tasks"], "partial_with_exec": p["with_exec"], "partial_used_tasks": p["used_tasks"], "partial_used_unknown": p["used_unknown"],
              "incl_tasks": a["tasks"], "incl_with_exec": a["with_exec"], "incl_used_unknown": a["used_unknown"], "incl_used_tasks": a["used_tasks"]})
    return m


def _deferred_text(m) -> str:
    """delegated (deferred) vs direct tasks of the full traces; empty without a deferred task"""
    if not m["deferred_tasks"]:
        return ""
    return "main used (full traces, deferred) %s · main used (full traces, direct) %s" % (_share(m["deferred_used_tasks"], m["deferred_known"]), _share(m["direct_used_tasks"], m["direct_known"]))


def _partial_text(m) -> str:
    """the partial-trace sentence of a report line (empty without partial tasks)"""
    # ONE denominator for the partial share, here and in the 'main used (partial traces ...)' line: partial executions with a known used count
    return "partial: %d, used %s, used unknown for the self-eval part · main used incl. partial %s" % (
        m["partial_tasks"], _share(m["partial_used_tasks"], m["partial_with_exec"] - m["partial_used_unknown"]), _share(m["incl_used_tasks"], m["incl_with_exec"] - m["incl_used_unknown"]))


def _main_core(tl) -> dict:
    """Used / shown counts over main tasks (a task is a search and / or an execution row, one task_session_id).
    Queued prompts (_queued) are counted apart in m["queued"] and left out of everything else."""
    from collections import Counter
    queued = sum(1 for t in tl if _queued(t))
    wh = [w for w in (_withheld(t["search"]) for t in tl) if w is not None]  # every main search of the window, queued prompts too
    tl = [t for t in tl if not _queued(t)]
    m = {"tasks": len(tl), "with_exec": 0, "used_unknown": 0, "used_tasks": 0, "shown_tasks": 0, "used_of_shown_tasks": 0,
         "shown_total": 0, "shown_total_known": 0, "used_total": 0, "sources": Counter(), "used_share": None, "used_share_all": None, "no_execution": 0, "queued": queued,
         "nothing_fitting": 0, "nothing_shown": 0, "search_timeout": 0, "scored_too_few": 0, "unjudged": 0, "zero_used_because": {}, "withheld_total": sum(wh), "withheld_rows": len(wh)}
    for t in tl:
        ex, se = t["exec"], t["search"]
        shown = _int(ex.get("patterns_used_count")) if ex else None
        if shown is None and se:
            shown = _int(se.get("rendered_n")) if _int(se.get("rendered_n")) is not None else _int(se.get("patterns_injected"))
        # no lesson shown, by the server's empty_reason (exact match): no_use = 'nothing fitting found', encode_timeout = 'search timed out' (8.4.19),
        # scored_too_few = 'scorer saw too few' (8.4.19), anything else / absent = 'nothing shown'
        er = se.get("empty_reason") if isinstance(se, dict) and shown == 0 else None
        fit = er == "no_use"
        tmo = er == "encode_timeout"  # 8.4.19: the search timed out on the server: a technical failure, never 'nothing fitting'
        few = er == "scored_too_few"  # 8.4.19: the scorer had time for too few candidates: technical, the second 'server had no time' class
        unj = er == "unjudged"  # 8.4.21: the scorer gave no complete reply, nothing shown: technical, its own class
        if shown == 0:
            m["unjudged" if unj else "scored_too_few" if few else "search_timeout" if tmo else "nothing_fitting" if fit else "nothing_shown"] += 1
        if ex is None:
            m["no_execution"] += 1
            continue
        m["with_exec"] += 1
        m["shown_total"] += shown or 0  # shown over ALL executions, whether the used count is known or not
        u = _used_of(ex)
        if u is None:
            m["used_unknown"] += 1
            continue
        m["used_total"] += u
        if u == 0:
            c = "shown_not_used" if shown else "unjudged" if unj else "scored_too_few" if few else "search_timeout" if tmo else "nothing_fitting" if fit else "nothing_shown" if shown == 0 else "unknown"
            m["zero_used_because"][c] = m["zero_used_because"].get(c, 0) + 1
        m["shown_total_known"] += shown or 0
        if u >= 1:
            m["used_tasks"] += 1
            m["sources"][_label(ex.get("used_source") or "none")] += 1
        if shown:
            m["shown_tasks"] += 1
            m["used_of_shown_tasks"] += 1 if u >= 1 else 0
    known = m["with_exec"] - m["used_unknown"]
    m["used_share"] = m["used_tasks"] / known if known else None
    m["used_share_all"] = m["used_tasks"] / m["tasks"] if m["tasks"] else None
    return m


def _sub_stats(units) -> dict:
    """units: dicts {"start": search row or None, "exec": execution row or None}; one unit = one subagent (or named-agent) run."""
    sub = {"executions": 0, "starts": len(units), "used_tasks": 0, "shown_total": 0, "used_total": 0, "skip_rows": {}, "used_unknown": 0,
           "outcomes": {}}
    oc = {}
    for u_ in units:
        c = _classify(u_["out"])
        oc[c] = oc.get(c, 0) + 1
    sub["outcomes"] = oc
    for u_ in units:
        e = u_["exec"]
        if e is None:
            continue
        sub["executions"] += 1
        u = _used_of(e)
        sub["shown_total"] += _int(e.get("patterns_used_count")) or 0
        if u is None:
            sub["used_unknown"] += 1
        else:
            sub["used_total"] += u
            sub["used_tasks"] += 1 if u >= 1 else 0
    return sub


def analyze_relevance(entries: List[Dict[str, Any]], splits=None) -> dict:
    """Counts for the 8.4.x relevance report over already-windowed log rows. Rows are put in time order first (stable), so a
    reversed or merged log gives the same result; every field read is type-checked (a wrong type is unknown / 'other')."""
    return _link(entries, splits)[0]


def _link(entries, splits=None):
    """analyze_relevance's body; also returns the linked main tasks, the sub-agent units and the sorted rows (for task_records)."""
    from collections import Counter
    from datetime import datetime as _d
    floor = _d.min.replace(tzinfo=timezone.utc)
    ev_of = lambda e: e.get("event") if isinstance(e.get("event"), str) else ""
    rank = lambda e: 0 if ev_of(e) == "search" else 1 if ev_of(e) == "execution" else 2 if (ev_of(e) in _OUT_EVENT or ev_of(e) == "learn_skipped") else 3
    ident = lambda e: (tuple(str(e.get(f)) for f in ("session_id", "task_session_id", "agent_id", "hook", "reason")), _canon(e))
    # total order: time, then search < execution < outcome, then the ids: the result does not depend on the input order
    bad = 0
    clean = []
    for e in entries:
        if not isinstance(e, dict):
            continue
        if ev_of(e) in ("search", "execution", "domain_shift") and any(e.get(f) is not None and _int(e.get(f)) is None for f in _NUM_FIELDS):
            e = dict(e)  # a non-count number field (string, bool, huge, negative) is ignored BEFORE the sort and the duplicate choice
            for f in _NUM_FIELDS:
                if e.get(f) is not None and _int(e.get(f)) is None:
                    bad += 1
                    e[f] = None
        clean.append(e)
    rows = sorted(clean, key=lambda e: (_when(e) or floor, rank(e), ident(e)))
    fresh = lambda: {"partial": False, "deferred": False, "execs": [], "search": None, "exec": None, "real": False, "out": set(), "sidx": None, "eidx": None, "tmin": None,
                     "row0": None, "stretch": None}
    tasks: Dict[str, dict] = {}
    by_sess: Dict[Any, List[str]] = defaultdict(list)
    for i, e in enumerate(rows):  # pass 1: main prompt searches open a task
        if ev_of(e) == "search" and e.get("hook") == "UserPromptSubmit" and not _is_sub(e):
            k = _sid(e.get("task_session_id")) or "~%d" % i
            t = tasks.setdefault(k, fresh())
            t["search"], t["sidx"] = e, i
            _touch(t, e)
            if k not in by_sess[_sid(e.get("session_id"))]:
                by_sess[_sid(e.get("session_id"))].append(k)
        elif ev_of(e) == "search_skipped" and _sid(e.get("stretch_task_session_id")) and not _is_sub(e):
            # 8.4.30: a machine stretch (a task notification or a sub-agent's hand-back opened the turn) is its own main task, no search row
            k = _sid(e.get("stretch_task_session_id"))
            t = tasks.setdefault(k, fresh())
            t["stretch"] = "hand-back" if e.get("wrapper") == "agent_message" else "task-notification"
            if t["row0"] is None:
                t["row0"] = e
            if t["sidx"] is None:
                t["sidx"] = i
            _touch(t, e)
    units: Dict[Any, dict] = {}  # subagent / named-agent runs
    sub_skip, sub_out, perm = Counter(), Counter(), Counter()

    def unit(e, i):
        k = _sid(e.get("task_session_id")) or _sid(e.get("agent_id")) or "~%d" % i  # a resumed subagent keeps its agent_id but has one task id per run
        u = units.setdefault((_sid(e.get("session_id")), k), {"start": None, "exec": None, "tmin": None, "out": set(), "idx": None, "agents": set(), "sid": _sid(e.get("session_id")), "k": k})
        if u["idx"] is None or i < u["idx"]:
            u["idx"] = i
        if _sid(e.get("agent_id")):
            u["agents"].add(_sid(e.get("agent_id")))
        return u
    for i, e in enumerate(rows):
        if ev_of(e) == "search" and _is_sub(e) and (e.get("hook") == "SubagentStart" or e.get("hook") == "UserPromptSubmit"):
            u = unit(e, i)
            u["start"] = u["start"] or e
            _touch(u, e)
    for i, e in enumerate(rows):  # pass 2: executions (the last row of one task / subagent wins)
        if ev_of(e) != "execution":
            continue
        if _is_sub(e):
            u = unit(e, i)
            u["exec"] = _better_exec(u["exec"], e)
            _touch(u, e)
            continue
        k = _sid(e.get("task_session_id"))
        if not k:  # old rows: latest EARLIER task of the session without an execution
            k = next((c for c in reversed(by_sess[_sid(e.get("session_id"))]) if tasks[c]["exec"] is None and tasks[c]["sidx"] < i), None) or "~x%d" % i
        t = tasks.setdefault(k, fresh())
        t["eidx"] = i if t["eidx"] is None else min(t["eidx"], i)
        t["exec"] = _better_exec(t["exec"], e)
        t["execs"].append(e)  # time order (rows are sorted): the LAST one decides partial, below
        if e.get("deferred") is True:
            t["deferred"] = True
        _touch(t, e)
    taken_at: Dict[str, list] = defaultdict(list)
    for e in rows:  # 8.4.25: older rows carry no partial field: the partial_trace_taken event of the same task marks the execution row that follows it
        if ev_of(e) == "partial_trace_taken" and _sid(e.get("task_session_id")) in tasks:
            taken_at[_sid(e.get("task_session_id"))].append(_when(e))
        if ev_of(e) == "learn_deferred" and _sid(e.get("task_session_id")) in tasks:  # 8.4.25: older rows carry no deferred field
            tasks[_sid(e.get("task_session_id"))]["deferred"] = True
    # a task is PARTIAL when its LAST execution row is partial (field), or is a field-less old row within 5 minutes of a partial_trace_taken event of the task (the event is logged right before its row); a later full row makes it full.
    # A task known only by the event (no execution row in scope) is partial too.
    for k, t in tasks.items():
        ex = t["execs"]
        if ex:
            last = ex[-1]
            lw = _when(last)
            t["partial"] = last.get("partial") is True or ("partial" not in last and any(w is not None and lw is not None and abs((w - lw).total_seconds()) <= 300 for w in taken_at.get(k, [])))
        else:
            t["partial"] = k in taken_at
    unlinked = 0
    sub_unlinked = 0
    by_task_sess: Dict[Any, List[str]] = defaultdict(list)  # EVERY task with a search or an execution row in scope (an execution-only task too), by first row
    for k_, t_ in sorted(tasks.items(), key=lambda kv: min(x for x in (kv[1]["sidx"], kv[1]["eidx"]) if x is not None)):
        t_["idx"] = min(x for x in (t_["sidx"], t_["eidx"]) if x is not None)
        by_task_sess[_sid((t_["search"] or t_["exec"] or t_["row0"]).get("session_id"))].append(k_)
    tmap: Dict[str, tuple] = {}  # trace_id -> (session, task id) from any row that carries both: the queue's id-less rows join through it
    for e in rows:
        if isinstance(e.get("trace_id"), str) and e["trace_id"] and _sid(e.get("task_session_id")):
            tmap.setdefault(e["trace_id"], (_sid(e.get("session_id")), _sid(e.get("task_session_id"))))
    by_unit_sess: Dict[Any, List[dict]] = defaultdict(list)
    for u in sorted(units.values(), key=lambda u: u["idx"]):
        by_unit_sess[u["sid"]].append(u)

    def link_unit(e, i, lab):
        """a subagent outcome row to ITS run: by task_session_id, else by agent_id (latest earlier run of that agent in the session),
        else the latest earlier SubagentStart run of the session without an outcome"""
        nonlocal sub_unlinked
        sid_, tid, aid = _sid(e.get("session_id")), _sid(e.get("task_session_id")), _sid(e.get("agent_id"))
        if not tid and isinstance(e.get("trace_id"), str) and e["trace_id"] in tmap:
            sid_, tid = tmap[e["trace_id"]]  # a known trace of a run that is not in scope stays unlinked (no fallback below)
        u = units.get((sid_, tid)) if tid else None
        if u is None and not tid:
            cands = [c for c in by_unit_sess.get(sid_, []) if c["idx"] < i]
            if lab == "lost":  # a loss follows a dispatch: the latest earlier run that was dispatched (and not yet lost), else the latest earlier run
                u = next((c for c in reversed(cands) if aid and aid in c["agents"]), None) or \
                    next((c for c in reversed(cands) if c["out"] & {"dispatched", "sinked"} and "lost" not in c["out"]), None) or (cands[-1] if cands else None)
            else:
                u = next((c for c in reversed(cands) if aid and aid in c["agents"]), None) or \
                    next((c for c in reversed(cands) if c["start"] is not None and not c["out"]), None)
        if u is None:
            sub_unlinked += 1
        else:
            u["out"].add(lab)
    for i, e in enumerate(rows):  # pass 3: learn outcomes
        ev = ev_of(e)
        if ev not in _OUT_EVENT and ev != "learn_skipped":
            continue
        if _is_perm(e):  # the permission gate's own trace: never a task's outcome
            perm["skipped" if ev == "learn_skipped" else "sinked" if ev == "trace_sinked" and e.get("error") in (None, "", False, 0, [], {})
                 else "lost"] += 1
            continue
        sub_row = bool(e.get("agent_id")) or e.get("hook") in ("SubagentStart", "SubagentStop")  # a subagent's row, with or without agent_id
        if ev == "learn_skipped":
            r = e.get("reason")
            r = r if isinstance(r, str) and r in _SKIP_REASONS else "other"
            lab = "skipped:" + r
            if sub_row:
                sub_skip[r] += 1
                link_unit(e, i, lab)
                continue
        else:
            lab = _OUT_EVENT[ev]
            if ev == "trace_sinked" and e.get("error") not in (None, "", False, 0, [], {}):
                lab = "sink_failed"  # the sink write failed: nothing was learned
            if sub_row:
                sub_out[lab] += 1
                link_unit(e, i, lab)
                continue
        k = _sid(e.get("task_session_id"))
        if not k and isinstance(e.get("trace_id"), str) and e["trace_id"] in tmap and tmap[e["trace_id"]][1] in tasks:
            k = tmap[e["trace_id"]][1]  # the same trace id on a row that has the task id
        known_trace = isinstance(e.get("trace_id"), str) and e["trace_id"] in tmap and not k  # a known trace of a task that is not in scope: unlinked
        if not k and lab == "lost" and not known_trace:  # a loss follows its dispatch: the latest EARLIER main search of the session that was dispatched (and not yet lost), else the latest earlier one
            cands = [c for c in by_task_sess[_sid(e.get("session_id"))] if tasks[c]["idx"] < i]
            k = next((c for c in reversed(cands) if tasks[c]["out"] & {"dispatched", "sinked"} and "lost" not in tasks[c]["out"]), None) or (cands[-1] if cands else None)
        elif not k and not known_trace:  # old rows: latest EARLIER main search of the session without any outcome
            k = next((c for c in reversed(by_task_sess[_sid(e.get("session_id"))]) if not tasks[c]["out"] and tasks[c]["idx"] < i), None)
        if k in tasks:
            tasks[k]["out"].add(lab)
            if e.get("queued") is not True:
                tasks[k]["real"] = True
            _touch(tasks[k], e)
        else:
            unlinked += 1
    outcomes = Counter()
    for t in tasks.values():
        t["cls"] = _classify(t["out"])
        if not _queued(t):  # 8.4.18: a queued prompt has no outcome of its own
            outcomes[t["cls"]] += 1
    main = _main_stats(list(tasks.values()))
    sub = _sub_stats(list(units.values()))
    sub["skip_rows"] = dict(sub_skip)
    sub["outcome_rows"] = dict(sub_out)
    windows = no_ts = None
    if splits:
        cuts = [_parse_timestamp(x) for x in splits]
        wi = lambda tm: sum(1 for c in cuts if tm >= c)
        wt = [[] for _ in range(len(cuts) + 2)]  # the last bucket: no parsable time, never in a window
        wu = [[] for _ in range(len(cuts) + 2)]
        for t in tasks.values():  # a task / run belongs to ONE window: the one of its earliest row
            wt[wi(t["tmin"]) if t["tmin"] else -1].append(t)
        for u in units.values():
            wu[wi(u["tmin"]) if u["tmin"] else -1].append(u)
        windows = [{"main": _main_stats(wt[i]), "sub": _sub_stats(wu[i])} for i in range(len(wt) - 1)]
        no_ts = {"main": _main_stats(wt[-1]), "sub": _sub_stats(wu[-1])}
    srch = [e for e in rows if ev_of(e) == "search"]
    num = lambda f: [e[f] for e in srch if _int(e.get(f)) is not None]
    errs = [e for e in rows if ev_of(e) == "error" and str(e.get("location") or "").startswith(("mod.search", "mod.prompt"))]
    search = {"main_searches": sum(1 for e in srch if not _is_sub(e)), "sub_searches": sum(1 for e in srch if _is_sub(e)),
              "gate_mode": dict(Counter(e["gate_mode"] for e in srch if isinstance(e.get("gate_mode"), str) and e["gate_mode"] in _GATE_MODES)),
              "rendered_n_mean": _mean(num("rendered_n")), "rendered_n_median": _median(num("rendered_n")),
              "pool_n_mean": _mean(num("pool_n")), "hidden_in_gaps_n_mean": _mean(num("hidden_in_gaps_n")),
              "cache_hit": sum(1 for e in srch if e.get("cache_hit") is True), "late": sum(1 for e in srch if e.get("late") is True),
              "errors": len(errs), "native_crash_after_answer": sum(1 for e in rows if ev_of(e) == "native_crash_after_answer"),
              "search_skipped": sum(1 for e in rows if ev_of(e) == "search_skipped"),
              "bad_value": bad, "named_agent_prompts": sum(1 for e in srch if e.get("hook") == "UserPromptSubmit" and _is_sub(e) and not e.get("agent_id"))}
    search["cache"] = _cache_stats(rows, srch)
    last = None
    for t in tasks.values():
        ex = t["exec"]
        if ex is not None and (last is None or (_when(ex) or floor) >= (_when(last["exec"]) or floor)):
            last = t
    last_task = None
    if last is not None:
        ex = last["exec"]
        tm = _when(ex)
        last_task = {"time": tm.strftime("%Y-%m-%dT%H:%M:%SZ") if tm else "unknown", "tools": _int(ex.get("tools_executed")),
                     "used": _used_of(ex), "shown": _int(ex.get("patterns_used_count")), "source": _label(ex.get("used_source") or "none"),
                     "success": ex.get("success") if isinstance(ex.get("success"), bool) else None, "learning_sent": ex.get("learning_sent") is True,
                     "outcome": last["cls"]}
    sub["outcomes_unlinked"] = sub_unlinked
    for k_, t_ in tasks.items():
        t_["key"] = k_
    return ({"domain_shift": _domain_stats(rows), "last_task": last_task, "main": main, "sub": sub, "search": search, "outcomes": dict(outcomes), "outcomes_unlinked": unlinked, "permission": dict(perm), "windows": windows, "no_timestamp": no_ts},
            tasks, units, rows)


def _domain_stats(rows) -> dict:
    """searches after a domain shift (event domain_shift), apart from main and sub searches"""
    from collections import Counter
    ds = [e for e in rows if isinstance(e.get("event"), str) and e["event"] == "domain_shift"]
    shown = lambda e: _int(e.get("rendered_n")) if _int(e.get("rendered_n")) is not None else _int(e.get("patterns_injected"))
    rn = [x for x in (_int(e.get("rendered_n")) for e in ds) if x is not None]
    return {"n": len(ds), "rendered": sum(1 for e in ds if (shown(e) or 0) > 0), "rendered_n_mean": _mean(rn),
            "gate_mode": dict(Counter(e["gate_mode"] for e in ds if isinstance(e.get("gate_mode"), str) and e["gate_mode"] in _GATE_MODES)),
            "cache_hit": sum(1 for e in ds if e.get("cache_hit") is True), "failed": sum(1 for e in ds if e.get("search_succeeded") is False),
            "in_subagents": sum(1 for e in ds if e.get("agent_id"))}


def _cache_stats(rows, srch) -> dict:
    """the local search-reuse cache: flags on search / domain-shift rows and the search_cache_* events"""
    from collections import Counter
    evs = lambda name: [e for e in rows if isinstance(e.get("event"), str) and e["event"] == name]
    ages = [x for x in (_int(e.get("cache_age_s")) for e in evs("search_cache_hit")) if x is not None]
    miss = evs("search_cache_miss")
    return {"flag_search": sum(1 for e in srch if e.get("cache_hit") is True),
            "flag_domain_shift": sum(1 for e in evs("domain_shift") if e.get("cache_hit") is True),
            "hit": len(evs("search_cache_hit")), "miss": len(miss), "store": len(evs("search_cache_store")),
            "store_failed": len(evs("search_cache_store_failed")), "age_mean": _mean(ages), "age_median": _median(ages),
            "miss_reason": dict(Counter(_closed(e.get("reason"), _CACHE_MISS) for e in miss))}


def _share(a, b) -> str:
    """x/y with its share; a sample (y) below 20 prints counts only, marked 'n < 20' (every table and line of the report)"""
    if not b:
        return "%d/0 (n/a)" % a
    return "%d/%d (n < 20)" % (a, b) if b < 20 else "%d/%d (%.1f%%)" % (a, b, 100.0 * a / b)


_WHAT_CHANGED_OLD = [
    "What changed (log definition breaks the reader must respect; rows carry plugin_version since 8.4.24, rows of the learn child such as execution take "
    "their task's version, rows without one are 'before 8.4.24 / unknown'; tables split by version, never across a break):",
    "  8.4.9: step status (ok/failed/denied/interrupted/unknown) in the trace only; log metrics unchanged.",
    "  8.4.10: expanded redaction changes the token-matching input: used share, used_source and delivery counts are not comparable across it.",
    "  8.4.12: relevance gate replaces the size budget, no cap of 20; shown, used and applied counts, gate and pool fields break; mod-only learning.",
    "  8.4.13: gate_ratio is null, no top-one fallback: gate shares and fallback exposure break.",
    "  8.4.16: crash recovery: search availability and crash/error rates break (coverage only).",
    "  8.4.17: task-end rows (task_replaced, session_end_pending, turn_dropped), task_session_id on skip/lost rows: rows before it link by session order.",
]


def _window_lines(windows, splits, no_ts=None) -> list:
    if not windows:
        return []
    names = ["before %s" % splits[0]] + ["%s .. %s" % (splits[i], splits[i + 1]) for i in range(len(splits) - 1)] + ["from %s" % splits[-1]]
    out = ["", "Used per window (a task belongs to the window of its earliest row; x/y = tasks with >= 1 used lesson / tasks with an execution row):"]
    for nm, w in zip(names, windows):
        m, s = w["main"], w["sub"]
        lead = "main used %s" % _share(m["used_tasks"], m["with_exec"] - m["used_unknown"])
        if m["partial_tasks"]:
            lead = "main used (full traces) %s · main used (partial traces, tokens only, no self-eval) %s · %s" % (
                _share(m["used_tasks"], m["with_exec"] - m["used_unknown"]), _share(m["partial_used_tasks"], m["partial_with_exec"] - m["partial_used_unknown"]), _partial_text(m))
        if m["deferred_tasks"]:
            lead += " · " + _deferred_text(m)
        out.append(("  [%s] " + lead.replace("%", "%%") + " · main tasks %d, without execution %d, used / all main tasks %s · shown %d used %d · withheld %d · subagents used %s of executions, %d starts, shown %d used %d") % (
            nm, m["tasks"], m["no_execution"], _share(m["used_tasks"], m["tasks"]),
            m["shown_total"], m["used_total"], m["withheld_total"], _share(s["used_tasks"], s["executions"] - s["used_unknown"]), s["starts"], s["shown_total"], s["used_total"]))
    if no_ts:
        out.append("  [no_timestamp: never in a window] main tasks %d (used %d) · subagent units %d (used %d)" % (
            no_ts["main"]["tasks"], no_ts["main"]["used_tasks"], no_ts["sub"]["starts"], no_ts["sub"]["used_tasks"]))
    return out


def relevance_report(entries: List[Dict[str, Any]], splits=None, sink=None) -> str:
    """Plain text of the 8.4.x relevance sections for already-windowed rows; counts only, no thresholds. Never raises:
    on an unexpected error one line with the class name only is returned (no message, no text from the log)."""
    try:
        return _relevance_report_body(entries, splits, sink)
    except Exception as exc:
        return "Relevance analysis not possible (error class: %s)" % re.sub(r"[^A-Za-z0-9_]", "", type(exc).__name__)[:60]


def _relevance_report_body(entries: List[Dict[str, Any]], splits=None, sink=None) -> str:
    """layout: per project (several logs) > headline per origin group (newest version era) > by plugin version > by session mode >
    the older detail lines (headline versions only) > the newer rows' blocks > repeated showing > rows not read > What changed"""
    entries = list(entries)
    recs, rows, modes = _records(entries, sink)
    era, why = _headline_era(recs)
    eras = {r["era"] for r in recs}
    detail = entries
    row_era = _row_eras(entries, recs, rows)
    rj = [e for e in rows if e.get("event") == "rejection_check" and row_era.get(id(e)) == era]
    hint = (sum(1 for e in rj if e.get("failed") == "too_long_for_judge"), len(rj))
    out = project_table(recs)
    out += [""] if out else []
    out += headline_block(recs, era, why, hint) + [""] + version_table(recs) + [""] + mode_table(recs, era) + [""]
    if len(eras) > 1 or era is None:  # era None: private builds only, never the detail lines either
        detail = [e for e in entries if isinstance(e, dict) and row_era.get(id(e)) == era] if era is not None else []
        out.append("Detail lines below: versions of the headline block only (%d rows of other versions are counted in 'By plugin version')." % (len(entries) - len(detail)))
    out += _detail_lines(detail, splits)
    rec_by = {r["tsid"]: r for r in recs if r["tsid"] and r["kind"] == "main"}
    out += ["New rows (counts only, every version of the rows read; no shares):"]
    for blk in (evidence_block(rows, rec_by), vote_block(rows, modes), action_block(rows), turn_end_block(rows, rec_by), session_end_block(rows),
                peer_block(rows), skip_block(rows), midturn_block(rows), offer_block(rows), receipt_block(rows)):
        out += blk
    out += [""] + shown_block(recs) + [""] + repeat_block(recs, era) + [""] + unknown_events_line(entries)
    nid = sum(1 for e in rows if e.get("event") == "execution" and not _is_sub(e) and not _sid(e.get("task_session_id")))
    if nid:
        out.append("execution rows without a task id (old rows; attached to the latest earlier task of their session without one, else their own task): %d" % nid)
    pv = _version_rows_line(entries)
    return "\n".join(out + ([pv] if pv else []) + [""] + _what_changed())


def _what_changed() -> list:
    return _WHAT_CHANGED_OLD + ["  " + t for _, t in _BREAKS]


def _version_rows_line(entries):
    # 8.4.24: rows carry plugin_version; one count line, only when a row has it (older rows have none)
    # a value is printed only when it is a strict N.N.N; anything else (and versions past the first 10) counts as 'other'
    pv, other = {}, 0
    for e in entries:
        v = e.get("plugin_version") if isinstance(e, dict) else None
        if v is None:
            continue
        if isinstance(v, str) and re.fullmatch(r"[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}", v):
            pv[v] = pv.get(v, 0) + 1
        else:
            other += 1
    top = sorted(pv.items())[:10]
    other += sum(c for _, c in sorted(pv.items())[10:])
    return ("rows by plugin_version: " + ", ".join(["%s %d" % kv for kv in top] + (["other %d" % other] if other else []))) if (top or other) else None


def _detail_lines(entries, splits=None) -> list:
    """the detail lines of 8.4.17 .. 8.4.25 (all main-agent tasks of every origin together; the headline block above splits them)"""
    d = analyze_relevance(entries, splits=splits)
    m, s, q, o = d["main"], d["sub"], d["search"], d["outcomes"]
    n = m["tasks"]
    learned = o.get("dispatched", 0) + o.get("sinked", 0)
    loss = sorted(((c, k) for k, c in o.items() if k not in ("dispatched", "sinked")), key=lambda x: (-x[0], x[1]))
    known = m["with_exec"] - m["used_unknown"]
    head = ("All main-agent tasks (every origin together; per origin in the head block above): USED %s of the main tasks with an execution row · over all main tasks %s · "
            "without an execution row: %d of %d main tasks, not in the share · subagents: USED %s of the executions, over all %d units (start or execution) %s · "
            "learn outcome %s, biggest loss: %s") % (
        _share(m["used_tasks"], known), _share(m["used_tasks"], n), m["no_execution"], n,
        _share(s["used_tasks"], s["executions"] - s["used_unknown"]), s["starts"], _share(s["used_tasks"], s["starts"]),
        _share(learned, sum(o.values())), ("%s (%d)" % (loss[0][1], loss[0][0])) if loss else "none")  # numerator and denominator: the same task set
    if m["partial_tasks"]:
        head += " · %s" % _partial_text(m)
    if m["deferred_tasks"]:
        head += " · %s" % _deferred_text(m)
    if n < 30:
        head += " · TOO SMALL (%d tasks, under 30)" % n
    f = lambda v: "n/a" if v is None else ("%.1f" % v)
    out = [head, "", "Used per main task (USED share = tasks with >= 1 used lesson / tasks with an execution; shown is the number shown):",
           "  Main tasks: %d · with execution %d · shown %d (of which executions with known usage %d) · used %d · USED share %s" % (
               n, m["with_exec"], m["shown_total"], m["shown_total_known"], m["used_total"], _share(m["used_tasks"], known)),
           "  of tasks with shown > 0: %s · used unknown (no count): %d · no execution row: %d · used_source of used tasks: %s" % (
               _share(m["used_of_shown_tasks"], m["shown_tasks"]), m["used_unknown"], m["no_execution"],
               ", ".join("%s %d" % kv for kv in sorted(m["sources"].items())) or "none"),
           ] + (["  Partial traces (tokens only, no self-eval; NOT in the shares above): main used (full traces) %s · main used (partial traces, tokens only, no self-eval) %s · %s" % (
               _share(m["used_tasks"], known), _share(m["partial_used_tasks"], m["partial_with_exec"] - m["partial_used_unknown"]), _partial_text(m))] if m["partial_tasks"] else []) + [
           "  queued into a running turn: %d, no own task (not in the counts above)" % m["queued"],
           "  nothing fitting found (server empty_reason no_use): %d · nothing shown (no reason given): %d · server had no time: search timed out (empty_reason encode_timeout) %d · scorer saw too few candidates (empty_reason scored_too_few) %d · unjudged (scorer gave no complete reply) %d · zero used because (executions with used 0): shown but not used %d · nothing fitting found %d · nothing shown %d · search timed out %d · scorer saw too few %d · shown unknown %d · unjudged (scorer gave no complete reply) %d" % (
               m["nothing_fitting"], m["nothing_shown"], m["search_timeout"], m["scored_too_few"], m["unjudged"], m["zero_used_because"].get("shown_not_used", 0), m["zero_used_because"].get("nothing_fitting", 0), m["zero_used_because"].get("nothing_shown", 0), m["zero_used_because"].get("search_timeout", 0), m["zero_used_because"].get("scored_too_few", 0), m["zero_used_because"].get("unknown", 0), m["zero_used_because"].get("unjudged", 0)),
           "  lessons withheld by the server as no use (withheld_zero): %d over %d searches" % (m["withheld_total"], m["withheld_rows"]),
           "  named-agent prompts (agent_type not main, counted with subagents): %d" % q["named_agent_prompts"],
           "  Subagents: %d executions · tasks with used %d · lessons used %d · shown %d · skip rows %s (apart, not in the main share)" % (
               s["executions"], s["used_tasks"], s["used_total"], s["shown_total"], ", ".join("%s %d" % kv for kv in sorted(s["skip_rows"].items())) or "none"),
           ] + _window_lines(d.get("windows"), splits, d.get("no_timestamp")) + [
           "", "Search path (%d main, %d sub searches):" % (q["main_searches"], q["sub_searches"]),
           "  gate_mode: %s · rendered_n mean %s median %s · pool_n mean %s · hidden_in_gaps_n mean %s" % (
               ", ".join("%s %d" % kv for kv in sorted(q["gate_mode"].items())) or "none", f(q["rendered_n_mean"]), f(q["rendered_n_median"]),
               f(q["pool_n_mean"]), f(q["hidden_in_gaps_n_mean"])),
           "  cache_hit %d · late %d · errors %d · search_skipped %d · native_crash_after_answer %d · bad_value %d (field present, not a count 0..1e9, ignored)" % (
               q["cache_hit"], q["late"], q["errors"], q["search_skipped"], q["native_crash_after_answer"], q["bad_value"]),
           "  Domain-shift searches (apart from main and sub): %d · rendered %d (rendered_n mean %s) · gate_mode %s · cache_hit %d · search failed %d · in subagents %d" % (
               d["domain_shift"]["n"], d["domain_shift"]["rendered"], f(d["domain_shift"]["rendered_n_mean"]),
               ", ".join("%s %d" % kv for kv in sorted(d["domain_shift"]["gate_mode"].items())) or "none", d["domain_shift"]["cache_hit"],
               d["domain_shift"]["failed"], d["domain_shift"]["in_subagents"]),
           "  Search cache: cache_hit flags on search rows %d, on domain-shift rows %d · search_cache_hit %d (cache_age_s mean %s median %s) · miss %d (%s) · store %d · store_failed %d" % (
               q["cache"]["flag_search"], q["cache"]["flag_domain_shift"], q["cache"]["hit"], f(q["cache"]["age_mean"]), f(q["cache"]["age_median"]),
               q["cache"]["miss"], ", ".join("%s %d" % kv for kv in sorted(q["cache"]["miss_reason"].items())) or "none", q["cache"]["store"], q["cache"]["store_failed"]),
           "", "Learn outcome per main task (one class each): " + (", ".join("%s %d" % (k, c) for k, c in sorted(o.items())) or "none"),
           "  rows without a task in the window: %d" % d["outcomes_unlinked"],
           "Subagent learn outcome per run (one class each): " + (", ".join("%s %d" % kv for kv in sorted(s["outcomes"].items())) or "none")
           + " · outcome rows without a run: %d" % s["outcomes_unlinked"],
           "  Permission traces: sinked %d, lost %d, skipped %d (permission gate, not a task's learning)" % (
               d["permission"].get("sinked", 0), d["permission"].get("lost", 0), d["permission"].get("skipped", 0)), ""]
    return out


# v6.5.0 Item #11: CLI entry for /ace-recap (text-mode digest).
# Keeps the big HTML report path untouched; recap is a separate render mode.
def _is_main_search(e):
    """A main prompt search: UserPromptSubmit of the main agent, no cache hit (8.1.0 audit)."""
    return (e.get("event") == "search" and e.get("hook") == "UserPromptSubmit" and (e.get("agent_type") or "main") == "main"
            and e.get("cache_hit") is not True and e.get("engine") != "cache")


def generate_text_report(entries, hours: int = 12, splits=None, sink=None) -> str:
    """The recap / insights text (one output for /ace:ace-recap, /ace-insights and the mod command), on the v8 log
    schema: tasks by task_session_id, "used" = used_ids_count of patterns_used_count, plus evidenced use per arm,
    learn health, skips/rejections, context mix and the domain-shift cache."""
    from collections import Counter
    from datetime import datetime as _dt, timedelta as _td
    if not entries:
        return "[ACE Recap] No telemetry events found."
    cutoff = _dt.now().astimezone() - _td(hours=hours)
    recent = []
    for e in entries:
        try:
            if isinstance(e, dict) and _parse_timestamp(e.get("timestamp") or e.get("ts")) >= cutoff:
                recent.append(e)
        except Exception:
            continue
    if not recent:
        return "[ACE Recap] No events in last %dh." % hours
    by = lambda ev: [e for e in recent if e.get("event") == ev]
    _hs = lambda v: v if isinstance(v, str) else "other"  # a wrong-typed value never reaches a Counter key or the text
    searches = [e for e in recent if _is_main_search(e)]
    execs = [e for e in by("execution") if (e.get("agent_type") or "main") == "main"]
    tasks = {}
    for e in searches + execs:
        k = _sid(e.get("task_session_id"))
        if k:
            tasks.setdefault(k, {}).update({"search": e} if e.get("event") == "search" else {"exec": e})
    out = ["[ACE Recap] Last %dh: Tasks: %d (all versions, incl. queued prompts) · Main searches: %d" % (hours, len(tasks), len(searches))]
    out.append(relevance_report(recent, splits=splits, sink=sink))
    try:
        last = analyze_relevance(recent)["last_task"]
    except Exception:
        last = None
    if last:  # counts and labels only: no prompt text
        ok = last["success"]
        out.append("Last task: %s · tools executed %s · outcome %s" % (last["time"], last["tools"] if last["tools"] is not None else "unknown", last["outcome"]))
        out.append("  used %s/%s (%s) · result %s · learning %s" % (last["used"] if last["used"] is not None else 0, last["shown"] or 0, last["source"],
                   "unknown" if ok is None else "succeeded" if ok else "failed", "sent" if last["learning_sent"] else "NOT sent"))
    out.append("\nEvidenced use per arm (main tasks):")
    for arm in ("budget", "full", "control", "budget+layout_a", "budget+layout_a+hint", "full+layout_a", "full+layout_a+hint"):  # layout (a) arms: own rows
        rows = [e for e in execs if e.get("render_cohort") == arm]
        if rows:
            src = Counter(_hs(e.get("used_source")) for e in rows if (_int(e.get("used_ids_count")) or 0) > 0)
            out.append("  %s: %d/%d tasks with evidenced use (tokens %d, model %d, both %d)" % (
                arm, sum(1 for e in rows if (_int(e.get("used_ids_count")) or 0) > 0), len(rows),
                src.get("tokens", 0), src.get("model", 0), src.get("both", 0)))
    lib = sum(1 for e in searches if e.get("engine") == "lib")
    cli = sum(1 for e in searches if e.get("engine") == "cli")
    errs = Counter(_engine_label(e.get("engine_reason")) for e in searches if e.get("engine_reason") not in (None, "ok", "no engine", "cache_hit"))
    perm_rows = [e for e in recent if _is_perm(e)]
    plain = [e for e in recent if not _is_perm(e)]
    side = lambda sub: [e for e in plain if _row_sub(e) == sub]
    out.append("\nLearn health:")
    for nm, sub in (("main", False), ("subagents", True)):
        rs = side(sub)
        out.append("  %s · learning_sent false: %d · learns with 0 applied ids: %d · lost: %d · parked (not logged in): %d" % (nm,
            sum(1 for e in rs if e.get("event") == "execution" and e.get("learning_sent") is False),
            sum(1 for e in rs if e.get("event") == "learn_dispatched" and (_int(e.get("applied_log_ids_count", e.get("applied_log_ids"))) or 0) == 0),
            sum(1 for e in rs if e.get("event") == "learn_lost"), sum(1 for e in rs if e.get("event") == "learn_parked")))  # 8.4.1
    out.append("  learn retries: %d · permission-gate rows (lost or parked): %d" % (len(by("learn_retry")), sum(1 for e in perm_rows if e.get("event") in ("learn_lost", "learn_parked"))))
    out.append("  engine lib %d · cli %d%s" % (lib, cli, ("; errors: " + ", ".join("%s %d" % kv for kv in errs.most_common(3))) if errs else ""))
    skips = Counter(_closed(e.get("reason"), _SKIP_REASONS | _SEARCH_SKIP) for e in by("search_skipped") + by("learn_skipped"))
    rej = by("rejection_detected")
    ctx = Counter("%s/%s" % (_closed(e.get("source"), _CTX_SOURCE), _closed(e.get("state"), _CTX_STATE)) for e in by("context"))
    ds = by("domain_shift")
    out.append("\nSkips: " + (", ".join("%s %d" % kv for kv in skips.most_common()) or "none"))
    out.append("Rejections: rejections %d (downvotes sent %d)" % (len(rej), sum(1 for e in rej if e.get("downvote_sent"))))
    out.append("Binding: context: " + (", ".join("%s %d" % kv for kv in ctx.most_common()) or "none"))
    out.append("Domain shift: domain-shift cache hits: %d/%d" % (sum(1 for e in ds if e.get("cache_hit") is True), len(ds)))
    out.append(mods_line(recent, hours))
    out.append(held_line(recent))
    out.append(repeats_line(recent))
    return "\n".join(out)


_PART_RE = re.compile(r"^[a-zA-Z.*_]{3,40}$")
_FATE_WORDS = ("held_seen", "held_gate", "held_budget", "held_control_arm", "held_arm_unset", "held_task_ended", "held_other")


def _fate_n(f, n, k):
    """the true size of fate list k: fate_n's count when the row cut the list (more than 60 ids), else the list's length; anything else 0"""
    c = _int(n.get(k)) if isinstance(n, dict) else None
    v = f.get(k)
    return c if c is not None else (len(v) if isinstance(v, list) else 0)


_K_RE = re.compile(r"^[0-9a-f]{12}$")


def repeats_line(rows) -> str:
    """failed_keys on the task end rows (execution / learn_skipped / trace_sinked, local log only): a key (k = 12 hex of the step's recovery key) that
    failed in more than one task (task_session_id) of the window; T = the tasks those keys failed in; recovered = rec true in at least one of its entries.
    refused_keys are not failures and are not counted here."""
    tasks, recovered = {}, set()
    for e in rows:
        if e.get("event") not in ("execution", "learn_skipped", "trace_sinked") or not isinstance(e.get("failed_keys"), list):
            continue
        t = _sid(e.get("task_session_id"))
        for x in e["failed_keys"]:
            k = x.get("k") if isinstance(x, dict) else None
            if not isinstance(k, str) or not _K_RE.match(k) or t is None:
                continue
            tasks.setdefault(k, set()).add(t)
            if x.get("rec") is True:
                recovered.add(k)
    rep = [k for k, ts in tasks.items() if len(ts) > 1]
    return "repeats: %d keys failed in more than one task of the window (in %d tasks), of which %d were recovered at least once" % (
        len(rep), len(set().union(*(tasks[k] for k in rep))) if rep else 0, sum(1 for k in rep if k in recovered))


def held_line(rows) -> str:
    """search / action_trigger rows with `fate` (local log only): answers that returned lessons and showed none of them.
    Held back completely: 'already shown in the session' when every id was held_seen; else under its one reason other than held_seen, or 'mixed' when
    there are several (the per-reason ids stay in the row); held_no_id alone counts as held_no_id. An answer of the experiment arm (held_control_arm /
    held_arm_unset: nothing is shown on purpose) is no holdback of fitting lessons: counted apart. R = rows with `fate` where some lesson was returned.
    A list missing from a row that carries `fate` is zero; a row WITHOUT `fate` that had an answer (an older plugin) is not known: counted apart."""
    from collections import Counter
    arm = ("held_control_arm", "held_arm_unset")
    fr, unknown = [], 0
    for e in rows:
        ev = e.get("event")
        if ev not in ("search", "action_trigger"):
            continue
        if isinstance(e.get("fate"), dict):
            fr.append(e)
        elif (ev == "search" and e.get("patterns_returned") != 0) or (ev == "action_trigger" and e.get("ok") is True):
            unknown += 1
    seen, exp, answered = 0, 0, 0
    other = Counter()
    for e in fr:
        f, n = e["fate"], e.get("fate_n")
        sizes = {k: _fate_n(f, n, k) for k in _FATE_WORDS}
        no_id = (_int(f.get("held_no_id")) or 0) + (_int(f.get("held_dup")) or 0)
        shown = _fate_n(f, n, "shown")
        if not shown and not any(sizes.values()) and not no_id:
            continue  # nothing returned that this row can count
        answered += 1
        if shown:
            continue
        rest = [k for k, v in sizes.items() if v and k != "held_seen"]
        if rest and all(k in arm for k in rest):
            exp += 1
        elif not rest:
            if sizes["held_seen"]:
                seen += 1
            else:
                other["held_no_id"] += 1
        else:
            other[rest[0] if len(rest) == 1 else "mixed"] += 1
    by = ", ".join("%s %d" % kv for kv in sorted(other.items(), key=lambda kv: (-kv[1], kv[0]))) or "none"
    return ("held back: %d answers held back completely (already shown in the session %d, other reasons %d by reason %s), of %d answers that returned "
            "lessons; experiment arm: %d; rows without the field: %d") % (seen + sum(other.values()), seen, sum(other.values()), by, answered, exp, unknown)


def mods_line(rows, hours) -> str:
    """the mod's fired counters (mod_parts rows, one per session end or per session without a proper end): parts seen, sessions, failures,
    names never seen in any session. M = the most parts a row registered; never seen in any session = in the never list of every row."""
    mp = [e for e in rows if e.get("event") == "mod_parts"]
    if not mp:
        return "mods: no mod_parts rows in the last %dh (older plugin, or no session ended yet)" % hours
    m = max([_int(e.get("registered")) or 0 for e in mp] or [0])
    nev = None
    for e in mp:
        names = {n for n in (e.get("never") if isinstance(e.get("never"), list) else []) if isinstance(n, str) and _PART_RE.fullmatch(n)}
        nev = names if nev is None else nev & names
    nev = sorted(nev or [])
    sids = {_sid(e.get("session_id")) for e in mp} - {None}
    failed = {_sid(e.get("session_id")) for e in mp if (_int(e.get("failed")) or 0) > 0} - {None}
    no_end = {_sid(e.get("session_id")) for e in mp if e.get("ended") == "no_end"} - {None}
    kinds = {k: sum(1 for e in mp if e.get("ended") == k) for k in ("session_end", "unload", "no_end")}
    other = len(mp) - sum(kinds.values())
    return "mods: %d of %d parts seen in the last %dh in %d sessions, %d with a failure; never seen in any session: %s; sessions without a proper end: %d; rows by end: %s" % (
        max(0, m - len(nev)), m, hours, len(sids), len(failed), ", ".join(nev) or "none", len(no_end),
        ", ".join("%s %d" % kv for kv in kinds.items()) + (", other %d" % other if other else ""))


# ---------------------------------------------------------------------------
# 8.4.30 (feat/insights-update): the report follows the plugin's rows again. Per task: origin group, plugin version (era), session mode,
# project, and whether its shown / used numbers are known (an execution row, or a sink trace file). Shares are given per origin group and
# never over versions on different sides of a definition break. Counts only: no value of a free-text field is ever printed.
# ---------------------------------------------------------------------------
_WORD_RE = re.compile(r"[a-z][a-z0-9_-]{0,39}\Z")
_EVENT_RE = re.compile(r"[a-z][a-z0-9_]{0,48}\Z")


def _word(v) -> str:
    """a code word of a row (reason, why, was, failed ...): printed only when it is one lower-case word, else 'other'"""
    return v if isinstance(v, str) and _WORD_RE.match(v) else "other"


G_PERSON, G_MACHINE, G_SUB, G_PARTIAL, G_OTHER = ("person (typed)", "peer or notification", "sub-agent", "partial trace (main)",
                                                 "main, origin other or not logged")
# released rows name no origin: a learned main task whose self_eval word (8.4.28+) or sink trace says "no machine origin" is only THAT, never "typed by a person"
G_INFER = "not a machine origin, learned (person, sdk, channel, or automation typing)"
GROUPS = (G_PERSON, G_INFER, G_MACHINE, G_SUB, G_PARTIAL, G_OTHER)
INFER_LEGEND = "automation that types into a terminal, and sdk or channel messages, look like a person in released rows"
_PERSON_KINDS = {"composer", "bridge"}
_MACHINE_KINDS = {"peer", "peer-send-message", "coordinator", "scheduled-trigger", "task-notification", "hand-back"}
# 8.4.28+: the execution row's self_eval word; any word but not_run_machine / not_run_partial is a person's main task (machine tasks never self-evaluate)
_SELF_EVAL_PERSON = {"answered", "answered_none", "unparsable", "timeout", "failed", "flushed", "not_run_hook", "not_run_none_shown", "not_run_headless", "not_run_switch"}
_SINK_EVIDENCE = {"self_eval": "self_eval", "token": "token", "both": "both"}
FIXED_USED_LINE = ("used means the answer followed the lesson, not that the lesson made the difference "
                   "(measured 2026-12-26 on 24 sub-agent tasks: 70 % of declared lessons were followed; 1 of 33 added something the brief did not say)")
_VER_RE = re.compile(r"([0-9]{1,5})\.([0-9]{1,5})\.([0-9]{1,5})\Z")

# definition breaks: versions from which a count MEANS something else (one plain line each; used by the era split and by "What changed")
_BREAKS = (
    ((8, 4, 18), "8.4.18: a prompt typed into a running turn is no task of its own, and the skip decision reads the whole task: task counts and skip shares break."),
    ((8, 4, 23), "8.4.23: a lesson delivered with a tool result earns used credit only from later steps: used counts drop across it."),
    ((8, 4, 25), "8.4.25: a task that waits for background work is judged with its original answer, and unfinished traces are marked: their used counts break."),
    ((8, 4, 26), "8.4.26: token evidence no longer counts tokens already in the task brief, so used shares are not comparable across it."),
    ((8, 4, 27), "8.4.27: once the server announces action_trigger, lessons delivered with a later tool step count as shown: shown counts can rise."),
    ((8, 4, 28), "8.4.28: reactions run through one module (reaction_seen, vote_refused; a waiting vote blocks a new one): vote counts break; the hint text "
                 "changed (it asks for a \"Patterns used:\" line per applied lesson), so declared, mentioned and used counts break there too."),
    ((8, 4, 29), "8.4.29: before it a session start deleted other sessions' folders, so tasks vanished without a row: task counts before it are low; rows of 8.4.29 "
                 "are still affected on a machine where sessions of an older version start."),
    ((8, 4, 30), "8.4.30: machine stretches (a task notification, a sub-agent's hand-back opened the turn) are machine tasks, not a person's, and "
                 "search rows carry searched_origin: person task counts break; the file-name search on a "
                 "domain change and its domain_shift row end; a sub-agent searches with a dense text of its brief instead of its first 500 characters: "
                 "sub-agent shown and used counts break; with full steps off a trace step carries only the tool, a closed operation word and its status."),
)


def _ver(v):
    m = _VER_RE.match(v) if isinstance(v, str) else None
    return tuple(int(x) for x in m.groups()) if m else None


def _vlabel(t) -> str:
    if t is None:
        return "before 8.4.24 / unknown"
    return "%d.%d.%d" % t + (" (private build)" if t[2] >= 90 else "")


def _era(t):
    """the definition era of a version: unknown, a released era (number of breaks at or below it), or one private build alone"""
    if t is None:
        return (0,)
    if t[2] >= 90:
        return (2,) + t
    return (1, sum(1 for b, _ in _BREAKS if t >= b))


def _vkey(t):
    return (0,) if t is None else (2,) + t if t[2] >= 90 else (1,) + t


def _ids(v):
    return {x for x in v if isinstance(x, str) and 0 < len(x) <= 200} if isinstance(v, list) else None


def _sink_rec(tr) -> dict:
    """the counted fields of one sink trace file (never its text): shown = playbook_used, used = applied_log_ids (the used claim, log ids)"""
    pb, al = tr.get("playbook_used"), tr.get("applied_log_ids")
    to = tr.get("task_origin")
    return {"shown": len(pb) if isinstance(pb, list) else None, "shown_ids": _ids(pb), "used": len(al) if isinstance(al, list) else None,
            "evidence": _SINK_EVIDENCE.get(tr.get("evidence_source")) if isinstance(tr.get("evidence_source"), str) else None,
            "origin": (_word(to) if to is not None else None), "interactive": tr.get("interactive") if isinstance(tr.get("interactive"), bool) else None,
            "partial": tr.get("partial_deferred") is True,
            "prompt_origin": _word(tr.get("prompt_origin")) if tr.get("prompt_origin") is not None else None,
            "human_prompt_count": _int(tr.get("human_prompt_count")), "lesson_ev": _lesson_ev(tr.get("applied_evidence"))}


def _lesson_ev(v):
    """a trace's per-lesson evidence (applied_evidence: log id -> label), as counts in the report's classes; None when absent"""
    if not isinstance(v, dict) or not v:
        return None
    from collections import Counter
    c = Counter()
    for lab in v.values():
        lab = lab if isinstance(lab, str) else ""
        c["declared" if lab.startswith("declared") else lab if lab in ("self_eval", "token", "mentioned") else "unknown"] += 1
    return c


_TRACE_NAME = re.compile(r"ace-trace-([A-Za-z0-9_-]{1,100})\.json\Z")


def load_sink_dir(path) -> dict:
    """--sink-dir: the sink's trace files (ace-trace-<trace id>.json), joined to trace_sinked rows by trace id, else by the trace's task id"""
    import json as _json
    import os
    out = {"by_trace": {}, "by_tsid": {}, "files": 0, "unreadable": 0, "dir_missing": False}
    try:
        names = sorted(os.listdir(path))
    except (OSError, TypeError, ValueError):
        out["dir_missing"] = True
        return out
    for n in names:
        m = _TRACE_NAME.match(n)
        if not m:
            continue
        out["files"] += 1
        p = os.path.join(path, n)
        try:
            if not os.path.isfile(p) or os.path.getsize(p) > 64 * 1024 * 1024:
                raise ValueError("size")
            with open(p, encoding="utf-8", errors="replace") as fp:
                tr = _json.load(fp, parse_int=_safe_int)
        except Exception:
            out["unreadable"] += 1
            continue
        if not isinstance(tr, dict):
            out["unreadable"] += 1
            continue
        rec = _sink_rec(tr)
        out["by_trace"][m.group(1)] = rec
        if _sid(tr.get("session_id")):
            out["by_tsid"].setdefault(tr["session_id"], rec)
    return out


def _ev_split(ex, used) -> dict:
    """lessons counted used by evidence: the row's used_evidence counters (8.4.26+), else its task-level used_source"""
    from collections import Counter
    c = Counter()
    ue = ex.get("used_evidence")
    if isinstance(ue, dict) and any(_int(ue.get(k)) for k in ("declared", "self_eval", "token", "mentioned")):
        for k in ("declared", "self_eval", "token", "mentioned"):
            c[k] += _int(ue.get(k)) or 0
    elif used:  # older rows: one task-level word; a missing / unknown word is 'unknown evidence', never 'both'
        c[{"model": "self_eval", "tokens": "token", "both": "both"}.get(ex.get("used_source") if isinstance(ex.get("used_source"), str) else "", "unknown")] += used
    return c


def _counts(ex, srec, cls, shown_hint):
    """countable (shown and used known), shown, used, evidence split, the reason when not countable, shown ids, used ids"""
    from collections import Counter
    r = {"countable": False, "shown": None, "used": None, "ev": Counter(), "reason": None, "shown_ids": None, "used_ids": None}
    if ex is not None and _used_of(ex) is not None:
        u = _used_of(ex)
        r.update(countable=True, shown=_int(ex.get("patterns_used_count")) or 0, used=u, ev=_ev_split(ex, u))
        uc, ui = _int(ex.get("used_ids_count")), _ids(ex.get("used_ids"))
        r["used_ids"] = set() if u == 0 else ui if (ui is not None and uc is not None and len(ui) >= uc) else None
    elif srec is not None and srec["shown"] is not None and srec["used"] is not None:
        r.update(countable=True, shown=srec["shown"], used=srec["used"])
        if srec["lesson_ev"]:
            r["ev"].update(srec["lesson_ev"])
        elif srec["used"]:
            r["ev"][srec["evidence"] or "unknown"] += srec["used"]
        r["used_ids"] = set() if srec["used"] == 0 else None  # log ids, not lesson ids
    else:
        r["reason"] = {"sinked": "sinked without counts", "dispatched": "learned, no execution row"}.get(cls, cls) if ex is None else "used unknown"
    known = [x for x in (_ids((ex or {}).get("pattern_ids")), srec["shown_ids"] if srec else None, shown_hint) if x is not None]
    if known:
        r["shown_ids"] = set().union(*known)
    elif r["shown"] == 0:
        r["shown_ids"] = set()
    return r


def _sess_modes(rows) -> dict:
    """session id -> True (interactive) / False (headless) from session_end.interactive and search_skipped.headless; disagreeing rows: unknown"""
    out = {}
    for e in rows:
        sid, ev = _sid(e.get("session_id")), e.get("event")
        mode = e.get("interactive") if ev == "session_end" else (not e["headless"]) if ev == "search_skipped" and isinstance(e.get("headless"), bool) else None
        if isinstance(mode, bool) and sid:
            out[sid] = mode if out.get(sid, mode) == mode else "mixed"
    return out


def task_records(entries, sink=None) -> list:
    """one record per main task (queued prompts left out) and per sub-agent run, with its origin group, version, era, mode and counts"""
    return _records(entries, sink)[0]


def _records(entries, sink=None):
    _d, tasks, units, rows = _link(entries)
    sink = sink if isinstance(sink, dict) else {"by_trace": {}, "by_tsid": {}}
    by_tsid, sess_ver, closed, sink_tr = defaultdict(list), {}, set(), defaultdict(list)
    sess_mode = _sess_modes(rows)
    for e in rows:
        tsid, sid, ev = _sid(e.get("task_session_id")), _sid(e.get("session_id")), e.get("event")
        if tsid:
            by_tsid[tsid].append(e)
        v = _ver(e.get("plugin_version"))
        if v and sid and sid not in sess_ver:
            sess_ver[sid] = v
        if ev == "machine_task_closed_by_peer" and tsid:
            closed.add(tsid)
        if ev == "trace_sinked" and tsid and isinstance(e.get("trace_id"), str):
            sink_tr[tsid].append(e["trace_id"])

    def srec_of(tsid):
        for q in sink_tr.get(tsid, []):
            if q in sink["by_trace"]:
                return sink["by_trace"][q]
        return sink["by_tsid"].get(tsid) if tsid else None

    def common(tsid, first, extra_rows):
        sid = _sid(first.get("session_id")) if isinstance(first, dict) else None
        vrows = by_tsid.get(tsid, []) if tsid else []
        vs = [_ver(x.get("plugin_version")) for x in vrows + list(extra_rows) if _ver(x.get("plugin_version"))]  # vrows are in time order
        v = (vs[0] if vs else None) or sess_ver.get(sid)
        proj = next((x["_ace_project"] for x in list(extra_rows) + vrows if isinstance(x.get("_ace_project"), str)), None)
        m = sess_mode.get(sid)
        return {"session": sid, "version": v, "era": _era(v), "project": proj, "mode": m if isinstance(m, bool) else None, "crossing": len(set(vs)) > 1}

    recs = []
    for k in sorted(tasks, key=lambda k: tasks[k]["idx"]):
        t = tasks[k]
        if _queued(t):
            continue
        tsid = None if k.startswith("~") else k
        se, ex = t["search"], t["exec"]
        first = se or ex or t["row0"] or {}
        srec = srec_of(tsid)
        so = se.get("searched_origin") if isinstance(se, dict) else None
        sev = ex.get("self_eval") if isinstance(ex, dict) else None
        if t["partial"] or (srec and srec["partial"]):
            g = G_PARTIAL
        elif t["stretch"]:
            g = G_MACHINE
        elif isinstance(so, str):  # the row carries the origin: sdk, channel, slack-ping and any unknown word are never 'person'
            g = G_PERSON if so in _PERSON_KINDS else G_MACHINE if so in _MACHINE_KINDS else G_OTHER
        elif srec is not None and srec["origin"] is not None:
            g = G_MACHINE if srec["origin"] in _MACHINE_KINDS else G_OTHER
        elif srec is not None and srec["prompt_origin"] is not None:  # the conversation's first prompt origin, when the task's own is absent
            po = srec["prompt_origin"]
            g = G_PERSON if po in _PERSON_KINDS else G_MACHINE if po in _MACHINE_KINDS else G_OTHER
        elif srec is not None:
            g = G_INFER
        elif sev == "not_run_machine" or (tsid in closed):
            g = G_MACHINE
        elif isinstance(sev, str) and sev in _SELF_EVAL_PERSON:
            g = G_INFER
        else:
            g = G_OTHER
        hint = _ids(se.get("shown_ids")) if isinstance(se, dict) else None
        if hint is None and isinstance(se, dict) and (_int(se.get("rendered_n")) == 0 or (se.get("rendered_n") is None and _int(se.get("patterns_injected")) == 0)):
            hint = set()
        rec = {"kind": "main", "group": g, "tmin": t["tmin"], "cls": t["cls"], "no_learn": ex is None and srec is None and g == G_OTHER and so is None and not t["stretch"],
               "context": ("main", _sid(first.get("session_id")))}
        rec.update(common(tsid, first, [x for x in (se, ex, t["row0"]) if isinstance(x, dict)]))
        rec.update(_counts(ex, srec, t["cls"], hint))
        if rec["mode"] is None and srec is not None:
            rec["mode"] = srec["interactive"]
        rec["tsid"] = tsid
        recs.append(rec)
    for key in sorted(units, key=lambda kk: units[kk]["idx"]):
        u = units[key]
        tsid = None if u["k"].startswith("~") else u["k"]
        st, ex = u["start"], u["exec"]
        srec = srec_of(tsid)
        hint = _ids(st.get("shown_ids")) if isinstance(st, dict) else None
        rec = {"kind": "sub", "group": G_SUB, "tmin": u["tmin"], "cls": _classify(u["out"]), "no_learn": False, "context": ("sub", u["sid"], u["k"])}
        rec.update(common(tsid, st or ex or {}, [x for x in (st, ex) if isinstance(x, dict)]))
        rec.update(_counts(ex, srec, rec["cls"], hint))
        if rec["mode"] is None and srec is not None:
            rec["mode"] = srec["interactive"]
        rec["tsid"] = tsid
        recs.append(rec)
    return recs, rows, sess_mode


_COLS = ["tasks", "speaks for", "shown", "used", "declared", "self-eval", "token", "mentioned", "both", "unknown evidence", "nothing shown", "the rest mainly"]


def _cols(rs) -> list:
    """the headline columns over one set of records: numerator and denominator always from the same set"""
    from collections import Counter
    ok = [r for r in rs if r["countable"]]
    ev = Counter()
    for r in ok:
        ev.update(r["ev"])
    rest = Counter(r["reason"] or "other" for r in rs if not r["countable"])
    top = sorted(rest.items(), key=lambda kv: (-kv[1], kv[0]))[:3]
    speaks = ("%d by construction" % len(ok)) if rs and all(r["group"] == G_INFER for r in rs) else _share(len(ok), len(rs))  # learned = in the group
    return [str(len(rs)), speaks, str(sum(r["shown"] for r in ok)), str(sum(r["used"] for r in ok)),
            str(ev["declared"]), str(ev["self_eval"]), str(ev["token"]), str(ev["mentioned"]), str(ev["both"]), str(ev["unknown"]),
            str(sum(1 for r in ok if r["shown"] == 0)), ", ".join("%s %d" % kv for kv in top) or "-"]


def _table(header, rows, indent="  ") -> list:
    """aligned plain-text table; a str row is printed as it is (a separator line)"""
    data = [r for r in rows if not isinstance(r, str)]
    w = [max([len(header[i])] + [len(r[i]) for r in data]) for i in range(len(header))]
    fmt = lambda r: indent + "  ".join(c.ljust(w[i]) if i < len(r) - 1 else c for i, c in enumerate(r))
    return [fmt(header)] + [r if isinstance(r, str) else fmt(r) for r in rows]


def _group_table(recs, lead=()) -> list:
    rows = []
    for g in GROUPS:
        rs = [r for r in recs if r["group"] == g]
        if rs:
            rows.append(list(lead) + [g] + _cols(rs))
    return rows


def _era_versions(recs, era) -> str:
    vs = sorted({r["version"] for r in recs if r["era"] == era}, key=_vkey)
    return ", ".join(_vlabel(v) for v in vs) or "none"


def _headline_era(recs):
    """the headline's era and why: the newest RELEASED era (patch below 90; rows without a version count as the oldest) with at least 20 tasks;
    if none has 20, the released era with the most tasks (a tie: the newer); private builds never take the headline"""
    from collections import Counter
    n = Counter(r["era"] for r in recs if r["era"][0] != 2)
    if not n:
        return None, "no released version in this log: private builds only, see below"
    big = [e for e, c in n.items() if c >= 20]
    if big:
        return max(big), "the newest released version with at least 20 tasks"
    e = max(n, key=lambda x: (n[x], x))
    return e, "no released version has 20 tasks: the one with the most (%d)" % n[e]


def headline_block(recs, era, why="", hint=None) -> list:
    title = "Did the search results help?"
    rs = [r for r in recs if r["era"] == era] if era is not None else []
    out = []
    if not rs:
        out.append(title + " none in this log" + ((" (%s)" % why) if why and recs else ""))
    else:
        others = sorted({r["era"] for r in recs} - {era})
        out.append(title + " (versions: %s, chosen as %s%s)" % (_era_versions(recs, era), why,
                   "; tasks of other versions: see 'By plugin version', never added across a definition break" if others else ""))
        out += _table(["group"] + _COLS, _group_table(rs))
        nl = [r for r in rs if r["kind"] == "main" and r["no_learn"]]
        if nl:
            from collections import Counter
            c = Counter(("skipped as no substantial work" if r["cls"] == "skipped:no_substantial_work" else r["cls"]) for r in nl)
            out.append("  main tasks without a learn row: %d (person or machine unknown): %s" % (len(nl), _kv(c)))
        if hint is not None and any(r["group"] == G_INFER for r in rs):
            out.append("  next to '%s': long typed prompts (often automation or pasted briefs): %s of the judge rows (rejection_check failed too_long_for_judge) of these versions"
                       % (G_INFER, _share(hint[0], hint[1])))
        out.append("  legend: speaks for = tasks with a known shown and used count / tasks ('by construction': the group is defined by having a learn row); shown, used and "
                   "nothing shown are over those tasks only; used = lessons the plugin counted as used by its own evidence: declared (the answer's \"Patterns used:\" line), "
                   "self-eval, token (lesson tokens in the steps), mentioned (the id named elsewhere in the answer), both (older rows: self-eval and token, not split per "
                   "lesson), unknown evidence (no word on the row); n < 20 = counts only; 'person (typed)' only where the row itself says composer or bridge.")
        out.append("  legend: " + INFER_LEGEND)
        out.append(FIXED_USED_LINE)
        unk = sum(1 for r in rs if not r["countable"] and r["reason"] == "sinked without counts")
        if unk:
            out.append("  sinked tasks with unknown counts: %d (the trace_sinked row carries no counts; give --sink-dir DIR to read the sink's trace files)" % unk)
    priv = sorted({r["version"] for r in recs if r["era"][0] == 2}, key=_vkey)
    if priv:
        out.append("private builds (never the headline; their own rows):")
        out += _table(["version", "group"] + _COLS, [x for v in priv for x in _group_table([r for r in recs if r["version"] == v], lead=[_vlabel(v)])])
        unk = sum(1 for r in recs if r["era"][0] == 2 and not r["countable"] and r["reason"] == "sinked without counts")
        if unk:  # sink sessions run on private builds: their unknown counts are said here too
            out.append("  sinked tasks with unknown counts: %d (the trace_sinked row carries no counts; give --sink-dir DIR to read the sink's trace files)" % unk)
    return out


def _break_line(a, b):
    if a is None:
        return "  ---- 'before 8.4.24 / unknown' holds rows of every older version: not comparable with the rows below ----"
    if b[2] >= 90 and (a[2] < 90):
        return "  ---- private builds (patch 90 and up): their own rows, never merged with released versions ----"
    if b[2] >= 90 or a[2] >= 90:
        return None
    names = [_vlabel(v) for v, _ in _BREAKS if a < v <= b]
    return ("  ---- definition break %s between %s and %s: not comparable, not added ----" % (", ".join(names), _vlabel(a), _vlabel(b))) if names else None


def version_table(recs) -> list:
    if not recs:
        return ["By plugin version: none in this log"]
    out = ["By plugin version (a task takes the version of its rows, else of its session; groups side by side, no total over versions):"]
    rows, prev, first, said = [], None, True, False
    for v in sorted({r["version"] for r in recs}, key=_vkey):
        if not first and v != prev:
            ln = _break_line(prev, v)
            if ln:
                rows.append(ln)
        if v is not None and (8, 4, 24) <= v <= (8, 4, 27) and not said:
            rows.append("  8.4.24 to 8.4.27: the rows do not say who opened a main task")
            said = True
        rows += _group_table([r for r in recs if r["version"] == v], lead=[_vlabel(v)])
        prev, first = v, False
    return out + _table(["version", "group"] + _COLS, rows) + [
        "  tasks crossing a version change: %d (listed once, under their first version)" % sum(1 for r in recs if r.get("crossing"))]


def mode_table(recs, era) -> list:
    rs = [r for r in recs if r["era"] == era]
    if not rs:
        return ["By session mode: none in this log"]
    rows = []
    for name, m in (("interactive", True), ("headless", False), ("mode unknown", None)):
        rows += _group_table([r for r in rs if r["mode"] is m], lead=[name])
    return ["By session mode (versions of the headline block; interactive and headless apart, unknown is its own group):"] + _table(["mode", "group"] + _COLS, rows)


def project_table(recs) -> list:
    projs = sorted({r["project"] for r in recs if r["project"]})
    if len(projs) < 2:
        return []
    rows = []
    for p in projs + ([None] if any(r["project"] is None for r in recs) else []):
        pr = [r for r in recs if r["project"] == p]
        for era in sorted({r["era"] for r in pr}):
            rows += _group_table([r for r in pr if r["era"] == era], lead=[p or "unknown", _era_versions(pr, era)])
    return ["Per project (the directory holding .claude/data/logs, last two path parts; one row per project, version era and group):"] + \
        _table(["project", "versions", "group"] + _COLS, rows)


def _chains(items):
    """items: (tmin, rec) sorted by time -> parts split where two showings are more than 24 h apart"""
    parts, cur = [], []
    for x in items:
        if cur and (x[0] - cur[-1][0]).total_seconds() > 24 * 3600:
            parts.append(cur)
            cur = []
        cur.append(x)
    return parts + ([cur] if cur else [])


def repeat_stats(recs) -> dict:
    """h: lessons shown again within 24 h without being counted used in any task of that chain; ids are counted, never printed.
    Contexts: the main agent of a session is one context, each sub-agent run its own (sub-agents carry their parent's session id).
    - in_context: repeats inside one context; a sub-agent run is ONE record here (its start search, its action / domain lessons joined), so
      only main-agent chains can repeat within a context;
    - across_subs: the same lesson shown to another sub-agent of the session;
    - across_sessions: the same lesson shown again in the project in another session.
    Shares: over all showings (one lesson in one task or run = one showing)."""
    shows = [r for r in recs if r["shown_ids"] and r["tmin"] is not None]
    out = {"tasks_with_shown": sum(1 for r in recs if (r["shown"] or 0) > 0 or r["shown_ids"]), "ids_known": sum(1 for r in recs if r["shown_ids"]),
           "used_known": sum(1 for r in recs if r["shown_ids"] and r["used_ids"] is not None), "distinct": len({i for r in recs if r["shown_ids"] for i in r["shown_ids"]}),
           "showings": sum(len(r["shown_ids"]) for r in recs if r["shown_ids"]), "untimed": sum(1 for r in recs if r["shown_ids"] and r["tmin"] is None)}

    def count(key_of, repeat_of):
        groups = defaultdict(list)
        for r in shows:
            k = key_of(r)
            if k is None:
                continue
            for i in r["shown_ids"]:
                groups[(k, i)].append((r["tmin"], r))
        never = unknown = 0
        for key in sorted(groups, key=lambda k: (repr(k[0]), k[1])):
            for c in _chains(sorted(groups[key], key=lambda x: (x[0], repr(x[1]["context"])))):
                rs_ = [x[1] for x in c]
                n = repeat_of(rs_)
                if not n or any(x["used_ids"] is not None and key[1] in x["used_ids"] for x in rs_):
                    continue
                if all(x["used_ids"] is not None for x in rs_):
                    never += n
                else:
                    unknown += n
        return {"never": never, "unknown": unknown}
    out["in_context"] = count(lambda r: r["context"] if r["kind"] == "main" else None, lambda rs_: len(rs_) - 1)
    out["across_subs"] = count(lambda r: r["session"] if r["kind"] == "sub" else None, lambda rs_: len(rs_) - 1)

    def cross_sess(rs_):
        seen, n = set(), 0
        for x in rs_:
            if seen and x["session"] not in seen:
                n += 1
            seen.add(x["session"])
        return n
    out["across_sessions"] = count(lambda r: r["project"] or "-", cross_sess)  # one log without a project tag is one project
    return out


def repeat_block(recs, era) -> list:
    rs = [r for r in recs if r["era"] == era] if era is not None else []
    if not any(r["shown_ids"] for r in rs):
        return ["Repeated showing without use: none in this log (no shown ids: search rows carry shown_ids since 8.4.22, execution rows pattern_ids)"]
    head = ("Repeated showing without use (versions of the headline block; a repeat = the same lesson shown again within 24 h, never counted used in any "
            "task of that chain; share = of all showings, one lesson in one task or run = one showing):")
    projs = sorted({r["project"] for r in rs if r["project"]})
    rows = []
    for name, sub in ([(p, [r for r in rs if r["project"] == p]) for p in projs] if len(projs) > 1 else []) + [("total", rs)]:
        s_ = repeat_stats(sub)
        n = s_["showings"]
        rows.append([name, str(s_["distinct"]), str(n), _share(s_["in_context"]["never"], n), _share(s_["across_subs"]["never"], n),
                     _share(s_["across_sessions"]["never"], n), str(s_["in_context"]["unknown"] + s_["across_subs"]["unknown"] + s_["across_sessions"]["unknown"]),
                     "%d/%d" % (s_["ids_known"], s_["tasks_with_shown"]), "%d/%d" % (s_["used_known"], s_["ids_known"])])
    return [head] + _table(["project", "lessons", "showings", "again in one context (main agent)", "the same lesson shown to another sub-agent of the session",
                            "again in the project, another session", "use unknown", "shown ids known", "used ids known"], rows) + [
        "  a sub-agent run is one record (its start search with its action / domain lessons), so it adds no repeat within its own context; "
        "used ids: execution rows carry used_ids since 8.4.20 (at most 20); a sink trace carries log ids, not lesson ids, so a sinked task with used > 0 is 'use unknown'."]


# ---------- e: the newer rows, each its own block, counts only ----------
def _kv(c) -> str:
    return ", ".join("%s %d" % kv for kv in sorted(c.items(), key=lambda kv: (-kv[1], kv[0]))) or "none"


def _group_of_row(e, rec_by):
    if e.get("agent_id") or _is_sub(e):
        return G_SUB
    r = rec_by.get(_sid(e.get("task_session_id")))
    return r["group"] if r else "not linked"


def evidence_block(rows, rec_by) -> list:
    from collections import Counter
    ue, de = defaultdict(Counter), defaultdict(Counter)
    for e in rows:
        if e.get("event") == "execution" and isinstance(e.get("used_evidence"), dict):
            c = ue[_group_of_row(e, rec_by)]
            c["rows"] += 1
            for k in ("declared", "self_eval", "token", "mentioned"):
                c[k] += _int(e["used_evidence"].get(k)) or 0
        elif e.get("event") == "declaration":
            c = de[_group_of_row(e, rec_by)]
            c["rows"] += 1
            for k in ("declared", "own", "bare", "task", "not_shown", "shown"):
                c[k] += _int(e.get(k)) or 0
            for k in ("no_line", "empty", "none"):
                c[k] += 1 if e.get(k) is True else 0
    if not ue and not de:
        return ["Evidence (used_evidence, declaration rows): none in this log"]
    order = lambda d: [g for g in GROUPS + ("not linked",) if g in d]
    out = ["Evidence (counts per origin group):"]
    for g in order(ue):
        c = ue[g]
        out.append("  used_evidence on execution rows, %s: rows %d · declared %d · self_eval %d · token %d · mentioned %d" % (g, c["rows"], c["declared"], c["self_eval"], c["token"], c["mentioned"]))
    for g in order(de):
        c = de[g]
        out.append("  declaration rows, %s: rows %d · lessons shown %d · declared ids %d (own %d, bare %d, task %d) · no_line %d · empty %d · none %d · declared but not shown %d" % (
            g, c["rows"], c["shown"], c["declared"], c["own"], c["bare"], c["task"], c["no_line"], c["empty"], c["none"], c["not_shown"]))
    return out


_VOTE_EVENTS = ("vote_cast", "vote_queued", "vote_dropped", "vote_refused", "vote_flushed", "vote_parked", "vote_held", "vote_delivered", "vote_consumed", "vote_reclaimed")
_VOTE_STEPS = {"vote_cast", "vote_queued", "learn_requeued", "vote_held"}
_SENDER = ("learn_lost", "learn_expired", "learn_requeued")


def vote_block(rows, sess_mode) -> list:
    from collections import Counter
    seen = [e for e in rows if e.get("event") == "reaction_seen"]
    rj = [e for e in rows if e.get("event") == "rejection_check"]
    up = [e for e in rows if e.get("event") == "upvote_check"]
    vr = [e for e in rows if e.get("event") in _VOTE_EVENTS]
    if not (seen or rj or up or vr):
        return ["Reactions and votes: none in this log"]
    out = ["Reactions and votes (one vote = one reaction id; the LAST row of it and of its trace decides; steps vote_cast, vote_queued, learn_requeued, vote_held mean still on the way):"]
    head = [e for e in seen if sess_mode.get(_sid(e.get("session_id"))) is False]
    rest = [e for e in seen if sess_mode.get(_sid(e.get("session_id"))) is not False]
    out.append("  reaction_seen %d (path: %s) · headless chances (interactive false) %d, apart" % (len(rest), _kv(Counter(_word(e.get("path")) for e in rest)), len(head)))
    fw = lambda e: "none" if e.get("failed") is None else _word(e.get("failed"))
    out.append("  rejection_check %d by failed: %s · upvote_check %d by failed: %s" % (len(rj), _kv(Counter(fw(e) for e in rj)), len(up), _kv(Counter(fw(e) for e in up))))
    ev = Counter(e["event"] for e in vr)
    drop = Counter(_word(e.get("reason")) for e in vr if e["event"] == "vote_dropped")
    ref = Counter(_word(e.get("reason")) for e in vr if e["event"] == "vote_refused")
    out.append("  vote rows: " + " · ".join("%s %d%s" % (n, ev[n], (" (%s)" % _kv(drop)) if n == "vote_dropped" and ev[n] else (" (%s)" % _kv(ref)) if n == "vote_refused" and ev[n] else "")
                                         for n in _VOTE_EVENTS))
    chains, tlink, sender, orphan = defaultdict(list), {}, Counter(), 0
    for e in rows:  # time order; a sender row (queue / learn child) joins the vote whose trace id it carries, in whichever log file it landed
        n = e.get("event")
        if n not in _VOTE_EVENTS and n not in _SENDER:
            continue
        rid, tid = _sid(e.get("reaction_id")), _sid(e.get("trace_id"))
        if rid and n in _VOTE_EVENTS:
            key = rid
        elif tid and tid in tlink:
            key = tlink[tid]
            sender[n] += 1
        elif tid and n in _VOTE_EVENTS and n != "vote_delivered":
            key = ("trace", tid)
        else:
            orphan += 1 if n == "vote_delivered" else 0
            continue
        chains[key].append(e)
        if tid:
            tlink.setdefault(tid, key)
    ends, way = Counter(), Counter()
    pos = {id(e): i for i, e in enumerate(rows)}  # rows are in time order
    for key in chains:
        last = max(chains[key], key=lambda x: pos.get(id(x), -1))
        n = last["event"]
        if n in _VOTE_STEPS:
            way[n] += 1
        else:
            ends[n + (":" + _word(last.get("reason")) if n in ("vote_dropped", "vote_refused") else "")] += 1
    out.append("  rows joined by the vote's trace id: %s · vote_delivered without its vote in the rows read: %d" % (_kv(sender), orphan))
    out.append("  per vote (%d): ended %s · still on the way: %s" % (len(chains), _kv(ends), _kv(way)))
    no_id = Counter(e["event"] for e in vr if not _sid(e.get("reaction_id")) and not _sid(e.get("trace_id")))
    if no_id:
        out.append("  vote rows without a reaction or trace id: %s" % _kv(no_id))
    return out


def _p90(v):
    v = sorted(v)
    import math
    return v[max(0, math.ceil(0.9 * len(v)) - 1)] if v else None


def _med_p90(v) -> tuple:
    """median and p90 with the sample rules: '(n < 20)' below 20 values, no p90 below 10"""
    f = lambda x: "n/a" if x is None else ("%g" % x)
    mark = " (n < 20)" if len(v) < 20 else ""
    return f(_median(v)) + (mark if v else ""), ("-" if len(v) < 10 else f(_p90(v)) + mark)


def _action_lines(at) -> list:
    from collections import Counter
    c, steps = Counter(), Counter()
    for e in at:
        if e.get("task_ended") is True:
            c["ended"] += 1
        elif e.get("arm") == "control" and e.get("ok") is True:
            c["control"] += 1
        elif e.get("ok") is True and e.get("shown") is True:
            c["delivered"] += 1
            s_ = _int(e.get("delivered_step"))
            steps["step %s" % ("unknown" if s_ is None else s_ if s_ < 6 else "6+")] += 1
        elif e.get("tool_failed") is True:
            c["never:tool_failed"] += 1
        elif e.get("timed_out") is True:
            c["never:timed_out"] += 1
        elif e.get("ok") is True:
            c["never:nothing_to_show"] += 1
        else:
            c["never:other"] += 1
    ms = [x for x in (_int(e.get("search_ms")) for e in at) if x is not None]
    nev = Counter({k.split(":")[1]: v for k, v in c.items() if k.startswith("never:")})
    med, p90 = _med_p90(ms)
    return ["started %d · delivered %d (%s) · task ended before delivery %d · never delivered %d (%s) · control arm (search only, nothing shown by design) %d" % (
                len(at), c["delivered"], _kv(steps), c["ended"], sum(nev.values()), _kv(nev), c["control"]),
            "search_ms median %s · p90 %s (over %d rows with a time)" % (med, p90, len(ms))]


def action_block(rows) -> list:
    """split at 8.4.27 (before: the tool result waited up to 750 ms; from it: the answer is delivered with a later tool end); rows without a version go before"""
    at = [e for e in rows if e.get("event") == "action_trigger"]
    if not at:
        return ["Action search (action_trigger rows): none in this log"]
    old = [e for e in at if (_ver(e.get("plugin_version")) or (0, 0, 0)) < (8, 4, 27)]
    new = [e for e in at if (_ver(e.get("plugin_version")) or (0, 0, 0)) >= (8, 4, 27)]
    out = ["Action search (action_trigger rows; delivered_step = main tool ends between start and delivery; split at the 8.4.27 break, never added):"]
    for name, part in (("before 8.4.27 (blocking, 750 ms; rows without a version too)", old), ("8.4.27 and later (non-blocking, 6 s)", new)):
        if part:
            out += ["  %s: %s" % (name, x) if i == 0 else "    " + x for i, x in enumerate(_action_lines(part))]
    return out


def turn_end_block(rows, rec_by) -> list:
    from collections import Counter
    te = [e for e in rows if e.get("event") == "turn_end"]
    if not te:
        return ["Turn ends (turn_end rows): none in this log"]
    by = defaultdict(Counter)
    for e in te:
        a = _word(e.get("attached"))
        by[_group_of_row(e, rec_by)][a + (":" + _word(e.get("reason")) if e.get("reason") is not None else "")] += 1
    return ["Turn ends (turn_end rows, by attached word and origin group):"] + ["  %s: %s" % (g, _kv(by[g])) for g in GROUPS + ("not linked",) if g in by]


def session_end_block(rows) -> list:
    from collections import Counter
    se = [e for e in rows if e.get("event") == "session_end"]
    oc = [e for e in rows if e.get("event") in ("session_folder_removed", "session_folder_kept")]
    if not se and not oc:
        return ["Session ends (session_end rows): none in this log"]
    rs = Counter("%s (will_remove %s)" % (_word(e.get("reason")), "yes" if e.get("will_remove") is True else "no" if e.get("will_remove") is False else "unknown") for e in se)
    fin, got = Counter(_sid(e.get("session_id")) for e in se if e.get("will_remove") is True), Counter(_sid(e.get("session_id")) for e in oc)
    cut = sum(max(0, n - got.get(s, 0)) for s, n in fin.items())
    kept = Counter(_word(e.get("why")) for e in oc if e["event"] == "session_folder_kept")
    return ["Session ends:", "  session_end %d: %s" % (len(se), _kv(rs)),
            "  outcome rows: session_folder_removed %d · session_folder_kept %d (why: %s) · final ends without an outcome row (the host cut the handler) %d" % (
                sum(1 for e in oc if e["event"] == "session_folder_removed"), sum(kept.values()), _kv(kept), cut)]


def peer_block(rows) -> list:
    from collections import Counter
    mc = [e for e in rows if e.get("event") == "machine_task_closed_by_peer"]
    sk = Counter(e.get("reason") for e in rows if e.get("event") == "search_skipped" and e.get("reason") in ("human_task_open", "deferred_task_pending"))
    if not mc and not sk:
        return ["Machine tasks closed by a peer message: none in this log"]
    return ["Machine tasks closed by a peer message: %d (was: %s; why: %s) · prompt skips human_task_open %d, deferred_task_pending %d" % (
        len(mc), _kv(Counter(_word(e.get("was")) for e in mc)), _kv(Counter("none" if e.get("why") is None else _word(e.get("why")) for e in mc)),
        sk["human_task_open"], sk["deferred_task_pending"])]


def skip_block(rows) -> list:
    from collections import Counter
    sk = [e for e in rows if e.get("event") == "search_skipped"]
    if not sk:
        return ["Prompt skips (search_skipped): none in this log"]
    b = lambda v: "yes" if v is True else "no" if v is False else "-"
    c = Counter((_word(e.get("reason")), "-" if e.get("machine_kind") is None else _word(e.get("machine_kind")), b(e.get("is_meta"))) for e in sk)
    rows_ = [list(k) + [str(n)] for k, n in sorted(c.items(), key=lambda kv: (-kv[1], kv[0]))]
    return ["Prompt skips (search_skipped rows by reason, machine_kind, is_meta):"] + _table(["reason", "machine_kind", "is_meta", "rows"], rows_)


_KNOWN_EVENTS = {"search", "execution", "domain_shift", "learn_dispatched", "trace_sinked", "learn_deferred", "learn_deferred_lost", "learn_lost", "task_replaced",
                 "session_end_pending", "turn_dropped", "learn_skipped", "partial_trace_taken", "error", "native_crash_after_answer", "search_skipped",
                 "search_cache_hit", "search_cache_miss", "search_cache_store", "search_cache_store_failed", "context", "learn_retry", "learn_parked",
                 "rejection_detected", "declaration", "reaction_seen", "rejection_check", "upvote_check", "learn_requeued", "learn_expired", "action_trigger",
                 "turn_end", "session_end", "session_folder_removed", "session_folder_kept", "machine_task_closed_by_peer",
                 "user_message_check", "vote_row_shown", "show_receipt", "mod_parts", "compaction"} | set(_VOTE_EVENTS)


def midturn_block(rows) -> list:
    """what happens to words typed into a running turn (user_message_check, 8.4.21+): counts and closed words only, never the text"""
    from collections import Counter
    um = [e for e in rows if e.get("event") == "user_message_check"]
    if not um:
        return ["Texts typed or delivered mid-turn (user_message_check rows): none in this log"]
    kept = [e for e in um if e.get("kept") is True]
    tr = [e for e in kept if e.get("truncated") is True]
    rs = Counter("none" if e.get("reason") is None else _word(e.get("reason")) for e in um if e.get("kept") is not True)
    ok = Counter("none" if e.get("origin_kind") is None else _word(e.get("origin_kind")) for e in um)
    return ["Texts typed or delivered mid-turn (user_message_check rows): %d · by origin_kind: %s · kept %d (truncated %d, %d chars cut) · not kept %d by reason: %s" % (
        len(um), _kv(ok), len(kept), len(tr), sum(_int(e.get("truncated_chars")) or 0 for e in tr), sum(rs.values()), _kv(rs))]


def offer_block(rows) -> list:
    """vote offers (vote_row_shown, one per task: a reload can repeat the row) against the votes after them (vote_cast / vote_queued)"""
    from collections import Counter
    first, kinds = {}, Counter()
    for i, e in enumerate(rows):
        t = _sid(e.get("task_session_id"))
        if e.get("event") == "vote_row_shown" and t and t not in first:
            first[t] = (i, _sid(e.get("session_id")))
            kinds["%s/%s" % (_word(e.get("target_kind")), _word(e.get("target_state")))] += 1
    if not first:
        return ["Vote offers (vote_row_shown): none in this log"]
    votes = [(i, _sid(e.get("task_session_id")), _sid(e.get("session_id"))) for i, e in enumerate(rows) if e.get("event") in ("vote_cast", "vote_queued")]
    task = sess = 0
    for t, (i, sid) in first.items():
        if any(j > i and vt == t for j, vt, _ in votes):
            task += 1
        elif any(j > i and sid and vs == sid for j, _, vs in votes):
            sess += 1
    return ["Vote offers (vote_row_shown, one per task): %d (%s) · followed by a vote of the same task %d · of the same session only %d · by none %d" % (
        len(first), _kv(kinds), task, sess, len(first) - task - sess)]


def receipt_block(rows) -> list:
    """show receipts (8.4.25+, only while the server announces show_receipt). The rows carry no receipt id: one receipt = one enqueued, skipped or
    dropped row (sent / failed / dead are later rows of an enqueued receipt); rows are counted apart"""
    from collections import Counter
    sr = [e for e in rows if e.get("event") == "show_receipt"]
    if not sr:
        return ["Show receipts (show_receipt rows): none in this log"]
    rec = [e for e in sr if e.get("status") in ("enqueued", "skipped", "dropped")]
    fail = Counter(_word(e.get("reason")) if e.get("reason") is not None else _word(e.get("status")) for e in sr if e.get("status") in ("dead", "skipped", "dropped", "failed"))
    enq = [e for e in sr if e.get("status") == "enqueued"]
    ps = sum(1 for e in rows if _is_main_search(e) and ((_int(e.get("rendered_n")) or 0) > 0 or (e.get("rendered_n") is None and (_int(e.get("patterns_injected")) or 0) > 0)))
    acts = sum(1 for e in rows if e.get("event") == "action_trigger" and e.get("ok") is True and e.get("shown") is True)
    return ["Show receipts (one receipt = one enqueued, skipped or dropped row; the rows carry no receipt id): %d · by origin: %s · enqueued with lessons %d, with nothing shown %d" % (
                len(rec), _kv(Counter(_word(e.get("origin")) for e in rec)), sum(1 for e in enq if (_int(e.get("ids")) or 0) > 0), sum(1 for e in enq if e.get("nothing_shown") is True)),
            "  rows: %d by status: %s · with a failure word: %s" % (len(sr), _kv(Counter(_word(e.get("status")) for e in sr)), _kv(fail)),
            "  showings that need a receipt: prompt searches %d, action searches %d · no join by retrieval id: show_receipt rows and prompt search rows carry none, so 'with / without receipt' is not countable per showing" % (ps, acts)]


def shown_block(recs) -> list:
    """lessons shown per task (median, p90) and the share of tasks where nothing shown was counted used, next to 'at least one used':
    per plugin version (break lines between) and origin group; over countable tasks only"""
    head = ["era", "group", "tasks", "shown > 0", "at least one used", "nothing used", "shown median", "shown p90"]
    rows, prev, first = [], None, True
    for v in sorted({r["version"] for r in recs if r["countable"]}, key=_vkey):
        if not first and v != prev:
            ln = _break_line(prev, v)
            if ln:
                rows.append(ln)
        for g in GROUPS:
            ok = [r for r in recs if r["countable"] and r["version"] == v and r["group"] == g]
            if not ok:
                continue
            sh = [r for r in ok if r["shown"] > 0]
            one = sum(1 for r in sh if r["used"] >= 1)
            rows.append([_vlabel(v), g, str(len(ok)), str(len(sh)), _share(one, len(sh)), _share(len(sh) - one, len(sh))] + list(_med_p90([r["shown"] for r in ok])))
        prev, first = v, False
    if not rows:
        return ["Shown per task and nothing used: none in this log"]
    return ["Shown per task and nothing used (countable tasks; 'at least one used' + 'nothing used' = tasks with shown > 0; per version, never across a break):"] + _table(head, rows)


def unknown_events_line(entries) -> list:
    from collections import Counter
    c, bad, notdict = Counter(), 0, 0
    for e in entries:
        if not isinstance(e, dict):
            notdict += 1
            continue
        n = e.get("event")
        if isinstance(n, str) and n in _KNOWN_EVENTS:  # a list / dict event value is no key of a set
            continue
        if isinstance(n, str) and _EVENT_RE.match(n):
            c[n] += 1
        else:
            bad += 1
    out = ["rows not read by this tool: " + (_kv(c) if c else "none") + (" · rows without a plain event name %d" % bad if bad else "")]
    if notdict:
        out.append("rows that are not a JSON object (skipped): %d" % notdict)
    return out


def _row_eras(entries, recs, rows) -> dict:
    """id(row) -> era: its own version, else its task's, else its session's (first version in time order), else unknown"""
    by_t = {r["tsid"]: r["era"] for r in recs if r["tsid"]}
    sess = {}
    for e in rows:
        if _sid(e.get("session_id")) and _ver(e.get("plugin_version")):
            sess.setdefault(e["session_id"], _era(_ver(e["plugin_version"])))
    out = {}
    for e in entries:
        if not isinstance(e, dict):
            continue
        v = _ver(e.get("plugin_version"))
        t = _sid(e.get("task_session_id")) or _sid(e.get("stretch_task_session_id"))
        out[id(e)] = _era(v) if v else by_t.get(t) if t in by_t else sess.get(_sid(e.get("session_id")), (0,))
    return out


def _safe_int(s):
    """json parse_int: an integer of up to 18 digits, else NaN (never an int: counted as bad_value, and no int-string-limit ValueError)."""
    return int(s) if len(s) <= 18 else float("nan")


def _load_relevance_log(path, stats=None):
    """Read JSONL events; silent on missing/corrupt files. A line that cannot be parsed is skipped and counted in stats["bad_line"]."""
    import json as _json
    out = []
    if stats is None:
        stats = {}
    stats.setdefault("bad_line", 0)
    try:
        with open(path, encoding="utf-8", errors="replace") as fp:
            for line in fp:
                line = line.strip()
                if not line:
                    continue
                try:
                    row = _json.loads(line, parse_int=_safe_int)
                except (ValueError, RecursionError, OverflowError):  # JSONDecodeError is a ValueError
                    stats["bad_line"] += 1
                    continue
                if _depth_over(row):  # nesting deeper than 20 is not a log row
                    stats["bad_line"] += 1
                    continue
                out.append(row)
    except OSError:
        pass
    return out


def _resolve_relevance_path():
    """Project relevance log (.claude/data/logs/ace-relevance.jsonl) only (P-19)."""
    from pathlib import Path as _Path

    try:  # 8.1.0: the repo root's log (worktrees and subfolders share it)
        from ace_project_context import logs_dir
        p = _Path(logs_dir()) / "ace-relevance.jsonl"
    except Exception:
        p = _Path(".claude/data/logs/ace-relevance.jsonl")
    return p if p.exists() else None


_LOG_NAME = re.compile(r"ace-relevance(\.[0-9]{1,4})?\.jsonl\Z")  # the log and its rotated copies, never .prev.
_SKIP_DIRS = {"node_modules", ".git", "worktrees"}


def find_logs(roots, max_depth=7) -> list:
    """--all-logs: every ace-relevance.jsonl (and rotated ace-relevance.N.jsonl) at most max_depth directory levels below each root;
    node_modules, .git and directories named worktrees are not entered, links are not followed; sorted real paths, no duplicates"""
    import os
    found = set()
    for root in roots or []:
        try:
            root = os.path.abspath(os.path.expanduser(str(root)))
        except Exception:
            continue
        if not os.path.isdir(root):
            continue
        base = root.rstrip(os.sep).count(os.sep)
        for dp, dns, fns in os.walk(root, onerror=lambda e: None):
            depth = dp.rstrip(os.sep).count(os.sep) - base
            dns[:] = sorted(d for d in dns if d not in _SKIP_DIRS and depth < max_depth)
            for f in fns:
                if _LOG_NAME.match(f):
                    found.add(os.path.realpath(os.path.join(dp, f)))
    return sorted(found)


def project_of(path) -> tuple:
    """(project directory, label): the directory that contains .claude/data/logs, labelled by its last two path parts only"""
    import os
    d = os.path.dirname(os.path.abspath(str(path)))
    tail = os.sep + os.path.join(".claude", "data", "logs")
    proj = d[: -len(tail)] if d.endswith(tail) else d
    parts = [x for x in proj.split(os.sep) if x]
    home = os.path.basename(os.path.expanduser("~").rstrip(os.sep))
    if len(parts) >= 2 and home and parts[-2] == home:  # <home>/<project>: the user's name is not printed
        parts = parts[-1:]
    return proj, "/".join(parts[-2:]) or "/"


def _project_labels(paths) -> dict:
    """path -> label; two projects with the same last two parts get '#2', '#3' in path order (deterministic)"""
    by_proj, labels, used = {}, {}, {}
    for p in sorted(paths):
        proj, lab = project_of(p)
        if proj not in by_proj:
            n = used.get(lab, 0) + 1
            used[lab] = n
            by_proj[proj] = lab if n == 1 else "%s#%d" % (lab, n)
        labels[p] = by_proj[proj]
    return labels


def _log_paths(args):
    if args.logs:
        return list(args.logs)
    if args.all_logs:
        return find_logs(args.all_logs)
    p = _resolve_relevance_path()
    return [str(p)] if p else []


def _stations_main(args) -> int:
    """--mode stations (ace_stations.py): counts, closed words, server versions and ids only; any failure: a closed word and the error TYPE"""
    try:
        return _stations_run(args)
    except Exception as exc:  # noqa: BLE001  never a message text (it could hold a path)
        print("stations not possible (error class: %s)" % re.sub(r"[^A-Za-z0-9_]", "", type(exc).__name__)[:60])
        return 1


def _stations_run(args) -> int:
    import json as _json
    import os
    from datetime import datetime as _dt, timedelta as _td, timezone as _tz
    import ace_stations as st
    now = st.P(args.now) if args.now else _dt.now(_tz.utc)
    start = args.start or st.iso(now - _td(days=args.days))
    newer = (st.P(start) - _td(days=args.history_days)).timestamp()  # transcripts changed since N days before the window start (earlier occurrences)
    rows = []
    for lp in _log_paths(args):
        rows += [e for e in _load_relevance_log(lp) if isinstance(e, dict)]
    load = lambda f: _json.load(open(f, encoding="utf-8")) if f else None  # noqa: E731
    excl = [tuple(x.split(",", 1)) for x in args.exclude]
    versions = load(args.server_versions)
    dirs = args.transcripts or [st.project_dir_of(os.getcwd())]
    res = st.stations(rows, dirs, start, args.end, excl, causes=st.load_causes(args.causes) if args.causes else None,
                      stock=None if args.no_search else load(args.stock_cache), keyer=st.key_helper_keyer(args.key_helper) if args.key_helper else None,
                      versions=versions, newer_than=newer)
    out = st.result(res, st.timing(rows, start, args.end, excl, versions))
    out["window"] = {"start": start, "end": args.end or st.iso(now), "excludes": [list(x) for x in excl], "history_days": args.history_days,
                     "kind_a": bool(args.causes), "stock": bool(args.stock_cache) and not args.no_search, "key": bool(args.key_helper)}
    print(st.render(out, "window %s to %s%s; history: transcript files changed in the %d days before the window start (by the file time, not the row time); kind A %s; stock %s; step key %s" % (
        start, out["window"]["end"], "".join("; excluded %s to %s" % x for x in excl), args.history_days, "on" if args.causes else "off (no causes file)",
        "read" if out["window"]["stock"] else "not read", "helper" if args.key_helper else "not available (7 key_not_logged)"), args.history_days), end="")
    if args.json:
        try:  # 0600 always, never through a symbolic link
            fd = os.open(args.json, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0), 0o600)
        except OSError:
            print("json not written (refused: a link or not writable)")
            return 1
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w") as fh:
            _json.dump(out, fh, indent=1, sort_keys=True)
    return 0


def main(argv=None) -> int:
    """the CLI; the default (no option but --mode / --hours) reads the project log as before (the mod's /ace-insights and /ace-recap).
    --hours counts back from NOW (the clock of the machine), as before; nothing else reads the clock."""
    import argparse

    ap = argparse.ArgumentParser(description="ACE Insights / Recap CLI")
    ap.add_argument("--mode", choices=["recap", "text", "html", "stations"], default="recap")
    ap.add_argument("--hours", type=int, default=12)
    ap.add_argument("--split", nargs="+", default=None, metavar="ISO", help="print used per window, split at these ISO times (e.g. two)")
    ap.add_argument("--logs", nargs="+", default=None, help="read these jsonl files instead of the project log")
    ap.add_argument("--all-logs", nargs="+", default=None, metavar="ROOT", help="read every project log below these roots (at most 7 levels deep)")
    ap.add_argument("--sink-dir", default=None, metavar="DIR", help="read the trace sink's files (ace-trace-*.json) for the counts of sinked tasks")
    ap.add_argument("--days", type=int, default=7, help="stations: the window, counted back from now")
    ap.add_argument("--start", default=None, help="stations: the window's start (ISO), instead of --days")
    ap.add_argument("--end", default=None, help="stations: the window's end (ISO)")
    ap.add_argument("--now", default=None, help="stations: the run clock (ISO; default the machine's UTC clock)")
    ap.add_argument("--exclude", action="append", default=[], metavar="ISO,ISO", help="stations: a span left out of every count (repeatable)")
    ap.add_argument("--json", default=None, metavar="FILE", help="stations: also write the counts as JSON (0600)")
    ap.add_argument("--history-days", type=int, default=30, help="stations: read transcripts changed up to N days before the window start")
    ap.add_argument("--transcripts", nargs="+", default=None, metavar="DIR", help="stations: transcript project folders (default: the current project's)")
    ap.add_argument("--causes", default=None, metavar="FILE", help="stations: a LOCAL file of hand-made causes (kind A); without it kind B only. Its patterns run as given: a slow pattern is not made safe")
    ap.add_argument("--stock-cache", default=None, metavar="FILE", help="stations: a LOCAL cache of stock lessons per cause, written by a separate script")
    ap.add_argument("--no-search", action="store_true", help="stations: do not read the stock cache (kind A stock questions go to 7 stock_not_asked)")
    ap.add_argument("--key-helper", default=None, metavar="PROGRAM", help="stations: a LOCAL program printing the plugin's step key per call")
    ap.add_argument("--server-versions", default=None, metavar="FILE", help="stations: a LOCAL table [[from ISO, label], ...] of the server versions")
    args = ap.parse_args(argv)

    if args.mode == "stations":
        return _stations_main(args)
    if args.mode not in ("recap", "text"):
        # HTML mode is the existing path; users should run /ace-insights, not /ace-recap.
        print("[ACE] HTML mode is served by /ace-insights, not /ace-recap.")
        return 2
    if args.logs:
        paths = list(args.logs)
    elif args.all_logs:
        paths = find_logs(args.all_logs)
    else:
        p = _resolve_relevance_path()
        paths = [str(p)] if p else []
    if not paths:
        print("[ACE Recap] No ace-relevance.jsonl found.")
        return 0
    load_stats = {"bad_line": 0}
    labels = _project_labels(paths)
    events = []
    for lp in paths:
        for e in _load_relevance_log(lp, load_stats):
            if isinstance(e, dict):
                e["_ace_project"] = labels[lp]  # the reader's own tag (overwrites any such key of the row)
            events.append(e)
    sink = load_sink_dir(args.sink_dir) if args.sink_dir else None
    try:
        print(generate_text_report(events, hours=args.hours, splits=args.split, sink=sink))
    except Exception as exc:
        print("Relevance analysis not possible (error class: %s)" % re.sub(r"[^A-Za-z0-9_]", "", type(exc).__name__)[:60])
    if sink is not None:
        print("sink dir: %d trace files, %d unreadable%s" % (sink["files"], sink["unreadable"], " (directory not readable)" if sink["dir_missing"] else ""))
    if len(paths) > 1:
        print("logs read: %d files of %d projects" % (len(paths), len(set(labels.values()))))
    if load_stats["bad_line"]:
        print("bad_line %d (log lines that could not be read, skipped)" % load_stats["bad_line"])
    return 0


if __name__ == "__main__":
    import sys as _sys
    _sys.exit(main())
