"""The Python Stop's side of the rejection downvote (server-team spec). The mod detects the rejection (mod/lib/evidence.ts)
and writes pending-downvote.json; each main learn records its evidenced ids (last-main-applied.json, < 6 h), and the next
main trace carries a pending downvote as feedback {kind: downvote, applied_log_ids}, consumed once."""
import json
import time

import plugin_data_dir

PREV_MAX_AGE = 6 * 3600


def _files(project, session_id):
    d = plugin_data_dir.session_dir(project, session_id, create=False)
    return d / "last-main-applied.json", d / "pending-downvote.json"


def record_main_applied(project, session_id, task_session_id, applied_log_ids) -> None:
    """At every main learn: this task's evidenced ids (overwrites; [] too, so a rejection of it sends nothing)."""
    try:
        last, _ = _files(project, session_id)
        plugin_data_dir.private_write(last, json.dumps({"task_session_id": task_session_id,
                                                        "applied_log_ids": list(applied_log_ids or []), "at": time.time()}))
    except Exception:
        pass


def take_pending_downvote(project, session_id):
    """At the next main trace: the pending downvote's ids (consumed once), else None."""
    try:
        _, pending = _files(project, session_id)
        d = json.loads(pending.read_text())
        pending.unlink()
        ids = d.get("applied_log_ids")
        if isinstance(ids, list) and ids and time.time() - d.get("at", 0) < PREV_MAX_AGE:
            return ids
    except Exception:
        pass
    return None
