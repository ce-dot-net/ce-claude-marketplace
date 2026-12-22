"""Plugin version and ACE_CLIENT_ID for the Python spawns (stdlib only)."""
import json
import os
from pathlib import Path


def plugin_root():
    return Path(os.environ.get("CLAUDE_PLUGIN_ROOT") or Path(__file__).resolve().parents[2])


def plugin_version():
    try:
        return json.loads((plugin_root() / ".claude-plugin" / "plugin.json").read_text()).get("version") or "0.0.0"
    except Exception:
        return "0.0.0"


def client_id():
    return "claude-code-plugin/%s" % plugin_version()
