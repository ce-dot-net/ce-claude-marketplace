---
disable-model-invocation: true
model: claude-haiku-4-5
description: Show top patterns + last session summary on return to a session
argument-hint: "[--hours N]"
allowed-tools: Bash(python3:*), Read
---

# ACE Recap

Quick recap when you return to a Claude Code session: top patterns used recently +
last task summary. Reads local ACE telemetry (`ace-relevance.jsonl`); no server roundtrip.

Complements Claude Code's built-in `/recap` with ACE-specific pattern context.

## Steps

1. **The log** is the repo root's `.claude/data/logs/ace-relevance.jsonl` (the main checkout of a worktree; the
   analyzer finds it through the plugin core). Nothing to resolve here.

2. **Build recap.** Invoke the local analyzer with `--mode recap`:
   ```bash
   ANALYZER="${CLAUDE_PLUGIN_ROOT}/shared-hooks/utils/ace_insights_analyzer.py"
   python3 "$ANALYZER" --mode text --hours "${HOURS:-12}"
   ```

3. **Output structure** (rendered by the analyzer; the same text as `/ace-insights` and the mod's model-free answer):
   - the first line: `Tasks` (a task = one task id whose first main prompt search lies in these hours, the task rule of
     `--mode stations`) and the main searches, with one line saying what a task is
   - `Did the search results help?` per origin group (the newest released version with enough tasks; private builds are
     only pointed to there, their rows are printed once, in `By plugin version`), then `By plugin version`, `By session mode`
   - used per main task (subagents apart), the search path (gate_mode, rendered_n, pool, late, errors, bad values), the
     learn outcome per task and per subagent run, the newer rows' blocks (evidence, reactions and votes, action search,
     turn ends, peer closes, prompt skips, mid-turn texts, vote offers, show receipts), shown per task, repeated showing
   - **learn health** (unsent learns, 0 applied ids, lost, parked, retries), skips, binding states, domain-shift cache hits,
     `mods:`, `held back:` and `repeats:` lines

   Counts and closed labels only (no prompt text, no raw reasons). Not in this output any more: evidenced use per arm, engine
   lib / cli, rejections, the vote rows and per-vote lines, the search cache, the domain-shift line of the search path, the
   "What changed" footer, the last task, the named-agent prompt line and the session ends. CLI only: `--split ISO ISO`
   prints used per window, `--logs FILE...` reads other logs.

4. **Be terse.** This is a returning-user view. No analysis, no recommendations.
   If `--hours` produced 0 events, say so in one sentence and stop.

## Notes

- This command does NOT call `ace-cli` — it's a pure local read.
- If `ace_insights_analyzer.py` lacks `--mode recap`, fall back to `--mode text` and
  print only the first ~20 lines.
- Use `--hours 12` as default; user can override via argument.
