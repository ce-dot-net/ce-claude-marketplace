"""The two home tables (plugins/ace/tests-fixtures/home-tables/*.txt, the same lines as the ACE server's tests/data tables) and their .ts twin
(mod/tests/fixtures/home_tables.ts, the one the mod test runner loads) hold the same lines: the mod runner cannot read .txt."""
import json
import re
from pathlib import Path

PLUGIN = Path(__file__).resolve().parents[1] / "plugins" / "ace"


def test_home_tables_twin_agrees():
    ts = (PLUGIN / "mod/tests/fixtures/home_tables.ts").read_text(encoding="utf-8")
    for name, file in (("EVERYDAY", "everyday_home_lines.txt"), ("MUST_HIDE", "must_hide_home_lines.txt")):
        twin = json.loads(re.search(r"export const " + name + r": readonly string\[\] = (\[.*\])\n", ts)[1])
        assert twin == (PLUGIN / "tests-fixtures/home-tables" / file).read_text(encoding="utf-8").splitlines(), name
