"""Item 1: the self-eval request carries the real relevance and domain count of the task's search
(v7.1.14 ace_stop_wrapper.sh: avg confidence of the injected patterns x 100, distinct domains of the
returned ones), never a hardcoded 0, and the request text never claims 0% when patterns were injected."""
import importlib.util
import json
import sys
from pathlib import Path

import patterns_used_state as pus


def test_eval_stats_avg_relevance_of_injected_and_distinct_returned_domains():
    injected = [{"confidence": 0.8}, {"confidence": 0.5}]
    returned = injected + [{"domain": "a"}, {"domain": "b"}, {"domain": "a"}, {"domain": ""}, {}]
    assert pus.eval_stats(injected, returned) == {"avg_relevance": 65, "domains": 2}


def test_eval_stats_non_numbers_are_zero_and_the_percentage_is_clamped():
    assert pus.eval_stats([{"confidence": "x"}, {"confidence": True}, {}], []) == {"avg_relevance": 0, "domains": 0}
    assert pus.eval_stats([{"confidence": 1.5e300}], [{"domain": 7}]) == {"avg_relevance": 100, "domains": 1}
    assert pus.eval_stats([], []) == {"avg_relevance": 0, "domains": 0}




def test_append_keeps_prior_eval_stats_when_none_supplied(tmp_path):
    pus.append_patterns_used("s", None, [], state_dir=tmp_path, task_session_id="t",
                             eval_stats={"avg_relevance": 50, "domains": 3}, reset=True)
    pus.append_patterns_used("s", None, [], state_dir=tmp_path, hook_event_name="PostToolUse")
    st = json.loads((tmp_path / "patterns-used-main.json").read_text())
    assert st["eval_stats"] == {"avg_relevance": 50, "domains": 3}
