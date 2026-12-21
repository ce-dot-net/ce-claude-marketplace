#!/usr/bin/env python3
"""
ACE Insights Analyzer - Session-level analysis of ACE relevance data.

Analyzes .claude/data/logs/ace-relevance.jsonl to provide per-session
insights about how helpful ACE patterns were during Claude tasks.

Functions:
    analyze_sessions()      - Group events by session, build per-session summaries
    calculate_helpfulness() - Correlate patterns with task success
    get_top_patterns()      - Find most-used pattern IDs
    calculate_trends()      - Compare current vs previous period
    format_insights_report() - Human-readable report string
"""

import re
from collections import defaultdict
from datetime import datetime, timezone, timedelta
from typing import Any, Dict, List, Optional


def _agg_success(vals) -> Optional[bool]:
    """8.4.16: False if any value is False; True if at least one is True and none False; None (unknown) when all are null/missing."""
    vals = [v for v in vals if v is True or v is False]
    return None if not vals else all(vals)


def _rate(rows) -> tuple:
    """(success %, known count, unknown count): rows with no success (null/missing) leave the denominator."""
    known = [r for r in rows if r.get("success") is True or r.get("success") is False]
    ok = sum(1 for r in known if r["success"])
    # no known outcome (empty cohort or all unknown) -> None (n/a), never 0%: no rate, no delta
    return ((ok / len(known) * 100) if known else None), len(known), len(rows) - len(known)


def _pct(v) -> str:
    return "n/a" if v is None else f"{v}%"


def _r1(v):
    return None if v is None else round(v, 1)


def _format_duration(seconds: int) -> str:
    """Format a duration in seconds into a human-readable string.

    - < 60s: "< 1m"
    - < 3600s (1 hour): "14m 0s"
    - < 86400s (1 day): "2h 15m"
    - >= 86400s: "3d 5h"
    """
    if seconds <= 0:
        return "< 1m"
    if seconds < 3600:
        return f"{seconds // 60}m {seconds % 60}s"
    if seconds < 86400:
        hours = seconds // 3600
        mins = (seconds % 3600) // 60
        return f"{hours}h {mins}m"
    days = seconds // 86400
    hours = (seconds % 86400) // 3600
    return f"{days}d {hours}h"


def _parse_timestamp(ts_str: str) -> datetime:
    """Parse ISO-8601 timestamp string to datetime (UTC)."""
    # Handle Z suffix
    if ts_str.endswith("Z"):
        ts_str = ts_str[:-1] + "+00:00"
    return datetime.fromisoformat(ts_str).astimezone(timezone.utc)


def deduplicate_events(
    entries: List[Dict[str, Any]], window_seconds: int = 30
) -> tuple:
    """
    Remove near-duplicate execution events.

    Near-duplicates: same session_id, within window_seconds, same tools_executed.
    Search and domain_shift events are never deduplicated.

    Returns:
        Tuple of (cleaned_list, duplicate_count)
    """
    if not entries:
        return [], 0

    # Sort by timestamp first
    sorted_entries = sorted(entries, key=lambda e: e.get("timestamp", ""))

    cleaned: List[Dict[str, Any]] = []
    dup_count = 0

    for entry in sorted_entries:
        if entry.get("event") != "execution":
            cleaned.append(entry)
            continue

        # Check if this is a duplicate of a recent execution
        is_dup = False
        sid = entry.get("session_id", "")
        tools = entry.get("tools_executed", -1)
        ts_str = entry.get("timestamp", "")

        if ts_str:
            try:
                ts = _parse_timestamp(ts_str)
            except (ValueError, TypeError):
                cleaned.append(entry)
                continue

            # Walk backwards through cleaned to find recent executions
            for prev in reversed(cleaned):
                if prev.get("event") != "execution":
                    continue
                if prev.get("session_id", "") != sid:
                    continue
                prev_ts_str = prev.get("timestamp", "")
                if not prev_ts_str:
                    continue
                try:
                    prev_ts = _parse_timestamp(prev_ts_str)
                except (ValueError, TypeError):
                    continue
                gap = abs((ts - prev_ts).total_seconds())
                if gap > window_seconds:
                    break  # Too far apart, stop checking
                if prev.get("tools_executed", -2) == tools:
                    is_dup = True
                    break

        if is_dup:
            dup_count += 1
        else:
            cleaned.append(entry)

    return cleaned, dup_count


def extract_pattern_names(entries: List[Dict[str, Any]]) -> Dict[str, str]:
    """
    Build mapping: pattern_id -> "domain / section" from search events.

    First occurrence wins when the same pattern_id appears in multiple searches.

    Returns:
        Dict mapping pattern_id to human-readable name string.
    """
    names: Dict[str, str] = {}

    for entry in entries:
        if entry.get("event") != "search":
            continue
        for pat in entry.get("top_patterns", []):
            pid = pat.get("id")
            if not pid or pid in names:
                continue
            domain = pat.get("domain", "unknown")
            section = pat.get("section", "unknown")
            names[pid] = f"{domain} / {section}"

    return names


def split_into_tasks(
    entries: List[Dict[str, Any]], gap_minutes: int = 30
) -> dict:
    """
    Split events into logical tasks based on time gaps.

    A logical task is a cluster of events where consecutive events are
    within gap_minutes of each other.

    Returns:
        Dict with tasks, total_tasks, search_only_count, duplicates_removed
    """
    if not entries:
        return {
            "tasks": [],
            "total_tasks": 0,
            "search_only_count": 0,
            "duplicates_removed": 0,
        }

    # Step 1: Deduplicate
    cleaned, dup_count = deduplicate_events(entries)

    if not cleaned:
        return {
            "tasks": [],
            "total_tasks": 0,
            "search_only_count": 0,
            "duplicates_removed": dup_count,
        }

    # Step 2: Sort by timestamp
    def _ts_key(e):
        ts = e.get("timestamp", "")
        try:
            return _parse_timestamp(ts) if ts else datetime.min.replace(tzinfo=timezone.utc)
        except (ValueError, TypeError):
            return datetime.min.replace(tzinfo=timezone.utc)

    sorted_entries = sorted(cleaned, key=_ts_key)

    # Step 3: Walk entries, split into clusters by time gap
    gap_seconds = gap_minutes * 60
    clusters: List[List[Dict[str, Any]]] = []
    current_cluster: List[Dict[str, Any]] = [sorted_entries[0]]

    for i in range(1, len(sorted_entries)):
        prev_ts = _ts_key(sorted_entries[i - 1])
        curr_ts = _ts_key(sorted_entries[i])
        gap = (curr_ts - prev_ts).total_seconds()

        if gap > gap_seconds:
            clusters.append(current_cluster)
            current_cluster = [sorted_entries[i]]
        else:
            current_cluster.append(sorted_entries[i])

    clusters.append(current_cluster)

    # Step 4: Build task dicts per cluster
    tasks = []
    search_only_count = 0
    task_id = 0

    # Build pattern names once
    pattern_names = extract_pattern_names(cleaned)

    for cluster in clusters:
        searches = [e for e in cluster if e.get("event") == "search"]
        executions = [e for e in cluster if e.get("event") == "execution"]

        has_execution = len(executions) > 0

        if not has_execution:
            search_only_count += 1
            continue

        task_id += 1

        # User prompt from first search
        user_prompt = ""
        for s in searches:
            p = s.get("user_prompt", "")
            if p:
                user_prompt = p
                break

        # Aggregate patterns
        patterns_injected = sum(s.get("patterns_injected", 0) for s in searches)
        patterns_used = sum(e.get("patterns_used_count", 0) for e in executions)

        # Collect pattern_ids
        all_pattern_ids = []
        for e in executions:
            all_pattern_ids.extend(e.get("pattern_ids", []))

        # Resolve pattern names for this task
        task_pattern_names = {}
        for pid in all_pattern_ids:
            if pid and pid not in task_pattern_names:
                task_pattern_names[pid] = pattern_names.get(pid, pid)

        # Domains from searches
        domains = set()
        for s in searches:
            for d in s.get("domains", []):
                domains.add(d)

        # Tools executed
        tools_executed = sum(e.get("tools_executed", 0) for e in executions)

        # Success: False if any execution failed
        success = _agg_success(e.get("success") for e in executions)  # 8.4.16: null = unknown, not a failure

        # Agent type: first non-main
        agent_type = "main"
        for e in cluster:
            at = e.get("agent_type")
            if at and at != "main":
                agent_type = at
                break
        if agent_type == "main":
            for e in cluster:
                at = e.get("agent_type")
                if at:
                    agent_type = at
                    break

        # Duration from first to last event
        timestamps = []
        for e in cluster:
            ts = e.get("timestamp")
            if ts:
                try:
                    timestamps.append(_parse_timestamp(ts))
                except (ValueError, TypeError):
                    pass
        timestamps.sort()
        duration = int((timestamps[-1] - timestamps[0]).total_seconds()) if len(timestamps) >= 2 else 0
        start_time = timestamps[0].isoformat().replace("+00:00", "Z") if timestamps else None

        # Average confidence from searches
        confidences = [s.get("avg_confidence", 0) for s in searches if s.get("avg_confidence")]
        avg_confidence = sum(confidences) / len(confidences) if confidences else 0

        tasks.append({
            "task_id": task_id,
            "user_prompt": user_prompt,
            "start_time": start_time,
            "duration_seconds": duration,
            "agent_type": agent_type,
            "patterns_injected": patterns_injected,
            "patterns_used": patterns_used,
            "pattern_ids": list(set(all_pattern_ids)),
            "pattern_names": task_pattern_names,
            "domains": sorted(domains),
            "tools_executed": tools_executed,
            "success": success,
            "avg_confidence": round(avg_confidence, 3),
            "searches": len(searches),
            "executions": len(executions),
        })

    return {
        "tasks": tasks,
        "total_tasks": len(tasks) + search_only_count,
        "search_only_count": search_only_count,
        "duplicates_removed": dup_count,
    }



def extract_task_data_for_evaluation(
    entries: List[Dict[str, Any]],
    hours: int = 24,
) -> dict:
    """
    Enrich split_into_tasks() output with per-task pattern details.

    Produces a JSON-serializable dict intended for LLM evaluation of
    how helpful ACE patterns were during each task.

    Args:
        entries: List of JSONL log entries (dicts).
        hours: Time window label included in metadata.

    Returns:
        Dict with metadata, tasks (each enriched with pattern_details),
        search_only_count, top_patterns, and trends.
    """
    generated_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")

    if not entries:
        return {
            "metadata": {
                "generated_at": generated_at,
                "hours": hours,
                "total_entries": 0,
                "duplicates_removed": 0,
            },
            "tasks": [],
            "search_only_count": 0,
            "top_patterns": [],
            "trends": calculate_trends(entries),
        }

    # Step 1: Get tasks from split_into_tasks
    task_data = split_into_tasks(entries)
    tasks = task_data["tasks"]
    dup_count = task_data["duplicates_removed"]

    # Step 2: Deduplicate + sort entries (same logic as split_into_tasks)
    cleaned, _ = deduplicate_events(entries)

    def _ts_key(e):
        ts = e.get("timestamp", "")
        try:
            return _parse_timestamp(ts) if ts else datetime.min.replace(tzinfo=timezone.utc)
        except (ValueError, TypeError):
            return datetime.min.replace(tzinfo=timezone.utc)

    sorted_entries = sorted(cleaned, key=_ts_key)

    # Step 3: Build pattern name mapping
    pattern_names = extract_pattern_names(entries)

    # Step 4: For each task, find search events in time window and extract pattern_details
    for task in tasks:
        start_str = task.get("start_time")
        duration = task.get("duration_seconds", 0)

        if not start_str:
            task["pattern_details"] = []
            continue

        try:
            task_start = _parse_timestamp(start_str)
        except (ValueError, TypeError):
            task["pattern_details"] = []
            continue

        task_end = task_start + timedelta(seconds=max(duration, 0))

        # Collect search events within this task's time window
        # Use a generous window: from task_start to task_end
        # (search events precede or overlap with executions)
        task_searches = []
        for e in sorted_entries:
            if e.get("event") != "search":
                continue
            ts_str = e.get("timestamp", "")
            if not ts_str:
                continue
            try:
                ets = _parse_timestamp(ts_str)
            except (ValueError, TypeError):
                continue
            # Include search events within [start - 1min buffer, end + 1min buffer]
            if task_start - timedelta(minutes=1) <= ets <= task_end + timedelta(minutes=1):
                task_searches.append(e)

        # Step 5: Extract and deduplicate pattern details by ID
        seen_patterns: Dict[str, Dict[str, Any]] = {}
        for s in task_searches:
            for pat in s.get("top_patterns", []):
                pid = pat.get("id")
                if not pid:
                    continue
                conf = pat.get("confidence", 0)
                if pid not in seen_patterns or conf > seen_patterns[pid].get("confidence", 0):
                    entry: Dict[str, Any] = {
                        "id": pid,
                        "name": pattern_names.get(pid, pid),
                        "confidence": conf,
                        "domain": pat.get("domain", "unknown"),
                        "section": pat.get("section", "unknown"),
                        "helpful_votes": pat.get("helpful", 0),
                        "harmful_votes": pat.get("harmful", 0),
                    }
                    # v15 reward-model fields — present when logged by ace_relevance_logger
                    # v7.1.5+; absent on older log entries (graceful: omit rather than crash).
                    if "cumulative_v15_reward" in pat:
                        entry["cumulative_v15_reward"] = pat["cumulative_v15_reward"]
                    if "isAtRisk" in pat:
                        entry["isAtRisk"] = pat["isAtRisk"]
                    seen_patterns[pid] = entry

        task["pattern_details"] = list(seen_patterns.values())

    return {
        "metadata": {
            "generated_at": generated_at,
            "hours": hours,
            "total_entries": len(entries),
            "duplicates_removed": dup_count,
        },
        "tasks": tasks,
        "search_only_count": task_data["search_only_count"],
        "top_patterns": get_top_patterns(entries),
        "trends": calculate_trends(entries),
    }


_AGENT_PALETTE = ["#58a6ff", "#bc8cff", "#3fb950", "#f59e0b", "#e879f9", "#22d3ee", "#f97316"]


def _agent_badge_html(agent: str) -> str:
    """Render a colored badge for an agent_type. `main` uses a neutral style."""
    if not agent or agent == "main":
        return '<span class="agent-badge agent-main">main</span>'
    import hashlib
    idx = int(hashlib.md5(agent.encode("utf-8")).hexdigest(), 16) % len(_AGENT_PALETTE)
    color = _AGENT_PALETTE[idx]
    safe = _html_escape(agent)
    return (
        f'<span class="agent-badge" style="background:{color}22;'
        f'color:{color};border:1px solid {color}55">{safe}</span>'
    )


def _empty_tasks_message(total_entries: int, search_only_count: int) -> str:
    """Produce a diagnostic empty-state string for the Tasks section."""
    if total_entries == 0:
        return '<div class="empty">No relevance metrics logged yet in this window.</div>'
    if search_only_count > 0:
        return (
            f'<div class="empty"><strong>{total_entries} log entries found '
            f'({search_only_count} search-only clusters) but zero completed tasks.</strong> '
            f'The Stop hook that writes <code>event: execution</code> entries may be '
            f'failing silently. Run <code>/ace-doctor</code> to check.</div>'
        )
    return (
        f'<div class="empty">{total_entries} log entries found but no complete tasks '
        f'could be assembled in this window.</div>'
    )


def generate_evaluated_html(
    task_data: dict,
    evaluations: dict,
    hours: int = 24,
) -> str:
    """
    Generate a self-contained HTML report with LLM-evaluated helpfulness.

    Args:
        task_data: Output from extract_task_data_for_evaluation().
        evaluations: Claude's evaluation dict with per-task helpfulness
                     and overall summary. May be None.
        hours: Time window label for the report header.

    Returns:
        Self-contained HTML string with inline CSS, dark theme.
    """
    # Normalize evaluations
    if evaluations is None:
        evaluations = {"evaluations": [], "overall_helpfulness_pct": 0, "overall_summary": ""}

    evals_list = evaluations.get("evaluations", [])
    overall_pct = evaluations.get("overall_helpfulness_pct", 0)
    overall_summary = _html_escape(evaluations.get("overall_summary", ""))

    # Build eval lookup: task_id -> eval dict
    eval_by_id: Dict[int, dict] = {}
    for ev in evals_list:
        tid = ev.get("task_id")
        if tid is not None:
            eval_by_id[tid] = ev

    # Tasks and metadata
    tasks = task_data.get("tasks", [])
    metadata = task_data.get("metadata", {})
    top_patterns = task_data.get("top_patterns", [])
    total_tasks = len(tasks)
    search_only_count = task_data.get("search_only_count", 0)
    total_entries = metadata.get("total_entries", 0)
    generated = metadata.get("generated_at", datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))

    # Sort tasks newest first by start_time
    def _sort_key(t):
        st = t.get("start_time", "")
        try:
            return _parse_timestamp(st) if st else datetime.min.replace(tzinfo=timezone.utc)
        except (ValueError, TypeError):
            return datetime.min.replace(tzinfo=timezone.utc)

    tasks_sorted = sorted(tasks, key=_sort_key, reverse=True)

    # Per-agent aggregates (v6.4.4)
    from collections import defaultdict
    agent_stats: Dict[str, Dict[str, float]] = defaultdict(
        lambda: {"tasks": 0, "help_sum": 0.0, "help_count": 0, "tools": 0}
    )
    for t in tasks_sorted:
        at = t.get("agent_type") or "main"
        s = agent_stats[at]
        s["tasks"] += 1
        s["tools"] += t.get("tools_executed", 0)
        ev = eval_by_id.get(t.get("task_id"))
        if ev is not None:
            s["help_sum"] += ev.get("helpfulness_pct", 0)
            s["help_count"] += 1

    # Render per-agent table only when there's more than one agent
    # (always show if any subagent ran, even once)
    non_main_agents = [a for a in agent_stats if a != "main"]
    if agent_stats and (len(agent_stats) > 1 or non_main_agents):
        agent_rows_html = ""
        for agent, s in sorted(
            agent_stats.items(), key=lambda kv: (-kv[1]["tasks"], kv[0])
        ):
            badge = _agent_badge_html(agent)
            if s["help_count"]:
                avg = round(s["help_sum"] / s["help_count"])
                warn = ' <span class="warn">⚠</span>' if avg < 50 else ""
                help_cell = f"{avg}%{warn}"
            else:
                help_cell = "&mdash;"
            agent_rows_html += (
                f"<tr><td>{badge}</td><td>{int(s['tasks'])}</td>"
                f"<td>{help_cell}</td><td>{int(s['tools'])}</td></tr>"
            )
        agent_section_html = (
            '<h2>By Agent</h2>'
            '<div class="agent-table-card"><table class="agent-table">'
            '<thead><tr><th>Agent</th><th>Tasks</th>'
            '<th>Helpfulness</th><th>Tools</th></tr></thead>'
            f'<tbody>{agent_rows_html}</tbody></table></div>'
        )
    else:
        agent_section_html = ""

    # Overall helpfulness color
    if overall_pct > 70:
        overall_color = "#10b981"
    elif overall_pct >= 40:
        overall_color = "#f59e0b"
    else:
        overall_color = "#ef4444"

    # Build task cards
    task_cards_html = ""
    for t in tasks_sorted:
        tid = t.get("task_id")
        prompt = _html_escape(t.get("user_prompt", "Unnamed task"))[:120]
        if not prompt:
            prompt = "Unnamed task"
        success = t.get("success")
        success_class = "status-ok" if success else ("status-fail" if success is False else "status-pending")
        success_text = "SUCCESS" if success else ("FAIL" if success is False else "UNKNOWN")
        dur = t.get("duration_seconds", 0)
        dur_str = _format_duration(dur)
        te = t.get("tools_executed", 0)
        domains = t.get("domains", [])
        domain_tags = " ".join(
            f'<span class="domain-tag">{_html_escape(d)}</span>' for d in domains
        )
        pattern_details = t.get("pattern_details", [])
        pattern_tags = ""
        for pd in pattern_details[:5]:
            pname = _html_escape(pd.get("name", pd.get("id", "unknown")))
            conf = pd.get("confidence", 0)
            pattern_tags += f'<span class="pattern-tag">{pname} ({conf:.0%})</span> '
        if len(pattern_details) > 5:
            pattern_tags += f'<span class="pattern-tag">+{len(pattern_details) - 5} more</span>'

        # Helpfulness evaluation
        ev = eval_by_id.get(tid)
        if ev is not None:
            help_pct = ev.get("helpfulness_pct", 0)
            reasoning = _html_escape(ev.get("reasoning", ""))
            if help_pct > 70:
                help_color = "#10b981"
                help_class = "help-green"
            elif help_pct >= 40:
                help_color = "#f59e0b"
                help_class = "help-yellow"
            else:
                help_color = "#ef4444"
                help_class = "help-red"
            help_bar = f"""
            <div class="help-bar-section">
              <div class="help-bar-label {help_class}">{help_pct}%</div>
              <div class="help-bar-track"><div class="help-bar-fill {help_class}" style="width:{min(help_pct, 100)}%;background:{help_color}"></div></div>
            </div>
            <div class="eval-reasoning">{reasoning}</div>
            """
        else:
            help_bar = '<div class="not-evaluated">Not evaluated</div>'

        agent_badge = _agent_badge_html(t.get("agent_type") or "main")
        task_cards_html += f"""
        <div class="task-card">
          <div class="task-header">
            <span class="task-prompt">{prompt}</span>
            {agent_badge}
            <span class="task-duration">({dur_str})</span>
          </div>
          <div class="task-badges">
            <span class="session-status {success_class}">{success_text}</span>
            <span class="task-tools">{te} tools</span>
          </div>
          {help_bar}
          <div class="task-details">
            {f'<div class="task-domains">{domain_tags}</div>' if domain_tags else ""}
            {f'<div class="task-patterns">{pattern_tags}</div>' if pattern_tags else ""}
          </div>
        </div>"""

    # Top patterns bar chart
    top_patterns_rows = ""
    if top_patterns:
        max_usage = top_patterns[0].get("usage_count", 1) if top_patterns else 1
        for p in top_patterns[:10]:
            pct = int(p.get("usage_count", 0) / max_usage * 100) if max_usage else 0
            name = _html_escape(p.get("pattern_name", p.get("pattern_id", "unknown"))[:30])
            count = p.get("usage_count", 0)
            sessions = p.get("sessions", 0)
            top_patterns_rows += f"""
            <div class="bar-row">
              <span class="bar-label">{name}</span>
              <div class="bar-track"><div class="bar-fill" style="width:{pct}%;background:#6366f1"></div></div>
              <span class="bar-value">{count}x</span>
              <span class="bar-sessions">{sessions}s</span>
            </div>"""
    else:
        top_patterns_rows = '<div class="empty">No pattern usage data yet</div>'

    return f"""<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>ACE Insights — LLM-Evaluated Report</title>
  <style>
    * {{ box-sizing: border-box; margin: 0; padding: 0; }}
    body {{ font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #0d1117; color: #c9d1d9; line-height: 1.6; padding: 48px 24px; }}
    .container {{ max-width: 800px; margin: 0 auto; }}
    h1 {{ font-size: 28px; font-weight: 700; color: #f0f6fc; margin-bottom: 8px; }}
    h2 {{ font-size: 18px; font-weight: 600; color: #f0f6fc; margin-top: 40px; margin-bottom: 16px; }}
    .subtitle {{ color: #8b949e; font-size: 14px; margin-bottom: 32px; }}

    .summary-card {{ background: #161b22; border: 1px solid #30363d; border-radius: 12px; padding: 24px; margin-bottom: 32px; text-align: center; }}
    .overall-pct {{ font-size: 56px; font-weight: 700; }}
    .overall-label {{ font-size: 14px; color: #8b949e; margin-top: 4px; }}
    .overall-summary {{ font-size: 14px; color: #c9d1d9; margin-top: 12px; padding: 12px 16px; background: #0d1117; border-radius: 8px; }}

    .stats-row {{ display: flex; gap: 16px; margin-bottom: 32px; flex-wrap: wrap; }}
    .stat {{ background: #161b22; border: 1px solid #30363d; border-radius: 8px; padding: 16px; text-align: center; flex: 1; min-width: 100px; }}
    .stat-value {{ font-size: 24px; font-weight: 700; color: #f0f6fc; }}
    .stat-label {{ font-size: 11px; color: #8b949e; text-transform: uppercase; letter-spacing: 0.5px; }}

    .task-card {{ background: #161b22; border: 1px solid #30363d; border-radius: 8px; padding: 16px; margin-bottom: 12px; }}
    .task-header {{ display: flex; align-items: baseline; gap: 8px; margin-bottom: 8px; }}
    .task-prompt {{ font-size: 15px; font-weight: 600; color: #f0f6fc; }}
    .task-duration {{ font-size: 12px; color: #8b949e; }}
    .task-badges {{ display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }}
    .task-tools {{ font-size: 12px; color: #8b949e; }}
    .task-details {{ font-size: 12px; color: #8b949e; margin-top: 8px; }}
    .task-domains {{ margin-bottom: 4px; display: flex; flex-wrap: wrap; gap: 4px; }}
    .task-patterns {{ display: flex; flex-wrap: wrap; gap: 4px; }}

    .session-status {{ font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 4px; text-transform: uppercase; }}
    .status-ok {{ background: #1a3a2a; color: #3fb950; }}
    .status-fail {{ background: #3d1f1f; color: #f85149; }}
    .status-pending {{ background: #1c2333; color: #8b949e; }}

    .domain-tag {{ display: inline-block; font-size: 11px; padding: 2px 8px; background: #1c2333; color: #58a6ff; border-radius: 4px; }}
    .pattern-tag {{ display: inline-block; font-size: 11px; padding: 2px 8px; background: #1c1d2e; color: #bc8cff; border-radius: 4px; }}

    .help-bar-section {{ display: flex; align-items: center; gap: 12px; margin-bottom: 6px; }}
    .help-bar-label {{ font-size: 14px; font-weight: 700; min-width: 42px; }}
    .help-bar-track {{ flex: 1; height: 8px; background: #21262d; border-radius: 4px; }}
    .help-bar-fill {{ height: 100%; border-radius: 4px; transition: width 0.3s ease; }}
    .help-green {{ color: #10b981; }}
    .help-yellow {{ color: #f59e0b; }}
    .help-red {{ color: #ef4444; }}
    .eval-reasoning {{ font-size: 13px; color: #8b949e; font-style: italic; margin-bottom: 8px; }}
    .not-evaluated {{ font-size: 13px; color: #6e7681; font-style: italic; margin-bottom: 8px; }}

    .chart-card {{ background: #161b22; border: 1px solid #30363d; border-radius: 8px; padding: 20px; margin-bottom: 24px; }}
    .chart-title {{ font-size: 12px; font-weight: 600; color: #8b949e; text-transform: uppercase; margin-bottom: 16px; }}
    .bar-row {{ display: flex; align-items: center; margin-bottom: 8px; }}
    .bar-label {{ width: 180px; font-size: 11px; font-family: monospace; color: #c9d1d9; flex-shrink: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }}
    .bar-track {{ flex: 1; height: 8px; background: #21262d; border-radius: 4px; margin: 0 12px; }}
    .bar-fill {{ height: 100%; border-radius: 4px; transition: width 0.3s ease; }}
    .bar-value {{ width: 32px; font-size: 12px; font-weight: 600; color: #c9d1d9; text-align: right; }}
    .bar-sessions {{ width: 32px; font-size: 11px; color: #8b949e; text-align: right; }}

    .empty {{ color: #6e7681; font-size: 13px; padding: 12px 0; }}
    .empty code {{ background: #21262d; padding: 1px 6px; border-radius: 3px; font-family: monospace; font-size: 12px; color: #c9d1d9; }}
    .agent-badge {{ display: inline-block; font-size: 11px; padding: 2px 8px; border-radius: 4px; font-weight: 600; line-height: 1.4; }}
    .agent-main {{ background: #21262d; color: #8b949e; }}
    .agent-table-card {{ background: #161b22; border: 1px solid #30363d; border-radius: 8px; padding: 8px 16px; margin-bottom: 24px; }}
    .agent-table {{ width: 100%; border-collapse: collapse; font-size: 13px; }}
    .agent-table th {{ text-align: left; color: #8b949e; font-weight: 600; padding: 10px 12px; border-bottom: 1px solid #30363d; text-transform: uppercase; font-size: 11px; letter-spacing: 0.5px; }}
    .agent-table td {{ padding: 10px 12px; border-bottom: 1px solid #21262d; color: #c9d1d9; }}
    .agent-table tr:last-child td {{ border-bottom: none; }}
    .warn {{ color: #f59e0b; font-size: 14px; }}
    .footer {{ margin-top: 48px; padding-top: 24px; border-top: 1px solid #30363d; font-size: 12px; color: #6e7681; text-align: center; }}
  </style>
</head>
<body>
<div class="container">
  <h1>ACE Insights &mdash; LLM-Evaluated Report</h1>
  <div class="subtitle">Per-task helpfulness evaluation &middot; Last {hours} hours</div>

  <div class="summary-card">
    <div class="overall-pct" style="color:{overall_color}">{overall_pct}%</div>
    <div class="overall-label">Overall Helpfulness</div>
    {f'<div class="overall-summary">{overall_summary}</div>' if overall_summary else ""}
  </div>

  <div class="stats-row">
    <div class="stat"><div class="stat-value">{total_tasks}</div><div class="stat-label">Tasks</div></div>
    <div class="stat"><div class="stat-value">{overall_pct}%</div><div class="stat-label">Helpfulness</div></div>
  </div>

  {agent_section_html}

  <h2>Tasks</h2>
  {task_cards_html if task_cards_html else _empty_tasks_message(total_entries, search_only_count)}

  <h2>Top Patterns</h2>
  <div class="chart-card">
    <div class="chart-title">Most-Used Patterns (usage count &middot; sessions)</div>
    {top_patterns_rows}
  </div>

  <div class="footer">
    ACE Insights &mdash; LLM-Evaluated Report &middot; Generated {_html_escape(generated)} &middot; {hours}h window
  </div>
</div>
</body>
</html>"""

def compute_ace_engagement(tasks: List[Dict]) -> dict:
    """Compute ACE engagement metrics from logical tasks.

    Args:
        tasks: List of task dicts as returned by split_into_tasks()["tasks"].
               Each task has: searches, patterns_injected, avg_confidence,
               domains, success.

    Returns:
        Dict with aggregate engagement metrics:
          total_tasks, ace_assisted_tasks, ace_coverage_pct,
          avg_confidence, avg_patterns_per_task, avg_domains_per_task,
          ace_success_rate, overall_success_rate
    """
    if not tasks:
        return {
            "total_tasks": 0,
            "ace_assisted_tasks": 0,
            "ace_coverage_pct": 0,
            "avg_confidence": 0,
            "avg_patterns_per_task": 0,
            "avg_domains_per_task": 0,
            "ace_success_rate": None,  # n/a: no known outcome
            "overall_success_rate": None,
        }

    total = len(tasks)
    ace_tasks = [t for t in tasks if t.get("searches", 0) > 0]
    ace_count = len(ace_tasks)

    coverage_pct = round(ace_count / total * 100, 1) if total else 0

    if ace_count:
        avg_confidence = round(
            sum(t.get("avg_confidence", 0) for t in ace_tasks) / ace_count, 1
        )
        avg_patterns = round(
            sum(t.get("patterns_injected", 0) for t in ace_tasks) / ace_count, 1
        )
        avg_domains = round(
            sum(len(t.get("domains", [])) for t in ace_tasks) / ace_count, 1
        )
        ace_success_rate = _r1(_rate(ace_tasks)[0])  # 8.4.16: unknown tasks leave the denominator
    else:
        avg_confidence = 0
        avg_patterns = 0
        avg_domains = 0
        ace_success_rate = None

    overall_rate = _r1(_rate(tasks)[0])

    return {
        "total_tasks": total,
        "ace_assisted_tasks": ace_count,
        "ace_coverage_pct": coverage_pct,
        "avg_confidence": avg_confidence,
        "avg_patterns_per_task": avg_patterns,
        "avg_domains_per_task": avg_domains,
        "ace_success_rate": ace_success_rate,
        "overall_success_rate": overall_rate,
    }


def analyze_sessions(entries: List[Dict[str, Any]], hours: int = 24) -> dict:
    """
    Group log entries by session_id and return per-session summaries.

    Args:
        entries: List of JSONL log entries (dicts)
        hours: Time window in hours (unused for grouping, entries are pre-filtered)

    Returns:
        Dict with 'sessions' list, 'total_sessions', 'active_sessions'
    """
    if not entries:
        return {"sessions": [], "total_sessions": 0, "active_sessions": 0}

    # Group entries by session_id
    sessions_map: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for entry in entries:
        sid = entry.get("session_id", "unknown")
        sessions_map[sid].append(entry)

    sessions = []
    active_count = 0

    for sid, events in sessions_map.items():
        # Parse timestamps for duration
        timestamps = []
        for e in events:
            ts = e.get("timestamp")
            if ts:
                try:
                    timestamps.append(_parse_timestamp(ts))
                except (ValueError, TypeError):
                    pass

        timestamps.sort()
        start_time = timestamps[0].isoformat().replace("+00:00", "Z") if timestamps else None
        end_time = timestamps[-1].isoformat().replace("+00:00", "Z") if timestamps else None
        duration = int((timestamps[-1] - timestamps[0]).total_seconds()) if len(timestamps) >= 2 else 0

        # Collect search metrics
        searches = [e for e in events if e.get("event") == "search"]
        domain_shifts = [e for e in events if e.get("event") == "domain_shift"]
        executions = [e for e in events if e.get("event") == "execution"]

        # Patterns injected = sum across all searches
        patterns_injected = sum(e.get("patterns_injected", 0) for e in searches)

        # User prompts: deduplicated, truncated
        seen_prompts = []
        for s in searches:
            prompt = s.get("user_prompt", "")
            if prompt:
                truncated = prompt[:200]
                if truncated not in seen_prompts:
                    seen_prompts.append(truncated)

        # Domains: merge from search domains + domain_shift to_domain
        domains = set()
        for s in searches:
            for d in s.get("domains", []):
                domains.add(d)
        for ds in domain_shifts:
            to_d = ds.get("to_domain")
            if to_d:
                domains.add(to_d)

        # Detect agent_type from any event in this session
        agent_type = "main"
        for e in events:
            at = e.get("agent_type")
            if at and at != "main":
                agent_type = at
                break
        # Fallback: check all events for any agent_type
        if agent_type == "main":
            for e in events:
                at = e.get("agent_type")
                if at:
                    agent_type = at
                    break

        # Execution metrics (aggregate across ALL executions in the session)
        has_execution = len(executions) > 0
        if has_execution:
            active_count += 1
            patterns_used = sum(e.get("patterns_used_count", 0) for e in executions)
            tools_executed = sum(e.get("tools_executed", 0) for e in executions)
            # Session failed if ANY execution failed
            success = _agg_success(e.get("success") for e in executions)  # 8.4.16: null = unknown, not a failure
            learning_sent = any(e.get("learning_sent", False) for e in executions)
        else:
            patterns_used = 0
            tools_executed = 0
            success = None
            learning_sent = False

        sessions.append({
            "session_id": sid,
            "agent_type": agent_type,
            "start_time": start_time,
            "end_time": end_time,
            "duration_seconds": duration,
            "searches": len(searches),
            "patterns_injected": patterns_injected,
            "patterns_used": patterns_used,
            "domain_shifts": len(domain_shifts),
            "domains": sorted(domains),
            "tools_executed": tools_executed,
            "success": success,
            "learning_sent": learning_sent,
            "user_prompts": seen_prompts,
        })

    # Sort sessions by start_time
    sessions.sort(key=lambda s: s.get("start_time") or "")

    return {
        "sessions": sessions,
        "total_sessions": len(sessions),
        "active_sessions": active_count,
    }


def calculate_helpfulness(entries: List[Dict[str, Any]]) -> dict:
    """
    Correlate patterns with task success.

    A "task" is an execution event. Tasks "with patterns" have patterns_used_count > 0.

    Returns:
        Dict with tasks_with_patterns, tasks_without_patterns,
        success_rate_with_patterns, success_rate_without_patterns,
        pattern_advantage, avg_patterns_per_task, avg_confidence
    """
    executions = [e for e in entries if e.get("event") == "execution"]
    searches = [e for e in entries if e.get("event") == "search"]

    if not executions:
        return {
            "tasks_with_patterns": 0,
            "tasks_without_patterns": 0,
            "success_rate_with_patterns": None,  # n/a: no known outcome
            "success_rate_without_patterns": None,
            "pattern_advantage": None,
            "avg_patterns_per_task": 0,
            "avg_confidence": 0,
        }

    with_patterns = [e for e in executions if e.get("patterns_used_count", 0) > 0]
    without_patterns = [e for e in executions if e.get("patterns_used_count", 0) == 0]

    # 8.4.16: an execution without success is unknown: it leaves the rate's denominator and is counted apart
    rate_with, known_with, unk_with = _rate(with_patterns)
    rate_without, known_without, unk_without = _rate(without_patterns)

    if rate_with is None or rate_without is None:
        advantage = None  # one side has no known outcome: no advantage, no comparison
    else:
        advantage = rate_with - rate_without

    # Average patterns per task (only tasks with patterns)
    avg_patterns = (
        sum(e.get("patterns_used_count", 0) for e in with_patterns) / len(with_patterns)
        if with_patterns else 0
    )

    # Average confidence from search events
    confidences = [s.get("avg_confidence", 0) for s in searches if s.get("avg_confidence")]
    avg_conf = sum(confidences) / len(confidences) if confidences else 0

    return {
        "tasks_with_patterns": len(with_patterns),
        "tasks_without_patterns": len(without_patterns),
        "success_unknown": unk_with + unk_without,
        "success_rate_with_patterns": _r1(rate_with),
        "success_rate_without_patterns": _r1(rate_without),
        "pattern_advantage": _r1(advantage),
        "avg_patterns_per_task": round(avg_patterns, 1),
        "avg_confidence": round(avg_conf, 3),
    }


def get_top_patterns(entries: List[Dict[str, Any]], limit: int = 10) -> list:
    """
    Find most-used pattern IDs across all execution events.

    Returns:
        List of dicts with pattern_id, pattern_name, usage_count, sessions
    """
    executions = [e for e in entries if e.get("event") == "execution"]

    pattern_usage: Dict[str, Dict[str, Any]] = defaultdict(
        lambda: {"usage_count": 0, "session_ids": set()}
    )

    for ex in executions:
        sid = ex.get("session_id", "unknown")
        for pid in ex.get("pattern_ids", []):
            if pid:
                pattern_usage[pid]["usage_count"] += 1
                pattern_usage[pid]["session_ids"].add(sid)

    if not pattern_usage:
        return []

    # Build pattern name mapping from search events
    names = extract_pattern_names(entries)

    result = [
        {
            "pattern_id": pid,
            "pattern_name": names.get(pid, pid),
            "usage_count": data["usage_count"],
            "sessions": len(data["session_ids"]),
        }
        for pid, data in pattern_usage.items()
    ]

    result.sort(key=lambda x: x["usage_count"], reverse=True)
    return result[:limit]


def calculate_trends(
    entries: List[Dict[str, Any]],
    current_hours: int = 24,
    previous_hours: int = 24,
    reference_time: Optional[datetime] = None,
) -> dict:
    """
    Compare current period vs previous period.

    Current period: now - current_hours to now
    Previous period: now - current_hours - previous_hours to now - current_hours

    Returns:
        Dict with current_period, previous_period, changes
    """
    now = reference_time or datetime.now(timezone.utc)
    current_start = now - timedelta(hours=current_hours)
    previous_start = current_start - timedelta(hours=previous_hours)

    current_entries = []
    previous_entries = []

    for entry in entries:
        ts_str = entry.get("timestamp")
        if not ts_str:
            continue
        try:
            ts = _parse_timestamp(ts_str)
        except (ValueError, TypeError):
            continue

        if ts >= current_start:
            current_entries.append(entry)
        elif ts >= previous_start:
            previous_entries.append(entry)

    def _period_stats(period_entries):
        searches = [e for e in period_entries if e.get("event") == "search"]
        executions = [e for e in period_entries if e.get("event") == "execution"]
        success_rate, _known, success_unknown = _rate(executions)  # 8.4.16: unknown leaves the denominator
        patterns_injected = sum(e.get("patterns_injected", 0) for e in searches)

        return {
            "searches": len(searches),
            "tasks": len(executions),
            "success_rate": _r1(success_rate),
            "success_unknown": success_unknown,
            "patterns_injected": patterns_injected,
        }

    current = _period_stats(current_entries)
    previous = _period_stats(previous_entries)

    def _calc_change(curr_val, prev_val, is_rate=False):
        if is_rate:
            # For rates (percentage points), 0% is valid data
            # Only N/A if both periods had no tasks (both 0)
            if not previous_entries and not current_entries:
                return "N/A"
            if curr_val is None or prev_val is None:
                return "N/A"  # a period without a known outcome has no rate to compare
            diff = curr_val - prev_val
            sign = "+" if diff >= 0 else ""
            return f"{sign}{diff:.1f}pp"
        else:
            if prev_val == 0 and curr_val == 0:
                return "N/A"
            if prev_val == 0:
                return "N/A"
            pct = ((curr_val - prev_val) / prev_val) * 100
            sign = "+" if pct >= 0 else ""
            return f"{sign}{pct:.1f}%"

    changes = {
        "searches": _calc_change(current["searches"], previous["searches"]),
        "tasks": _calc_change(current["tasks"], previous["tasks"]),
        "success_rate": _calc_change(current["success_rate"], previous["success_rate"], is_rate=True),
        "patterns_injected": _calc_change(current["patterns_injected"], previous["patterns_injected"]),
    }

    return {
        "current_period": current,
        "previous_period": previous,
        "changes": changes,
    }


def format_insights_report(
    sessions: dict,
    helpfulness: dict,
    top_patterns: list,
    trends: dict,
) -> str:
    """
    Format all analysis data into a human-readable report string.

    Args:
        sessions: Output from analyze_sessions()
        helpfulness: Output from calculate_helpfulness()
        top_patterns: Output from get_top_patterns()
        trends: Output from calculate_trends()

    Returns:
        Multi-line formatted report string
    """
    lines = []
    lines.append("ACE Insights Report")
    lines.append("=" * 40)
    lines.append("")

    # Session summary
    total = sessions.get("total_sessions", 0)
    active = sessions.get("active_sessions", 0)

    if total == 0:
        lines.append("Sessions: No data available")
    else:
        lines.append(f"Sessions: {total} total, {active} active (with task execution)")
        lines.append("")

        for s in sessions.get("sessions", []):
            status = "OK" if s.get("success") else ("FAIL" if s.get("success") is False else "---")
            duration = s.get("duration_seconds", 0)
            dur_str = _format_duration(duration)
            prompts = ", ".join(s.get("user_prompts", [])[:2])
            if len(s.get("user_prompts", [])) > 2:
                prompts += "..."

            agent = s.get("agent_type", "main")
            agent_tag = f" [{agent}]" if agent != "main" else ""
            lines.append(f"  [{status}]{agent_tag} {s['session_id'][:12]}... ({dur_str})")
            if prompts:
                lines.append(f"         Task: {prompts}")
            lines.append(
                f"         Patterns: {s.get('patterns_injected', 0)} injected, "
                f"{s.get('patterns_used', 0)} used | "
                f"Tools: {s.get('tools_executed', 0)} | "
                f"Domains: {', '.join(s.get('domains', []))}"
            )

    lines.append("")

    # Helpfulness
    lines.append("Pattern Helpfulness")
    lines.append("-" * 40)

    tasks_with = helpfulness.get("tasks_with_patterns", 0)
    tasks_without = helpfulness.get("tasks_without_patterns", 0)

    if tasks_with == 0 and tasks_without == 0:
        lines.append("  No task execution data available")
    else:
        rate_with = helpfulness.get("success_rate_with_patterns")
        rate_without = helpfulness.get("success_rate_without_patterns")
        advantage = helpfulness.get("pattern_advantage")

        lines.append(f"  Tasks with patterns:    {tasks_with} (success: {_pct(rate_with)})")
        lines.append(f"  Tasks without patterns: {tasks_without} (success: {_pct(rate_without)})")
        lines.append("  Pattern advantage:      " + ("n/a" if advantage is None else f"{'+' if advantage >= 0 else ''}{advantage}pp"))
        lines.append(f"  Avg patterns/task:      {helpfulness.get('avg_patterns_per_task', 0)}")
        lines.append(f"  Avg confidence:         {helpfulness.get('avg_confidence', 0):.1%}")

    lines.append("")

    # Top patterns
    lines.append("Top Patterns")
    lines.append("-" * 40)

    if not top_patterns:
        lines.append("  No pattern usage data available")
    else:
        for i, p in enumerate(top_patterns[:10], 1):
            lines.append(
                f"  {i}. {p['pattern_id']} "
                f"(used {p['usage_count']}x across {p['sessions']} session{'s' if p['sessions'] != 1 else ''})"
            )

    lines.append("")

    # Trends
    lines.append("Trends (current vs previous period)")
    lines.append("-" * 40)

    curr = trends.get("current_period", {})
    changes = trends.get("changes", {})

    for metric in ("searches", "tasks", "success_rate", "patterns_injected"):
        val = curr.get(metric, None if metric == "success_rate" else 0)  # 8.4.16: a missing success rate is unknown, not 0
        change = changes.get(metric, "N/A")
        label = metric.replace("_", " ").title()

        if change == "N/A":
            indicator = ""
        elif change.startswith("+"):
            indicator = " ^"
        elif change.startswith("-"):
            indicator = " v"
        else:
            indicator = ""

        unit = "%" if metric == "success_rate" else ""
        lines.append(f"  {label}: {'n/a' if val is None else str(val) + unit} ({change}){indicator}")

    lines.append("")
    return "\n".join(lines)


def _html_escape(text: str) -> str:
    """Escape HTML special characters."""
    return (
        str(text)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )


def _format_insights_html_v2(
    helpfulness: dict,
    top_patterns: list,
    trends: dict,
    raw_entries: List[Dict[str, Any]],
    hours: int = 24,
) -> str:
    """Render the v2 task-based HTML layout."""
    task_data = split_into_tasks(raw_entries)
    pattern_names = extract_pattern_names(raw_entries)
    tasks = task_data["tasks"]
    total_tasks = task_data["total_tasks"]
    search_only = task_data["search_only_count"]
    dups_removed = task_data["duplicates_removed"]

    # Compute ACE engagement metrics at TASK level
    engagement = compute_ace_engagement(tasks)
    # Average confidence from task data (for top-level stat)
    task_confs = [t.get("avg_confidence", 0) for t in tasks if t.get("avg_confidence")]
    avg_conf = sum(task_confs) / len(task_confs) if task_confs else 0
    # Total patterns injected across all tasks
    total_injected = sum(t.get("patterns_injected", 0) for t in tasks)
    curr = trends.get("current_period", {})
    prev = trends.get("previous_period", {})
    changes = trends.get("changes", {})

    # Count successes/failures
    task_count = len(tasks)
    _sr = _rate(tasks)[0]  # 8.4.16: unknown tasks leave the denominator; all unknown -> n/a
    success_rate = "n/a" if _sr is None else f"{round(_sr)}%"

    # Build daily breakdown
    daily_data: Dict[str, Dict[str, Any]] = {}
    for t in tasks:
        start = t.get("start_time", "")
        if start:
            try:
                dt = _parse_timestamp(start)
                day_key = dt.strftime("%b %d")
            except (ValueError, TypeError):
                continue
        else:
            continue
        if day_key not in daily_data:
            daily_data[day_key] = {"tasks": 0, "success": 0, "fail": 0, "unknown": 0, "patterns": 0, "sort_key": dt.date()}
        daily_data[day_key]["tasks"] += 1
        if t.get("success") is True:
            daily_data[day_key]["success"] += 1
        elif t.get("success") is False:
            daily_data[day_key]["fail"] += 1
        else:
            daily_data[day_key]["unknown"] += 1
        daily_data[day_key]["patterns"] += t.get("patterns_injected", 0)

    # Sort daily data newest first
    daily_sorted = sorted(daily_data.items(), key=lambda x: x[1]["sort_key"], reverse=True)

    daily_rows = ""
    for day, d in daily_sorted:
        day_rate = round(d["success"] / (d["success"] + d["fail"]) * 100) if d["success"] + d["fail"] else None
        day_txt = "n/a" if day_rate is None else f"{day_rate}%"
        bar_pct = 0 if day_rate is None else min(day_rate, 100)
        bar_color = "#9ca3af" if day_rate is None else ("#22c55e" if day_rate >= 80 else ("#eab308" if day_rate >= 50 else "#ef4444"))  # unknown: grey, not a red 0%
        daily_rows += f"""
        <div class="daily-row">
          <span class="daily-date">{day}</span>
          <span class="daily-tasks">{d['tasks']} task{"s" if d['tasks'] != 1 else ""}</span>
          <div class="daily-bar-track"><div class="daily-bar-fill" style="width:{bar_pct}%;background:{bar_color}"></div></div>
          <span class="daily-rate">{day_txt}</span>
          <span class="daily-patterns">{d['patterns']} pat</span>
        </div>"""

    # Build task cards (newest first)
    tasks_reversed = list(reversed(tasks))
    task_cards = ""
    for t in tasks_reversed:
        tid = t["task_id"]
        prompt = _html_escape(t.get("user_prompt", "Unnamed task"))[:120]
        if not prompt:
            prompt = "Unnamed task"
        dur = t.get("duration_seconds", 0)
        dur_str = _format_duration(dur)
        success = t.get("success")
        success_class = "status-ok" if success else ("status-fail" if success is False else "status-pending")
        success_text = "SUCCESS" if success else ("FAIL" if success is False else "UNKNOWN")
        agent = _html_escape(t.get("agent_type", "main"))
        agent_badge = f'<span class="agent-badge agent-{agent}">{agent}</span>' if agent != "main" else ""

        pi = t.get("patterns_injected", 0)
        pu = t.get("patterns_used", 0)
        te = t.get("tools_executed", 0)
        conf = t.get("avg_confidence", 0)
        domains = ", ".join(_html_escape(d) for d in t.get("domains", []))

        # Pattern names
        pnames = t.get("pattern_names", {})
        pattern_tags = ""
        for pid, name in list(pnames.items())[:5]:
            pattern_tags += f'<span class="pattern-tag">{_html_escape(name)}</span> '
        if len(pnames) > 5:
            pattern_tags += f'<span class="pattern-tag">+{len(pnames)-5} more</span>'

        # Start time
        start = t.get("start_time", "")
        if start:
            try:
                dt = _parse_timestamp(start)
                time_str = dt.strftime("%b %d, %H:%M")
            except (ValueError, TypeError):
                time_str = ""
        else:
            time_str = ""

        task_cards += f"""
        <div class="task-card">
          <div class="task-header">
            <span class="task-prompt">{prompt}</span>
            <span class="task-duration">({dur_str})</span>
          </div>
          <div class="task-badges">
            <span class="session-status {success_class}">{success_text}</span>
            {agent_badge}
            <span class="task-time">{time_str}</span>
          </div>
          <div class="task-flow">
            ACE injected {pi} patterns ({conf:.0%} confidence) &rarr;
            {pu} patterns used &rarr; {te} tools executed &rarr;
            {"Success" if success else ("Failed" if success is False else "Unknown")}
          </div>
          <div class="task-details">
            {f'<div class="task-domains">Domains: {domains}</div>' if domains else ''}
            <div class="task-patterns">Patterns: {pattern_tags if pattern_tags else "none"}</div>
          </div>
        </div>"""

    # Engagement indicator based on coverage
    eng_coverage = engagement["ace_coverage_pct"]
    if eng_coverage >= 70:
        eng_class = "adv-positive"
    elif eng_coverage >= 40:
        eng_class = "adv-neutral"
    else:
        eng_class = "adv-negative"

    # Top patterns rows with names
    top_patterns_rows = ""
    if top_patterns:
        max_usage = top_patterns[0]["usage_count"] if top_patterns else 1
        for i, p in enumerate(top_patterns[:10], 1):
            pct = int(p["usage_count"] / max_usage * 100) if max_usage else 0
            name = _html_escape(p.get("pattern_name", p["pattern_id"])[:30])
            top_patterns_rows += f"""
            <div class="bar-row">
              <span class="bar-label">{name}</span>
              <div class="bar-track"><div class="bar-fill" style="width:{pct}%;background:#6366f1"></div></div>
              <span class="bar-value">{p['usage_count']}x</span>
              <span class="bar-sessions">{p['sessions']}s</span>
            </div>"""
    else:
        top_patterns_rows = '<div class="empty">No pattern usage data yet</div>'

    # Trend indicator helper
    def _trend_indicator(change_str):
        if change_str == "N/A":
            return '<span class="trend-na">N/A</span>'
        elif change_str.startswith("+"):
            return f'<span class="trend-up">{_html_escape(change_str)}</span>'
        elif change_str.startswith("-"):
            return f'<span class="trend-down">{_html_escape(change_str)}</span>'
        return f'<span>{_html_escape(change_str)}</span>'

    # Search-only note
    search_note = ""
    if search_only > 0:
        search_note = f'<div class="search-only-note">{search_only} search{"es" if search_only != 1 else ""} had no follow-up task completion</div>'

    generated = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")

    return f"""<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>ACE Insights</title>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
  <style>
    * {{ box-sizing: border-box; margin: 0; padding: 0; }}
    body {{ font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif; background: #f8fafc; color: #334155; line-height: 1.65; padding: 48px 24px; }}
    .container {{ max-width: 800px; margin: 0 auto; }}
    h1 {{ font-size: 32px; font-weight: 700; color: #0f172a; margin-bottom: 8px; }}
    h2 {{ font-size: 20px; font-weight: 600; color: #0f172a; margin-top: 48px; margin-bottom: 16px; }}
    .subtitle {{ color: #64748b; font-size: 15px; margin-bottom: 32px; }}
    .stats-row {{ display: flex; gap: 24px; margin-bottom: 40px; padding: 20px 0; border-top: 1px solid #e2e8f0; border-bottom: 1px solid #e2e8f0; flex-wrap: wrap; }}
    .stat {{ text-align: center; flex: 1; min-width: 100px; }}
    .stat-value {{ font-size: 28px; font-weight: 700; color: #0f172a; }}
    .stat-label {{ font-size: 11px; color: #64748b; text-transform: uppercase; letter-spacing: 0.5px; }}

    .advantage-card {{ border-radius: 12px; padding: 20px 24px; margin-bottom: 32px; text-align: center; }}
    .adv-positive {{ background: linear-gradient(135deg, #f0fdf4 0%, #dcfce7 100%); border: 1px solid #22c55e; }}
    .adv-negative {{ background: linear-gradient(135deg, #fef2f2 0%, #fecaca 100%); border: 1px solid #ef4444; }}
    .adv-neutral {{ background: linear-gradient(135deg, #fefce8 0%, #fef9c3 100%); border: 1px solid #eab308; }}
    .advantage-value {{ font-size: 36px; font-weight: 700; }}
    .adv-positive .advantage-value {{ color: #16a34a; }}
    .adv-negative .advantage-value {{ color: #dc2626; }}
    .adv-neutral .advantage-value {{ color: #ca8a04; }}
    .advantage-label {{ font-size: 13px; color: #64748b; margin-top: 4px; }}

    .helpfulness-grid {{ display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 32px; }}
    .help-card {{ background: white; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px; }}
    .help-card-title {{ font-size: 12px; font-weight: 600; color: #64748b; text-transform: uppercase; margin-bottom: 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
    .help-card-value {{ font-size: 24px; font-weight: 700; color: #0f172a; }}
    .help-card-sub {{ font-size: 12px; color: #94a3b8; }}

    .task-card {{ background: white; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px; margin-bottom: 12px; }}
    .task-header {{ display: flex; align-items: baseline; gap: 8px; margin-bottom: 8px; }}
    .task-prompt {{ font-size: 15px; font-weight: 600; color: #0f172a; }}
    .task-duration {{ font-size: 12px; color: #94a3b8; }}
    .task-badges {{ display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }}
    .task-time {{ font-size: 12px; color: #94a3b8; margin-left: auto; }}
    .task-flow {{ font-size: 13px; color: #475569; margin-bottom: 8px; padding: 8px 12px; background: #f8fafc; border-radius: 6px; }}
    .task-details {{ font-size: 12px; color: #64748b; }}
    .task-domains {{ margin-bottom: 4px; }}
    .task-patterns {{ display: flex; flex-wrap: wrap; gap: 4px; }}
    .pattern-tag {{ display: inline-block; font-size: 11px; padding: 2px 8px; background: #ede9fe; color: #7c3aed; border-radius: 4px; }}

    .session-status {{ font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 4px; text-transform: uppercase; }}
    .status-ok {{ background: #dcfce7; color: #16a34a; }}
    .status-fail {{ background: #fecaca; color: #dc2626; }}
    .status-pending {{ background: #f1f5f9; color: #94a3b8; }}
    .agent-badge {{ font-size: 10px; font-weight: 700; padding: 2px 6px; border-radius: 4px; text-transform: uppercase; letter-spacing: 0.5px; }}
    .agent-main {{ background: #f1f5f9; color: #64748b; }}
    .agent-tdd {{ background: #ede9fe; color: #7c3aed; }}
    .agent-coder {{ background: #dbeafe; color: #2563eb; }}
    .agent-refactorer {{ background: #fef3c7; color: #d97706; }}
    .agent-researcher {{ background: #d1fae5; color: #059669; }}

    .search-only-note {{ background: #fffbeb; border: 1px solid #fcd34d; border-radius: 8px; padding: 12px 16px; margin-bottom: 16px; font-size: 13px; color: #92400e; }}

    .daily-card {{ background: white; border: 1px solid #e2e8f0; border-radius: 8px; padding: 20px; margin-bottom: 24px; }}
    .daily-row {{ display: flex; align-items: center; margin-bottom: 8px; gap: 12px; }}
    .daily-date {{ width: 60px; font-size: 13px; font-weight: 600; color: #334155; }}
    .daily-tasks {{ width: 70px; font-size: 12px; color: #64748b; }}
    .daily-bar-track {{ flex: 1; height: 8px; background: #f1f5f9; border-radius: 4px; }}
    .daily-bar-fill {{ height: 100%; border-radius: 4px; transition: width 0.3s ease; }}
    .daily-rate {{ width: 40px; font-size: 12px; font-weight: 600; color: #475569; text-align: right; }}
    .daily-patterns {{ width: 50px; font-size: 11px; color: #94a3b8; text-align: right; }}

    .chart-card {{ background: white; border: 1px solid #e2e8f0; border-radius: 8px; padding: 20px; margin-bottom: 24px; }}
    .chart-title {{ font-size: 12px; font-weight: 600; color: #64748b; text-transform: uppercase; margin-bottom: 16px; }}
    .bar-row {{ display: flex; align-items: center; margin-bottom: 8px; }}
    .bar-label {{ width: 180px; font-size: 11px; font-family: monospace; color: #475569; flex-shrink: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }}
    .bar-track {{ flex: 1; height: 8px; background: #f1f5f9; border-radius: 4px; margin: 0 12px; }}
    .bar-fill {{ height: 100%; border-radius: 4px; transition: width 0.3s ease; }}
    .bar-value {{ width: 32px; font-size: 12px; font-weight: 600; color: #475569; text-align: right; }}
    .bar-sessions {{ width: 32px; font-size: 11px; color: #94a3b8; text-align: right; }}

    .trends-grid {{ display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 32px; }}
    .trend-card {{ background: white; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px; }}
    .trend-label {{ font-size: 12px; font-weight: 600; color: #64748b; text-transform: uppercase; margin-bottom: 8px; }}
    .trend-values {{ display: flex; align-items: baseline; gap: 12px; }}
    .trend-current {{ font-size: 24px; font-weight: 700; color: #0f172a; }}
    .trend-change {{ font-size: 13px; font-weight: 600; }}
    .trend-up {{ color: #16a34a; }}
    .trend-down {{ color: #dc2626; }}
    .trend-na {{ color: #94a3b8; }}
    .trend-prev {{ font-size: 11px; color: #94a3b8; }}

    .empty {{ color: #94a3b8; font-size: 13px; padding: 12px 0; }}
    .footer {{ margin-top: 48px; padding-top: 24px; border-top: 1px solid #e2e8f0; font-size: 12px; color: #94a3b8; text-align: center; }}
  </style>
</head>
<body>
<div class="container">
  <h1>ACE Insights</h1>
  <div class="subtitle">Task-level helpfulness analysis &middot; Last {hours} hours &middot; Generated {generated}</div>

  <div class="stats-row">
    <div class="stat"><div class="stat-value">{task_count}</div><div class="stat-label">Tasks</div></div>
    <div class="stat"><div class="stat-value">{success_rate}</div><div class="stat-label">Success Rate</div></div>
    <div class="stat"><div class="stat-value">{total_injected}</div><div class="stat-label">Patterns Injected</div></div>
    <div class="stat"><div class="stat-value">{avg_conf:.0%}</div><div class="stat-label">Avg Confidence</div></div>
  </div>

  {search_note}

  <h2>Daily Summary</h2>
  <div class="daily-card">
    {daily_rows if daily_rows else '<div class="empty">No daily data yet</div>'}
  </div>

  <h2>Tasks</h2>
  {task_cards if task_cards else '<div class="empty">No tasks recorded yet</div>'}

  <h2>ACE Engagement</h2>

  <div class="advantage-card {eng_class}">
    <div class="advantage-value">{engagement["ace_coverage_pct"]}%</div>
    <div class="advantage-label">Coverage &middot; {engagement["ace_assisted_tasks"]}/{engagement["total_tasks"]} tasks ACE-assisted</div>
  </div>

  <div class="helpfulness-grid">
    <div class="help-card">
      <div class="help-card-title">Coverage</div>
      <div class="help-card-value">{engagement["ace_coverage_pct"]}%</div>
      <div class="help-card-sub">{engagement["ace_assisted_tasks"]}/{engagement["total_tasks"]} tasks</div>
    </div>
    <div class="help-card">
      <div class="help-card-title">Avg Relevance (Confidence)</div>
      <div class="help-card-value">{engagement["avg_confidence"]}%</div>
      <div class="help-card-sub">semantic match quality</div>
    </div>
    <div class="help-card">
      <div class="help-card-title">Success Rate (ACE-assisted)</div>
      <div class="help-card-value">{_pct(engagement["ace_success_rate"])}</div>
      <div class="help-card-sub">{engagement["ace_assisted_tasks"]} ACE tasks</div>
    </div>
    <div class="help-card">
      <div class="help-card-title">Avg Patterns/Task</div>
      <div class="help-card-value">{engagement["avg_patterns_per_task"]}</div>
      <div class="help-card-sub">{engagement["avg_domains_per_task"]} avg domains</div>
    </div>
  </div>

  <h2>Top Patterns</h2>
  <div class="chart-card">
    <div class="chart-title">Most-Used Patterns (usage count &middot; sessions)</div>
    {top_patterns_rows}
  </div>

  <h2>Trends</h2>
  <div class="trends-grid">
    <div class="trend-card">
      <div class="trend-label">Searches</div>
      <div class="trend-values">
        <span class="trend-current">{curr.get('searches', 0)}</span>
        {_trend_indicator(changes.get('searches', 'N/A'))}
      </div>
      <div class="trend-prev">Previous: {prev.get('searches', 0)}</div>
    </div>
    <div class="trend-card">
      <div class="trend-label">Tasks</div>
      <div class="trend-values">
        <span class="trend-current">{curr.get('tasks', 0)}</span>
        {_trend_indicator(changes.get('tasks', 'N/A'))}
      </div>
      <div class="trend-prev">Previous: {prev.get('tasks', 0)}</div>
    </div>
    <div class="trend-card">
      <div class="trend-label">Success Rate</div>
      <div class="trend-values">
        <span class="trend-current">{_pct(curr.get('success_rate'))}</span>
        {_trend_indicator(changes.get('success_rate', 'N/A'))}
      </div>
      <div class="trend-prev">Previous: {_pct(prev.get('success_rate'))}</div>
    </div>
    <div class="trend-card">
      <div class="trend-label">Patterns Injected</div>
      <div class="trend-values">
        <span class="trend-current">{curr.get('patterns_injected', 0)}</span>
        {_trend_indicator(changes.get('patterns_injected', 'N/A'))}
      </div>
      <div class="trend-prev">Previous: {prev.get('patterns_injected', 0)}</div>
    </div>
  </div>

  <div class="section"><h2>Brachten die Suchergebnisse etwas?</h2>
    <pre style="white-space:pre-wrap;font-size:12px">{_html_escape(relevance_report(raw_entries))}</pre></div>

  <div class="footer">
    ACE Insights v2 &middot; Task-Level Analysis &middot; <a href="https://github.com/ce-dot-net/ace-sdk" style="color:#64748b">ace-sdk</a>
  </div>
</div>
</body>
</html>"""


def format_insights_html(
    sessions: dict,
    helpfulness: dict,
    top_patterns: list,
    trends: dict,
    hours: int = 24,
    raw_entries: Optional[List[Dict[str, Any]]] = None,
) -> str:
    """
    Format analysis data into a shareable interactive HTML report.

    When raw_entries is provided, renders v2 task-based layout.
    When raw_entries is None, renders legacy session-based layout.
    """
    if raw_entries is not None:
        return _format_insights_html_v2(
            helpfulness, top_patterns, trends, raw_entries, hours=hours,
        )

    total = sessions.get("total_sessions", 0)
    active = sessions.get("active_sessions", 0)
    tasks_with = helpfulness.get("tasks_with_patterns", 0)
    tasks_without = helpfulness.get("tasks_without_patterns", 0)
    rate_with = helpfulness.get("success_rate_with_patterns")
    rate_without = helpfulness.get("success_rate_without_patterns")
    advantage = helpfulness.get("pattern_advantage")
    avg_conf = helpfulness.get("avg_confidence", 0)
    avg_ppt = helpfulness.get("avg_patterns_per_task", 0)
    curr = trends.get("current_period", {})
    prev = trends.get("previous_period", {})
    changes = trends.get("changes", {})

    # Build session rows
    session_rows = ""
    for s in sessions.get("sessions", []):
        if s.get("success") is True:
            status_class = "status-ok"
            status_text = "OK"
        elif s.get("success") is False:
            status_class = "status-fail"
            status_text = "FAIL"
        else:
            status_class = "status-pending"
            status_text = "---"

        dur = s.get("duration_seconds", 0)
        dur_str = _format_duration(dur) if dur > 0 else "&lt; 1m"
        prompts = ", ".join(_html_escape(p)[:80] for p in s.get("user_prompts", [])[:2])
        if not prompts:
            prompts = "<em>No prompt recorded</em>"
        domains = ", ".join(_html_escape(d) for d in s.get("domains", []))
        if not domains:
            domains = "none"
        pi = s.get("patterns_injected", 0)
        pu = s.get("patterns_used", 0)
        te = s.get("tools_executed", 0)
        lr = "Yes" if s.get("learning_sent") else "No"

        agent_type = _html_escape(s.get('agent_type', 'main'))
        agent_badge = f'<span class="agent-badge agent-{agent_type}">{agent_type}</span>' if agent_type != 'main' else '<span class="agent-badge agent-main">main</span>'

        session_rows += f"""
        <div class="session-card">
          <div class="session-header">
            <span class="session-status {status_class}">{status_text}</span>
            {agent_badge}
            <span class="session-id">{_html_escape(s['session_id'][:16])}...</span>
            <span class="session-duration">{dur_str}</span>
          </div>
          <div class="session-task">{prompts}</div>
          <div class="session-metrics">
            <span>Patterns: {pi} injected, {pu} used</span>
            <span>Tools: {te}</span>
            <span>Domains: {domains}</span>
            <span>Learning: {lr}</span>
          </div>
        </div>"""

    # Build top patterns rows
    top_patterns_rows = ""
    if top_patterns:
        max_usage = top_patterns[0]["usage_count"] if top_patterns else 1
        for p in top_patterns[:10]:
            pct = int(p["usage_count"] / max_usage * 100) if max_usage else 0
            name = p.get("pattern_name", p["pattern_id"][:20])
            top_patterns_rows += f"""
            <div class="bar-row">
              <span class="bar-label">{_html_escape(name)}</span>
              <div class="bar-track"><div class="bar-fill" style="width:{pct}%;background:#6366f1"></div></div>
              <span class="bar-value">{p['usage_count']}x</span>
              <span class="bar-sessions">{p['sessions']}s</span>
            </div>"""
    else:
        top_patterns_rows = '<div class="empty">No pattern usage data yet</div>'

    # Build trend cards
    def _trend_indicator(change_str):
        if change_str == "N/A":
            return '<span class="trend-na">N/A</span>'
        elif change_str.startswith("+"):
            return f'<span class="trend-up">{_html_escape(change_str)}</span>'
        elif change_str.startswith("-"):
            return f'<span class="trend-down">{_html_escape(change_str)}</span>'
        return f'<span>{_html_escape(change_str)}</span>'

    # Advantage indicator
    if advantage is None:
        adv_class = "adv-neutral"
        adv_emoji = "n/a (no known outcome)"
    elif advantage > 10:
        adv_class = "adv-positive"
        adv_emoji = "Strong positive impact"
    elif advantage > 0:
        adv_class = "adv-positive"
        adv_emoji = "Positive impact"
    elif advantage == 0:
        adv_class = "adv-neutral"
        adv_emoji = "Neutral"
    else:
        adv_class = "adv-negative"
        adv_emoji = "Needs improvement"

    generated = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")

    return f"""<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>ACE Insights</title>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
  <style>
    * {{ box-sizing: border-box; margin: 0; padding: 0; }}
    body {{ font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif; background: #f8fafc; color: #334155; line-height: 1.65; padding: 48px 24px; }}
    .container {{ max-width: 800px; margin: 0 auto; }}
    h1 {{ font-size: 32px; font-weight: 700; color: #0f172a; margin-bottom: 8px; }}
    h2 {{ font-size: 20px; font-weight: 600; color: #0f172a; margin-top: 48px; margin-bottom: 16px; }}
    .subtitle {{ color: #64748b; font-size: 15px; margin-bottom: 32px; }}
    .stats-row {{ display: flex; gap: 24px; margin-bottom: 40px; padding: 20px 0; border-top: 1px solid #e2e8f0; border-bottom: 1px solid #e2e8f0; flex-wrap: wrap; }}
    .stat {{ text-align: center; flex: 1; min-width: 100px; }}
    .stat-value {{ font-size: 28px; font-weight: 700; color: #0f172a; }}
    .stat-label {{ font-size: 11px; color: #64748b; text-transform: uppercase; letter-spacing: 0.5px; }}

    .at-a-glance {{ background: linear-gradient(135deg, #eff6ff 0%, #dbeafe 100%); border: 1px solid #3b82f6; border-radius: 12px; padding: 20px 24px; margin-bottom: 32px; }}
    .glance-title {{ font-size: 16px; font-weight: 700; color: #1e40af; margin-bottom: 12px; }}
    .glance-text {{ font-size: 14px; color: #1e3a5f; line-height: 1.7; }}
    .glance-text strong {{ color: #1e40af; }}

    .advantage-card {{ border-radius: 12px; padding: 20px 24px; margin-bottom: 32px; text-align: center; }}
    .adv-positive {{ background: linear-gradient(135deg, #f0fdf4 0%, #dcfce7 100%); border: 1px solid #22c55e; }}
    .adv-negative {{ background: linear-gradient(135deg, #fef2f2 0%, #fecaca 100%); border: 1px solid #ef4444; }}
    .adv-neutral {{ background: linear-gradient(135deg, #fefce8 0%, #fef9c3 100%); border: 1px solid #eab308; }}
    .advantage-value {{ font-size: 36px; font-weight: 700; }}
    .adv-positive .advantage-value {{ color: #16a34a; }}
    .adv-negative .advantage-value {{ color: #dc2626; }}
    .adv-neutral .advantage-value {{ color: #ca8a04; }}
    .advantage-label {{ font-size: 13px; color: #64748b; margin-top: 4px; }}

    .helpfulness-grid {{ display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 32px; }}
    .help-card {{ background: white; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px; }}
    .help-card-title {{ font-size: 12px; font-weight: 600; color: #64748b; text-transform: uppercase; margin-bottom: 8px; }}
    .help-card-value {{ font-size: 24px; font-weight: 700; color: #0f172a; }}
    .help-card-sub {{ font-size: 12px; color: #94a3b8; }}

    .session-card {{ background: white; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px; margin-bottom: 12px; }}
    .session-header {{ display: flex; align-items: center; gap: 12px; margin-bottom: 8px; }}
    .session-status {{ font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 4px; text-transform: uppercase; }}
    .status-ok {{ background: #dcfce7; color: #16a34a; }}
    .status-fail {{ background: #fecaca; color: #dc2626; }}
    .status-pending {{ background: #f1f5f9; color: #94a3b8; }}
    .agent-badge {{ font-size: 10px; font-weight: 700; padding: 2px 6px; border-radius: 4px; text-transform: uppercase; letter-spacing: 0.5px; }}
    .agent-main {{ background: #f1f5f9; color: #64748b; }}
    .agent-tdd {{ background: #ede9fe; color: #7c3aed; }}
    .agent-coder {{ background: #dbeafe; color: #2563eb; }}
    .agent-refactorer {{ background: #fef3c7; color: #d97706; }}
    .agent-researcher {{ background: #d1fae5; color: #059669; }}
    .session-id {{ font-size: 13px; font-family: monospace; color: #64748b; }}
    .session-duration {{ font-size: 12px; color: #94a3b8; margin-left: auto; }}
    .session-task {{ font-size: 14px; color: #334155; margin-bottom: 8px; font-weight: 500; }}
    .session-metrics {{ display: flex; flex-wrap: wrap; gap: 16px; font-size: 12px; color: #64748b; }}

    .chart-card {{ background: white; border: 1px solid #e2e8f0; border-radius: 8px; padding: 20px; margin-bottom: 24px; }}
    .chart-title {{ font-size: 12px; font-weight: 600; color: #64748b; text-transform: uppercase; margin-bottom: 16px; }}
    .bar-row {{ display: flex; align-items: center; margin-bottom: 8px; }}
    .bar-label {{ width: 150px; font-size: 11px; font-family: monospace; color: #475569; flex-shrink: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }}
    .bar-track {{ flex: 1; height: 8px; background: #f1f5f9; border-radius: 4px; margin: 0 12px; }}
    .bar-fill {{ height: 100%; border-radius: 4px; transition: width 0.3s ease; }}
    .bar-value {{ width: 32px; font-size: 12px; font-weight: 600; color: #475569; text-align: right; }}
    .bar-sessions {{ width: 32px; font-size: 11px; color: #94a3b8; text-align: right; }}

    .trends-grid {{ display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 32px; }}
    .trend-card {{ background: white; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px; }}
    .trend-label {{ font-size: 12px; font-weight: 600; color: #64748b; text-transform: uppercase; margin-bottom: 8px; }}
    .trend-values {{ display: flex; align-items: baseline; gap: 12px; }}
    .trend-current {{ font-size: 24px; font-weight: 700; color: #0f172a; }}
    .trend-change {{ font-size: 13px; font-weight: 600; }}
    .trend-up {{ color: #16a34a; }}
    .trend-down {{ color: #dc2626; }}
    .trend-na {{ color: #94a3b8; }}
    .trend-prev {{ font-size: 11px; color: #94a3b8; }}

    .empty {{ color: #94a3b8; font-size: 13px; padding: 12px 0; }}
    .footer {{ margin-top: 48px; padding-top: 24px; border-top: 1px solid #e2e8f0; font-size: 12px; color: #94a3b8; text-align: center; }}
  </style>
</head>
<body>
<div class="container">
  <h1>ACE Insights</h1>
  <div class="subtitle">Pattern relevance &amp; helpfulness analysis &middot; Last {hours} hours &middot; Generated {generated}</div>

  <div class="stats-row">
    <div class="stat"><div class="stat-value">{total}</div><div class="stat-label">Sessions</div></div>
    <div class="stat"><div class="stat-value">{active}</div><div class="stat-label">Active Tasks</div></div>
    <div class="stat"><div class="stat-value">{tasks_with + tasks_without}</div><div class="stat-label">Executions</div></div>
    <div class="stat"><div class="stat-value">{curr.get('patterns_injected', 0)}</div><div class="stat-label">Patterns Injected</div></div>
    <div class="stat"><div class="stat-value">{avg_conf:.0%}</div><div class="stat-label">Avg Confidence</div></div>
  </div>

  <div class="at-a-glance">
    <div class="glance-title">At a Glance</div>
    <div class="glance-text">
      Across <strong>{total} session{"s" if total != 1 else ""}</strong>, ACE injected patterns into
      <strong>{tasks_with} task{"s" if tasks_with != 1 else ""}</strong> with a
      <strong>{_pct(rate_with)}</strong> success rate.
      {"Tasks <em>without</em> patterns had a <strong>" + _pct(rate_without) + "</strong> success rate." if tasks_without > 0 else ""}
      {"The <strong>pattern advantage</strong> is <strong>" + ("n/a" if advantage is None else ("+" if advantage >= 0 else "") + str(advantage) + "pp") + "</strong>." if tasks_with > 0 and tasks_without > 0 else ""}
    </div>
  </div>

  <h2>Pattern Helpfulness</h2>

  <div class="advantage-card {adv_class}">
    <div class="advantage-value">{"n/a" if advantage is None else ("+" if advantage >= 0 else "") + str(advantage) + "pp"}</div>
    <div class="advantage-label">Pattern Advantage &middot; {adv_emoji}</div>
  </div>

  <div class="helpfulness-grid">
    <div class="help-card">
      <div class="help-card-title">With Patterns</div>
      <div class="help-card-value">{_pct(rate_with)}</div>
      <div class="help-card-sub">{tasks_with} task{"s" if tasks_with != 1 else ""} &middot; avg {avg_ppt} patterns/task</div>
    </div>
    <div class="help-card">
      <div class="help-card-title">Without Patterns</div>
      <div class="help-card-value">{_pct(rate_without)}</div>
      <div class="help-card-sub">{tasks_without} task{"s" if tasks_without != 1 else ""}</div>
    </div>
  </div>

  <h2>Sessions</h2>
  {session_rows if session_rows else '<div class="empty">No sessions recorded yet</div>'}

  <h2>Top Patterns</h2>
  <div class="chart-card">
    <div class="chart-title">Most-Used Pattern IDs (usage count &middot; sessions)</div>
    {top_patterns_rows}
  </div>

  <h2>Trends</h2>
  <div class="trends-grid">
    <div class="trend-card">
      <div class="trend-label">Searches</div>
      <div class="trend-values">
        <span class="trend-current">{curr.get('searches', 0)}</span>
        {_trend_indicator(changes.get('searches', 'N/A'))}
      </div>
      <div class="trend-prev">Previous: {prev.get('searches', 0)}</div>
    </div>
    <div class="trend-card">
      <div class="trend-label">Tasks</div>
      <div class="trend-values">
        <span class="trend-current">{curr.get('tasks', 0)}</span>
        {_trend_indicator(changes.get('tasks', 'N/A'))}
      </div>
      <div class="trend-prev">Previous: {prev.get('tasks', 0)}</div>
    </div>
    <div class="trend-card">
      <div class="trend-label">Success Rate</div>
      <div class="trend-values">
        <span class="trend-current">{_pct(curr.get('success_rate'))}</span>
        {_trend_indicator(changes.get('success_rate', 'N/A'))}
      </div>
      <div class="trend-prev">Previous: {_pct(prev.get('success_rate'))}</div>
    </div>
    <div class="trend-card">
      <div class="trend-label">Patterns Injected</div>
      <div class="trend-values">
        <span class="trend-current">{curr.get('patterns_injected', 0)}</span>
        {_trend_indicator(changes.get('patterns_injected', 'N/A'))}
      </div>
      <div class="trend-prev">Previous: {prev.get('patterns_injected', 0)}</div>
    </div>
  </div>

  <div class="footer">
    ACE Insights &middot; Generated by ACE Plugin v5.4.30 &middot; <a href="https://github.com/ce-dot-net/ace-sdk" style="color:#64748b">ace-sdk</a>
  </div>
</div>
</body>
</html>"""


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
    fresh = lambda: {"search": None, "exec": None, "real": False, "out": set(), "sidx": None, "eidx": None, "tmin": None}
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
        _touch(t, e)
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
        out.append("  [%s] main used %s · main tasks %d, without execution %d, used / all main tasks %s · shown %d used %d · withheld %d · subagents used %s of executions, %d starts, shown %d used %d" % (
            nm, _share(m["used_tasks"], m["with_exec"] - m["used_unknown"]), m["tasks"], m["no_execution"], _share(m["used_tasks"], m["tasks"]),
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
    if n < 30:
        head += " · TOO SMALL (%d Aufgaben, unter 30)" % n
    f = lambda v: "n/a" if v is None else ("%.1f" % v)
    out = [head, "", "Used per main task (USED share = tasks with >= 1 used lesson / tasks with an execution; shown is the number shown):",
           "  Main tasks: %d · with execution %d · shown %d (of which executions with known usage %d) · used %d · USED share %s" % (
               n, m["with_exec"], m["shown_total"], m["shown_total_known"], m["used_total"], _share(m["used_tasks"], known)),
           "  of tasks with shown > 0: %s · used unknown (no count): %d · no execution row: %d · used_source of used tasks: %s" % (
               _share(m["used_of_shown_tasks"], m["shown_tasks"]), m["used_unknown"], m["no_execution"],
               ", ".join("%s %d" % kv for kv in sorted(m["sources"].items())) or "none"),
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
