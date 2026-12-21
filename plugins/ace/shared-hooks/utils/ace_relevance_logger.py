#!/usr/bin/env python3
"""
ACE Relevance Logger - Tracks pattern relevance metrics

Logs pattern search and injection metrics to measure how relevant
injected patterns are to actual tasks.

Output: .claude/data/logs/ace-relevance.jsonl
"""

import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, Any, Optional


def _utc_now() -> str:
    """UTC ISO-8601 with a trailing 'Z' (v8: one timestamp format everywhere)."""
    return datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')


class ACERelevanceLogger:
    """Logger for pattern relevance metrics with rotation."""

    # v5.4.5: Add rotation to prevent unbounded log growth
    MAX_FILE_SIZE = 50 * 1024 * 1024  # 50MB (v8)
    MAX_BACKUP_FILES = 3  # Keep 3 rotated files

    def __init__(self, log_dir: Optional[str] = None):
        """log_dir None = <log root>/.claude/data/logs (8.1.0: the repo's main checkout, never a subfolder or worktree)."""
        self.base = None
        if log_dir is None:
            try:
                from ace_project_context import log_root
                self.base = log_root()
                log_dir = os.path.join(self.base, '.claude', 'data', 'logs')
            except Exception:
                log_dir = '.claude/data/logs'
        self.log_dir = Path(log_dir)
        self.log_path = self.log_dir / "ace-relevance.jsonl"  # the dir is created on the first (checked) write

    def _rotate_if_needed(self) -> bool:
        """Rotate log file if it exceeds MAX_FILE_SIZE. False = do not write (a planted chain entry, as mod APPEND_SH)."""
        try:
            if not self.log_path.exists():
                return True
            if self.log_path.stat().st_size < self.MAX_FILE_SIZE:
                return True
            for i in range(1, self.MAX_BACKUP_FILES + 1):  # §31 §24 addendum: a symlink/dir in the chain drops the row
                b = self.log_dir / f"ace-relevance.{i}.jsonl"
                if b.is_symlink() or b.is_dir():
                    return False

            # Rotate existing backups (3 -> delete, 2 -> 3, 1 -> 2)
            for i in range(self.MAX_BACKUP_FILES, 0, -1):
                old_path = self.log_dir / f"ace-relevance.{i}.jsonl"
                new_path = self.log_dir / f"ace-relevance.{i+1}.jsonl"
                if i == self.MAX_BACKUP_FILES and old_path.exists():
                    old_path.unlink()  # Delete oldest
                elif old_path.exists():
                    old_path.rename(new_path)

            # Rotate current to .1
            self.log_path.rename(self.log_dir / "ace-relevance.1.jsonl")
        except Exception:
            pass  # Silent fail
        return True

    def _write_log(self, entry: Dict[str, Any]) -> None:
        """Write a log entry to the JSONL file with rotation."""
        try:
            from plugin_data_dir import open_project_log, project_log_unsafe
            if project_log_unsafe(self.log_path, self.base):  # §24: never write through a symlink out of the project
                return
            if not self._rotate_if_needed():
                return
            f = open_project_log(self.log_path, base=self.base)  # creates the dir (relative: cwd may change after init)
            if f is None:
                return
            with f:
                f.write(json.dumps(entry, default=str) + '\n')
        except Exception:
            # Silent fail - don't break hooks for logging
            pass


# Singleton instance for easy import
_logger = None

def get_relevance_logger() -> ACERelevanceLogger:
    """Get singleton relevance logger instance."""
    global _logger
    if _logger is None or (_logger.base is not None and _logger.base != _current_root()):
        _logger = ACERelevanceLogger()  # the hooks chdir to the event cwd: the log follows that repo's root
    return _logger


def _current_root():
    try:
        from ace_project_context import log_root
        return log_root()
    except Exception:
        return None


def log_event(event, **fields) -> None:
    """Generic row (keymap / degenerate skip / playbook_load): rotation + UTC timestamp via _write_log."""
    get_relevance_logger()._write_log({"timestamp": _utc_now(), "event": event, **fields})
