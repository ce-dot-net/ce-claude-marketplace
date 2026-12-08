#!/usr/bin/env python3
"""
Git context extraction utilities for ACE learning pipeline.

Per Issue #6: Add git context to ExecutionTrace for AI-Trail correlation.
This allows correlating learning patterns with specific commits and changes.

v5.2.10: Initial implementation
v5.2.11: Fix files_changed to return List[str] instead of int (Issue #7)
"""

import subprocess
import os
import json
import re
from typing import Optional, Dict, List
from pathlib import Path


def is_git_repo(repo_path: str) -> bool:
    """
    Check if path is inside a git repository.

    Args:
        repo_path: Path to check

    Returns:
        True if inside a git repository
    """
    if not repo_path:
        return False

    try:
        result = subprocess.run(
            ['git', 'rev-parse', '--is-inside-work-tree'],
            cwd=repo_path,
            capture_output=True,
            text=True,
            timeout=5
        )
        return result.returncode == 0 and result.stdout.strip() == 'true'
    except Exception:
        return False


# git minimisation (DSGVO): the trace's git object carries commit_hash (required by the server), timestamp, files_changed,
# insertions, deletions and commit_is_fix only; no author, author_email, branch or commit message. Mod twin: io/spawn.ts gitContext.
FIX_RE = re.compile(r'\b(revert|fix|fixes|fixed|hotfix|bugfix)\b', re.I | re.A)


def commit_is_fix(subject) -> bool:
    """Is the commit subject a fix or a revert? ASCII word boundaries (re.A) as in the mod's JS regex."""
    return bool(FIX_RE.search(subject or ''))


def valid_git_context(ctx):
    """The trace's `git` only with a non-empty string commit_hash (server "144": GitContext.commit_hash is REQUIRED; git {},
    {session_commits: []} or a null hash = 422 and the whole trace is lost). Else None: no git key. Mod twin: lib/trace.ts buildTrace."""
    return ctx if isinstance(ctx, dict) and isinstance(ctx.get('commit_hash'), str) and ctx['commit_hash'] else None


def get_git_context(repo_path: str) -> Optional[Dict]:
    """
    Extract comprehensive git context from repository.

    Per Issue #6: Capture current commit state for AI-Trail correlation.

    Args:
        repo_path: Path to git repository

    Returns:
        Dict with git context or None if not a git repo
        {
            'commit_hash': str,
            'commit_is_fix': bool,  (subject matched FIX_RE; the subject itself is not returned)
            'timestamp': str (ISO format),
            'files_changed': List[str],  # List of changed file paths
            'insertions': int,
            'deletions': int
        }
    """
    if not repo_path or not is_git_repo(repo_path):
        return None

    context = {}

    try:
        # Get commit hash
        result = subprocess.run(
            ['git', 'rev-parse', 'HEAD'],
            cwd=repo_path,
            capture_output=True,
            text=True,
            timeout=5
        )
        if result.returncode == 0:
            context['commit_hash'] = result.stdout.strip()

        # Get commit message
        result = subprocess.run(
            ['git', 'log', '-1', '--format=%s'],
            cwd=repo_path,
            capture_output=True,
            text=True,
            timeout=5
        )
        if result.returncode == 0:
            context['commit_is_fix'] = commit_is_fix(result.stdout.strip().split('\n', 1)[0])  # the subject itself is never sent
        else:
            context['commit_is_fix'] = False  # = mod: no readable subject is no fix

        # Get author name

        # Get author email

        # Get timestamp (ISO format)
        result = subprocess.run(
            ['git', 'log', '-1', '--format=%aI'],
            cwd=repo_path,
            capture_output=True,
            text=True,
            timeout=5
        )
        if result.returncode == 0:
            context['timestamp'] = result.stdout.strip()

        # Get branch name

        # Get diff stats (insertions, deletions)
        result = subprocess.run(
            ['git', 'diff', '--stat', 'HEAD~1..HEAD'],
            cwd=repo_path,
            capture_output=True,
            text=True,
            timeout=10
        )
        if result.returncode == 0:
            stats = parse_diff_stat(result.stdout)
            context['insertions'] = stats['insertions']
            context['deletions'] = stats['deletions']
        else:
            # Fallback: first commit has no parent
            context['insertions'] = 0
            context['deletions'] = 0

        # Get files changed as list of paths (Issue #7 fix)
        commit_hash = context.get('commit_hash', 'HEAD')
        context['files_changed'] = get_changed_file_paths(repo_path, commit_hash)

        return context if context.get('commit_hash') else None

    except subprocess.TimeoutExpired:
        return None
    except Exception:
        return None


def parse_diff_stat(diff_output: str) -> Dict[str, int]:
    """
    Parse git diff --stat output to extract statistics.

    Example output:
        "3 files changed, 45 insertions(+), 12 deletions(-)"

    Args:
        diff_output: Output from git diff --stat

    Returns:
        Dict with files_changed, insertions, deletions
    """
    stats = {
        'files_changed': 0,
        'insertions': 0,
        'deletions': 0
    }

    if not diff_output:
        return stats

    # Parse the summary line (last line)
    lines = diff_output.strip().split('\n')
    if not lines:
        return stats

    summary = lines[-1]

    # Extract files changed
    files_match = re.search(r'(\d+)\s+files?\s+changed', summary)
    if files_match:
        stats['files_changed'] = int(files_match.group(1))

    # Extract insertions
    ins_match = re.search(r'(\d+)\s+insertions?\(\+\)', summary)
    if ins_match:
        stats['insertions'] = int(ins_match.group(1))

    # Extract deletions
    del_match = re.search(r'(\d+)\s+deletions?\(-\)', summary)
    if del_match:
        stats['deletions'] = int(del_match.group(1))

    return stats


def get_changed_file_paths(repo_path: str, commit: str = "HEAD") -> List[str]:
    """
    Get list of files changed in a commit.

    Per Issue #7: Return actual file paths instead of integer count.
    Server expects files_changed as List[str], not int.

    Args:
        repo_path: Path to git repository
        commit: Commit hash to check (default: HEAD)

    Returns:
        List of file paths changed in the commit
    """
    if not repo_path or not is_git_repo(repo_path):
        return []

    try:
        result = subprocess.run(
            ['git', 'diff', '--name-only', f'{commit}~1', commit],
            cwd=repo_path,
            capture_output=True,
            text=True,
            timeout=10
        )
        if result.returncode == 0:
            return [f for f in result.stdout.strip().split('\n') if f]

        # Fallback: first commit has no parent, use show instead
        result = subprocess.run(
            ['git', 'show', '--name-only', '--format=', commit],
            cwd=repo_path,
            capture_output=True,
            text=True,
            timeout=10
        )
        if result.returncode == 0:
            return [f for f in result.stdout.strip().split('\n') if f]

        return []

    except subprocess.TimeoutExpired:
        return []
    except Exception:
        return []


def _git_out(repo_path: str, *args: str) -> Optional[str]:
    try:
        r = subprocess.run(['git', *args], cwd=repo_path, capture_output=True, text=True, timeout=5)
    except Exception:
        return None
    return r.stdout.strip() if r.returncode == 0 else None


def head_sha(repo_path: str) -> Optional[str]:
    """HEAD's sha, or None (no repo, unborn HEAD, git failed). Mod twin: io/spawn.ts headSha."""
    return (_git_out(repo_path, 'rev-parse', 'HEAD') or None) if repo_path and os.path.isdir(repo_path) else None


def session_commits(repo_path: str, start: Optional[str], end: Optional[str]) -> Optional[List[str]]:
    """The commits HEAD gained in the task (start = the task state's start_head), oldest first: start..end when start is an ancestor of end; start None
    (no repo / unborn HEAD at start) = [end]; None (send no list) when there is no end or start is no ancestor."""
    if not end:
        return None
    if not start:
        return [end]
    if _git_out(repo_path, 'merge-base', start, end) != start:
        return None
    out = _git_out(repo_path, 'rev-list', '--reverse', '%s..%s' % (start, end))
    return None if out is None else [c for c in out.split('\n') if c]
