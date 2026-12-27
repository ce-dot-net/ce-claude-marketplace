# Privacy note (draft for the changelog of the next release)

Draft only. Not yet in README.md or CHANGELOG.md.

## Full steps off sent command text and output heads

**Who was affected:** people who switched full steps off with `ACE_TRACE_FULL_STEPS=0` (or `false`, `off`, `no`), and every project
where the ACE server had switched full steps off (`full_steps: false`).

**What was sent until now:** the README promised "action/result summaries only" for this setting. Since 8.4.0, the version that
added the setting, each step of such a trace still carried:

- the Bash command line with its arguments, redacted, up to 200 characters (`<family> :: <command>`);
- the Grep and Glob search pattern (up to 100 characters) and the start of a sub-agent's description or prompt (up to 60 characters);
- the head of the tool output: up to 100 characters of an error or stderr text, the first line of the output (up to 60 characters),
  and the first 100 characters of other results (MCP tools, NotebookEdit, WebFetch, WebSearch, unknown tools).

All of this went through secret redaction, but it is the text the setting was meant to keep on the machine.

**Server switch at replay:** since 8.4.5 the server's switch is stored per project, but the queue replay read a file that nobody
writes. A trace queued while full steps were on was therefore replayed in full (tool input and output) after the server had switched
full steps off. The environment setting was honoured at replay.

**What is sent now:** with full steps off, a step carries only the tool name, a closed operation word, the status and, for file
tools, the file's base name. Examples: `Ran git push`, `Searched`, `Listed files`, `Spawned task`, `Read notes.txt`,
`Called <tool name>`; the result is one of `ok`, `failed`, `denied`, `interrupted`, `unknown`, `exit <n>`, `<n> lines`,
`<n> files`. The queue replay uses the same switch the plugin stored for the trace's project and turns a queued full trace into
exactly this form; typed messages in a replayed trace are cut to 2,000 characters, as in the live trace.

## Secrets at a length limit, and secrets interrupted by control characters

**Who was affected:** every user.

- **Cut before redaction:** some texts were cut to a length limit first and redacted afterwards: the sub-agent search text and the
  late search text (500 characters), the local search log row (400, then 200 and 100), the stored task text (200,000) and the
  follow-up text (200,000). A secret that straddled the cut point could pass redaction as an unmatched half. Now the whole text is
  redacted first and then cut (the follow-up text also drops the last word at its cut).
- **Control characters:** redaction did not handle control characters or terminal escape sequences. A colour code inside a key, a
  NUL or a lone carriage return in it, or a colour code between `password` and its colon, could let a secret pass redaction. Now
  every text that leaves the machine (search texts, the trace, the local log rows, and the prompts for the model checks) is
  redacted in several readings: with the control characters removed, with each one replaced by a space, and as it is. If any reading
  holds something to redact, the whole text is replaced by `[redacted:control-text]`; a search with such a text is not made.

Such text could pass redaction; we have no sign that it did. In about 16,000 stored trace strings of two days on one test machine,
3 held a control character (lone carriage returns, harmless) and none held a colour sequence.

## What you can do

Nothing is needed after updating. If you know that a command output with a secret in it was produced in a session with this
plugin (for example a token printed in colour, or in a long sub-agent brief), rotate that secret.
