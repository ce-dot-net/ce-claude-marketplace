"""TDD: ACE_CLIENT_ID env var for per-extension analytics tracking.

SessionStart sets ACE_CLIENT_ID=claude-code via CLAUDE_ENV_FILE
so the ACE server can distinguish Claude Code plugin traffic.
"""
from pathlib import Path

PLUGIN_ROOT = Path(__file__).parent.parent / 'plugins' / 'ace'
SCRIPTS_DIR = PLUGIN_ROOT / 'scripts'
INSTALL_CLI = PLUGIN_ROOT / 'shared-hooks' / 'ace_install_cli.py'  # v8: shim execs this


