"""WP-E review fixes (the statusline ones; the doctor markdown they also pinned is gone with its mod twin, 8.4.12)."""
import re, subprocess, json, os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / "plugins" / "ace"
SL = (ROOT / "commands" / "ace-statusline-setup.md").read_text()
SCRIPT = ROOT / "scripts" / "ace_statusline.sh"


def test_statusline_setup_uses_braced_root():
    assert "$CLAUDE_PLUGIN_ROOT" not in SL.replace("${CLAUDE_PLUGIN_ROOT}", "")


def test_statusline_bounded_tail_and_zero_quality(tmp_path):
    logs = tmp_path / ".claude" / "data" / "logs"
    logs.mkdir(parents=True)
    pad = json.dumps({"event": "search", "patterns_injected": 999, "avg_confidence": 0.1}) + "\n"
    with open(logs / "ace-relevance.jsonl", "w") as f:
        for _ in range(60000):  # > 2MB
            f.write(pad)
        f.write(json.dumps({"event": "search", "patterns_injected": 3, "avg_confidence": 0.5}) + "\n")
    (logs / "ace-review-result.json").write_text(json.dumps({"quality_pct": 0, "helpful_pct": 80}))
    r = subprocess.run(["bash", str(SCRIPT)], input=json.dumps({"cwd": str(tmp_path)}),
                       capture_output=True, text=True, timeout=30)
    assert "80%" not in r.stdout
