"""Step status guard: redaction is byte-identical to ACE 8.4.8 (e192dfd6), and the frozen 8.4.8 copies the step-status property tests
compare against really are the e192dfd6 blobs (sha256 of `git show e192dfd6:<path>`)."""
import hashlib
import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
SHA_848 = {
    'plugins/ace/mod/lib/redact.ts': '417bd236585a0a0f93bb9c1f5ebeb38abad4066fb687fadac44f6303ec1ee862',
    'plugins/ace/mod/lib/redact_rules.ts': '0659e1b1d053399f2e2e416da70ad6bf6030b2238d4ebf492082ca47d97818f4',
    'plugins/ace/shared-hooks/utils/redact.py': 'afcdbcdd1890505c929a10fd0ddee35c9a167121edc6075280981d53919c657d',
}
TRACE_TS_848 = '08cfd9f16ce23a4dc08a239e6853a71de3888965494e20ff749683c0849b3d60'
TEXT_TS_848 = '7a95e5cff1554e04285834ab0d4a7e56f9c76cde8ea696728f862c064aa8096b'  # lib/text.ts (subagentQuery, the gate glue)
AFTER_TASK_848 = '3e8a2cdfc018efe259c3517a7b9d52f5b11e43597c103a7808f4369ca3d96592'


def sha(b):
    return hashlib.sha256(b).hexdigest()


def test_redaction_files_are_byte_identical_to_8_4_8():
    assert {p: sha((REPO / p).read_bytes()) for p in SHA_848} == SHA_848


def test_frozen_copies_are_the_8_4_8_blobs():
    # the mod copy differs only in its relative import paths ('./x' -> '../../lib/x', it lives under tests/frozen_848/)
    ts = (REPO / 'plugins/ace/mod/tests/frozen_848/trace.ts').read_text()
    assert sha(re.sub(r"from '\.\./\.\./lib/", "from './", ts).encode()) == TRACE_TS_848
    assert sha((REPO / 'tests/fixtures/step-status-base-e192dfd6/ace_after_task.py').read_bytes()) == AFTER_TASK_848


def test_frozen_text_ts_is_the_8_4_8_blob():
    # byte-identical (lib/text.ts has no imports): the 8.4.8 subagentQuery the sub-agent gate property test compares against
    assert sha((REPO / 'plugins/ace/mod/tests/frozen_848/text.ts').read_bytes()) == TEXT_TS_848
