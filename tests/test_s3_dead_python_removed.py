"""S3: what the Python Stop path kept only for the retired Python SubagentStart is gone (the Stop path itself stays: it is
the learn on guarded seats and after a mod crash, tests/e2e/test_s3_one_learn_chain.py)."""
import inspect
import sys
from pathlib import Path

SHARED = Path(__file__).resolve().parent.parent / "plugins" / "ace" / "shared-hooks"
sys.path.insert(0, str(SHARED / "utils"))


def test_state_writer_has_no_query_source():
    import patterns_used_state
    assert "query_source" not in inspect.signature(patterns_used_state.append_patterns_used).parameters

