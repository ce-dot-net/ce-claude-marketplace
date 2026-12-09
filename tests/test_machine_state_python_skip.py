"""8.4.7: the Python Stop (guarded seats) skips a task state that carries task_origin: only the mod learns machine tasks."""
import re
from pathlib import Path

SRC = (Path(__file__).resolve().parent.parent / "plugins" / "ace" / "shared-hooks" / "ace_after_task.py").read_text()


def test_python_stop_skips_machine_state():
    i = SRC.index("# STEP 2: QUALITY GATE")
    block = SRC[i:i + 900]
    assert re.search(r"get\('task_origin'\)", block) and "machine_state or is_trivial_task" in block
