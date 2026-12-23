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
    """Duplicates of one execution (same task / run) that disagree: the one with the MAX used count wins (an unknown count loses); a tie goes to the larger shown count, then the later row."""
    if old is None:
        return new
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
    fresh = lambda: {"partial": False, "deferred": False, "execs": [], "search": None, "exec": None, "real": False, "out": set(), "sidx": None, "eidx": None, "tmin": None}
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
    units: Dict[Any, dict] = {}  # subagent / named-agent runs
    sub_skip, sub_out, perm = Counter(), Counter(), Counter()

    def unit(e, i):
        k = _sid(e.get("task_session_id")) or _sid(e.get("agent_id")) or "~%d" % i  # a resumed subagent keeps its agent_id but has one task id per run
        u = units.setdefault((_sid(e.get("session_id")), k), {"start": None, "exec": None, "tmin": None, "out": set(), "idx": None, "agents": set(), "sid": _sid(e.get("session_id"))})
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
        by_task_sess[_sid((t_["search"] or t_["exec"]).get("session_id"))].append(k_)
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
        last_task = {"time": tm.strftime("%Y-%m-%dT%H:%M:%SZ") if tm else "unbekannt", "tools": _int(ex.get("tools_executed")),
                     "used": _used_of(ex), "shown": _int(ex.get("patterns_used_count")), "source": _label(ex.get("used_source") or "none"),
                     "success": ex.get("success") if isinstance(ex.get("success"), bool) else None, "learning_sent": ex.get("learning_sent") is True,
                     "outcome": last["cls"]}
    sub["outcomes_unlinked"] = sub_unlinked
    return {"domain_shift": _domain_stats(rows), "last_task": last_task, "main": main, "sub": sub, "search": search, "outcomes": dict(outcomes), "outcomes_unlinked": unlinked, "permission": dict(perm), "windows": windows, "no_timestamp": no_ts}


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
    return "%d/%d (%.1f%%)" % (a, b, 100.0 * a / b) if b else "%d/0 (n/a)" % a


_WHAT_CHANGED = [
    "What changed (log definition breaks the reader must respect; rows carry no plugin version, so a window is set by install date, not by row):",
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


def relevance_report(entries: List[Dict[str, Any]], splits=None) -> str:
    """Plain text of the 8.4.x relevance sections for already-windowed rows; counts only, no thresholds. Never raises:
    on an unexpected error one line with the class name only is returned (no message, no text from the log)."""
    try:
        return _relevance_report_body(entries, splits)
    except Exception as exc:
        return "Relevanz-Analyse nicht möglich (Fehlerklasse: %s)" % re.sub(r"[^A-Za-z0-9_]", "", type(exc).__name__)[:60]


def _relevance_report_body(entries: List[Dict[str, Any]], splits=None) -> str:
    d = analyze_relevance(entries, splits=splits)
    m, s, q, o = d["main"], d["sub"], d["search"], d["outcomes"]
    n = m["tasks"]
    learned = o.get("dispatched", 0) + o.get("sinked", 0)
    loss = sorted(((c, k) for k, c in o.items() if k not in ("dispatched", "sinked")), key=lambda x: (-x[0], x[1]))
    known = m["with_exec"] - m["used_unknown"]
    head = ("Brachten die Suchergebnisse etwas? USED %s der Hauptaufgaben mit Ausführungszeile · über alle Hauptaufgaben %s · "
            "ohne Ausführungszeile: %d von %d Hauptaufgaben, nicht im Anteil · Subagenten: USED %s der Ausführungen, über alle %d Einheiten (Start oder Ausführung) %s · "
            "Lernergebnis %s, größter Verlust: %s") % (
        _share(m["used_tasks"], known), _share(m["used_tasks"], n), m["no_execution"], n,
        _share(s["used_tasks"], s["executions"] - s["used_unknown"]), s["starts"], _share(s["used_tasks"], s["starts"]),
        _share(learned, n), ("%s (%d)" % (loss[0][1], loss[0][0])) if loss else "keiner")
    if m["partial_tasks"]:
        head += " · %s" % _partial_text(m)
    if m["deferred_tasks"]:
        head += " · %s" % _deferred_text(m)
    if n < 30:
        head += " · TOO SMALL (%d Aufgaben, unter 30)" % n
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
           "  Berechtigungs-Traces: sinked %d, lost %d, skipped %d (permission gate, not a task's learning)" % (
               d["permission"].get("sinked", 0), d["permission"].get("lost", 0), d["permission"].get("skipped", 0)), ""]
    # 8.4.24: rows carry plugin_version; one count line, only when a row has it (older rows have none)
    # a value is printed only when it is a strict N.N.N; anything else (and versions past the first 10) counts as 'other'
    pv, other = {}, 0
    for e in entries:
        v = e.get("plugin_version")
        if v is None:
            continue
        if isinstance(v, str) and re.fullmatch(r"[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}", v):
            pv[v] = pv.get(v, 0) + 1
        else:
            other += 1
    top = sorted(pv.items())[:10]
    other += sum(c for _, c in sorted(pv.items())[10:])
    if top or other:
        out.insert(-1, "rows by plugin_version: " + ", ".join(["%s %d" % kv for kv in top] + (["other %d" % other] if other else [])))
    return "\n".join(out + _WHAT_CHANGED)


# v6.5.0 Item #11: CLI entry for /ace-recap (text-mode digest).
# Keeps the big HTML report path untouched; recap is a separate render mode.
def _is_main_search(e):
    """A main prompt search: UserPromptSubmit of the main agent, no cache hit (8.1.0 audit)."""
    return (e.get("event") == "search" and e.get("hook") == "UserPromptSubmit" and (e.get("agent_type") or "main") == "main"
            and e.get("cache_hit") is not True and e.get("engine") != "cache")


def generate_text_report(entries, hours: int = 12, splits=None) -> str:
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
    out = ["[ACE Recap] Last %dh: Tasks: %d · Main searches: %d" % (hours, len(tasks), len(searches))]
    out.append(relevance_report(recent, splits=splits))
    try:
        last = analyze_relevance(recent)["last_task"]
    except Exception:
        last = None
    if last:  # counts and labels only: no prompt text
        ok = last["success"]
        out.append("Last task: %s · tools executed %s · outcome %s" % (last["time"], last["tools"] if last["tools"] is not None else "unbekannt", last["outcome"]))
        out.append("  used %s/%s (%s) · Ergebnis %s · learning %s" % (last["used"] if last["used"] is not None else 0, last["shown"] or 0, last["source"],
                   "unbekannt" if ok is None else "erfolgreich" if ok else "fehlgeschlagen", "sent" if last["learning_sent"] else "NOT sent"))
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
    return "\n".join(out)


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


if __name__ == "__main__":
    import argparse
    import sys as _sys

    ap = argparse.ArgumentParser(description="ACE Insights / Recap CLI")
    ap.add_argument("--mode", choices=["recap", "text", "html"], default="recap")
    ap.add_argument("--hours", type=int, default=12)
    ap.add_argument("--split", nargs="+", default=None, metavar="ISO", help="print used per window, split at these ISO times (e.g. two)")
    ap.add_argument("--logs", nargs="+", default=None, help="read these jsonl files instead of the project log")
    args = ap.parse_args()

    load_stats = {"bad_line": 0}
    if args.logs:
        events = [e for lp in args.logs for e in _load_relevance_log(lp, load_stats)]
        path = args.logs[0]
    else:
        path = _resolve_relevance_path()
        if not path:
            print("[ACE Recap] No ace-relevance.jsonl found.")
            _sys.exit(0)
        events = _load_relevance_log(path, load_stats)

    if args.mode in ("recap", "text"):
        try:
            print(generate_text_report(events, hours=args.hours, splits=args.split))
        except Exception as exc:
            print("Relevanz-Analyse nicht möglich (Fehlerklasse: %s)" % re.sub(r"[^A-Za-z0-9_]", "", type(exc).__name__)[:60])
        if load_stats["bad_line"]:
            print("bad_line %d (log lines that could not be read, skipped)" % load_stats["bad_line"])
    else:
        # HTML mode is the existing path; users should run /ace-insights, not /ace-recap.
        print("[ACE] HTML mode is served by /ace-insights, not /ace-recap.")
        _sys.exit(2)
