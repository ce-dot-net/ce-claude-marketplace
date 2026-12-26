# ACE plugin tests

```bash
python3 -m pytest tests -q -p no:cacheprovider            # main suite (~1-7 min wall; subprocess-heavy)
python3 -m pytest plugins/ace/tests -q -p no:cacheprovider # plugin-local unit tests
ACE_E2E=1 python3 -m pytest tests/e2e -q                   # hook e2e, v8 target behavior
```

Stdlib + pytest only. Runs on Python 3.9 (stock macOS `/usr/bin/python3`) through current.
CI: `.github/workflows/tests.yml` (ubuntu + macos, Python 3.9 + 3.12).

## Hermetic environment (`tests/conftest.py`)

Applied before collection, for every test:

- `HOME`, `CLAUDE_PLUGIN_DATA`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME` point into one temp dir per run.
- All `ACE_*` variables (except `ACE_E2E`, `ACE_PLUGIN_ROOT_UNDER_TEST`) and `CLAUDE_CODE_SESSION_ID`,
  `CLAUDE_PROJECT_DIR`, `CLAUDE_PLUGIN_ROOT`, `CLAUDE_ENV_FILE` are removed. Inside a Claude Code
  session these come from the real project's `.claude/settings.json`; set what a test needs with
  `monkeypatch.setenv` or an explicit subprocess `env`.
- Each test runs with `cwd` = its own temp dir, so hooks that resolve `.claude/...` relative to cwd
  never write into the checkout.
- A fake `ace-cli` (plus an `npm` stub) is first on `PATH`. It appends `{"argv": [...], "stdin": "..."}`
  per call to `$ACE_FAKE_CLI_LOG` (per test) and prints `{"count":0,"similar_patterns":[]}` for
  `search`, `{}` for `learn` and everything else, `4.2.2` for `--version`. The `fake_cli_calls`
  fixture returns the current test's calls. Tests that genuinely need the real CLI use
  `@pytest.mark.real_ace_cli` (this only removes the fake from `PATH`; `HOME`/`XDG_CONFIG_HOME` stay
  sandboxed, so a real CLI has no auth/config unless the test provides it; no test uses it today). Nothing in the suite may call the network.

## e2e (`tests/e2e/`, gated by `ACE_E2E=1`)

8.4.12: the Python hooks and their hook-routing harness are gone (the mod is the only chain). What stays: `test_e2e_trace_delivery.py` (the real
`@ace-sdk/core` against a localhost fake server: the engine learn, the queue replay, the mod's detached learn), `test_mod_claude_cli.py` (the release
gate `claude plugin validate --strict`; the mod suite, `claude plugin test`, is its own CI step) and the committed goldens under `fixtures/mod`.
