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

**The model check:** with the environment setting off, the self-evaluation prompt (a model call, not the ACE server) still saw
the full step labels with command text; with only the server switch off, it saw them too. It now gets the closed labels.

**Server switch at replay:** since 8.4.5 the server's switch is stored per project, but the queue replay read a file that nobody
writes. A trace queued while full steps were on was therefore replayed in full (tool input and output) after the server had switched
full steps off. The environment setting was honoured at replay.

**What is sent now:** with full steps off, a step carries only the tool name, a closed operation word, the status and, for file
tools, the file's base name.

- A Bash step is `Ran <program>` or `Ran <program> <subcommand>`, taken from fixed lists in the code and nothing else: the program
  is the command's first word, named only if it is one of 85 well-known programs (git, npm, python, make, aws, docker, ls, ...),
  else `Ran a command`; a subcommand is named only for 11 programs with a fixed subcommand list (git: add, push, checkout, ...;
  npm: install, run, test, ...), and only when it is the word directly after the program. Never a flag value, a path, a branch, a
  file or a script name: `aws --profile acme-prod s3 ls` is `Ran aws`, `git add customers.xlsx` is `Ran git add`,
  `./deploy-acme.sh` is `Ran a command`, `cd /srv/x && git push` is `Ran cd`.
- Other steps: `Searched`, `Listed files`, `Spawned task`, `Read notes.txt`, `Called <tool name>`.
- The result is one of `ok`, `failed`, `denied`, `interrupted`, `unknown`, `exit <n>`, `<n> lines`, `<n> files`.
- A permission-denied trace names a Bash call by the same closed word and any other tool by its name alone (before: the command
  family, or the names of the tool's input fields, whatever the setting).

The queue replay uses the switch the plugin stored for the trace's project and turns a queued full trace into exactly this form;
typed messages in a replayed trace are cut to 2,000 characters, as in the live trace (a task with pasted blocks is cut at 2,000
plain characters on replay, where the live trace cuts it around the pasted blocks).

**What still leaves with full steps off:** the task text up to 2,000 characters, the final answer (summary) up to 2,000 characters
(4,000 for a sub-agent's report), typed messages up to 2,000 characters each, the follow-up text up to 640 characters, the answer
end up to 1,000 characters, and `git.files_changed` (the repository-relative paths of the last commit). All of it redacted.

**How the server switch is kept:** the server's `full_steps: false` is stored per project and expires after 7 days without a
search that renews it; a missing, broken or foreign file means "full steps on". The environment setting always wins.

## Secrets at a length limit, and secrets interrupted by control characters

**Who was affected:** every user.

- **Cut before redaction:** some texts were cut to a length limit first and redacted afterwards: the sub-agent search text and the
  late search text (500 characters), the local search log row (400, then 200 and 100), the stored task text (200,000) and the
  follow-up text (200,000). A secret that straddled the cut point could pass redaction as an unmatched half. Now the whole text is
  redacted first and then cut. The follow-up text is the exception: it is still cut at 200,000 code points before redaction (to
  bound the cost of a huge paste), and the last word at that cut is dropped, so no half of a secret is left.
- **Not redacted at all:** the self-evaluation prompt got the final answer unredacted, and the rejection and approval checks got
  the person's typed text unredacted (these are model calls, not the ACE server); the local search error sample and the spawn
  error text in the local log were not redacted. Now they are.
- **Control characters:** redaction did not handle control characters or terminal escape sequences. A colour code inside a key, a
  NUL in it, or a colour code between `password` and its colon, could let a secret pass redaction; so could a control character
  inside a secret-named key of structured tool data, or inside a list-shaped tool result. Now every text that leaves the machine
  (search texts including the typed `/ace-search` query, the trace, the local log rows including the search error sample, and the
  prompts for the model checks) is redacted in several readings: as it is, with only the control characters removed, with the
  controls and escape sequences removed, and with each replaced by a space. If any reading holds something to redact, the whole text
  is replaced by `[redacted:control-text]`; a search with such a text is not made. A carriage return counts as a line break, not as
  a control character, so a progress line ending is redacted by the normal rules and never blocks a text.

Such text could pass redaction; we have no sign that it did. In about 16,000 stored trace strings of two days on one test machine,
3 held a control character (lone carriage returns, harmless) and none held a colour sequence.

## A woken task's text (new in this release)

The wake continuation and the main machine stretches are new in this release (not in 8.4.29). A woken sub-agent's task text is its
original brief (as stored, redacted, 2,000 characters) and a closed word for what woke the task: `a notification` (with its final status word: completed, failed,
killed, stopped), `a hand-back from <agent type>` (only a known agent type word, else `a hand-back from an agent`), or
`a system reminder`. A main stretch carries no brief, only this closed line. It never carries the notification's summary (for a
background command that names the command line with its arguments), its output-file path, or the text of a sub-agent's hand-back.

## Object keys

A tool result whose object keys hold personal data or a token (for example an e-mail address used as a key) kept the key as it
was; only values were redacted. Keys are now redacted like values.

## Ids on the search

Every search body now carries `root_session_id`, the Claude Code session id, so the server can relate a sub-agent's search to
its session. It is an id, not text.

## What you can do

Nothing is needed after updating. If you know that a command output with a secret in it was produced in a session with this
plugin (for example a token printed in colour, or in a long sub-agent brief), rotate that secret.
