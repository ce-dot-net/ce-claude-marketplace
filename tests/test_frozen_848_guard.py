"""Step status guard: the frozen 8.4.8 copies the step-status property tests compare against really are the e192dfd6 blobs (sha256 of
`git show e192dfd6:<path>`). The redaction files themselves changed on purpose in 8.4.10 (their tests: test_redact_*.py)."""
import hashlib
import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
TRACE_TS_848 = '08cfd9f16ce23a4dc08a239e6853a71de3888965494e20ff749683c0849b3d60'
TEXT_TS_848 = '7a95e5cff1554e04285834ab0d4a7e56f9c76cde8ea696728f862c064aa8096b'  # lib/text.ts (subagentQuery, the gate glue)
AFTER_TASK_848 = '3e8a2cdfc018efe259c3517a7b9d52f5b11e43597c103a7808f4369ca3d96592'


def sha(b):
    return hashlib.sha256(b).hexdigest()


def test_frozen_copies_are_the_8_4_8_blobs():
    # the mod copy differs only in its relative import paths ('./x' -> '../../lib/x', it lives under tests/frozen_848/)
    ts = (REPO / 'plugins/ace/mod/tests/frozen_848/trace.ts').read_text()
    ts = re.sub(r"from '\.\./\.\./lib/", "from './", ts)
    # 8.4.12 (piece 3a) deleted the layout (a) arm from the live code: the mod copy lost its three layout-a fragments, put back here
    ts = ts.replace("import { sha256Hex } from './cohort'", "import { LAYOUT_A_VALUES, sha256Hex } from './cohort'")
    ts = ts.replace("renderControlPct?: number; effort: string", "renderControlPct?: number; renderLayout?: string; effort: string")
    ts = ts.replace("  // 8.4.12 (piece 3a): the layout-a line was deleted here; tests/test_frozen_848_guard.py puts it back before comparing the blob",
                    '  if (a.renderLayout && LAYOUT_A_VALUES.includes(a.renderLayout)) trace.render_layout = a.renderLayout  // layout-a arm: own optional field, render_variant stays budget|full')
    assert sha(ts.encode()) == TRACE_TS_848
    assert sha((REPO / 'tests/fixtures/step-status-base-e192dfd6/ace_after_task.py').read_bytes()) == AFTER_TASK_848


def test_frozen_text_ts_is_the_8_4_8_blob():
    # byte-identical (lib/text.ts has no imports): the 8.4.8 subagentQuery the sub-agent gate property test compares against
    assert sha((REPO / 'plugins/ace/mod/tests/frozen_848/text.ts').read_bytes()) == TEXT_TS_848
