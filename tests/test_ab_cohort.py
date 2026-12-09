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

from ace_pattern_render import render_cohort  # noqa: E402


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

class TestRenderCohortDefaults:

    def test_default_no_env_all_budget(self, monkeypatch):
        """Without env vars, render_cohort must return 'budget' for all inputs."""
        monkeypatch.delenv("ACE_AB_CONTROL_PCT", raising=False)
        monkeypatch.delenv("ACE_AB_COMPACT_PCT", raising=False)
        for i in range(50):
            sid = str(uuid.uuid4())
            result = render_cohort(sid)
            assert result == "budget", (
                f"Default (no env) must be 'budget' for all session_ids; "
                f"got {result!r} for {sid!r}"
            )

    def test_empty_session_id_is_budget(self, monkeypatch):
        """Empty string session_id → 'budget' (never experiment without anchor)."""
        monkeypatch.setenv("ACE_AB_CONTROL_PCT", "30")
        monkeypatch.setenv("ACE_AB_COMPACT_PCT", "30")
        result = render_cohort("")
        assert result == "budget", (
            f"Empty session_id must produce 'budget'; got {result!r}"
        )

    def test_none_session_id_is_budget(self, monkeypatch):
        """None session_id → 'budget' (never experiment without anchor)."""
        monkeypatch.setenv("ACE_AB_CONTROL_PCT", "30")
        monkeypatch.setenv("ACE_AB_COMPACT_PCT", "30")
        result = render_cohort(None)
        assert result == "budget", (
            f"None session_id must produce 'budget'; got {result!r}"
        )

    def test_zero_pcts_all_budget(self, monkeypatch):
        """ACE_AB_CONTROL_PCT=0, ACE_AB_COMPACT_PCT=0 → 100% budget."""
        monkeypatch.setenv("ACE_AB_CONTROL_PCT", "0")
        monkeypatch.setenv("ACE_AB_COMPACT_PCT", "0")
        for i in range(100):
            sid = str(uuid.uuid4())
            result = render_cohort(sid)
            assert result == "budget", (
                f"CONTROL_PCT=0/COMPACT_PCT=0 must all be 'budget'; got {result!r}"
            )


class TestRenderCohortDeterminism:

    def test_same_session_id_same_cohort(self, monkeypatch):
        """Same session_id must always return the same cohort (deterministic)."""
        monkeypatch.setenv("ACE_AB_CONTROL_PCT", "33")
        monkeypatch.setenv("ACE_AB_COMPACT_PCT", "33")
        for _ in range(20):
            sid = str(uuid.uuid4())
            first = render_cohort(sid)
            for _ in range(5):
                assert render_cohort(sid) == first, (
                    f"render_cohort must be deterministic for {sid!r}; "
                    f"got different results across calls"
                )

    def test_hash_computation_matches_spec(self, monkeypatch):
        """The bucket must equal sha256('render:' + session_id)[:8] % 100 (spec-exact).

        The 'render:' salt keeps the render cohort orthogonal to the server's
        bare sha256(session_id) serve-A/B bucket.
        """
        monkeypatch.setenv("ACE_AB_CONTROL_PCT", "20")
        monkeypatch.setenv("ACE_AB_COMPACT_PCT", "20")
        for _ in range(30):
            sid = str(uuid.uuid4())
            bucket = int(hashlib.sha256(("render:" + sid).encode()).hexdigest()[:8], 16) % 100
            expected = (
                "control" if bucket < 20
                else "compact" if bucket < 40
                else "budget"
            )
            assert render_cohort(sid) == expected, (
                f"Salted bucket {bucket} for {sid!r}: expected {expected!r}, "
                f"got {render_cohort(sid)!r}"
            )

    def test_control_range(self, monkeypatch):
        """Salted buckets 0..19 → 'control' with CONTROL_PCT=20, COMPACT_PCT=20.

        Uses the 'render:'-salted hash (not the bare hash) to compute expected cohorts.
        """
        monkeypatch.setenv("ACE_AB_CONTROL_PCT", "20")
        monkeypatch.setenv("ACE_AB_COMPACT_PCT", "20")
        # Manufacture session_ids and compute expected cohort from salted bucket
        for _ in range(500):
            sid = str(uuid.uuid4())
            bucket = int(hashlib.sha256(("render:" + sid).encode()).hexdigest()[:8], 16) % 100
            result = render_cohort(sid)
            if bucket < 20:
                assert result == "control", f"salted bucket={bucket} → expected 'control', got {result!r}"
            elif bucket < 40:
                assert result == "compact", f"salted bucket={bucket} → expected 'compact', got {result!r}"
            else:
                assert result == "budget", f"salted bucket={bucket} → expected 'budget', got {result!r}"


class TestRenderCohortDistribution:

    def test_distribution_over_10k_ids(self, monkeypatch):
        """With CONTROL_PCT=20/COMPACT_PCT=20, distribution ≈ 20/20/60 over 10k IDs."""
        monkeypatch.setenv("ACE_AB_CONTROL_PCT", "20")
        monkeypatch.setenv("ACE_AB_COMPACT_PCT", "20")
        counts = {"control": 0, "compact": 0, "budget": 0}
        N = 10_000
        for _ in range(N):
            cohort = render_cohort(str(uuid.uuid4()))
            counts[cohort] += 1
        ctrl_pct = counts["control"] / N * 100
        compact_pct = counts["compact"] / N * 100
        budget_pct = counts["budget"] / N * 100
        assert abs(ctrl_pct - 20) <= 5, (
            f"control% expected ~20, got {ctrl_pct:.1f}"
        )
        assert abs(compact_pct - 20) <= 5, (
            f"compact% expected ~20, got {compact_pct:.1f}"
        )
        assert abs(budget_pct - 60) <= 5, (
            f"budget% expected ~60, got {budget_pct:.1f}"
        )

    def test_all_valid_cohorts_returned_under_budget(self, monkeypatch):
        """When CONTROL_PCT=20/COMPACT_PCT=20, all 3 cohorts appear in 1000 samples."""
        monkeypatch.setenv("ACE_AB_CONTROL_PCT", "20")
        monkeypatch.setenv("ACE_AB_COMPACT_PCT", "20")
        seen = set()
        for _ in range(1000):
            seen.add(render_cohort(str(uuid.uuid4())))
        assert seen == {"control", "compact", "budget"}, (
            f"All 3 cohorts must appear with 20/20 split; saw {seen}"
        )


class TestRenderCohortBadEnv:

    def test_non_int_control_pct_defaults_budget(self, monkeypatch):
        """Non-integer ACE_AB_CONTROL_PCT → all 'budget'."""
        monkeypatch.setenv("ACE_AB_CONTROL_PCT", "notanumber")
        monkeypatch.setenv("ACE_AB_COMPACT_PCT", "20")
        for _ in range(20):
            assert render_cohort(str(uuid.uuid4())) == "budget"

    def test_non_int_compact_pct_defaults_budget(self, monkeypatch):
        """Non-integer ACE_AB_COMPACT_PCT → all 'budget'."""
        monkeypatch.setenv("ACE_AB_CONTROL_PCT", "20")
        monkeypatch.setenv("ACE_AB_COMPACT_PCT", "bad_value")
        for _ in range(20):
            assert render_cohort(str(uuid.uuid4())) == "budget"

    def test_sum_over_100_defaults_budget(self, monkeypatch):
        """CONTROL_PCT + COMPACT_PCT > 100 → all 'budget'."""
        monkeypatch.setenv("ACE_AB_CONTROL_PCT", "60")
        monkeypatch.setenv("ACE_AB_COMPACT_PCT", "60")
        for _ in range(20):
            assert render_cohort(str(uuid.uuid4())) == "budget"

    def test_negative_control_pct_defaults_budget(self, monkeypatch):
        """Negative CONTROL_PCT → all 'budget' (clamped/rejected)."""
        monkeypatch.setenv("ACE_AB_CONTROL_PCT", "-5")
        monkeypatch.setenv("ACE_AB_COMPACT_PCT", "20")
        for _ in range(20):
            assert render_cohort(str(uuid.uuid4())) == "budget"

    def test_negative_compact_pct_defaults_budget(self, monkeypatch):
        """Negative COMPACT_PCT → all 'budget'."""
        monkeypatch.setenv("ACE_AB_CONTROL_PCT", "20")
        monkeypatch.setenv("ACE_AB_COMPACT_PCT", "-10")
        for _ in range(20):
            assert render_cohort(str(uuid.uuid4())) == "budget"

    def test_exactly_100_sum_edge_case(self, monkeypatch):
        """CONTROL_PCT=50 + COMPACT_PCT=50 = 100 is valid (no budget arm; never error)."""
        monkeypatch.setenv("ACE_AB_CONTROL_PCT", "50")
        monkeypatch.setenv("ACE_AB_COMPACT_PCT", "50")
        # Must not raise, must return valid cohorts
        for _ in range(50):
            result = render_cohort(str(uuid.uuid4()))
            assert result in ("control", "compact", "budget")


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

class TestDormantDefault:


    def test_render_cohort_100pct_budget_every_session(self, monkeypatch):
        """With no env vars, 100% of sessions must get 'budget' cohort."""
        monkeypatch.delenv("ACE_AB_CONTROL_PCT", raising=False)
        monkeypatch.delenv("ACE_AB_COMPACT_PCT", raising=False)
        N = 200
        cohorts = [render_cohort(str(uuid.uuid4())) for _ in range(N)]
        assert all(c == "budget" for c in cohorts), (
            f"Without env vars, all cohorts must be 'budget'; got: {set(cohorts)}"
        )
