#!/usr/bin/env python3
"""
TDD tests for the A/B cohort-split feature in ace_pattern_render.

Contract:
  - render_cohort(session_id) -> 'control' | 'compact' | 'budget'
    • Deterministic: same session_id → same cohort, always
    • Default (no env) → 'budget' for ALL inputs
    • empty/None session_id → 'budget' (never experiment without anchor)
    • With ACE_AB_CONTROL_PCT=20 / ACE_AB_COMPACT_PCT=20:
        distribution over 10k random session_ids ≈ 20/20/60 (±5%)
    • Bad env values (non-int, negative, sum>100) → all 'budget'

  - render_compact_all(patterns_response, *, tag, attrs, budget=9500)
      -> (ctx_str, injected_ids, "", retrieval_log_map)
    • ctx_str length ≤ budget
    • ALL patterns present (injected_ids covers all)
    • header contains mode="compact"
    • valid parseable JSON inside the XML wrapper
    • content snippet near char 0 of each line (compact one-liners)
    • F-080: retrieval_log_map + injected_ids cover ALL rendered patterns

  - control arm: produces NO ace-patterns block in additionalContext;
    the search/retrieval logging path is unaffected;
    append_patterns_used called with empty ids + retrieval_id + task_session_id.

  - budget arm: unchanged (existing tests cover it).

  - log_search_metrics entry carries a render_cohort field.
"""

import hashlib
import json
import os
import sys
import uuid
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

# ── path bootstrap ─────────────────────────────────────────────────────────────
REPO = Path(__file__).resolve().parent.parent
UTILS = REPO / "plugins" / "ace" / "shared-hooks" / "utils"
PLUGIN_UTILS = REPO / "plugins" / "ace" / "utils"
sys.path.insert(0, str(UTILS))
sys.path.insert(0, str(PLUGIN_UTILS))



# ── shared fixture factories (borrowed pattern from test_ace_pattern_render.py) ─

def _make_pattern(
    pid,
    bandit_rank=None,
    semantic_score=0.8,
    reward=5.0,
    is_at_risk=False,
    retrieval_log_id=None,
    domain="test",
    content="Pattern content here",
    evidence=None,
):
    mf = {
        "semantic_score": semantic_score,
        "bandit_rank": bandit_rank,
        "ucb_score": 0.9,
        "retrieval_log_id": retrieval_log_id,
        "retrieval_id": "test-retrieval-id",
        "domain_boost": False,
    }
    return {
        "id": pid,
        "name": "",
        "domain": domain,
        "content": content,
        "confidence": 0.85,
        "helpful": 3.0,
        "harmful": 0.0,
        "section": "strategies_and_hard_rules",
        "evidence": evidence if evidence is not None else ["ev1", "ev2"],
        "root_cause": "",
        "error_context": "",
        "cumulative_v15_reward": reward,
        "n_hot_pos": 1,
        "n_hot_neg": 0,
        "isAtRisk": is_at_risk,
        "created_at": "2026-01-01T00:00:00Z",
        "updated_at": "2026-06-01T00:00:00Z",
        "match_factors": mf,
    }


def _make_response(patterns, retrieval_id="ret-ab-test-001"):
    return {
        "similar_patterns": patterns,
        "count": len(patterns),
        "threshold": 0.5,
        "retrieval_id": retrieval_id,
        "domains_summary": {"test": {"count": len(patterns)}},
    }


def _make_small_fixture(n=20, retrieval_id="ret-compact-001"):
    patterns = [
        _make_pattern(
            f"ctx-ab-{i:04d}",
            bandit_rank=i + 1,
            retrieval_log_id=500 + i,
            content=f"Pattern {i}: short content line for compact testing.",
        )
        for i in range(n)
    ]
    return _make_response(patterns, retrieval_id=retrieval_id)


# ─────────────────────────────────────────────────────────────────────────────
# Section 1: render_cohort — determinism & defaults
# ─────────────────────────────────────────────────────────────────────────────









# ─────────────────────────────────────────────────────────────────────────────
# Section 2: render_compact_all — shape, budget, completeness
# ─────────────────────────────────────────────────────────────────────────────







# ─────────────────────────────────────────────────────────────────────────────
# Section 3: render_compact_all JSON validity
# ─────────────────────────────────────────────────────────────────────────────



# ─────────────────────────────────────────────────────────────────────────────
# Section 4: observability — log_search_metrics carries render_cohort field
# ─────────────────────────────────────────────────────────────────────────────

class TestObservabilityRenderCohort:

    def test_log_search_metrics_accepts_render_cohort_kwarg(self):
        """log_search_metrics must accept a render_cohort keyword argument without error."""
        from ace_relevance_logger import ACERelevanceLogger
        import tempfile

        with tempfile.TemporaryDirectory() as tmpdir:
            logger = ACERelevanceLogger(log_dir=tmpdir)
            # Must not raise
            logger.log_search_metrics(
                hook="UserPromptSubmit",
                session_id="test-session-obs",
                user_prompt="Test prompt",
                search_query="test query",
                patterns_returned=[],
                patterns_injected=[],
                domains=[],
                project_id="proj-001",
                org_id="org_001",
                agent_type="main",
                render_cohort="budget",
            )

    def test_log_search_metrics_render_cohort_persisted(self):
        """render_cohort value must appear in the written log entry."""
        from ace_relevance_logger import ACERelevanceLogger
        import tempfile

        with tempfile.TemporaryDirectory() as tmpdir:
            logger = ACERelevanceLogger(log_dir=tmpdir)
            logger.log_search_metrics(
                hook="UserPromptSubmit",
                session_id="test-session-persist",
                user_prompt="Check cohort",
                search_query="cohort query",
                patterns_returned=[],
                patterns_injected=[],
                domains=[],
                render_cohort="compact",
            )
            log_path = Path(tmpdir) / "ace-relevance.jsonl"
            assert log_path.exists(), "Log file must be created"
            entries = [json.loads(l) for l in log_path.read_text().splitlines() if l.strip()]
            assert entries, "At least one log entry must be written"
            last = entries[-1]
            assert last.get("render_cohort") == "compact", (
                f"render_cohort must be 'compact' in log entry; got {last.get('render_cohort')!r}"
            )

    def test_log_search_metrics_render_cohort_control(self):
        """render_cohort='control' must also be persisted correctly."""
        from ace_relevance_logger import ACERelevanceLogger
        import tempfile

        with tempfile.TemporaryDirectory() as tmpdir:
            logger = ACERelevanceLogger(log_dir=tmpdir)
            logger.log_search_metrics(
                hook="UserPromptSubmit",
                session_id="test-session-ctrl",
                user_prompt="Control arm test",
                search_query="control query",
                patterns_returned=[],
                patterns_injected=[],
                domains=[],
                render_cohort="control",
            )
            log_path = Path(tmpdir) / "ace-relevance.jsonl"
            entries = [json.loads(l) for l in log_path.read_text().splitlines() if l.strip()]
            last = entries[-1]
            assert last.get("render_cohort") == "control"

    def test_log_search_metrics_render_cohort_default_none(self):
        """Without render_cohort kwarg, log entry must not crash and may omit or None the field."""
        from ace_relevance_logger import ACERelevanceLogger
        import tempfile

        with tempfile.TemporaryDirectory() as tmpdir:
            logger = ACERelevanceLogger(log_dir=tmpdir)
            # Must not raise (backward compat: no render_cohort passed)
            logger.log_search_metrics(
                hook="UserPromptSubmit",
                session_id="test-session-compat",
                user_prompt="No cohort kwarg",
                search_query="no cohort",
                patterns_returned=[],
                patterns_injected=[],
                domains=[],
            )


# ─────────────────────────────────────────────────────────────────────────────
# Section 5: before_task cohort dispatch — control arm injects nothing
# ─────────────────────────────────────────────────────────────────────────────



# ─────────────────────────────────────────────────────────────────────────────
# Section 6: dormant by default — existing render_patterns behavior unchanged
# ─────────────────────────────────────────────────────────────────────────────

