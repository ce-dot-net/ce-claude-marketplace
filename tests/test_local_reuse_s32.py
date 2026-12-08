#!/usr/bin/env python3
"""DESIGN §32: hybrid local reuse of ace_search_cache for SubagentStart (Python chain; the domain-shift half went with the Python hook in S0).

Hit = same project + exact normalized query + < 15 min + >= 1 pattern; each agent uses an entry at most once;
otherwise the server, and a server result refreshes the cache. Main UPS search stays server-only.
"""
def _subagent(monkeypatch, tmp_path, agent_id, calls):
    from test_subagent_start_search import (GOOD_CONTEXT, SAMPLE_PATTERNS_RESPONSE, _load_subagent_start,
                                            _make_event, _make_transcript)
    monkeypatch.setenv("CLAUDE_PROJECT_DIR", str(tmp_path))
    monkeypatch.setenv("CLAUDE_PLUGIN_DATA", str(tmp_path / "ace-plugin-data"))
    monkeypatch.setenv("ACE_PROJECT_ID", GOOD_CONTEXT["project"])
    monkeypatch.setenv("ACE_ORG_ID", "org_test")  # 8.1.0: a project needs an org (spec no_org)
    monkeypatch.chdir(tmp_path)
    tp = _make_transcript(tmp_path, [{"subagent_type": "coder", "prompt": "Implement the SubagentStart hook"}])
    mod = _load_subagent_start()

    def fake(query, **kw):
        calls.append(query)
        return dict(SAMPLE_PATTERNS_RESPONSE), 5
    mod.run_search = fake
    try:
        mod.main(_make_event(tmp_path, transcript_path=tp, agent_type="coder", agent_id=agent_id))
    except SystemExit:
        pass


def test_subagent_same_task_text_new_agent_reuses_and_keeps_the_cached_retrieval_id(monkeypatch, tmp_path, capsys):
    calls = []
    _subagent(monkeypatch, tmp_path, "agent-1", calls)
    _subagent(monkeypatch, tmp_path, "agent-2", calls)
    assert len(calls) == 1
    from patterns_used_state import load_state
    assert load_state("sess-abc123", "agent-2", "SubagentStop", project_id="prj_test-01")["retrieval_id"] == "ret-abc-001"


def test_subagent_reuse_off_by_env(monkeypatch, tmp_path):
    monkeypatch.setenv("ACE_LOCAL_REUSE", "domain")
    calls = []
    _subagent(monkeypatch, tmp_path, "agent-1", calls)
    _subagent(monkeypatch, tmp_path, "agent-2", calls)
    assert len(calls) == 2
