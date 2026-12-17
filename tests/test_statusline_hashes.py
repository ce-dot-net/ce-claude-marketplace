"""8.4.12: the mod replaces an installed statusline copy only when it equals a version the plugin shipped (mod/lib/statusline_hashes.ts). A release that
edits scripts/ace_statusline.sh must add the new script's sha256 there, so the NEXT release still recognises it as a shipped copy."""
import hashlib
import re
from pathlib import Path

ACE = Path(__file__).resolve().parent.parent / "plugins" / "ace"


def test_the_current_statusline_script_is_in_the_shipped_hash_list():
    ts = (ACE / "mod" / "lib" / "statusline_hashes.ts").read_text()
    listed = set(re.findall(r"'([0-9a-f]{64})'", ts))
    now = hashlib.sha256((ACE / "scripts" / "ace_statusline.sh").read_bytes()).hexdigest()
    assert now in listed, "add sha256(scripts/ace_statusline.sh) = %s to mod/lib/statusline_hashes.ts" % now
