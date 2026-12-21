#!/usr/bin/env python3
"""Where logs live, for the Python helpers that still run (queue, analyzer, relevance logger) and the statusline.

The project binding itself (resolver and writers) is the mod's alone: mod/context/resolve.ts and index.ts.
Files only: no git spawn, no network. All reads go through `read(path)`."""

import os
import re

MAX_REPO_FILE = 64 * 1024  # a binding file is a few hundred bytes; above this it is never parsed (mirror: resolve.ts)


class FileTooLarge(OSError):
    pass


def read_file(path):
    """Default reader: text, None if missing; directories, non-regular files (a FIFO or device would block or never
    end), files over MAX_REPO_FILE (FileTooLarge) and permission errors raise. Every file the resolver reads (binding
    files, .git, commondir, gitdir, HEAD, git config) is small; at most MAX_REPO_FILE + 1 bytes are ever read."""
    import stat
    try:
        st = os.stat(path)
    except (FileNotFoundError, NotADirectoryError):
        return None
    if stat.S_ISDIR(st.st_mode):
        raise IsADirectoryError(21, 'Is a directory', path)
    if not stat.S_ISREG(st.st_mode):
        raise OSError('not a regular file: %s' % path)
    if st.st_size > MAX_REPO_FILE:
        raise FileTooLarge('larger than %d bytes: %s' % (MAX_REPO_FILE, path))
    with open(path, 'rb') as f:
        data = f.read(MAX_REPO_FILE + 1)
    if len(data) > MAX_REPO_FILE:
        raise FileTooLarge('larger than %d bytes: %s' % (MAX_REPO_FILE, path))
    return data.decode('utf-8')


def _exists(read, path):
    try:
        return read(path) is not None
    except Exception:
        return True  # a directory (or unreadable entry) still exists


def _quiet(read, path):
    try:
        return read(path)
    except Exception:
        return None


def _git(cwd, read, realpath=os.path.realpath):
    """(root, main_root, config_path, untrusted) from files only. root None = not inside a git work tree.

    The worktree topology check behind the log root: a linked
    worktree's main checkout counts only when it verifies like git does it, because commondir is untrusted input:
    realpath(gitdir) == <common>/worktrees/<name>, <gitdir>/gitdir points back at this .git file, <common> has HEAD
    and config, is a `.git` dir (a bare repo has no main checkout), and (e, cli 4.4.2) this .git file is no symlink (one
    to a foreign worktree's .git passes the rest; tested via realpath, the one injected FS hook). Else the worktree's
    own root, no main checkout, no common config (no remote key from a forged one), untrusted=True; spec §9 (a)-(e).
    Mirror: mod/context/resolve.ts git()."""
    d = cwd
    while True:
        dotgit = os.path.join(d, '.git')
        try:
            txt = read(dotgit)
        except Exception:
            return d, None, os.path.join(dotgit, 'config'), False  # .git directory: plain repo
        if txt is not None:
            m = re.match(r'\s*gitdir:\s*(.+?)\s*$', txt)
            if not m:
                return d, None, None, False
            gitdir = os.path.normpath(os.path.join(d, m.group(1)))
            common = _quiet(read, os.path.join(gitdir, 'commondir'))
            if common is None:
                return d, None, os.path.join(gitdir, 'config'), False  # submodule: no main-checkout fallback
            common = os.path.normpath(os.path.join(gitdir, common.strip()))
            back = _quiet(read, os.path.join(gitdir, 'gitdir'))
            rp = realpath
            ok = (rp(gitdir) == rp(os.path.join(common, 'worktrees', os.path.basename(gitdir)))
                  and back is not None and rp(os.path.join(gitdir, back.strip())) == rp(dotgit)
                  and _exists(read, os.path.join(common, 'HEAD')) and _exists(read, os.path.join(common, 'config'))
                  and os.path.basename(rp(common)) == '.git'
                  and rp(dotgit) == os.path.join(rp(d), '.git'))
            if not ok:
                return d, None, None, True
            return d, os.path.dirname(common), os.path.join(common, 'config'), False
        parent = os.path.dirname(d)
        if parent == d:
            return None, None, None, False
        d = parent


def repo_roots(cwd, read=read_file):
    """(git root or None, main checkout root or None) from files only."""
    root, main_root, _, _ = _git(os.path.normpath(cwd), read)
    return root, main_root


def log_root(cwd=None):
    """Where logs and per-repo state live: the main checkout of a worktree, else the git root, else cwd."""
    cwd = os.path.abspath(cwd or os.getcwd())
    root, main_root = repo_roots(cwd)
    return main_root or root or cwd


def logs_dir(cwd=None):
    return os.path.join(log_root(cwd), '.claude', 'data', 'logs')
