#!/usr/bin/env python3
"""8.4.0: after an auth failure (401 / not logged in / session expired) the search path makes NO further authenticated
call (engine or ace-cli: each one is a GET /config on the server) until the token file changes.
Marker <data root>/auth-rejected holds sha256 of ~/.config/ace/config.json (never the token). Mod twin: mod/tests/auth_guard.test.ts."""
import hashlib
import importlib
import os
import sys
from pathlib import Path

import pytest

import test_pin_backoff as T  # fake ace-cli fixture (mode via ACE_FAKE_PIN_MODE)

fake = T.fake
_search = T._search


def _cfg(tmp_path, text):
    p = Path(os.environ["XDG_CONFIG_HOME"]) / "ace" / "config.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text)
    return p








# 8.4.1: the same 30-minute self-heal as the mod (mod/io/auth.ts AUTH_HOLD_MS): the hold counts while the marker is younger than
# 30 min; a missing stat or a future mtime counts as expired; any value other than the token hash ('ok' = released) is not held.
def _held_marker(fake, text):
    m = fake.pdd.data_root() / "auth-rejected"
    m.parent.mkdir(parents=True, exist_ok=True)
    m.write_text(text)
    return m


@pytest.mark.parametrize("age,held", [(30 * 60 - 1, True), (30 * 60, False), (-60, False)])
def test_hold_expires_after_30_minutes(fake, monkeypatch, tmp_path, age, held):
    import time
    _cfg(tmp_path, "{}")
    m = _held_marker(fake, hashlib.sha256(b"{}").hexdigest())
    now = 1_900_000_000.0
    os.utime(m, (now - age, now - age))
    monkeypatch.setattr(time, "time", lambda: now)
    assert fake.cli._auth_held() is held


def test_released_marker_is_not_held(fake, tmp_path):
    _cfg(tmp_path, "{}")
    _held_marker(fake, "ok")
    assert fake.cli._auth_held() is False
