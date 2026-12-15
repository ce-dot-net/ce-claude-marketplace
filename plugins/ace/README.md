# ACE Plugin

**Agentic Context Engineering** - Self-improving Claude Code plugin using automatic pattern learning.

## Privacy: what a learned trace contains (unreleased)

From this version a learned trace (`POST /traces` to the ACE server) carries more than before:

- **Every step in full (mod chain).** With the mod active (Claude Code with mod support), each tool call is a step with its
  complete input (`tool_input`) and output (`tool_response`), no 50-step limit and no per-step cut. The Python hooks
  (fallback chain) still send one short action/result summary per step. Only the tool's own input keys are kept (an allowlist for the built-in tools;
  for MCP and unknown tools their arguments without Claude Code's event and request fields).
- **Whole texts.** `task` (your request), `result.summary` (the closing answer or a subagent's handback report) are
  no longer cut to 2,000 / 4,000 characters. Both chains (mod and Python hooks) do this.
- **A denied tool call sends none of its input or output and not the deny reason**: the step says `Denied <tool>` /
  `Error: denied` (mod). The Python permission-denied trace names the tool and at most the command family
  (`git push`; `unknown` when a word of it would carry a secret).
- **Redaction before anything leaves the machine**, in both chains with the same rules: secret-named keys, known
  token prefixes (AWS, Google, GitLab, Stripe, Hugging Face, GitHub, Slack, npm, `sk-` keys, JWTs), PEM private
  keys, `.env`-style lines (also behind a `grep -n`, `cat -n` or YAML `- ` prefix), `user:password@host`, `.netrc`,
  `.pgpass`, docker `auth`, Netscape cookie-jar lines, PHP `define('..._KEY', ...)` and long high-entropy strings.
  Your prompt is also stored redacted in the local task state.
- **Redaction of prompt-derived text** (unreleased): search queries on every automatic path (prompt, subagent spawn,
  a resumed run's first tool call, domain shift) and the typed `/ace-search` query, the relevance log fields
  `user_prompt` / `search_query` / `file_path`, the mod's tool records (haystack, file keys, action names) and the
  Python accumulator rows (`tool_input` / `tool_response` / `error_first_line`) go through `redact()` / `deep_redact`
  before they leave or are written. A query that is only redaction markers skips the search. Known edge case: two
  paths that differ only inside a redacted token share one failure-recovery key, so a success on one can count as the
  recovery of a failure on the other (rare, accepted).
- **Personal data** (both chains, also inside structured tool input/output): e-mail addresses (`[redacted:email]`; addresses
  at the reserved example domains `example.com/.org/.net`, `.test`, `.example`, `.invalid`, `.localhost` stay; an `ssh user@host`
  target without a path counts as an address, the SCP form `git@github.com:org/repo.git` and URL userinfo do not), phone numbers
  (`[redacted:phone]`: `+` with a valid ITU country code and 8-15 digits, not a date, IPv4 address or decimal number; a national
  number only after a keyword such as `Tel.`, `Telefonnummer`, `phone`, `Handynr.`, `fax`, `anrufen`, `call me`; after a bare `call` only a phone-shaped number: a leading 0, 9 or more digits, a space,
  `-`, `.` or `)`, not a date, IPv4 address or decimal number, not a compact number after `timeout` / `took` / `settled` / `used` /
  `ratio`; a phone keyword after `call` still counts (`call or fax 5550123`); so `call(123456)`, `tool call took 1234567 ns`,
  `call ratio 123/456`, `call on 24.11.2026` and `x.py:1234-5678` stay), IBANs (`[redacted:iban]`:
  country length and mod-97 check), and the value behind an `email`, `mail`, `iban`, `phone`, `tel`, `mobile`, `telephone`, `handy` or
  `fax` key, also with a `number`/`nr`/`no` suffix (`phone_number`, `phoneNumber`), in `key=value`, `key: value` or JSON, when it looks
  like one (an unquoted value runs over single spaces between digit groups; behind an `iban` key up to the country's IBAN
  length, also over letter groups). IBANs are found in any letter case. In structured data the same keys (also German: `telefon`,
  `Telefonnummer`, `handynummer`, `mobil`, `rufnummer`, `whatsapp`, the keyword stems such as `Mobiltelefon`, `festnetz`, `cell`, and
  English phone fields such as `MobilePhone`, `home_phone`, `phoneNumbers`, `phone2`) apply to every element of an array or object
  below them. An IBAN is found by walking exactly its country length from each candidate start (one optional space, tab, NBSP or
  narrow space before each group of 4), so a following word stays readable, and two IBANs in a row, a tab-separated column or a
  token such as `KW47` before it do not hide it. `Telefax`, `Fon` and `Durchwahl` are phone keywords, and a phone key may carry a
  1-2 digit suffix (`phone_2`, `telefon2`, `fax2`; not `cell_2`).
  File names such as `logo@2x.png` are no addresses.
- **Hard limits.** One trace is at most `ACE_TRACE_HARD_CAP_BYTES` (default 4 MiB); over it the longest payloads become
  `<truncated: N bytes>`, then the oldest steps that did not fail are dropped. `task` and `summary` are at most
  `ACE_TEXT_HARD_CAP_CHARS` (default 200,000). While a task runs, its tool records (in memory and on disk) are held
  to twice the trace limit, at most 3 MiB, the same way.

- **Git context (both chains).** The trace's `git` object carries only `commit_hash`, `timestamp`, `files_changed`,
  `insertions`, `deletions`, `commit_is_fix` (true when the HEAD commit's subject matches revert/fix/fixes/fixed/hotfix/bugfix as a
  whole word; the subject itself is not sent) and `session_commits` (8.4.6: the commits HEAD gained in this task, oldest first; see below). The object is sent
  only with a non-empty `commit_hash`. No author, author e-mail,
  branch or commit message. (The bootstrap backfill is a separate flow: there the redacted commit subjects are the content.)

**Known limits of the redaction.** It cannot recognize a secret without a key name, a known prefix or a known file
format: short tokens (under 20 characters), all-lowercase or all-hex tokens, a password typed as plain prose or
command argument without a keyword, a `.netrc` entry spread over several lines (`machine`, `login` and `password`
on lines of their own), a `name:` / `value:` pair with a blank line between the two lines (`- name: DB_PASSWORD`, an empty
line, then `value: x`: only directly adjacent lines count), a YAML flow-style pair on one line (`{name: DB_PASSWORD,
value: x}`), a JSON name/value value that is never closed (broken JSON such as `{"name": "API_KEY", "value": "abc\"`, where
the last quote is escaped), and encoded or exotic separators: a fullwidth `：` or `＝`
between key and value, or a secret that only appears percent- or JSON-escaped (`%3D`, `\u003d`) is not recognized by the
key rules. Do not paste secrets into prompts or commands.
Personal data it does not recognize: names and postal addresses, internationalized domains (`xn--…` or non-ASCII) and quoted
local parts outside an `email` key, a national phone number without a keyword or key, and it redacts a `+` followed by 11-15
digits with a valid country code and no separator even when it is a constant in a diff (`+491701234567`). Also not recognized: a
number with the `00` international prefix and no keyword (`0049 30 …`), `user@host:8080` (a port reads as the SCP path form), an
IP-literal domain (`user@[127.0.0.1]`), and an address whose domain ends in a real `.zip` or `.mov` TLD; a matrix product such as
`weights@inputs.transpose` without a following `(` or `[` is redacted as an address. Further limits: a word such as `mobile` before an
unrelated number is read as a phone keyword (`mobile app build 20261124` is redacted), a pre-release package spec whose last
part is letters looks like an address (`next@14.0.0-canary.abc` is redacted), an IBAN or phone value split into more than 9 groups
is only partly matched behind a key, and an IBAN whose country letters are separated from the check digits (`de 89 3704 …`) is
not recognized as one. `cell` counts as a phone keyword only with a following `:`, `#`, `No` or `Nr` (`cell size 1000000` stays), and an address
right before `(` or `[` stays when its TLD has more than 3 letters (a method call such as `x@y.name(`; `jane@firma.de(…)` is
redacted). Known parity differences between the chains (not new): an integer of 1e21 or more in structured data (`{"tel": 1e21}`:
Python reads an integer and redacts it, TS writes `1e+21` and does not), and a list nested 51 or more levels deep (Python
`[redacted]`, TS the value). Fail-closed on purpose: a word ending in `phone` before a key colon and 6+ digits (`microphone: 192000`,
`saxophone=1234567`, `iPhone: 20261124`, `const phone2 = 123456`) is redacted. Real numbers and addresses lost with the removed false
alarms: a dotted number of at most 7 digits behind a keyword and `/` (`Tel/030.7871`, `Fax/0711.812`, `Tel/123.45.67`), a `+`
number read as a decimal or a date (`+49.301234567`, `+4930.1234567`, `+31.6.2012 3456`), an address with a TLD of more than 3
letters right before `(` or `[` (`anna@kanzlei.berlin(Vertrieb)`, `max@firma.gmbh[2]`), an address with a file-extension TLD
(`user@site.zip`), and a 5-digit float under a phone key in structured data (`{"phone": 12345.0}`; the old Python chain redacted it
as the string `12345.0`, TS never did; both now follow TS). Not covered: an IBAN written with double spaces, `-` or `.` between the
groups or in groups of 3, and an IBAN glued to a following word. Rarely (about 1 in 97) a token such as `AT12` right before an IBAN forms a valid IBAN together with its first groups;
then that span is redacted and the rest of the real IBAN stays readable. Behind a bare `call` a compact number of 6-8 digits
without a leading 0 stays, also with words or a name before it (`call 5550123`, `call her at 5550123`, `call Anna 91234567`,
`call x.py:5550123`), as do a dotted number read as a decimal (`call 555.0123`; with a leading 0, `call 030.1234567`, it is
redacted) and a number with `/` (`call 555/0123`); a version after `call` stays (`call v4.04.2`). An unquoted value behind a
key is cut into blocks of at most 12 chars, so the tail of a long glued block stays readable (`tel: AB12 CDEF/0301234567` keeps
`567`), and a phone number glued behind an IBAN value with `/` stays (`iban: NO93 8601 1117 947/0301234567`). A phone
number inside a quoted key value is redacted alone, a word after `,` / `;` in the same quotes stays (`telephone: "…,next"`). A
valid IBAN that starts inside another valid IBAN is not joined into one span (the outer one wins).

**Switches.**

- `ACE_TRACE_FULL_STEPS=0` (also `false`, `off`, `no`): no full steps. The trace is built as in 8.3.0 (action/result
  summaries only, task 2,000 and summary 2,000 / handback 4,000 characters). The ACE server can switch full steps off
  for everyone (`full_steps: false` in a search answer, kept 7 days); it can never switch them on against this setting.
- `ACE_TRACE_SINK=file:<absolute dir>`: inspection/tests only, never on in production; sends nothing. Nothing is sent. The finished trace (the exact request body) is written to
  `<dir>/ace-trace-<id>.json` (mode 0600; a missing dir is created 0700, an existing one keeps its mode) so you can
  inspect it. An invalid value sends nothing either. Search is not affected.
- Upvotes: a positive reply is recognized only by a phrase (German or English, the whole reply), never by a model; a
  bare "ok" or "thanks" is no upvote.
- Follow-up judging (privacy): only while the ACE server switches it on (`followup_judging`), the next trace links your
  reply to the previous task so the server can judge it. Your prompt already goes out as the trace's task text (redacted), as
  before. What is new is the link to the previous task, plus the text of replies whose own turn sends no trace (very short
  replies, and turns without tool work, such as a quick question). The text is redacted first (secrets, e-mail, IBAN, phone numbers; names and postal addresses are NOT
  detected), code, logs and long tokens are removed, and it is cut to about 600 characters (first and last 300). No assistant text
  is sent. Never for headless, subagent or machine prompts. A one-line notice in the prompt band says when it is on.
  `ACE_REJECTION_MODEL=0` stops the follow-up field and the notice (not the normal trace task). In the server's live mode the
  plugin itself no longer turns your replies into up/downvotes.
- Unresolved votes: only while the ACE server advertises `feedback_unresolved`, an up/downvote the plugin detects on a reply it cannot
  tie to the previous task's used patterns is still sent. It carries a flag, the target search id (when known), how it was detected
  (`detect_source`, and `model_conf` for a Haiku downvote) and, for downvotes only, the label `reject`. It carries no text.
- Automatic update: only when the server says this plugin is below its minimum version, only in non-interactive
  sessions, at most once per target and per day, with the fixed command `claude plugin update ace@ce-dot-net-marketplace`.
  `ACE_AUTO_UPDATE=0` turns it off. Interactive sessions get an "Aktualisieren" button instead.

## 8.4.11: stale-name check in the trace (log only)

The trace carries `metadata.stale_check`: counts and lesson ids of names in the injected lessons that are missing at the task's start commit, never names or text. Nothing is shown, hidden or marked. Details in the CHANGELOG.

## 8.4.10: redaction removes more, safer trace queue

Redaction removes more secrets; some ordinary code or log text is removed along with them. A compaction re-inserts nothing of the previous task when the current search returned nothing or failed. A trace that could not be delivered is kept and sent again, and is not sent a second time by a route that could store it twice. Details and known limits are in the CHANGELOG.

## 8.4.9: per-step status and the full sub-agent brief in the trace

Every step of a task trace now carries a `status` (ok, failed, denied, interrupted, or unknown when no result was seen). The full brief of a sub-agent is now sent as its task (before: the first 500 characters), redacted like your own prompts, up to the same limit (200,000 characters).

A brief can contain whatever the main agent put into it, including pasted code, logs or file contents. Redaction removes the secrets it recognises; something it doesn't recognise is sent.

Locally, the state file now keeps the whole redacted brief (up to 200,000 characters) while the task runs; it is removed when the task ends.

"Before: the first 500 characters" is the mod chain (the Python fallback chain already sent the whole first prompt). With full steps off the task is cut at 2,000 characters. A long brief uses part of the trace's 4 MiB budget; a trace that reaches it is cut to fit, never dropped. A brief near 200,000 characters can end with a `<truncated: N chars>` note, as your own prompts can since 8.4.8. Nothing else is added; redaction, task outcome and lesson behaviour are as in 8.4.8 (details in the CHANGELOG).

## 8.4.8: privacy release

Secrets, e-mail addresses and phone numbers in prompts and tool data no longer leave the machine in search queries and no longer sit in plain text in local files (details in the CHANGELOG). Behaviour otherwise as 8.4.7: no change to which lessons are served.

## 8.4.7: machine turns and dead-auth revive

Peer, peer-send-message, coordinator and scheduled-trigger turns with real work are searched and learned, marked non-human (`task_origin` on the trace, wrapper tags stripped, no votes, no rejection check, no self-eval). A 401'd trace in `trace-queue/dead/` is replayed once after the token file changes, within the replay window.

## 8.4.6: per-task commits, one learning chain

- **`git.session_commits` per task.** The mod records HEAD when a task starts (task state `start_head`); the Stop sends
  `git rev-list --reverse <start>..HEAD`. A task without a commit sends an empty list; no list when the start is no longer
  an ancestor of HEAD (rebase, reset) or the task began before 8.4.6. Commits are no longer read from Bash output, so
  commits made by skills, subagents, on dotted branch names, root commits and on a detached HEAD count. Subagent traces
  carry no list (their commits count in the main task's list); the list has no length cap.
- **No client `trace.timestamp`** (the server stamps the receive time); `git.timestamp` is unchanged.
- **Permission denials** count in `result.denied_steps` (only when > 0), never as failed steps, in both chains. Both
  chains follow `end-outcome-2` for task traces (a denial does not fail a task); the standalone PermissionDenied trace
  keeps `success: false` and rule `permission-gate-1`.
- **One learning chain per Stop.** The Python SubagentStart and UserPromptSubmit hooks are retired (the mod's agent.spawn
  and prompt.submit replace them). The Python Stop / SubagentStop learn only on guarded seats and after a mod crash or
  unload; a per-stop claim file (`stop-claim-<key>-<id>.<generation>.json`, exclusive create, never replaced) decides which chain learns a stop.
- **Orphan votes are recovered** (mod). An orphan vote claim of a crashed session is re-sent once after the learn lock
  (by the next `session.end`). Recovered votes keep `feedback.retrieval_id` (stored in the vote when it is written).
  A crash after the original send of a vote started but before the vote was settled can book that vote twice (the
  server may or may not dedupe it; the key cannot be reused, on the engine path as on the CLI fallback).

## 8.1.4: no silent trace loss

A learned trace that could not be sent is no longer lost without a trace of its own. When the server did not store
it (or, with the engine's stable `Idempotency-Key`, might not have), it is kept in a private, signed queue under the
plugin data dir and sent again at the next session start (also resume, clear, compact) or after the next good learn:
for 7 days when the server provably never got it, else only within 23 h (the server's duplicate check). The decision reads
the server's `stored`/`duplicate` answer, never its message. A rejected trace (401/403/422/4xx) is never sent again. Every outcome is a row in
`ace-relevance.jsonl` (`learn_requeued`, `learn_replayed`, `learn_lost`, `learn_expired`), and `/ace:ace-doctor` shows
the queue. `ACE_TRACE_QUEUE=0` turns the queue off. Limits: a trace is still lost when the machine is off before the
learn finished, the plugin data dir is wiped, the queue is full (200 traces / 50 MB), its window ends before the server
is reachable (it then stays 7 days in `dead/`), or
the ace-cli fallback (no engine) got a 5xx or a timeout. Details: docs/technical/ARCHITECTURE.md "Trace delivery
(8.1.4)".

Rejected token notice (8.4.0): when traces land in `dead/` because the server rejected the token (401/403, `last_error`
`auth`) and the newest such entry is under 30 minutes old, the first prompt of a session (both chains) shows once:
`ACE: nicht angemeldet, Traces werden NICHT gesendet (N Traces wartend/abgelegt). Bitte `ace-cli login` ausführen.`
(N = auth entries of the last 24 h). It reads the queue, not the search; after a login no new entry arrives and the line
is gone 30 minutes later. At most once per conversation.
A 403 / `no_access` answer is not a login problem: it is retried (backoff, 3 attempts) and only then lands in `dead/` as `no_access`, without that notice.

Local sink notice (8.4.0): while `ACE_TRACE_SINK` is set (not blank) the first prompt of a conversation shows once `ACE: Traces gehen in die lokale Senke (ACE_TRACE_SINK), es wird NICHTS gesendet.` (both chains; independent of the queue; no backfill notice).

## 8.1.3: task outcome

`result.success` in a learned trace is the task's END outcome: a grep without a match, a red test that later went
green or a retried call no longer fail the task, and stderr alone is no failure. `result.failed_steps` counts the
failed steps (informational). Bash trajectory actions start with the command family (`gh pr merge :: ...`) and
secrets are redacted (fail-closed after a keyword, a known flag or a known token prefix). Known limit: a secret
without a keyword or known prefix cannot be recognized, so do not write secrets into commands. The rule:
docs/technical/ARCHITECTURE.md "Task outcome (8.1.3)".

## What's new in 8.1.0

- **One binding core.** Every hook (both chains), every command and the statusline take org/project from one resolver
  (`mod/context/`, `shared-hooks/utils/ace_project_context.py`, contract: the SDK spec `project-context`). Precedence:
  `--org/--project` > tracked `.ace/config.json` (walk-up to the git root, then the main checkout of a worktree) >
  legacy `.claude/settings.json` env (same walk) > `ACE_ORG_ID`/`ACE_PROJECT_ID` > the per-machine remote map >
  unbound. There is never a default project. Every `ace-cli` call carries `--org/--project` explicitly.
- **Zero steps for repos that are already bound:** worktrees and subfolders resolve via the main checkout; a legacy
  binding is adopted into `.ace/config.json` at the main root automatically (never staged or committed; opt out
  `ACE_AUTO_ADOPT=0`), and a file-bound remote teaches the per-machine remote map, so a fresh clone binds by itself.
- **Status only on problems.** One background `ace-cli status` per session; nothing is shown when ok. On a problem:
  `ACE ▼ <state>` in the status area and one band above the prompt with exactly one action (Verbinden, Anmelden,
  Anderes wählen, Bereinigt neu schreiben, ace-cli installieren). A device login starts only on the button press (or
  `/ace:ace-login --approved`); it needs no browser (8.2.5): the URL and the code are shown, open them on any device.
  `Server nicht erreichbar` heals itself (8.2.4): it is checked again in the background (15 s, 30 s, 60 s, then every
  5 min, at most 30 times) and cleared by the first successful search; the other states stay until you act.
  The Python chain shows one line per session instead.
- **Model-free commands.** Where mods run, every `/ace:ace-*` command is answered by the mod without the model;
  writing commands show a preview and run only after the band's confirm button. The markdown commands are the
  fallback and call the one entrypoint `scripts/ace-context`.
- **Logs keyed to the repo root**, so subfolders and worktrees share one `.claude/data/logs/ace-relevance.jsonl`,
  which gets one `context` row (source, path, state) per session.

## What's new in v8.0.0

- **Two chains, one state.** On Claude Code >= 2.1.287 an in-process mod (`mod/register.ts`) searches, injects and
  learns; the Python command hooks are the fallback and step aside per duty while the mod's markers are fresh. On
  Team/Enterprise or managed-settings seats Claude Code's built-in guard filters the mod's `classic.*` hooks: the mod
  still searches and injects, and the Python hooks take over tool accumulation, the Stop/SubagentStop learn and the
  session title.
- **Render: the `budget` block.** Both chains inject the server-ranked top patterns verbatim up to 9,500 chars
  (Claude Code caps hook context at 10,000); within one conversation the mod re-injects only patterns not yet injected
  since the last compaction. 8.4.5 removes the mod's `full` arm (all server patterns up to 95,000 chars, client default
  50 % of conversations, `ACE_RENDER_FULL_PCT` / `render_full_pct`); the retiring Python chain still reads that knob but
  has always rendered budget.
- **What each learn trace carries:** `render_variant` (`budget` or `control`, omitted when unknown; 8.4.5: no `full` from the mod; the Python chain
  always renders budget), `render_path` (`mod` or `python`, the chain that rendered; only next to `render_variant`),
  `conversation_id` (the Claude Code session id; subagents share it), the per-task pin as `session_id`; mod chain only,
  each omitted when unknown: `interactive` (session.start `isInteractive`), `prompt_origin` (the conversation's first
  prompt's origin kind, max 64 chars, `unclassified` without one) and `human_prompt_count` (composer + bridge prompts
  so far, a lower bound); both stored per Claude Code session id, so they survive a reload/resume and never cross a
  `/clear` (a conversation begun before 8.2.2 reports its first prompt after the update); and
  `applied_log_ids` only for patterns with evidence of use (at most 20): ids a Haiku review names (mod chain,
  interactive sessions), or patterns whose distinctive tokens or id appear in the task's tool inputs.
  `playbook_used` lists everything injected.
- **What each search carries (8.2.3, mod chain, engine path only):** `interactive` and `human_prompt_count` in the
  `POST /patterns/search` body, same source and rules as the trace fields above (each only when known, `false`/`0`
  kept); the main search counts the current prompt. The ace-cli fallback and the Python chain send neither.
- **CLI pin.** Claude Code installs the `@ace-sdk/cli` version pinned in `package.json` into the plugin directory. A
  global `ace-cli` at or above the pin is used only as a fallback and `/ace:ace-doctor` marks it untested. Requests
  through the in-process engine (`@ace-sdk/core`) and through the pinned `ace-cli` (4.4.7, via `ACE_CLIENT_ID`) both say
  `X-ACE-Client: claude-code-plugin/<version>`.

## 🚀 Quick Start

### 1. Install the plugin (the ACE CLI comes with it)

```
/plugin install ace --marketplace ce-dot-net/ce-claude-marketplace
```

Claude Code installs the exact `@ace-sdk/cli` version pinned in `package.json` (`package-lock.json`) into the plugin
directory when you install or update the plugin. Plugin and CLI go hand in hand: every plugin version runs the CLI it was
tested with, and a new CLI reaches you with the next plugin update. If Claude Code has not installed it (a fresh marketplace
install), the next session start installs it in the background (`npm ci --ignore-scripts` from the lockfile, then
`npm rebuild better-sqlite3`, in the plugin directory; no message, no restart; one retry per plugin version per hour after
a failure, with one band line and `[Erneut versuchen]`). `ACE_AUTO_INSTALL=0` turns that off: ACE then tells you and installs
only after `/ace:ace-install-cli` and its confirm button. Without npm/node, offline-managed or read-only: the same message.
If the CLI is there but better-sqlite3's native binding is missing or broken (8.1.2), the same background step runs only
`npm rebuild better-sqlite3`; if that fails ACE works RAM-only, with no band: `/ace:ace-doctor` shows `SQLite cache: active | off (reason)`.

**Requirements:** Claude Code >= 2.1.311, Node.js (for the CLI), macOS, Linux or WSL2. Windows is not supported (use WSL2).

**Statusline:** `~/.claude/ace_statusline.sh` is a user copy of the plugin script (install/refresh with `/ace:ace-statusline-setup update`). It reads the repo-root log through the plugin core, so subfolders and worktrees show the same task; a binding problem shows `ACE ▼ <state>` instead of the stats.

### 2. Enable Plugin

The plugin is part of the ce-dot-net marketplace and auto-loads when you enable the marketplace in Claude Code.

### 3. Bind the repo

```bash
# In Claude Code:
/ace:ace-login       # device login (once per machine)
/ace:ace-configure   # writes the tracked .ace/config.json {orgId, projectId} at the repo root
```

Commit `.ace/config.json`: every clone, worktree and subfolder is then bound. Details: `docs/guides/CONFIGURATION.md`.

### 4. Bootstrap (Optional)

```bash
/ace-bootstrap
```

Analyzes your codebase to create initial patterns. The legacy modes send raw function bodies (up to 50 source files), docs and
commit diffs unredacted; the preview says so. For a narrow, redacted path (8.2.0) use
`/ace:ace-bootstrap --backfill-only`: fix/revert commits and merged PRs become redacted learning traces (only titles, file
names and redacted texts leave the machine), sent when the server announces `bootstrap_backfill`. A job poll that loses
the network or gets 502/503/504 is retried (up to 5 times, 12.5 min in all) before the run stops (8.2.4). Details:
`commands/ace-bootstrap.md`.

### 5. Start Coding!

Every real prompt (not machine prompts, slash commands of ACE itself or very short prompts) is searched with a fresh
per-task pin, and the patterns are injected as hidden context. When the task ends, a detached learn sends the trace
(tools used, outcome, the patterns shown and the ones the answer used) to the ACE server.

## 🎯 Features

### Slash Commands

Where mods run these are answered by the mod without the model (output capped at about 60 KB); writes need the
confirm button. Elsewhere the markdown fallback runs.

| Command | What it does |
|---|---|
| `/ace` | Overview: the binding, its state, every command |
| `/ace-up`, `/ace-down` | Rate the last answer that used patterns (helpful / not helpful; same as the band's vote row, hotkeys u / d; mod only, runs while Claude works) |
| `/ace:ace-search <query>` | Semantic search (query on stdin, never argv) |
| `/ace:ace-patterns [section] [min-reward]` | The playbook by section |
| `/ace:ace-top [limit] [section]` | Top-rated patterns |
| `/ace:ace-status` | Playbook statistics and where the binding came from |
| `/ace:ace-domains [min]` | Pattern domains |
| `/ace:ace-export-patterns [file]` | Export the playbook to a file inside the repo (preview + confirm) |
| `/ace:ace-import-patterns <file>` | Import a playbook JSON from inside the repo (preview + confirm) |
| `/ace:ace-insights [hours]` | Recap of the relevance log |
| `/ace:ace-graph [min-weight]` | Local knowledge graph of exactly this project |
| `/ace:ace-doctor` | Binding (source, path, tried, warnings), CLI, login, server |
| `/ace:ace-test` | Read-only round trip: version, status, one search |
| `/ace:ace-cleanup [days]` | Delete rotated logs (preview + confirm) |
| `/ace:ace-clear` | Clear the playbook (preview + confirm) |
| `/ace:ace-delta <op> <json>` | Add/update/remove patterns (preview + confirm) |
| `/ace:ace-learn <lesson>` | Send one lesson (preview + confirm) |
| `/ace:ace-bootstrap [mode] [level]` or `--mode X --thoroughness Y` or `--backfill-only [--sources session,git,merge] [--limit N] [--days-back N] [--target-project prj_x --target-org org_x] [--approved]` | Build the playbook from the codebase (legacy, sends raw code) or backfill redacted traces from session transcripts, fix/revert commits and merged PRs (default: all three, the limit shared round-robin so no source starves another; `--sources` narrows): preview + confirm (or `--approved`) |
| `/ace:ace-tune [show \| key=value ...]` | Show or change server settings (writes: preview + confirm) |
| `/ace:ace-configure [org_ prj_]` | Bind the repo: name-matched suggestion, `.gitignore` diff, confirm |
| `/ace:ace-login [--approved]` | Login state; the device login (no browser needed, works over SSH: URL + code are shown) starts on the button press or with `--approved` |
| `/ace:ace-install-cli` | The pinned ace-cli; reinstall on the button press |

### The Playbook

**4 Sections:**
1. **strategies_and_hard_rules** - Architectural patterns, coding principles
2. **useful_code_snippets** - Reusable code patterns
3. **troubleshooting_and_pitfalls** - Known issues, gotchas, solutions
4. **apis_to_use** - Recommended libraries, frameworks

Patterns accumulate **helpful/harmful scores** based on usage feedback.

## 🏗️ Architecture

```
prompt -> mod prompt.submit -> engine / ace-cli search --pin-session <task pin>
       -> <ace-patterns> context (the budget block; control: none)
task end -> mod turn.complete (or ace_after_task.py) -> detached ace-cli/engine learn --no-stream
       (render_variant, conversation_id, applied_log_ids of the used patterns)
```

State lives under the plugin data dir (`~/.claude/plugins/data/ace-*`), project logs under `.claude/data/logs/`.
Details: `docs/technical/ARCHITECTURE.md`.

### Pattern Learning (Manual)

After completing work, run `/ace-learn`:
1. Opens interactive prompt
2. Asks for task description, success status, key steps, lessons
3. Calls `ace-cli learn --interactive`
4. Saves patterns to playbook
5. Available for next session!

## 🔧 Configuration

### Render knobs (environment)

- `ACE_AB_CONTROL_PCT` (0-100, default: the server's `render_control_pct`, else 0 = off): share of conversations in the control arm (search runs, nothing is injected); the env value overrides the server's.
- `ACE_RENDER_LAYOUT_A_PCT` (default 0 = off, 0-100): share of conversations whose budget/subagent/domain-shift render uses the compact "layout (a)" (one JSON header + one array line per pattern); a search answer's `render_layout_a_pct` is used when the env is unset. `ACE_RENDER_LAYOUT_A_HINT=1` adds a one-line format hint.
- `ACE_ENGINE=cli`: never use the in-process engine.
- `ACE_AUTO_INSTALL=0`: never install the pinned ace-cli in the background at SessionStart (default on).
- `ACE_TRACE_QUEUE=0`: never keep a failed trace for a later replay; the loss is still logged (`learn_lost`).

### Binding (project context)

The tracked `.ace/config.json` at the repo's main checkout root, nothing else in it:

```json
{"orgId": "org_xxxxx", "projectId": "prj_xxxxx"}
```

`.gitignore` must let it through: `.ace/*` plus `!.ace/config.json` (a bare `.ace/` rule blocks the negation;
`/ace:ace-configure` and the auto-adoption fix it). A file with `apiToken`/`serverUrl` is refused. Login lives in the
ace-cli global config (`~/.config/ace/config.json`, or `ACE_CONFIG_PATH`). Without a git repo (herdr, remote boxes)
bind via `ACE_ORG_ID`/`ACE_PROJECT_ID`. Check any directory with `scripts/ace-context --json`.

## 🛠️ Troubleshooting

### "ace-cli not found"

Run `/ace:ace-install-cli` (it reports which CLI is used and repairs a missing install; `--approved` installs at once
where the band button cannot be pressed). The install needs `node` and `npm` on PATH (Node >= the pinned CLI's
`engines.node`, today 20); without them the band, the preview and `/ace:ace-doctor` say
`npm/node fehlt (Node >= 20 nötig)`: install Node (e.g. via nvm or apt), then run `/ace:ace-install-cli`.

### "ACE ▼ Repo nicht verbunden"

Run `/ace:ace-configure` (or press [Verbinden] in the band). `/ace:ace-doctor` lists every path that was tried.

### "ACE authentication failed"

Your token expired. Run `/ace-configure` to update.

### Hook not firing

Check hooks.json exists and wrappers are executable:
```bash
ls -la plugins/ace/scripts/*.sh
chmod +x plugins/ace/scripts/*.sh
```

## 🔄 Migration from v4.x

### Breaking Changes

- ❌ MCP server no longer used
- ❌ Subagents removed (no more `Task` tool invocations)
- ❌ `mcp__ace-pattern-learning__*` tools gone

### Migration Steps

1. **ace-cli:** installed with the plugin; run `/ace:ace-install-cli` if it is missing.

2. **Update plugin:**
   ```bash
   /plugin update ace
   ```

3. **Reconfigure:**
   ```bash
   /ace-configure
   ```

4. **Verify:**
   ```bash
   /ace-status
   ```

5. **Optional - Remove old MCP config:**
   ```bash
   # Edit ~/.claude/mcp/config.json
   # Remove "ace-pattern-learning" entry
   ```

### What Changed

**Before (v4.2.6):**
```
Claude → Task Tool → ACE Retrieval Subagent → MCP Tools → ACE Server
Claude → Task Tool → ACE Learning Subagent → MCP Tools → ACE Server
```

**After (v5.0.0+):**
```
Claude → Hooks → ace-cli → ACE Server
Claude → Commands → ace-cli → ACE Server
```

## 🧪 Development

### Testing Hooks

```bash
# Test after-task hook
echo '{"hook_event_name":"Stop"}' | \
  ./scripts/ace_stop_wrapper.sh
```

### Debugging

Run `/ace:ace-doctor`. Hook rows go to `.claude/data/logs/ace-relevance.jsonl` in the project.

## 🤝 Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md) in the marketplace root.

## 📄 License

MIT License - See [LICENSE](../../LICENSE)

## 🔗 Links

- **ACE SDK**: https://github.com/ce-dot-net/ace-sdk
- **ACE SDK (CLI)**: https://github.com/ce-dot-net/ace-sdk
- **Marketplace**: https://github.com/ce-dot-net/ce-claude-marketplace
- **Documentation**: See `docs/` directory

---

**Version**: v8.4.11
**Maintainer**: CE.NET Team
**Requires**: Claude Code >= 2.1.311, ace-cli 4.4.7 pinned in package.json (@ace-sdk/core >= 3.12.1; installed with the plugin; a global ace-cli >= the pin is an untested fallback), Python >= 3.10 for the fallback hooks (Ubuntu 22.04+, Debian 12+, Homebrew/pyenv; the macOS system 3.9 is not enough, the mod chain is unaffected). Windows not supported (WSL2 works).
**Architecture**: mod + Python hooks + CLI/engine (no MCP)
