"""Render parity helper checks (the Python status line went with the Python UserPromptSubmit hook)."""
import importlib.util, sys
from pathlib import Path

H = Path(__file__).resolve().parent.parent / "plugins/ace/shared-hooks"
sys.path.insert(0, str(H / "utils"))


def test_render_keeps_only_retrieval_id_and_count_at_top_level():
    """cli 4.3.0 passes every server field through; the injected JSON must not carry them (parity with the mod)."""
    from ace_pattern_render import render_patterns_dict
    resp = {"retrieval_id": "r1", "count": 1, "search_params": {"top_k": 100}, "tokens_in_response": 4000,
            "local_count": 1, "session_id": "s", "feedback_downvote": True, "render_full_pct": 50,
            "similar_patterns": [{"id": "11111111-2222-4333-8444-555555555555", "content": "x", "domain": "d"}]}
    out = render_patterns_dict(resp)
    d = out[0] if isinstance(out, tuple) else out
    d = d.get("dict", d) if isinstance(d, dict) else d
    assert set(d) == {"retrieval_id", "count", "similar_patterns"}, set(d)
