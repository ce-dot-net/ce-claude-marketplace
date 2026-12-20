"""8.1.0 review: no markdown command may need jq (ace-configure exited 1 without it, ace-doctor read the global
config through it). JSON fields come from `scripts/ace-context --get/--rows` (the plugin's Python core) instead."""
import json
import re
import subprocess
from _proc import run_bounded  # noqa: E402
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
CMDS = sorted((REPO / 'plugins/ace/commands').glob('*.md'))
CTX = str(REPO / 'plugins/ace/scripts/ace-context')


@pytest.mark.parametrize('md', CMDS, ids=[p.name for p in CMDS])
def test_no_md_command_requires_jq(md):
    """jq only behind a `command -v jq` guard with a fallback; none of ours needs it at all, so: no jq anywhere."""
    hits = [f'{i}: {l.strip()}' for i, l in enumerate(md.read_text().splitlines(), 1) if re.search(r'\bjq\b', l)]
    assert not hits, f'{md.name} uses jq:\n' + '\n'.join(hits)


def get(doc, *args, stdin=None):
    p = run_bounded([CTX, *args], input=stdin if stdin is not None else json.dumps(doc), capture_output=True, text=True)
    return p.returncode, p.stdout


