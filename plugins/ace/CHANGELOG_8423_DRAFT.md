## [8.4.23] - DRAFT

### Fixed / Changed
- Last-main-applied record is kept past a task-less human answer (it no longer drops the vote target). The record follows the refreshed `answer_tail`, is flagged `kept_past_taskless`, and that flag skips the model vote path.
- Phrase-only gate: a kept record votes by phrase only, never by the model path.
- PyFloat fixes: the kept record is written with `pyDumps` in `handlers/turn.ts`, so a fractional `at` survives. Parked-vote rewrites in `io/vote.ts` (:104, :139) use `pyDumps`, so fractional `at` / `model_conf` survive.
- `rejection_check` rows log `shown_count`, `evidenced_count` and `vote_scope` (tri-state: true / false / absent). Counts and a boolean only. Vote rows carry `kept_past_taskless`.
- Delivery boundary for evidence credit, per lesson: a lesson earns used credit only from tool steps after the step that delivered it (later-step-only rule; the delivering step and earlier ones give none). Applies to model credit and to answer text. Haiku / self-eval gate `touch`. "Patterns used" text counts only with a later step. Sub-agent and first-wins cases covered.

### Tests
- 3 new test files: main_applied_keep (16), vote_pyfloat (3), evidence_delivery_boundary (16) = 35 new tests; existing vote_scenarios golden normalizer adjusted.
- Mod suite on the merged tip: 3592 pass, 0 fail, 117 files.

### Known gaps
- The band `vote_cast` row has no `kept_past_taskless`.
- The `touch` rule is weak.
- Precision risk: "danke" after a task-less answer votes on the earlier task.
