"""The plugin's component map (plugins/ace/docs/technical/COMPONENT_MAP.json) covers the plugin exactly.

Every tracked file under plugins/ace (`git ls-files`, so the untracked node_modules link and byte caches are never walked) belongs to exactly
one component; a component entry ending in `/` owns everything below that folder. Every file a component names exists, every component id is
unique, and every cited `path:line` (paths relative to plugins/ace) points into its file. A commit that adds, removes or moves a file updates
the map in the same commit (docs/technical/ARCHITECTURE.md).
"""
import json
import re
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
PLUGIN = REPO / "plugins" / "ace"
MAP = PLUGIN / "docs" / "technical" / "COMPONENT_MAP.json"
CITE = re.compile(r"([A-Za-z0-9_.@/-]+):(\d+)")
GENERATED = re.compile(r"(^|/)__pycache__/|(^|/)\.in_use$")


def tracked() -> list:
    try:
        out = subprocess.run(["git", "-C", str(REPO), "ls-files", "-z", "--", "plugins/ace"], capture_output=True, check=True).stdout
    except (OSError, subprocess.CalledProcessError):
        pytest.fail("the component map test needs a git checkout: it lists the plugin's tracked files with git ls-files.", pytrace=False)
    names = [n[len("plugins/ace/"):] for n in out.decode("utf-8").split("\0") if n]
    return [n for n in names if not GENERATED.search(n)]


def lines_of(rel: str):
    p = PLUGIN / rel
    if not p.is_file():
        return None
    return len(p.read_text(encoding="utf-8", errors="replace").rstrip("\n").split("\n"))


def citations(v):
    if isinstance(v, str):
        for m in CITE.finditer(v):
            if "/" in m.group(1) or re.search(r"\.(ts|js|py|json|md|sh)$", m.group(1)):
                yield m.group(1), int(m.group(2))
    elif isinstance(v, dict):
        for x in v.values():
            yield from citations(x)
    elif isinstance(v, list):
        for x in v:
            yield from citations(x)


def problems(comps: list, files: list, nlines=lines_of) -> list:
    out, ids, owner = [], {}, {f: [] for f in files}
    have = set(files)
    for c in comps:
        ids[c["id"]] = ids.get(c["id"], 0) + 1
        for f in c["files"]:
            if f.endswith("/"):
                below = [x for x in files if x.startswith(f)]
                if not below:
                    out.append("ABSENT %s (%s)" % (f, c["id"]))
                for x in below:
                    owner[x].append(c["id"])
            elif f in have:
                owner[f].append(c["id"])
            else:
                out.append("ABSENT %s (%s)" % (f, c["id"]))
        for path, line in citations({k: v for k, v in c.items() if k != "files"}):
            n = nlines(path)
            if n is None:
                out.append("CITE %s: no file %s" % (c["id"], path))
            elif not 1 <= line <= n:
                out.append("CITE %s: %s:%d past the end (%d lines)" % (c["id"], path, line, n))
    out += ["NONE %s" % f for f, o in owner.items() if not o]
    out += ["TWICE %s %s" % (f, o) for f, o in owner.items() if len(o) > 1]
    out += ["ID %s" % i for i, n in ids.items() if n > 1]
    return out


@pytest.fixture(scope="module")
def comps():
    return json.loads(MAP.read_text(encoding="utf-8"))["components"]


@pytest.fixture(scope="module")
def files():
    return tracked()


def test_every_tracked_file_in_exactly_one_component_and_every_citation_holds(comps, files):
    assert len(files) > 100
    assert problems(comps, files) == []


def test_a_file_entry_removed_from_the_map_is_found(comps, files):
    plain = next((c, f) for c in comps for f in c["files"] if not f.endswith("/"))
    cut = [dict(c, files=[f for f in c["files"] if f != plain[1]]) if c is plain[0] else c for c in comps]
    assert problems(cut, files) == ["NONE %s" % plain[1]]


def test_a_file_the_map_does_not_know_is_found(comps, files):
    assert problems(comps, files + ["mod/lib/brand_new_file.ts"]) == ["NONE mod/lib/brand_new_file.ts"]


def test_a_named_file_that_does_not_exist_a_double_id_and_a_line_past_the_end_are_found(comps, files):
    a, b = comps[0], comps[1]
    bad = [dict(a, files=a["files"] + ["mod/gone.ts"], entry=["mod/register.ts:999999"]), dict(b, id=a["id"])] + comps[2:]
    got = problems(bad, files)
    assert "ABSENT mod/gone.ts (%s)" % a["id"] in got
    assert "ID %s" % a["id"] in got
    assert any(x.startswith("CITE %s: mod/register.ts:999999 past the end" % a["id"]) for x in got)


def test_without_a_git_checkout_it_says_so_in_one_sentence(tmp_path, monkeypatch):
    monkeypatch.setattr(sys.modules[__name__], "REPO", tmp_path)
    with pytest.raises(pytest.fail.Exception, match="needs a git checkout"):
        tracked()


def test_a_file_in_two_components_is_found(comps, files):
    f = next(f for f in comps[0]["files"] if not f.endswith("/"))
    two = [comps[0], dict(comps[1], files=comps[1]["files"] + [f])] + comps[2:]
    assert problems(two, files) == ["TWICE %s %s" % (f, [comps[0]["id"], comps[1]["id"]])]
