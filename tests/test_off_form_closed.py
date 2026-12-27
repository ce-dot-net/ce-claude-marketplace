"""The off form's operation word comes from CLOSED tables (mod lib/trace.ts OFF_PROGRAMS / OFF_SUBCOMMANDS = ace_trace_queue
_OFF_PROGRAMS / _OFF_SUBCOMMANDS, checked equal here): the replay of a queued full trace sends no flag value, path, branch, file or script name."""
import json
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO / "plugins" / "ace" / "shared-hooks" / "utils"))

EX = [  # (today's full label, off-form action, words that must not leave)
    ("aws acme-prod s3 :: aws --profile acme-prod s3 ls", "Ran aws", ["acme-prod", "s3"]),
    ("git add secret-customer-list.xlsx :: git add secret-customer-list.xlsx", "Ran git add", ["secret-customer-list"]),
    ("git checkout feature/acme-merger :: git checkout feature/acme-merger", "Ran git checkout", ["acme-merger"]),
    ("git grep hunter2 :: git grep hunter2", "Ran git grep", ["hunter2"]),
    ("python deploy_acme_prod.py :: python deploy_acme_prod.py", "Ran python", ["deploy_acme_prod"]),
    ("make deploy-prod :: make deploy-prod", "Ran make", ["deploy-prod"]),
    ("gh name pr :: gh --repo org/name pr", "Ran gh", ["org/name", "name"]),
    ("deploy-acme.sh :: ./deploy-acme.sh", "Ran a command", ["deploy-acme"]),
    ("git push origin :: cd /srv/acme && git push origin main", "Ran cd", ["/srv/acme", "push", "origin"]),
]


def _ts_tables():
    src = (REPO / "plugins/ace/mod/lib/trace.ts").read_text()
    progs = json.loads(re.search(r"export const OFF_PROGRAMS: string\[\] = (\[.*?\])\n", src).group(1))
    subs = json.loads(re.search(r"export const OFF_SUBCOMMANDS: Record<string, string\[\]> = (\{.*?\})\n", src).group(1))
    return progs, subs


def test_the_closed_tables_are_the_same_in_both_chains():
    import ace_trace_queue as Q
    progs, subs = _ts_tables()
    assert sorted(progs) == sorted(Q._OFF_PROGRAMS) and {k: sorted(v) for k, v in subs.items()} == {k: sorted(v) for k, v in Q._OFF_SUBCOMMANDS.items()}
    assert len(progs) > 40 and all(p == p.lower() for p in progs)


def test_replay_strip_sends_only_the_closed_word():
    import ace_trace_queue as Q
    trace = {"task": "User request: x", "result": {"summary": "s"},
             "trajectory": [{"step": i + 1, "tool": "Bash", "action": a, "result": "Success", "status": "ok", "tool_input": {"command": a}} for i, (a, _, _) in enumerate(EX)]}
    out = Q.strip_full_steps(trace)
    assert [s["action"] for s in out["trajectory"]] == [w for _, w, _ in EX]
    for st, (_, _, words) in zip(out["trajectory"], EX):
        assert [w for w in words if w in json.dumps(st)] == []
