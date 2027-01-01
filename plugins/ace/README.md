# ACE Plugin

**Agentic Context Engineering** - Self-improving Claude Code plugin using automatic pattern learning.

## Privacy: what a learned trace contains

From this version a learned trace (`POST /traces` to the ACE server) carries more than before:

- **Every step in full (mod chain).** With the mod active (Claude Code with mod support), each tool call is a step with its
  complete input (`tool_input`) and output (`tool_response`), no 50-step limit and no per-step cut. Only the tool's own input keys are kept (an allowlist for the built-in tools;
  for MCP and unknown tools their arguments without Claude Code's event and request fields). When a call's result has no text for the model, the step's `tool_response` carries only named fields of the result object for the tools listed in the code (strings, numbers and true / false; lists only where Claude Code gives a list: file lists, search hits as title and url, a sub-agent's report as its text only), and the fixed word `[no text result]` for all other tools and for every result that is a list; no other field of the stored object is sent, so the paths of output files and the ids of background work that Claude Code keeps there are not. The short result line reads the same named fields, plus, for every tool, the fields that tell a failure (error, stderr, stdout, content, exit code, interrupted), so the line of a failed step can carry the beginning of the tool's own error, stderr, stdout or content text, as before. For a call that succeeded, the line is the released one built on those fields (its `Stderr: …` line, `Success`, `Read N lines`, `Found N files` and the like stay as they were), except where that line used to be the stored object written out (for connected and unknown tools, Grep / Glob without a file list, and tools such as WebFetch): there it is now the beginning of the text the model read, or without text the named fields written out (tools in the list) or the fixed word (all other tools). The line of a failed, refused or interrupted step is the released one, with these named exceptions: (i) a call that failed without any text and returned an object or a list gives `Error: ` followed by the named fields written out, or by the fixed word; (ii) where the released line wrote the object out (an interrupted step of a tool without its own line form), keys outside the named fields are dropped and the order of the rest is kept; (iii) an error or stderr value that is a list gives the fixed word.
- **Whole texts.** `task` (your request), `result.summary` (the closing answer or a subagent's handback report) are
  no longer cut to 2,000 / 4,000 characters. The mod does this.
- **What a refused tool call sends depends on who refused it.** A call refused by another plugin's function hook (its
  `tool.call` deny, with ACE's hook outside it) sends none of its input or output and not the reason: the step says
  `Denied <tool>` / `Error: denied`. The same holds when another plugin's function hook refuses the call at its
  permission check (`tool.check`). For every server, a call that a person declined in the permission dialog, when
  Claude Code reports the decline as an error with one of these signs, or that was refused by a party ACE cannot name,
  sends no input, output or reason either: the step says `Denied <tool>` / `Error: denied`. The signs, each found
  within the first 400 characters of the text: Claude Code's fixed refusal sentences, its stored result for a declined
  call (`User rejected tool use`), and the words `the user said:` (checked for Claude Code 2.1.311 and 2.1.358). The
  price: a failed command whose own error text begins with one of these signs within its first 400 characters is sent
  without text too. An ask that nobody approved otherwise (for example in a session where nobody can be asked) is sent
  as before: a failed step with the command and Claude Code's redacted text; only with `refused_by` announced it is marked `ask_unapproved` and counted
  as denied. This is about the step in the task
  trace: the search while an action runs, for the next steps, where the server offers it, has sent its query before that decision (see that
  bullet). A refusal by a PreToolUse command
  hook, a settings deny rule or the auto-mode permission check, or Claude Code's own `Blocked:` after the call was
  allowed, reaches ACE as the tool's error: a step that carries the command and the redacted text Claude Code gave the model (the
  hook's script path and reason, the deny sentence with the command, the check's message), as any failed command does.
  Only when the server announces `refused_by`, such a step is also marked with who refused (`refused_by`: `rule`,
  `hook`, `auto` or `ask_unapproved`) and counted as denied, not failed; a step without text then carries `refused_by`
  too (`hook`, `ask_declined` or `unknown`). A command that was allowed or approved and then failed stays a failed step
  with its text. Where Claude Code does not report that the command ran before the call ends, a failure after a
  question that is not a person's decline is sent as a failed step with its text, as before. A refusal by the auto-mode check also
  writes one standalone `permission_gate` trace that names the tool and at most the command family (`git push`;
  `unknown` when a word of it would carry a secret), never a reason. With full steps off the step's result is a fixed
  word (`failed`, `exit <n>`, `denied`) and no refusal text is sent.
- **A command that looked fine by its exit code but whose output reported a failure (`hidden_failure`).** A shell step is
  `ok` or `failed` by its exit code alone, and after a pipe that code is the last program's. Recent Claude Code versions
  mark such a step themselves (their own reading of the printed text of a test run, a build, a type check or a linter;
  `tests` for failed tests, `other` for the rest). Only when the server announces `hidden_failure`, an `ok` shell step
  that Claude Code marked carries `hidden_failure` with Claude Code's own word, `tests` or `other`, and nothing else. ACE
  reads no words of the output itself. The mark covers those four kinds of command only, is internal to Claude Code
  and may vanish with an update, and only recent versions of Claude Code have it: otherwise nothing is marked. It
  never changes a step's status, `failed_steps`, `denied_steps` or the task's success; a failed, refused or
  interrupted step is never marked. With full steps off the mark is sent too: it is a fixed word of Claude Code, not
  text of the command or its output. Without the word the trace is the same as without the mark. The rows that end a
  task in the local log count the marks (`hidden`: `tests` and `other`), whether or not the word is announced.
- **The search while an action runs, for the next steps** (one extra search at the first relevant tool step of a task, when the server offers it).
  With full steps on, the search while an action runs, for the next steps sends the redacted command, up to 400 characters; with full steps off it
  sends the command's first word and the beginning of the task text, as before; never the rest of the command. With full
  steps on no task text is sent. The first word is a lowercase program name at the start of the command (`npm`, `git`);
  a command that starts otherwise (`FOO=1 npm test`, `./run.sh`, `/usr/bin/env ...`) sends only the word `run`. The
  search sends the redacted first command of a task whether or not that task is later learned: a task skipped as trivial
  or as no substantial work, or one whose learn is parked, still had its first command sent as the search query. The query is sent when the
  step starts, before Claude Code decides whether the command may run, so a command that is then refused, or that you
  decline, has still been sent as that redacted query (or, with full steps off, as its first word). For a
  file tool (Read, Edit, Write, MultiEdit, NotebookEdit) it sends the file's path only when it lies inside the project,
  never from a home-rooted session (a working folder that is your home or above it) and never with a dot segment
  (`.ssh`, `.env`, `..`); without a readable account home no file path is sent. That is the case where the account entry cannot be read: on a system without `/bin/sh`, in a container without `getent` (and without `id -P`), or when the lookup takes longer than 5 seconds; the search then runs with the operation word and the beginning of the task text, without a path.
- **Trivial texts are not learned.** A text that is nothing but one ace command or `/plugin` line is skipped; a brief that mentions one is not skipped by this rule.
- **Redaction before anything leaves the machine**, with one rule set (`mod/lib/redact.ts`): secret-named keys (English
  and German, and the listed words for password, passphrase, secret, PIN and token of other languages,
  `tests-fixtures/redact-keywords/key_words_v3.json`, with the treatment of the English word), known
  token prefixes (AWS, Google, GitLab, Stripe, Hugging Face, GitHub, Slack, npm, `sk-` keys, JWTs), PEM private
  keys, `.env`-style lines (also behind a `grep -n`, `cat -n` or YAML `- ` prefix), `user:password@host`, `.netrc`,
  `.pgpass`, docker `auth`, Netscape cookie-jar lines, PHP `define('..._KEY', ...)` and long high-entropy strings.
  Your prompt is also stored redacted in the local task state.
- **Home folder as `<HOME>`** (`mod/lib/home.ts`, after the secret rules, the same forms the ACE server masks): `/Users/<name>`,
  `/home/<name>` (also JSON-escaped, behind `/mnt/c`, `/Volumes/<X>`, `/var`, `/data`, a diff's `a/` `b/` or a flag such as
  `-I`), `C:\Users\<name>` (a name of several words when a separator ends it), Claude Code project folders
  (`-Users-<name>-repos-...`), percent-encoded paths and, inside a web address, the query, the fragment and a `/@fs/` path
  (the route itself stays readable). System and service accounts (`shared`, `public`, `default`, `ubuntu`, `runner`, `node`,
  `app`, `postgres`, `user`, `git`, `admin`, `root` and the like) and a name of digits only stay. Stays readable: a UNC path,
  `~name`, the later parts of a dashed name before an unlisted folder, a web address written percent-encoded.
  Colour codes are read as in 8.4.37 (each a space); a plain colour code right before a home is a boundary, right after it the text
  is refused, any other control inside or next to a home refuses the text. Also readable, on the 8.4.39 list: a home whose context a control code away from it breaks (`https://h<ESC>[32m.test/a#/home/<name>/y`, `file:<ESC>[0m///Users/<name>/x`, `/Vol<ESC>[32mumes/Data/Users/<name>/x`), a home in control text passed to `redact()` directly (not `redactSafe()`), a dash or flag form after a JSON-escaped `\n` (`"x\\n-Users-<name>-repos-p"`), and a home that a web address followed by `(` or `;` takes in as its route. 8.4.39, as the server: a home inside any address scheme is masked with every word of its name, also behind `+`, `?`, `&`, `^` or an encoded blank in the host or route (`vscode-remote://wsl+ubuntu/home/<name>/repo`, `file:///My%20Files/home/<name>/x`); 8.4.39, the plugin's one home rule (the server takes it over; when unsure, hidden): a `/home/` or `/Users/` path is masked, except a `/home/` route that is the whole quoted argument of `.push(`/`.replace(` on a router (`router`, `history`, `navigation`, `location`, `$router`, `useRouter()`), `redirect(`/`navigate(`, `.get(`/`.post(`/`.put(`/`.delete(`/`.use(` on `app`, `router`, `server`, `api`, `fastify` or `mux`, or an `@`-alias after `from` or `require(` or as the whole quoted first argument of `jest.mock`/`jest.unmock`/`jest.requireActual`/`jest.doMock`, `vi.mock`/`vi.importActual`/`vi.doMock`, `require.resolve`, `import(` or a bare `import '…'` (never a name of several words), and except a folder inside another path (`src/home/x`, `docs/c++/home/x`, `~/home/x`, `src/组件/home/x` as a whole segment of a relative path, `café/home/x`); a sign right before the slash starts a home, also behind an earlier folder (`src/@/home/<name>`), and a `+` outside `c++`/`g++` ends the path before it (`@`, `!`, `^`, `*`, `#`, `_`, an arrow or ellipsis: `see @/home/<name>`, `**/home/components/*.tsx`, `#/home/dashboard`, `-I#/home/<name>` are masked), and no other syntax keeps a route (`src=`, `to=`, `action=`, `path:`, `matcher:`, `fetch(`, a bare `#` or `?`, nginx or Apache directives). Also masked, on the 8.4.39 list: `/home/` or `/Users/` in the middle of a path behind a mount-like or sigil folder (`/data/home/events.parquet`, `s3://bucket/home/data.csv`): the word after it is taken as a user name. This is the only new masking rule of 8.4.38; the other redaction work moved to 8.4.39.
  Further limits: a name of several words is taken whole only when each further word starts with an ASCII capital and a separator ends the name, so a lower-case, apostrophe or non-ASCII further word (`jane doe`, `Jan van Dijk`, `Jörg Özil`, `/Users/Jane\ Doe`) keeps its later words (an apostrophe between two letters belongs to the name: `/Users/Jane O'Brien/x` → `<HOME>/x`); the further words of a `/Users` or `/home` name are masked with it, except on an unquoted command line whose argument ends right after them behind a lower-case first word that is no kept account (`/Users/jane Doe/` → `<HOME> Doe/`, `cp -r /home/jdoe Backup/`; under `/home` a lower-case first word keeps the next word inside quotes too: `"/home/<name> Lume/x"` → `"<HOME> Lume/x"`), on an HTTP request line (`GET /home/user HTTP/1.1`) and after a lower-case machine account (`/home/runner Backup/`) (8.4.39; a line longer than 512 characters before the home counts as quoted), and a capitalised word after a home can be swallowed as part of the name (`cat /Users/Kim README.md Src/x` → `cat <HOME>/x`); a Windows name is masked whole unless the whole name is a kept account; a non-Latin word right before `/home` or `/Users` counts as text, so the home is masked, unless a slash stands before that word (`src/组件/home/index.ts` stays, 8.4.39); `sed 's#/Users/<name>#X#g'` is masked (`sed 's#<HOME>#X#g'`; with `!` as the separator the rest up to the quote as well); a home behind `%27`, `%28`, `%3A` or `%0A` stays readable; `/users/<name>` in lower case, `//Users/<name>`, `\\wsl$\...\home\<name>`, `/srv/home/<name>`, `/host_mnt/Users/<name>` and a tar listing's `Users/<name>/x` stay readable; app routes such as `/home/about` and service homes such as `jenkins`, `codespace`, `gitpod` or `pi` are masked; a relative folder named `a` or `b` right before `/home/` or `/Users/` is read as a diff's `a/` `b/` and the name after it is masked (as on the server); the trace sink path of `ACE_TRACE_SINK` is written to the local log as given.
- **Redaction of prompt-derived text**: search queries on every automatic path (prompt, subagent spawn,
  a resumed run's first tool call) and the typed `/ace-search` query, the relevance log fields
  `user_prompt` / `search_query` / `file_path`, the tool records (haystack, file keys, action names) and the
  tool rows (`tool_input` / `tool_response` / `error_first_line`) go through the redaction
  before they leave or are written. A query that is only redaction markers skips the search. Known edge case: two
  paths that differ only inside a redacted token share one failure-recovery key, so a success on one can count as the
  recovery of a failure on the other (rare, accepted).
- **Personal data** (also inside structured tool input/output): e-mail addresses (`[redacted:email]`; addresses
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

- **Git context.** The trace's `git` object carries only `commit_hash`, `timestamp`, `files_changed`,
  `insertions`, `deletions`, `commit_is_fix` (true when the HEAD commit's subject matches revert/fix/fixes/fixed/hotfix/bugfix as a
  whole word; the subject itself is not sent) and `session_commits` (8.4.6: the commits HEAD gained in this task, oldest first; see below). The object is sent
  only with a non-empty `commit_hash`. No author, author e-mail,
  branch or commit message.

**Known limits of the redaction.** It cannot recognize a secret without a key name, a known prefix or a known file
format: short tokens (under 20 characters), all-lowercase or all-hex tokens, a password typed as plain prose or
command argument without a keyword, a `.netrc` entry whose `password` line comes more than four lines after its `machine`
(or `default`) line or has other words between them, a `name:` / `value:` pair with a blank line between the two lines (`- name: DB_PASSWORD`, an empty
line, then `value: x`: only directly adjacent lines count), a YAML flow-style pair on one line (`{name: DB_PASSWORD,
value: x}`), a JSON name/value value that is never closed (broken JSON such as `{"name": "API_KEY", "value": "abc\"`, where
the last quote is escaped), a percent-escaped key or separator (`%3D`), a value behind a word that is not on the key word
list, plural and inflected forms of a listed word (the English words are matched in them), a listed phrase whose words
are not joined by exactly one ordinary space, `_` or `-` (any other character between them leaves the value readable; a
no-break space after the phrase, as French typography puts it before a colon, is fine), and a secret told in a sentence
without a `:` or `=` unless it has the secret shape: after a secret key word (`pin`, `pincode` and `pwd` only with a copula such
as `is` / `ist` / `lautet`), in the same sentence and at most 40 characters on, an unbroken ASCII run of 8 or more characters
with a letter, a digit and both cases or a symbol is hidden whole; ASCII runs only, so `Zq9x密K7wP` and the non-ASCII part of
`Pässw0rd!2024` are not covered, nor a lower-case letters-and-digits value without a symbol, a value of 7 characters or a
URL without `@` whose path holds the secret, or a UUID after a verb other than a copula (`the secret became <uuid>`); a lone
hex digest stays readable, and a version number (its suffix only lower-case letters, digits and dots: `-rc1`, `-beta.2`), a
UUID and a path stay readable unless they follow the key word or a copula directly; a plain command-line flag with a harmless
value stays readable (`--limit=100`, `--timeout=30s`, `--format=json`: a lower-case name that is no credential word, and a
number of at most 5 digits, a duration, a date, a plain word or a path as the value; a path value is read like a bare path
that does not follow the key word directly, so `--out=./build/hunter2024` stays readable). In Chinese, Japanese, Korean and Thai a listed word at the end of a longer word or sentence before a
colon also hides the rest of the line. Full-width ASCII, Unicode spaces, invisible characters such as U+200B, the
look-alike letters U+212A, U+017F, U+0130, U+0131 and `\uXXXX` escapes are read through for the key words.
Do not paste secrets into prompts or commands.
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
redacted). Fail-closed on purpose: a word ending in `phone` before a key colon and 6+ digits (`microphone: 192000`,
`saxophone=1234567`, `iPhone: 20261124`, `const phone2 = 123456`) is redacted. Real numbers and addresses lost with the removed false
alarms: a dotted number of at most 7 digits behind a keyword and `/` (`Tel/030.7871`, `Fax/0711.812`, `Tel/123.45.67`), a `+`
number read as a decimal or a date (`+49.301234567`, `+4930.1234567`, `+31.6.2012 3456`), an address with a TLD of more than 3
letters right before `(` or `[` (`anna@kanzlei.berlin(Vertrieb)`, `max@firma.gmbh[2]`), an address with a file-extension TLD
(`user@site.zip`), and a 5-digit float under a phone key in structured data (`{"phone": 12345.0}`; the removed Python chain redacted it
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

- `ACE_TRACE_FULL_STEPS=0` (also `false`, `off`, `no`): no full steps. Each step carries only the tool name, an
  operation word, the status and, for file tools, the file's base name (`Ran git push`, `Read notes.txt`, `Searched`,
  `Called <tool>`); the result is a fixed word, an exit code or a count. For a command the word after `Ran` comes from
  fixed lists in the code (a well-known program and one known subcommand, else `Ran a command`): no argument, option
  value, path, branch or script name is sent (8.4.30; before, the command line and output heads were sent). Still sent,
  redacted: the task (2,000 characters), the summary (2,000 / handback 4,000), typed messages (2,000 each), the
  follow-up text (640), the end of the answer (1,000), tool names and the last commit's file paths. The ACE server can switch full steps off
  for everyone (`full_steps: false` in a search answer, kept 7 days); it can never switch them on against this setting.
- `ACE_TRACE_SINK=file:<absolute dir>`: inspection/tests only, never on in production; sends nothing. Nothing is sent. The finished trace (the exact request body) is written to
  `<dir>/ace-trace-<id>.json` (mode 0600; a missing dir is created 0700, an existing one keeps its mode) so you can
  inspect it. An invalid value sends nothing either. Search is not affected.
- Upvotes come only from your own hand votes (`/ace-up`, the band key); a typed reply is never read as praise. A typed
  reply is read as a possible rejection of the previous answer by one Haiku judge only (no phrase list), never in headless or sink sessions.
- Follow-up judging (privacy): only while the ACE server switches it on (`followup_judging`), the next trace links your
  reply to the previous task so the server can judge it. Your prompt already goes out as the trace's task text (redacted), as
  before. What is new is the link to the previous task, plus the text of replies whose own turn sends no trace (very short
  replies, and turns without tool work, such as a quick question). The text is redacted first (secrets, e-mail, IBAN, phone numbers; names and postal addresses are NOT
  detected), code, logs and long tokens are removed, and it is cut to about 600 characters (first and last 300). No assistant text
  is sent. Never for headless, subagent or machine prompts. A one-line notice in the prompt band says when it is on.
  `ACE_REJECTION_MODEL=0` stops the follow-up field and the notice (not the normal trace task). In the server's live mode the
  plugin itself no longer turns your replies into up/downvotes.
- Typed messages (`userMessages: true` in `~/.config/ace/config.json`, off by default; a repository can only switch it off): the texts you type into
  a running turn, short texts, and texts of turns that are not learned travel with a trace (redacted, at most 8,000 characters each). With each of your
  messages, and with the task's own prompt (`task_answer_end`), the last paragraphs of Claude's answer before it go along (redacted, at most 400
  characters), only while the ACE server announces it. A one-time notice says so; remove `userMessages` from that file to stop it.
- Unresolved votes: only while the ACE server advertises `feedback_unresolved`, a downvote the plugin's judge detects on a reply it cannot
  tie to the previous task's used patterns is still sent. It carries a flag, the target search id, how it was detected
  (`detect_source`, `model_conf`) and the label `reject`. It carries no text.
- Automatic update: only when the server says this plugin is below its minimum version, only in non-interactive
  sessions, at most once per target and per day, with the fixed command `claude plugin update ace@ce-dot-net-marketplace`.
  `ACE_AUTO_UPDATE=0` turns it off. Interactive sessions get an "Update" button instead.

## 8.4.11: stale-name check in the trace (log only)

The trace carries `metadata.stale_check`: counts and lesson ids of names in the injected lessons that are missing at the task's start commit, never names or text. Nothing is shown, hidden or marked. Details in the CHANGELOG.

## 8.4.10: redaction removes more, safer trace queue

Redaction removes more secrets; some ordinary code or log text is removed along with them. A compaction re-inserts nothing of the previous task when the current search returned nothing or failed. A trace that could not be delivered is kept and sent again, and is not sent a second time by a route that could store it twice. Details and known limits are in the CHANGELOG.

## 8.4.9: per-step status and the full sub-agent brief in the trace

Every step of a task trace now carries a `status` (ok, failed, denied, interrupted, or unknown when no result was seen). The full brief of a sub-agent is now sent as its task (before: the first 500 characters), redacted like your own prompts, up to the same limit (200,000 characters).

A brief can contain whatever the main agent put into it, including pasted code, logs or file contents. Redaction removes the secrets it recognises; something it doesn't recognise is sent.

Locally, the state file now keeps the whole redacted brief (up to 200,000 characters) while the task runs; it is removed when the task ends.

"Before: the first 500 characters" is what the mod sends. With full steps off the task is cut at 2,000 characters. A long brief uses part of the trace's 4 MiB budget; a trace that reaches it is cut to fit, never dropped. A brief near 200,000 characters can end with a `<truncated: N chars>` note, as your own prompts can since 8.4.8. Nothing else is added; redaction, task outcome and lesson behaviour are as in 8.4.8 (details in the CHANGELOG).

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
- **A call refused through the mod's `tool.call` deny** (another plugin's function hook) counts in `result.denied_steps`
  (only when > 0), never as a failed step, and under rule `end-outcome-2` it does not fail a task. So does a call
  refused by another plugin's function hook at `tool.check`, a call a person declined in the permission dialog, and a
  call refused by a party ACE cannot name. A refusal by a PreToolUse command hook, a settings deny rule, the auto-mode check or Claude
  Code's own `Blocked:` is a failed step: it counts in `failed_steps` and can fail the task like any failed command;
  so does an ask nobody approved otherwise. Only when the server announces `refused_by` they count in `denied_steps`
  instead. The standalone PermissionDenied trace
  keeps `success: false` and rule `permission-gate-1`.
- **8.4.12: the mod is the only chain.** The Python hooks, their wrapper scripts, `hooks/hooks.json` and the markdown commands that had a mod twin
  are removed (see the CHANGELOG for the list); there is no fallback and no marker or claim file between two chains. The mod writes the
  `permission_gate` trace (`tool.judge`), sweeps old session dirs, starts the trace-queue replay at session start and says so when a process start
  is refused or an earlier session never ended. **One learn per turn:** `turn.complete` learns (main and subagent); `classic.Stop` /
  `classic.SubagentStop` only add the effort and the background-task deferral when they are delivered. On guarded seats (Team/Enterprise,
  managed settings: Claude Code's built-in guard filters the mod's `classic.*` hooks) `turn.complete` alone learns: effort is the env/normal
  value and there is no background-task deferral there. The queue script (`ace_trace_queue.py`) and the detached learn child stay Python:
  a learn must outlive the hook, and a child of `$.process.spawn` dies with the module.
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
`ace-relevance.jsonl` (`learn_requeued`, `learn_replayed`, `learn_lost`, `learn_expired`), and `/ace-doctor` shows
the queue. `ACE_TRACE_QUEUE=0` turns the queue off. Limits: a trace is still lost when the machine is off before the
learn finished, the plugin data dir is wiped, the queue is full (200 traces / 50 MB), its window ends before the server
is reachable (it then stays 7 days in `dead/`), or
the ace-cli fallback (no engine) got a 5xx or a timeout. Details: docs/technical/ARCHITECTURE.md "Trace delivery
(8.1.4)".

Rejected token notice (8.4.0): when traces land in `dead/` because the server rejected the token (401/403, `last_error`
`auth`) and the newest such entry is under 30 minutes old, the first prompt of a session shows once:
`ACE: not logged in, traces are NOT sent (N traces waiting / set aside). Please run `ace-cli login`.`
(N = auth entries of the last 24 h). It reads the queue, not the search; after a login no new entry arrives and the line
is gone 30 minutes later. At most once per conversation.
A 403 / `no_access` answer is not a login problem: it is retried (backoff, 3 attempts) and only then lands in `dead/` as `no_access`, without that notice.

Local sink notice (8.4.0): while `ACE_TRACE_SINK` is set (not blank) the first prompt of a conversation shows once `ACE: traces go to the local sink (ACE_TRACE_SINK), NOTHING is sent.` (both chains; independent of the queue).

## 8.1.3: task outcome

`result.success` in a learned trace is the task's END outcome: a grep without a match, a red test that later went
green or a retried call no longer fail the task, and stderr alone is no failure. `result.failed_steps` counts the
failed steps (informational). Bash trajectory actions start with the command family (`gh pr merge :: ...`) and
secrets are redacted (fail-closed after a keyword, a known flag or a known token prefix). Known limit: a secret
without a keyword or known prefix cannot be recognized, so do not write secrets into commands. The rule:
docs/technical/ARCHITECTURE.md "Task outcome (8.1.3)".

## What's new in 8.1.0

- **One binding core.** Every hook, every command and the statusline take org/project from one resolver
  (`mod/context/`, `shared-hooks/utils/ace_project_context.py`, contract: the SDK spec `project-context`). Precedence:
  `--org/--project` > tracked `.ace/config.json` (walk-up to the git root, then the main checkout of a worktree) >
  legacy `.claude/settings.json` env (same walk) > `ACE_ORG_ID`/`ACE_PROJECT_ID` > the per-machine remote map >
  unbound. There is never a default project. Every `ace-cli` call carries `--org/--project` explicitly.
- **Zero steps for repos that are already bound:** worktrees and subfolders resolve via the main checkout; a legacy
  binding is adopted into `.ace/config.json` at the main root automatically (never staged or committed; opt out
  `ACE_AUTO_ADOPT=0`), and a file-bound remote teaches the per-machine remote map, so a fresh clone binds by itself.
- **Status only on problems.** One background `ace-cli status` per session; nothing is shown when ok. On a problem:
  `ACE ▼ <state>` in the status area and one band above the prompt with exactly one action (Bind, Log in,
  Choose another project, Rewrite without secrets, Install ace-cli). A device login starts only on the button press (or
  `/ace-login --approved`); it needs no browser (8.2.5): the URL and the code are shown, open them on any device.
  `server not reachable` heals itself (8.2.4): it is checked again in the background (15 s, 30 s, 60 s, then every
  5 min, at most 30 times) and cleared by the first successful search; the other states stay until you act.
- **Upgrade note (8.4.12): commands are now `/ace-<name>`** (`/ace-search`, `/ace-doctor`, `/ace-login`, ...); the old `/ace:ace-<name>` form is gone (typed, it is sent to the model as a prompt, not run). `--approved` is honoured only from your own Enter and from `claude -p`; from Remote Control (phone / web), a peer or a channel the line shows the preview only: confirm with the band's button or in the terminal. Only `/ace:ace-recap` and `/ace:ace-statusline-setup` keep the prefix.
- **Model-free commands.** Where mods run, every `/ace-*` command is answered by the mod without the model;
  writing commands show a preview and run only after the band's confirm button. They are registered by the mod (typed `/ace-search`, `/ace-doctor`, ...;
  only `/ace:ace-recap` and `/ace:ace-statusline-setup` stay markdown). Where mods do not run there are no `/ace-*` commands.
- **Logs keyed to the repo root**, so subfolders and worktrees share one `.claude/data/logs/ace-relevance.jsonl`,
  which gets one `context` row (source, path, state) per session.

## What's new in v8.0.0

- **One chain (8.4.12; before, two chains).** An in-process mod (`mod/register.ts`) searches, injects, records the tools and learns. There is no
  fallback: when the mod cannot load (Claude Code below 2.1.311, an organization policy that blocks `$.process.run`, three worker crashes unload
  it), ACE does nothing and the plugin itself cannot say so (an unloaded mod runs no code); when a loaded mod is refused a process start it shows one line and `/ace-doctor` says so.
  On guarded seats (Team/Enterprise or managed settings) the built-in guard filters the mod's `classic.*` hooks: the mod still searches, injects
  and learns (`turn.complete`), without effort and without the background-task deferral.
- **Render: the `budget` block.** The mod (8.4.12) shows the lessons of a search in the server's `bandit_rank` order by the server's own relevance model:
  every row that carries a `rerank_score` (`match_factors.rerank_score`, a finite number) is shown, with no ratio on top; rows without one are not shown then.
  When no row carries one (about 8 % of searches), a plain filter on `semantic_score` applies: a row is hidden only when it has a score below 0.95 x the first valid score;
  other rows, also later ones after a dip and rows without a score, are shown (prod M39, 2026-12-15: about 11 rows at the median instead of 51 at 0.90; it keeps 67 % of the applied rows in the replay, censored data).
  No valid score at all -> the top ONE lesson, never an empty block. There is no fixed token or row cap. The only ceiling is
  95,000 chars for the whole entry (the plugin's own guard, ADR-001; it leaves margin below the 100,000 chars measured for a
  `prompt.submit` entry on Claude Code 2.1.347), framing and hint lines included; a cut keeps a prefix. Within one conversation
  the mod re-injects only lessons not yet injected since the last compaction, with the same gate: the gate is judged over the whole
  search, so a later block never walks down into rows the first block judged irrelevant. Each lesson is compact text on one
  row: `- <id> [<section>] <content>`, then `  Why: <root_cause>` (only when it adds information: omitted when 80 % of its distinct
  words, or of its character pairs for Chinese / Japanese / Korean / Thai text, already occur in the content) and `  Ev: <first
  evidence>` when present (no JSON keys, counters, domain or scores). Line breaks and control characters in a lesson become a space and a
  `</` or `<ace-patterns` in it is written `&lt;`, so a lesson cannot forge the end of the block or a fake row. 8.4.5
  removes the mod's `full` arm (`ACE_RENDER_FULL_PCT` / `render_full_pct`).
- **Why a lesson was not shown (relevance log `fate`).** Every `search` row (prompt, sub-agent start, a resumed run's late search) and every
  `action_trigger` row with an answer carries `fate`: the returned lesson ids by closed reason, `shown`, `held_seen` (still visible in this
  session since the last compaction), `held_gate` (not admitted by the relevance gate), `held_budget` (after the 95,000-char ceiling),
  `held_control_arm` / `held_arm_unset` (the arm shows nothing), `held_task_ended` (an action answer whose task ended first) and `held_other`
  (a cached answer's row the code cannot attribute), plus the numbers `held_no_id` (rows without a valid id) and `held_dup` (repeats). Each list
  holds at most 60 ids; `fate_n` gives the true sizes when one is cut. Ids only, no text. `fate` is written to the local log only: it is never
  sent, neither in a search request, a show receipt, a vote nor a learn trace. `/ace-insights` shows a `held back:` line from it.
- **What failed, as a count and a hash (relevance log `failed_keys` / `refused_keys`).** The row that ends a task (`execution`, also of a
  sub-agent, `learn_skipped`, `trace_sinked`) lists, when the task had such steps, at most 20 entries per field: `k` (the first 12 hex digits of
  a SHA-256 of the step's recovery key, `Bash:<command family>`, `file:<redacted path>` or the tool name, salted with a random value of this
  install: its own file `local-salt` in the plugin data folder, 64 hex digits, 0600, which never leaves the machine), `n` (how often it failed or
  was refused), `rec` (a later step with the same key ended ok) and `last` (the task's last step with that key failed or was refused);
  `refused_keys` also `by`, each refusal class with its count; `failed_keys_n` / `refused_keys_n` when cut. The same failing call gets the same
  `k` in later tasks and sessions with the same data folder, and another `k` on another machine. When that value cannot be read or created,
  only the counts `failed_keys_n` / `refused_keys_n` are written, with `keys_omitted` saying why: `no_salt` (the file is unreadable, not
  64 hex digits, a symbolic link, which is never followed, or there is no data folder) or `no_random` (no secure random source to create it). Both fields are written to the local log only and never sent. While a learn
  runs, the execution row with these hashes is visible to other users of the same machine in the process list, as the row's other fields
  already are; the hashes there are salted with a value that never leaves the machine. `/ace-insights` shows a `repeats:` line from them.
- **Steps Claude Code marked as a hidden failure (relevance log `hidden`).** The same rows that end a task carry `hidden: {tests, other}`,
  how many `ok` shell steps Claude Code marked (see `hidden_failure` above), whether or not the server announces the word; absent when none.
  Counts only, written to the local log only.
- **Local search reuse (sub-agent only; the main prompt and a late search are never cached).** A search result is reused for
  15 minutes when the org, project, kind and normalized query are the same and the agent has not been served it yet (`ACE_LOCAL_REUSE`
  = `subagent`, the default, or empty for none; the value `domain` belonged to the file-name search removed in 8.4.30 and is ignored). The cache directory is pruned at session start and on every write (entries past
  the 15 minutes, orphan `.used-*` files; no size cap). The relevance log says what it did: `search_cache_hit` (`cache_age_s`),
  `search_cache_miss` (`reason`: `absent`, `expired`, `used_by_this_agent`, `empty`) and `search_cache_store`.
- **What each learn trace carries:** `render_variant` (`budget` or `control`, omitted when unknown; 8.4.5: no `full`), 
  `conversation_id` (the Claude Code session id; subagents share it), the per-task pin as `session_id`; mod chain only,
  each omitted when unknown: `interactive` (session.start `isInteractive`), `prompt_origin` (the conversation's first
  prompt's origin kind, max 64 chars, `unclassified` without one) and `human_prompt_count` (composer + bridge prompts
  so far, a lower bound); both stored per Claude Code session id, so they survive a reload/resume and never cross a
  `/clear` (a conversation begun before 8.2.2 reports its first prompt after the update); and
  `applied_log_ids` only for patterns with evidence of use (at most 20): ids a Haiku review names (mod chain,
  interactive sessions), or patterns whose distinctive tokens or id appear in the task's tool inputs.
  `playbook_used` lists everything injected.
  `shown_by_retrieval` (8.4.12, mod chain, omitted when nothing was shown): per search of the task (prompt,
  sub-agent, late search, compaction re-inject) `{retrieval_id, shown_log_ids}`, the retrieval_log_ids that search
  rendered (oldest entries dropped, with `shown_by_retrieval_dropped`, only over the trace hard cap). Only when it covers every applied id, `applied_log_ids` is not cut at 20.
- **What each search carries (8.2.3, mod chain, engine path only):** `interactive` and `human_prompt_count` in the
  `POST /patterns/search` body, same source and rules as the trace fields above (each only when known, `false`/`0`
  kept); the main search counts the current prompt. The ace-cli fallback sends neither.
- **CLI pin.** Claude Code installs the `@ace-sdk/cli` version pinned in `package.json` into the plugin directory. A
  global `ace-cli` at or above the pin is used only as a fallback and `/ace-doctor` marks it untested. Requests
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
a failure, with one band line and `[Try again]`). `ACE_AUTO_INSTALL=0` turns that off: ACE then tells you and installs
only after `/ace-install-cli` and its confirm button. Without npm/node, offline-managed or read-only: the same message.
If the CLI is there but better-sqlite3's native binding is missing or broken (8.1.2), the same background step runs only
`npm rebuild better-sqlite3`; if that fails ACE works RAM-only, with no band: `/ace-doctor` shows `SQLite cache: active | off (reason)`.

**Requirements:** Claude Code >= 2.1.311, Node.js (Node >= the pinned CLI's `engines.node`, today 20) for ace-cli and the engine scripts that search and learn; the trace queue, its replay and the redaction need no Node. macOS, Linux or WSL2. Windows is not supported (use WSL2).

**Statusline:** `~/.claude/ace_statusline.sh` is a user copy of the plugin script (install/refresh with `/ace:ace-statusline-setup update`). It reads the repo-root log through the plugin core, so subfolders and worktrees show the same task; a binding problem shows `ACE ▼ <state>` instead of the stats.

### 2. Enable Plugin

The plugin is part of the ce-dot-net marketplace and auto-loads when you enable the marketplace in Claude Code.

### 3. Bind the repo

```bash
# In Claude Code:
/ace-login       # device login (once per machine)
/ace-configure   # writes the tracked .ace/config.json {orgId, projectId} at the repo root
```

Commit `.ace/config.json`: every clone, worktree and subfolder is then bound. Details: `docs/guides/CONFIGURATION.md`.

### 4. Bootstrap (Optional)

```bash
/ace-bootstrap
```

Analyzes your codebase to create initial patterns. The program never reads your project folder: it gets a private cleaned copy
that holds only what it reads (JavaScript / TypeScript source files, the root documents, `docs/**/*.md`, `package.json`,
`requirements.txt`), every text redacted. Links, dot files and folders, `.git`, and secrets-named files (`.env*`, `*.pem`, `*.key`,
`id_rsa*`, `*.p12`, `*.pfx`, `credentials*`, `secrets*`, `*.keystore`, `.npmrc`, `.netrc`, `.pypirc`) are left out, and so is
a file whose redaction fails. The copy is removed afterwards. The program can reach only the configured ACE server; other hosts
are refused and counted. The history part is off: `git-history` is refused, and `hybrid`, `both` and the default run only the files
part, because the program's history mode reads the real project folder (commits, author names, file names, diffs), not the cleaned copy.
A file or folder name that holds a secret label (such as `token`, `password`, `secret`, `api_key`), sits below one or is the folder right before one, is copied under its redacted name unless it is made only of common code words. Stays readable, by design: a value with no secret label nearby (under `auth/` or `pin/`, a hash, a bare key body, a bare name with no folder or extension, a label word the shared list does not know), a value standing as its own word in a command (`cd src/token && cat <value>.ts`), a value in front of a label that is followed by `=` or `:` in the same name (`tmp/<value>-token=1`, `./<value>.token:/run/t`) unless it has the shape of a value (8.4.39: 8 or more characters with a digit and both cases, a lower-case end after a digit or two digit runs), and a quoted `key/` or `keys/` path after a name with `=` or `:` or after a comma (`KEY_DIR="keys/<value>"`, `x='key/<value>'`, `a,key/<value>`). The preview shows what is copied, left out and hidden. Details: `mod/io/bootstrap_copy.ts`.
A lesson you type (`/ace-learn`, `/ace-delta`) and every entry of an import (`/ace-import-patterns`) are redacted the same way
before they are sent; the preview says how many values were hidden.

### 5. Start Coding!

Every real prompt (not machine prompts, slash commands of ACE itself or very short prompts) is searched with a fresh
per-task pin, and the patterns are injected as hidden context. When the task ends, a detached learn sends the trace
(tools used, outcome, the patterns shown and the ones the answer used) to the ACE server.

## 🎯 Features

### Slash Commands

Where mods run these are answered by the mod without the model (output capped at about 60 KB); writes need the
confirm button. Where mods do not run, they do not exist (there is no markdown fallback).

| Command | What it does |
|---|---|
| `/ace` | Overview: the binding, its state, every command |
| `/ace-up`, `/ace-down` | Rate the last answer that used patterns (helpful / not helpful; same as the band's vote row, hotkeys u / d; mod only, runs while Claude works) |
| `/ace-search <query>` | Semantic search (query on stdin, never argv) |
| `/ace-patterns [section] [min-reward]` | The playbook by section |
| `/ace-top [limit] [section]` | Top-rated patterns |
| `/ace-status` | Playbook statistics and where the binding came from |
| `/ace-domains [min]` | Pattern domains |
| `/ace-export-patterns [file]` | Export the playbook to a file inside the repo (preview + confirm) |
| `/ace-import-patterns <file>` | Import a playbook JSON from inside the repo (preview + confirm) |
| `/ace-insights [hours]` | Recap of the relevance log |
| `/ace-graph [min-weight]` | Local knowledge graph of exactly this project |
| `/ace-doctor` | Binding (source, path, tried, warnings), CLI, login, server |
| `/ace-test` | Read-only round trip: version, status, one search |
| `/ace-cleanup [days]` | Delete rotated logs (preview + confirm) |
| `/ace-clear` | Clear the playbook (preview + confirm) |
| `/ace-delta <op> <json>` | Add/update/remove patterns (preview + confirm) |
| `/ace-learn <lesson>` | Send one lesson (preview + confirm) |
| `/ace-bootstrap [mode] [level]` or `--mode X --thoroughness Y` | Build the playbook from a cleaned copy of the codebase: preview + confirm (or `--approved`) |
| `/ace-tune [show \| key=value ...]` | Show or change server settings (writes: preview + confirm) |
| `/ace-configure [org_ prj_]` | Bind the repo: name-matched suggestion, `.gitignore` diff, confirm |
| `/ace-login [--approved]` | Login state; the device login (no browser needed, works over SSH: URL + code are shown) starts on the button press or with `--approved` |
| `/ace-install-cli` | The pinned ace-cli; reinstall on the button press |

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
task end -> mod turn.complete -> detached ace-cli/engine learn --no-stream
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
- `ACE_ENGINE=cli`: never use the in-process engine.
- `ACE_AUTO_INSTALL=0`: never install the pinned ace-cli in the background at SessionStart (default on).
- `ACE_TRACE_QUEUE=0`: never keep a failed trace for a later replay; the loss is still logged (`learn_lost`).

### Binding (project context)

The tracked `.ace/config.json` at the repo's main checkout root, nothing else in it:

```json
{"orgId": "org_xxxxx", "projectId": "prj_xxxxx"}
```

`.gitignore` must let it through: `.ace/*` plus `!.ace/config.json` (a bare `.ace/` rule blocks the negation;
`/ace-configure` and the auto-adoption fix it). A file with `apiToken`/`serverUrl` is refused. Login lives in the
ace-cli global config (`~/.config/ace/config.json`, or `ACE_CONFIG_PATH`). Without a git repo (herdr, remote boxes)
bind via `ACE_ORG_ID`/`ACE_PROJECT_ID`. Check the binding with `/ace-status` or `/ace-doctor`.

## 🛠️ Troubleshooting

### "ace-cli not found"

Run `/ace-install-cli` (it reports which CLI is used and repairs a missing install; `--approved` installs at once
where the band button cannot be pressed). The install needs `node` and `npm` on PATH (Node >= the pinned CLI's
`engines.node`, today 20); without them the band, the preview and `/ace-doctor` say
`npm/node missing (Node >= 20 needed)`: install Node (e.g. via nvm or apt), then run `/ace-install-cli`.

### "ACE ▼ Repo not bound"

Run `/ace-configure` (or press [Bind] in the band). `/ace-doctor` lists every path that was tried.

### "ACE authentication failed"

Your token expired. Run `/ace-configure` to update.

### Hook not firing

The mod is the only hook chain (`.claude-plugin/plugin.json` `hooks` points at `mod/hooks.json`). Run `/ace-doctor`: it shows the mod's health
(failed hooks, an earlier session that never ended, a refused process start) and the `parts` line: which hooks and background jobs ran since the plugin was loaded in this session and which were never seen.

## 🔄 Migration from v4.x

### Breaking Changes

- ❌ MCP server no longer used
- ❌ Subagents removed (no more `Task` tool invocations)
- ❌ `mcp__ace-pattern-learning__*` tools gone

### Migration Steps

1. **ace-cli:** installed with the plugin; run `/ace-install-cli` if it is missing.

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

### Testing

```bash
claude plugin test plugins/ace   # the mod (TypeScript)
rstest tests                     # the Python helpers (queue, learn child, installer, analyzers)
```

Isolated runs: a `CLAUDE_PLUGIN_DATA` whose folder name does not start with `ace` is ignored (another plugin's variable can leak into the
environment) and the REAL state directory is used instead. Name the folder `ace-<something>`; the installer prints a warning on stderr
when it ignores the variable.

### Debugging

Run `/ace-doctor`. Hook rows go to `.claude/data/logs/ace-relevance.jsonl` in the project.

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

**Version**: v8.4.38
**Maintainer**: CE.NET Team
**Requires**: Claude Code >= 2.1.311, ace-cli 4.4.7 pinned in package.json (@ace-sdk/core >= 3.12.1; installed with the plugin; a global ace-cli >= the pin is an untested fallback), Python >= 3.10 for the learn queue helper (Ubuntu 22.04+, Debian 12+, Homebrew/pyenv; the macOS system 3.9 is not enough: the detached learn and the queue need it). Windows not supported (WSL2 works).
**Architecture**: mod + Python learn-queue helper + CLI/engine (no MCP)
