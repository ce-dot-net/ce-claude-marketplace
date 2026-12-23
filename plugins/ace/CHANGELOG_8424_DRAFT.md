## [8.4.24] - DRAFT (not in CHANGELOG.md; version files not bumped)

### Added
- `action_trigger` capability (plugins/ace/mod/handlers/action_trigger.ts). OFF until the server announces `action_trigger` in `supports` (announced from server 5.15.187). Without the announcement nothing runs.
  - Search: origin `action`, engine only (no ace-cli fallback, no retry), 750 ms budget, once per task, main agent only, fail-open, path allow-list.
  - Search payload carries `arm: 'control'|'treatment'` as its own field, only for origin `action` (omitted when the arm is unreadable). engine/search.js passes exactly those two values and only together with origin `action`; anything else (other strings, arrays, `'control '`, long strings) is dropped. Treatment keeps its retrieval_id as before.
  - Treatment arm: shows `<ace-patterns-action op=...>` with the retrieved lessons.
  - Control arm: runs the same search (counterfactual), shows nothing, logs `retrieval_id` and the lesson ids.
  - Log row: `event: action_trigger` through relLog (fields: arm, shown, retrieval_id, query_len, patterns_injected, ok, timed_out).
- `plugin_version` in every relLog row (ace-relevance.jsonl) and a strict line in the analyzer (shared-hooks/utils/ace_insights_analyzer.py). Golden normalizer (tests/vote_scenarios.ts) strips it for `event` rows.

### Fixed
- 6 TypeScript errors in mod/handlers/action_trigger.ts (`Sess | null` passed to relLog; `arm` narrowed to never). `claude plugin validate --strict` failed on them, and so did tests/e2e/test_mod_claude_cli.py::test_validate_strict_is_clean_and_lists_the_mod_hooks; the strict check would have failed the release. No behaviour change.

### Tests
- New: mod/tests/action_trigger.test.ts, mod/tests/plugin_version_row.test.ts, tests/test_insights_plugin_version_8424.py.

### Known gaps
- Rows not written via relLog carry no `plugin_version`: contextLog, permission gate, learn child (lib/trace.ts), update launcher.
- The 750 ms kill is pinned only through `timeoutMs` (no test observes the actual kill).
- Server-side effect of control-arm retrievals on success-eval and bandit is unchecked.
