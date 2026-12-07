"""S0 of the Python retirement: the mod's tool.call / agent.spawn replace the Python
PreToolUse(Agent) stash and PostToolUse(Read|Glob|Grep) domain-shift hooks (hooks.json, shims, scripts all gone)."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / "plugins" / "ace"


def test_hooks_json_has_no_pretooluse_and_no_read_glob_grep_posttooluse():
    hooks = json.loads((ROOT / "hooks" / "hooks.json").read_text())["hooks"]
    assert "PreToolUse" not in hooks
    assert not any(m.get("matcher") == "Read|Glob|Grep" for m in hooks.get("PostToolUse", []))


def test_the_two_hooks_shims_and_python_are_gone():
    for rel in ("scripts/ace_pretooluse_agent_stash.sh", "scripts/ace_posttooluse_domain_inject.sh",
                "shared-hooks/ace_agent_prompt_stash.py", "shared-hooks/ace_domain_shift.py"):
        assert not (ROOT / rel).exists(), rel
