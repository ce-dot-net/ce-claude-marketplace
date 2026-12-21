"""Where the Python helpers and the statusline find a project's logs (ace_project_context.log_root/logs_dir), on real git
repos. The binding itself is the mod's alone: plugins/ace/mod/tests/context.test.ts and project_context.test.ts."""
import os
import sys
from pathlib import Path

import pytest

from _proc import run_bounded

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'plugins/ace/shared-hooks/utils'))
import ace_project_context as apc  # noqa: E402


def git(cwd, *a):
    return run_bounded(['git', '-C', str(cwd), *a], capture_output=True, text=True, check=True).stdout


def mkrepo(path):
    path.mkdir(parents=True)
    git(path, 'init', '-q')
    git(path, 'config', 'user.email', 't@example.invalid')
    git(path, 'config', 'user.name', 't')
    (path / 'README').write_text('x')
    git(path, 'add', 'README')
    git(path, 'commit', '-qm', 'init')
    return path


def test_subfolder_walks_up_to_the_repo(tmp_path):
    main = mkrepo(tmp_path / 'r')
    (main / 'a/b').mkdir(parents=True)
    assert apc.logs_dir(str(main / 'a/b')) == str(main / '.claude/data/logs')


def test_log_root_of_a_worktree_is_the_main_checkout(tmp_path):
    main = mkrepo(tmp_path / 'r')
    wt = tmp_path / 'wt'
    git(main, 'worktree', 'add', '-q', str(wt))
    assert os.path.realpath(apc.log_root(str(wt))) == os.path.realpath(main)


def test_a_forged_commondir_never_moves_the_log_root(tmp_path):
    """A .git file naming a gitdir whose commondir points at an unrelated repo: the logs stay with this checkout."""
    victim = mkrepo(tmp_path / 'victim')
    a, gd = tmp_path / 'a', tmp_path / 'gd'
    a.mkdir()
    gd.mkdir()
    (gd / 'commondir').write_text(str(victim / '.git') + '\n')
    (gd / 'gitdir').write_text(str(a / '.git') + '\n')
    (a / '.git').write_text('gitdir: %s\n' % gd)
    assert apc.log_root(str(a)) == str(a)


def test_the_reader_never_opens_a_fifo_or_reads_past_the_cap(tmp_path):
    os.mkfifo(tmp_path / 'fifo')
    with pytest.raises(OSError):
        apc.read_file(str(tmp_path / 'fifo'))
    (tmp_path / 'big').write_text('x' * (apc.MAX_REPO_FILE + 1))
    with pytest.raises(apc.FileTooLarge):
        apc.read_file(str(tmp_path / 'big'))
