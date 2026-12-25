"""The server fixture plugins/ace/mod/tests/fixtures/declare_classes.json and its .ts twin (the one the mod test runner loads) hold the same
text: the mod runner cannot read .json, so the check script runs here."""
import shutil
import subprocess
from pathlib import Path

import pytest

FIX = Path(__file__).resolve().parents[1] / 'plugins/ace/mod/tests/fixtures'
NODE = shutil.which('node')


@pytest.mark.skipif(not NODE, reason='node not on PATH')
def test_declare_classes_twin_agrees():
    p = subprocess.run([NODE, str(FIX / 'declare_classes_twin.mjs')], capture_output=True, text=True, timeout=60)
    assert p.returncode == 0, p.stderr
