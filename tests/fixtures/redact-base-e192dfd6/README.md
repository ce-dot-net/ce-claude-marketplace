# FROZEN: redaction rules of release 8.4.8 (commit e192dfd6). Do not change.

`redact.py` here and `plugins/ace/mod/tests/redact_848/{redact.ts,redact_rules.ts}` are byte copies of `git show e192dfd6:<path>`:

- `plugins/ace/shared-hooks/utils/redact.py`
- `plugins/ace/mod/lib/redact.ts`
- `plugins/ace/mod/lib/redact_rules.ts`

They are the reference for `tests/test_redact_diff_848.py` (Python) and `plugins/ace/mod/tests/redact_diff_848.test.ts` (mod; the TS copy
lives inside the plugin so the mod test can import it, outside tests/fixtures/ which holds files only). Rule: no input whose secret 8.4.8 removes may keep it in the current output. Never edit these files.
