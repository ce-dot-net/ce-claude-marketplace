---
disable-model-invocation: true
model: claude-haiku-4-5
description: Show top patterns + last session summary on return to a session
argument-hint: "[--hours N]"
allowed-tools: Bash(${CLAUDE_PLUGIN_ROOT}/scripts/ace-cli:*), Bash(python3:*), Read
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

3. **Output structure** (rendered by the analyzer):
   - **Last task** — its prompt, `used N/M` (evidenced use), outcome, whether the learn was sent
   - **Evidenced use per arm** (budget / full), **learn health** (unsent learns, 0 applied ids, retries, engine lib/cli),
     **skips, rejections, binding states, domain-shift cache hits**. The same text as `/ace-insights` Step 1 and the
     mod's model-free answer.

   Since 8.4.17 the text opens with one line, `Brachten die Suchergebnisse etwas?` (USED share = tasks with at least one
   used lesson / tasks, the share of tasks whose learn was dispatched or sinked, the biggest loss class; `TOO SMALL` under
   30 tasks), then used per main task (subagents apart), the search path (gate_mode, rendered_n, pool, cache, late, errors),
   the learn outcome per task (dispatched, sinked, skipped per reason, lost, replaced, neither, ...) and a short
   "What changed" footer with the log definition breaks. The headline says how many main tasks have no execution row (not in the share) and gives the USED share over tasks with an execution row and over all main tasks. Counts and closed labels only (no prompt text, no raw reasons); the domain-shift searches, the search cache and the learn outcome per subagent run each have their own line; `Last task` and `Learn health` split main and subagents and print an unknown result as `unbekannt`. CLI only: `--split ISO ISO` prints used per window, `--logs FILE...` reads other logs.

4. **Be terse.** This is a returning-user view. No analysis, no recommendations.
   If `--hours` produced 0 events, say so in one sentence and stop.

## Notes

- This command does NOT call `ace-cli` — it's a pure local read.
- If `ace_insights_analyzer.py` lacks `--mode recap`, fall back to `--mode text` and
  print only the first ~20 lines.
- Use `--hours 12` as default; user can override via argument.
