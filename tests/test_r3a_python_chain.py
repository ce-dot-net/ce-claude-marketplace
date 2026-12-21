#!/usr/bin/env python3
"""v8.0.0 round 3a RED — DESIGN §13.2 Python-chain fixes + §13.1 mod-active marker helper.

Evidence: /tmp/ace-v8-dry/m2-chain-vs-chain/REPORT.md (F-V1 version probe, F-V3 SubagentStop
trivial skip, F-V4 Write recorded "Failed"), m3-ace-cli-usage-deepdive (stream learn exits 0 on
server 401/500; ace-cli hard-codes X-ACE-Client: cli). Hook-level variants live in
tests/e2e/test_e2e_r3a.py (ACE_E2E=1).
"""
from learn_driver import send_trace
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest


REPO = Path(__file__).resolve().parent.parent
PLUGIN = REPO / "plugins" / "ace"
HOOKS = PLUGIN / "shared-hooks"
for _p in (HOOKS, HOOKS / "utils", PLUGIN / "utils"):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

@pytest.fixture
def box(tmp_path):
    return Box(tmp_path)


@pytest.fixture
def fresh_cli():
    """Round 12: plugin_data_dir / ace_engine / ace_cli reloaded under THIS test's env. Other tests reload them under their own env
    (ace_engine keeps ENGINE_DIR / PLUGIN_LOCAL_CORES from import time), so a worker that ran one of them first could take a
    stale engine path (a run_learn without the fake ace-cli, seen once under -n 4)."""
    import importlib
    import ace_cli
    import ace_engine
    import plugin_data_dir
    importlib.reload(plugin_data_dir)
    importlib.reload(ace_engine)
    return importlib.reload(ace_cli)


REMINDER = ("<system-reminder>\nCodebase and user instructions are shown below. Be sure to adhere "
            "to these instructions.\n\nContents of /Users/x/.claude/CLAUDE.md:\n# notes\n</system-reminder>")
REAL_PROMPT = "Read the file ace-cli/notes.md, then use Bash to run: echo sub-done > sub_out.txt"


# ── §13.2 run_learn --no-stream (m3: stream mode exits 0 on server 401/500) ────────────────

def test_run_learn_passes_no_stream(fake_cli_calls, fresh_cli):
    """`ace-cli learn --help` (4.2.2): `--no-stream  Disable SSE streaming (use sync POST)`.
    run_learn must pass it so a server 401/500 becomes a non-zero exit that reaches the error log."""
    import ace_cli
    send_trace(ace_cli, {"task": "t", "trajectory": []}, org="org_x", project="prj_x")
    learns = [c["argv"] for c in fake_cli_calls() if c["argv"][:1] == ["learn"]]
    assert len(learns) == 1, learns
    assert "--no-stream" in learns[0], learns[0]
    # P-18 single source of truth stays: --timeout 300000 with run_learn(timeout=300)
    assert learns[0][learns[0].index("--timeout") + 1] == "300000"


def test_run_learn_skips_instead_of_writing_the_trace_to_system_tmp(fake_cli_calls, monkeypatch, fresh_cli):
    """final review: no private plugin-data tmp -> no learn; the trace (it holds the prompt) never hits /tmp."""
    import ace_cli
    import plugin_data_dir
    import tempfile as _tf
    monkeypatch.setattr(plugin_data_dir, "private_dir", lambda p: (_ for _ in ()).throw(OSError("ro")))
    made = []
    real = _tf.mkstemp
    monkeypatch.setattr(_tf, "mkstemp", lambda *a, **k: made.append(k) or real(*a, **k))
    out, _ms = send_trace(ace_cli, {"task": "secret prompt", "trajectory": []}, org="o", project="p")
    assert out is None and made == []
    assert [c for c in fake_cli_calls() if c["argv"][:1] == ["learn"]] == []


def test_ensure_authenticated_is_deleted():
    """§13.2: delete dead `ensure_authenticated` (no hook or command calls it)."""
    import ace_cli
    assert not hasattr(ace_cli, "ensure_authenticated")
    hits = [str(p.relative_to(REPO)) for d in ("shared-hooks", "commands", "scripts", "utils")
            for p in (PLUGIN / d).rglob("*") if p.is_file() and p.suffix in (".py", ".sh", ".md")
            and "ensure_authenticated" in p.read_text(errors="replace")]
    assert hits == [], hits


# ── §13.2 Write/Edit success detection (m2 F-V4: every successful Write traced as "Failed") ──







# ── §13.2 SubagentStop trivial-skip (m2 F-V3: <system-reminder> taken as the task) ─────────

def _write_transcript(path, entries):
    path.write_text("\n".join(json.dumps(e) for e in entries) + "\n")
    return path


def _subagent_entries(prompt=REAL_PROMPT):
    """Shape of the real 2.1.316 subagent transcript (m2 runs/S4-v8-1/.../agent-*.jsonl):
    the prompt entry, then an `api-request-blob` user entry whose content starts with the
    injected <system-reminder> CLAUDE.md blocks, then tool use."""
    return [
        {"type": "user", "message": {"role": "user", "content": prompt}},
        {"type": "api-request-blob", "message": {"role": "user", "content": [
            {"type": "text", "text": REMINDER},
            {"type": "text", "text": "<system-reminder>\nClaude Code attached this context.\n</system-reminder>"},
            {"type": "text", "text": prompt}]}},
        {"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "tool_use", "id": "toolu_sr_1", "name": "Bash",
             "input": {"command": "echo sub-done > sub_out.txt"}}]}},
        {"type": "user", "message": {"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": "toolu_sr_1", "content": "(Bash completed with no output)",
             "is_error": False}]}},
    ]






# ── §13.2 SessionStart: a timed-out version probe never disables ACE (m2 F-V1) ────────────



# ── §13.1 mod-active marker helpers ─────────────────────────────────────────────────────









# ── §13.2 ACE_CLIENT_ID truth (ace-cli 4.3.0 honours it; tests/test_cli_client_header.py proves it) ──

def test_docs_state_ace_cli_sends_the_plugin_client_id():
    """ace-cli >= 4.3.0 sends X-ACE-Client from ACE_CLIENT_ID (older: hard-coded `cli`).
    CHANGELOG 8.0.0 and ADR-001 must say so (info for the server/SDK teams)."""
    changelog = (PLUGIN / "CHANGELOG.md").read_text()
    v8 = changelog.split("## [8.0.0]", 1)[1].split("\n## [", 1)[0]
    adr = (PLUGIN / "docs" / "technical" / "ADR-001-language.md").read_text()
    for name, text in (("CHANGELOG 8.0.0", v8), ("ADR-001", adr)):
        assert "4.3.0" in text and "claude-code-plugin/<version>" in text, name
        assert "ACE_CLIENT_ID" in text, name


