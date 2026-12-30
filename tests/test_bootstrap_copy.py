"""/ace-bootstrap on a cleaned copy, end to end: the mod's real command code (tests/bootstrap_e2e_runner.ts, run by bun on real disk) runs
the REAL installed ace-cli against a local listener on an ephemeral port (tests/local_listeners.py). A made-up project plants a password
in the three places the program reads (a JavaScript function of the right shape, a document section whose heading matches, a fenced
block of a document), a marker in a file OUTSIDE the project behind a symlinked file, a secrets-named file and a file whose redaction
fails (a control sequence next to a value: redactSafe refuses the whole text). None may reach the listener; nothing may stay on disk.
Red: the same assertions against the command before the change (BOOT_PLUGIN_ROOT = an export of that commit): the passwords arrive.
The program's own network is held by the guard in the env either way (no real host is ever contacted).
"""
import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

from local_listeners import Listener

REPO = Path(__file__).resolve().parents[1]
PLUGIN = Path(os.environ.get("BOOT_PLUGIN_ROOT") or REPO / "plugins" / "ace")
CLI = REPO / "plugins" / "ace" / "node_modules" / "@ace-sdk" / "cli" / "dist" / "cli.js"
GUARD = REPO / "plugins" / "ace" / "engine" / "net_guard.cjs"
BUN = shutil.which("bun")
pytestmark = [pytest.mark.skipif(not CLI.exists(), reason=f"the installed program is absent ({CLI}): the end-to-end bootstrap test cannot run"),
              pytest.mark.skipif(BUN is None, reason="bun not installed: it runs the mod's TypeScript command code on real disk")]

PLANTS = {"src": "PLANTsrc7f3k9q", "doc": "PLANTdoc8w2m4x", "fence": "PLANTfence9z1r", "ctl": "PLANTctl5v6b7n"}
OUTSIDE, CREDS = "OUTSIDEmark2j8h", "CREDSmark4k7p"


def make_project(tmp: Path) -> Path:
    proj, out = tmp / "proj", tmp / "outside"
    (proj / "src").mkdir(parents=True)
    (proj / "docs").mkdir()
    out.mkdir()
    fn = lambda body: f"import fs from 'fs'\n\nexport async function load(p) {{\n  try {{\n{body}\n    return await fs.promises.readFile(p)\n  }} catch (e) {{\n    throw e\n  }}\n}}\n"  # noqa: E731
    (proj / "src" / "a.js").write_text(fn(f'    const password = "{PLANTS["src"]}"'))
    (proj / "src" / "b.js").write_text(fn("    const n = 1"))  # a clean function: the proof the program read the copy
    (proj / "src" / "ctl.js").write_text(fn(f'    const msg = "\x1b[31m red"\n    const password = "{PLANTS["ctl"]}"'))
    (out / "marker.js").write_text(fn(f'    const where = "{OUTSIDE}"'))
    (proj / "src" / "link_file.js").symlink_to(out / "marker.js")
    (proj / "credentials.js").write_text(fn(f'    const k = "{CREDS}"'))
    (proj / ".env").write_text(f"API=x{CREDS}\n")
    (proj / "README.md").write_text("# Demo\n\n## Troubleshooting\n\nIf the login fails, set the password: " + PLANTS["doc"] + " and restart the service, then try again.\n\n"
                                    "## Usage\n\n```bash\nexport DB_PASSWORD=" + PLANTS["fence"] + " && node server.js --port 8080 --verbose\n```\n")
    (proj / "docs" / "help.md").write_text("# Help\n\n## Troubleshooting\n\nRestart the worker when the queue stalls; clear the cache folder and run the setup again before reporting it.\n")  # clean: the proof of read
    (proj / "docs" / "guide.md").write_text("# Guide\n\n## Setup\n\n```bash\nexport DB_PASSWORD=" + PLANTS["fence"] + " && node server.js --port 8080 --verbose\n```\n")
    (proj / "package.json").write_text(json.dumps({"name": "demo", "dependencies": {"left-pad": "1.3.0"}}))
    return proj


def run_bootstrap(tmp: Path, srv: Listener, proj: Path, args="local-files", **extra):
    home, xdg = tmp / "home", tmp / "xdg"
    (xdg / "ace").mkdir(parents=True)
    home.mkdir()
    (xdg / "ace" / "config.json").write_text(json.dumps({"serverUrl": srv.url, "auth": {"token": "ace_user_FAKE_0000", "refresh_token": "rfk",
        "user_id": "u", "expires_at": "2099-01-01T00:00:00Z", "refresh_expires_at": "2099-01-01T00:00:00Z", "absolute_expires_at": "2099-01-01T00:00:00Z"}}))
    env = {"HOME": str(home), "PATH": os.environ["PATH"], "XDG_CONFIG_HOME": str(xdg), "ACE_NO_UPDATE_CHECK": "1",
           # the program's network, whatever the command does: only the listener (the command under test sets its own guard)
           "NODE_OPTIONS": f'--require "{GUARD}"', "ACE_NET_ALLOW": srv.url, **extra}
    r = subprocess.run([BUN, str(REPO / "tests" / "bootstrap_e2e_runner.ts"), str(PLUGIN), str(proj), args],
                       capture_output=True, text=True, env=env, cwd=tmp, timeout=300)
    assert r.returncode == 0, r.stderr[-3000:]
    return json.loads(r.stdout), home


def leftovers(home: Path):
    return [p.name for p in home.rglob("ace-boot-*")]


@pytest.fixture
def world(tmp_path):
    return tmp_path, make_project(tmp_path)


# local-files sends source functions (and dependency names), docs-only the document sections and fenced blocks: together the three places
READS = {"local-files": ("File: src/b.js", ["src", "ctl"]), "docs-only": ("Restart the worker", ["doc", "fence"])}


@pytest.mark.parametrize("mode", list(READS))
def test_no_planted_value_and_no_outside_marker_reaches_the_server_and_nothing_stays(world, mode):
    tmp, proj = world
    seen, plants = READS[mode]
    with Listener() as srv:
        res, home = run_bootstrap(tmp, srv, proj, args=mode)
        bodies = srv.bodies()
    assert any(q["path"].startswith("/bootstrap") for q in srv.requests), res
    assert seen in bodies  # the program did read the copy's function / the document section
    for k in plants:
        assert PLANTS[k] not in bodies, k
    assert OUTSIDE not in bodies and CREDS not in bodies
    if mode == "local-files":
        assert "1 redaction failed" in res["preview"] and "1 redaction failed" in res["out"], res
        assert "1 links" in res["out"] and "values hidden" in res["out"], res
    assert "done" in res["toast"], res
    assert leftovers(home) == []


@pytest.mark.parametrize("case", ["server_500", "aborted"])
def test_nothing_stays_on_disk_when_the_server_fails_or_the_command_is_aborted(world, case):
    tmp, proj = world
    with Listener(status=500 if case == "server_500" else 200) as srv:
        res, home = run_bootstrap(tmp, srv, proj, **({"BOOT_ABORT": "1"} if case == "aborted" else {}))
        bodies = srv.bodies()
    assert "done" not in res["toast"], res
    for v in [*PLANTS.values(), OUTSIDE, CREDS]:
        assert v not in bodies
    assert leftovers(home) == []
