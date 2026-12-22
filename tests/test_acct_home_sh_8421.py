"""8.4.21 security: the OS-home lookup behind the user_messages consent must not use the project's search path (CWE-426).
The REAL script (extracted from mod/lib/sh.ts) runs with a hostile `head`, `id` and `getent` first in PATH and must still print the real account's passwd line."""
import os
import pwd
import re
import subprocess
from pathlib import Path

SH_TS = Path(__file__).resolve().parents[1] / "plugins" / "ace" / "mod" / "lib" / "sh.ts"


def _script() -> str:
    m = re.search(r"export const ACCT_HOME_SH = ((?:'(?:[^'\\]|\\.)*'(?:\s*\+\s*)?)+)", SH_TS.read_text())
    assert m, "ACCT_HOME_SH not found"
    return "".join(re.findall(r"'((?:[^'\\]|\\.)*)'", m.group(1))).replace("\\'", "'")


def _first_home(out: str) -> str:
    f = out.split("\n")[0].strip().split(":")
    return f[8] if len(f) >= 10 else f[5]


def test_the_real_script_ignores_a_hostile_path(tmp_path):
    evil = tmp_path / "evil"
    evil.mkdir()
    for name in ("head", "id", "getent", "cat", "dirname"):
        (evil / name).write_text("#!/bin/sh\necho 'x:x:0:0:x:/evil/repo:/bin/sh'\n")
        (evil / name).chmod(0o755)
    env = {"PATH": f"{evil}:/usr/bin:/bin", "HOME": "/evil/home", "XDG_CONFIG_HOME": "/evil/xdg"}
    r = subprocess.run(["/bin/sh", "-c", _script()], env=env, capture_output=True, text=True, timeout=20)
    assert r.returncode == 0 and "/evil" not in r.stdout, r.stdout
    assert _first_home(r.stdout) == pwd.getpwuid(os.getuid()).pw_dir


def test_every_command_in_the_script_is_an_absolute_path_and_the_path_is_fixed():
    s = _script()
    assert s.startswith("PATH=/usr/bin:/bin; export PATH;")
    for cmd in re.findall(r"(?:^|[;{|&(]\s*|\|\|\s*|\$\(\s*)([A-Za-z_./-]+)(?=\s)", s.replace("PATH=/usr/bin:/bin; export PATH;", "")):
        assert cmd.startswith("/") or cmd in ("export",), cmd
