#!/usr/bin/env python3
"""
ACE After Task Hook - PostToolUse Accumulation Architecture (v5.3.0)

CRITICAL CHANGE: We NO LONGER parse transcripts!

Per ACE Research Paper (arXiv:2510.04618v1):
- Page 5: "Generator produces reasoning trajectories"
- Page 7: "leveraging natural execution feedback"
- Page 19: "FULL AGENT-ENVIRONMENT TRAJECTORY"

Old approach (broken):
  - Stop/PreCompact only provide transcript_path (no tool data)
  - Transcript parsing is lossy and unreliable
  - tool_result messages confuse task boundaries

New approach (v5.3.0):
  - PostToolUse hook appends EVERY tool call to SQLite (ground truth)
  - Stop hook queries SQLite to build trajectory
  - Trajectory contains REAL tool calls with inputs/outputs
  - No transcript parsing required!

Architecture:
  PostToolUse → append to SQLite
  Stop → query SQLite → build trajectory → send to server → clear SQLite
"""

import json
import sys
import subprocess
import os
from pathlib import Path
from datetime import datetime, timezone

# Add utils to path
sys.path.insert(0, str(Path(__file__).parent / 'utils'))

from ace_project_context import get_context
from utils.git_utils import get_git_context, session_commits, valid_git_context
from ace_relevance_logger import log_event, log_execution_metrics, log_hook_error, log_stop_telemetry
from patterns_used_state import (load_playbook_used, reap_patterns_used,
                                 load_retrieval_ids, load_task_session_id, load_state, load_search_binding)
import plugin_data_dir
from ace_cli import run_learn  # C2: single spawn + DESIGN §8 'database is locked' retry
from redact import redact, deep_redact  # secret redaction (fail-closed): utils/redact.py, mod parity lib/redact.ts
sys.path.insert(0, str(Path(__file__).parent))
from ace_tool_accumulator import log_hook_exception, read_event

# Add plugin utils to path for validation
sys.path.insert(0, str(Path(__file__).parent.parent / 'utils'))
from validation import is_valid_pattern_id

# Import re at module level for quality filters
import re as regex_module
import hashlib
import time

# The layout-a labels (the render label itself: ace_pattern_render.trace_render_label, imported where it is used).
# Guarded so a missing/broken import never prevents the hook from running.
try:
    from ace_pattern_render import LAYOUT_A_VALUES, layout_a_label
except Exception:
    LAYOUT_A_VALUES, layout_a_label = (), (lambda v: "")  # type: ignore

from utils.machine_prompts import is_machine_prompt  # shared with WP-B UPS guard


def _note_main_skipped(project, session_id, agent_id, hook_event_name):
    """8.2.9: a skipped main task (trivial / no substantial work) still becomes the record a rejection downvotes: [] ids."""
    if hook_event_name != 'Stop':
        return
    try:
        import ace_feedback
        if load_state(session_id, agent_id, hook_event_name).get('task_origin'):  # 8.4.7: a machine task never replaces the human task's record
            return
        tsid = load_task_session_id(session_id, agent_id, hook_event_name)
        if tsid:  # no state (e.g. a task-notification turn): the previous record stays, as in the mod
            ace_feedback.record_main_applied(project, session_id, tsid, [])
    except Exception:
        pass


def is_trivial_task(task_description: str) -> bool:
    """
    Filter out trivial tasks that shouldn't trigger learning.

    Per ACE Research Paper: Learning should only occur with "meaningful execution feedback"
    Trivial tasks like status checks, simple queries, or ACE commands don't qualify.

    Returns True if task is trivial (should be SKIPPED).
    """
    trivial_patterns = [
        # ACE commands - CRITICAL: These were being learned as garbage!
        r'<command-message>ace[:\-]',
        r'ace:ace-',
        r'(?:^|\s)/ace-[\w:-]*(?:\s|$)',  # the command, not a path such as /opt/ace-tools
        r'ace-status',
        r'ace-patterns',
        r'ace-search',
        r'ace-learn',
        r'ace-configure',
        r'ace-bootstrap',
        r'ace-clear',
        r'ace-doctor',
        r'ace-export',
        r'ace-import',
        r'ace-top',

        # Simple queries (not implementation work)
        r'^(what|how|why|where|when|can you|could you|would you)\s.*\?$',
        r'^(list|show|display|print|view|see)\s',
        r'^(check|status|version|help|info)\s*$',

        # Git status checks (read-only, no learning value)
        r'git\s+(status|log|diff|branch|show)\s*$',

        # File listing (read-only)
        r'^ls\s',
        r'^cat\s',
        r'^head\s',
        r'^tail\s',

        # Greetings
        r'^(hi|hello|hey|thanks|thank you|ok|okay|yes|no|sure)\s*$',

        # System messages
        r'caveat:.*messages below were generated',
        r'^plugin\s*$',
        r'(?:^|\s)/plugin(?:\s|$)',  # the command, not a path such as plugins/ace/...
    ]

    task_lower = task_description.lower()
    # DESIGN §8: machine-generated "prompts" (same prefix list as the UPS guard)
    if is_machine_prompt(task_lower):
        return True
    for pattern in trivial_patterns:
        if regex_module.search(pattern, task_lower, regex_module.IGNORECASE):
            return True
    return False


MIN_RESEARCH_CALLS = 3


def has_substantial_work_from_accumulated(tools: list) -> bool:
    """
    Check for substantial work using accumulated tool data.

    GROUND TRUTH - no semantic analysis needed!

    Per ACE Research Paper: Requires "meaningful execution feedback"
    State-changing tools (Edit, Write, Bash, etc.) = meaningful work.

    Args:
        tools: List of tuples (tool_name, tool_input, tool_response, tool_use_id)

    Returns:
        True if ANY state-changing tool was used, or (v8) the task made >= MIN_RESEARCH_CALLS
        tool calls of any kind: research/analysis tasks carry learnings too. Parity: mod/lib/trace.ts.
    """
    if len(tools) >= MIN_RESEARCH_CALLS:
        return True
    state_changing = ['Edit', 'Write', 'Bash', 'mcp__', 'NotebookEdit']

    delegating = ('Agent', 'Workflow', 'Task', 'Skill')  # fix 3: orchestrating tasks; exact names (TaskList is not one)

    for tool_name, _, _, _, *_ in tools:
        if tool_name in delegating or any(t in tool_name for t in state_changing):
            return True

    return False


# ---- 8.1.3 task outcome (docs/technical/ARCHITECTURE.md "Task outcome"; parity: mod/lib/trace.ts, fixture tests-fixtures/task-outcome) ----
# result.success = the END outcome of the task; result.failed_steps = how many steps failed (informational).
# Exit 1 of these families means "no match / differs / false", never a failure (not even a failed step); exit >= 2 is.
BENIGN_EXIT1 = ("grep", "egrep", "fgrep", "rg", "diff", "cmp", "test", "[", "[[", "git diff", "git grep", "command -v",
                "which", "type", "pgrep", "pidof", "jq")
# ponytail: a fixed read-only family list (a failed read-only step never fails the task); grow it from probe data.
# Membership is by prefix: 'git diff HEAD~1' is in 'git diff'.
READ_ONLY_BASH = ("ls", "cat", "head", "tail", "wc", "find", "grep", "egrep", "fgrep", "rg", "pwd", "echo", "printf",
                  "which", "type", "command -v", "file", "stat", "du", "df", "tree", "jq", "sort", "uniq", "cut",
                  "tr", "diff", "cmp", "test", "[", "[[", "date", "printenv", "ps", "pgrep", "pidof", "git status",
                  "git log", "git show", "git diff", "git grep", "git rev-parse", "git ls-files", "git blame", "cd",
                  "pushd", "popd", "true", "sleep", "export", "set", "sed", "awk", "read")
from ace_trace_meta import RULE_END2 as OUTCOME_RULE, stamp as _stamp_trace  # noqa: E402  8.1.4: one fixed list (ace_trace_meta.OUTCOME_RULES)
# State-changing or verifying tools besides non-read-only Bash and state-changing MCP tools (MCP_WRITE_VERBS).
DECISIVE_TOOLS = ("Edit", "Write", "MultiEdit", "NotebookEdit", "Agent", "Task", "Workflow")
# Interpreters / multi-tool CLIs: the family adds this many non-flag tokens (subcommand, script basename, -c/-e).
SUBCOMMAND_TOOLS = {"python": 1, "python3": 1, "bash": 1, "sh": 1, "node": 1, "bun": 1, "deno": 1, "ruby": 1, "perl": 1,
                    "npm": 1, "npx": 1, "pnpm": 1, "yarn": 1, "cargo": 1, "go": 1, "make": 1,
                    "terraform": 1, "uv": 1, "pip": 1, "pip3": 1, "gh": 2, "git": 2, "docker": 2, "kubectl": 2, "aws": 2,
                    "gcloud": 2, "claude": 2}
# An MCP tool whose action name (after the last '__') has one of these words is state-changing (decisive).
# ponytail: a verb heuristic on the tool name; a per-server table is the upgrade path.
MCP_WRITE_VERBS = ("save", "create", "update", "delete", "remove", "send", "post", "publish", "merge", "push", "comment",
                   "reply", "upload", "write", "set", "add", "assign", "close", "transfer")
_FILE_TOOLS = ("Edit", "Write", "MultiEdit", "NotebookEdit")
_WRAPPERS = ("sudo", "time", "env", "nice", "nohup", "exec", "bunx")
_KW_SKIP = ("do", "then", "else", "elif", "if", "while", "until")  # shell keywords before a command
_KW_NONE = ("done", "fi", "esac", "for", "case", "select", "in", "function")  # structure, no command
_ASSIGN = regex_module.compile(r'[A-Za-z_][A-Za-z0-9_]*=')
_REDIR = regex_module.compile(r'(\d*|&)(<<<|<<-?|<>|<&|<|>>|>&|>\||>)([\s\S]*)')
_SHORT_I = regex_module.compile(r'-[A-Za-z]*i')  # sed -i, -Ei, -i.bak
_PERL_I = regex_module.compile(r'-[A-Za-z0-9]*i')  # perl -i, -pi, -0pi, -i.bak
_AWK_INPLACE = regex_module.compile(r' (?:-i ?|--include[= ])inplace ')
_LONG_RUN = regex_module.compile(r'(?:[A-Fa-f0-9]{24,}|(?=[^a-z]*[a-z])(?=[^A-Z]*[A-Z])(?=[^0-9]*[0-9])[A-Za-z0-9+/_-]{24,}={0,2})$')
_SCHEME = regex_module.compile(r'[A-Za-z][A-Za-z0-9+.-]*://')
_HASH_INTERP = ("python", "python3", "bash", "sh", "node", "ruby", "perl")  # -c/-e/heredoc script hashed into the key
_EXIT_TEXT = regex_module.compile(r'Exit code (\d+)')
_CHAIN = ('&&', '||', ';', '\n')
_WS = ' \t\n\r\x0b\x0c'  # ASCII whitespace only (the mod's twin matches it exactly)


def _split_top(s, seps):
    """Split s at seps outside quotes, backticks, $(...)/(...) and heredoc bodies (backslash escapes outside single
    quotes). Same scan as mod/lib/trace.ts splitTop."""
    out, cur, q, bt, depth, i, pend = [], '', None, False, 0, 0, []
    n = len(s)
    while i < n:
        ch = s[i]
        if q:
            if ch == '\\' and q == '"' and i + 1 < n:
                cur += s[i:i + 2]
                i += 2
                continue
            if ch == q:
                q = None
            cur += ch
            i += 1
            continue
        if ch == '\\' and i + 1 < n:
            cur += s[i:i + 2]
            i += 2
            continue
        if ch == '`':
            bt = not bt
            cur += ch
            i += 1
            continue
        if bt:
            cur += ch
            i += 1
            continue
        if ch in ('"', "'"):
            q = ch
            cur += ch
            i += 1
            continue
        if s.startswith('<<', i) and not s.startswith('<<<', i):  # heredoc: remember the delimiter
            j = i + 2
            if j < n and s[j] == '-':
                j += 1
            while j < n and s[j] in ' \t':
                j += 1
            k = j
            while k < n and s[k] not in ' \t\n;|&<>()':
                k += 1
            d = s[j:k].replace("'", '').replace('"', '').replace('\\', '')
            if d:
                pend.append(d)
            cur += s[i:k]
            i = k
            continue
        if ch == '\n' and pend:  # the body runs to the delimiter line; nothing in it splits
            j, e = i + 1, n
            while pend and j <= n:
                e = s.find('\n', j)
                e = n if e < 0 else e
                if s[j:e].strip(_WS) == pend[0]:
                    pend.pop(0)
                j = e + 1
            pend = []
            cur += s[i:e]
            i = e
            continue
        if ch == '(':
            depth += 1
        elif ch == ')':
            depth = max(0, depth - 1)
        sep = next((x for x in seps if s.startswith(x, i)), None) if depth == 0 else None
        if sep:
            out.append(cur)
            cur = ''
            i += len(sep)
            continue
        cur += ch
        i += 1
    out.append(cur)
    return out


def _in(fam, table):
    """fam is in table, by family prefix ('git diff HEAD' is in 'git diff')."""
    return any(fam == e or fam.startswith(e + ' ') for e in table)


def _norm_hash(text):
    """8 hex chars of sha256 over the whitespace-collapsed text (the mod's sha256Hex, UTF-8)."""
    norm = ' '.join(x for x in regex_module.split('[%s]+' % _WS, text) if x)
    return hashlib.sha256(norm.encode('utf-8', 'surrogatepass')).hexdigest()[:8]


def _suspicious(tok):
    """A token that must never be in a family: a URL, anything with '@', a long hex/base64 run, a secret."""
    return '://' in tok or '@' in tok or bool(_LONG_RUN.match(tok)) or redact(tok) != tok


def _http_key(first, w):
    """curl/wget recovery key: method + host (no userinfo, path or query)."""
    method, host, i = None, '', 1
    while i < len(w):
        x = w[i]
        if x in ('-X', '--request', '--method') and i + 1 < len(w):
            method = method or w[i + 1].upper()
            i += 1
        elif x.startswith('--request=') or x.startswith('--method='):
            method = method or x.split('=', 1)[1].upper()
        elif x.startswith('-X') and len(x) > 2 and not x.startswith('--'):
            method = method or x[2:].upper()
        elif x in ('-d', '-F', '--form', '--json') or x.startswith('--data') or x.startswith('--post-'):
            method = method or 'POST'
        elif not host and _SCHEME.match(x):
            h = x.split('://', 1)[1]
            for c in '/?#':
                h = h.split(c, 1)[0]
            host = h.rsplit('@', 1)[-1].lower()
        i += 1
    return '%s#%s%s' % (first, method or 'GET', (' ' + host) if host else '')


def _stage_family(text):
    """(family, read_only, key) of one pipeline stage. key = the recovery key: the family, plus a script hash for an
    interpreter's -c/-e/heredoc script, or method+host for curl/wget."""
    body = ''
    if '<<' in text:  # the heredoc body is data (hashed into the key)
        text, _, body = text.partition('\n')
    raw = [x for x in _split_top(text.strip(_WS), (' ', '\t', '\n')) if x and x != '!']
    if raw and raw[0].startswith('('):  # subshell: its own chain decides
        inner = raw[0][1:]
        fam, dec, key = _analyze(inner[:-1] if inner.endswith(')') else inner)
        return fam, not dec, key
    w, skip, writes, out_redir = [], False, False, False
    for x in raw:
        x = _clean(x)
        if skip:  # the target of a bare redirection operator
            skip = False
            writes = writes or (out_redir and _writes_to(x))
            continue
        if not x:
            continue
        m = _REDIR.match(x)
        if m:  # a redirection: '>'/'>>'/'1>'/'&>' to a file writes (not '2>&1', not '> /dev/null')
            out_redir = m.group(2) in ('>', '>>', '>|') and m.group(1) in ('', '1', '&')
            if m.group(3):
                writes = writes or (out_redir and _writes_to(m.group(3)))
            else:
                skip = True
            continue
        w.append(x)
    while w and (w[0] in _WRAPPERS or w[0] in _KW_SKIP or _ASSIGN.match(w[0]) or w[0] == 'timeout' or (w[0] in ('uv', 'poetry') and w[1:2] == ['run'])):
        if w[0] == 'timeout':
            w = w[1:]
            while w and w[0].startswith('-'):
                w = w[1:]
            w = w[1:]
        elif w[0] in ('uv', 'poetry') and w[1:2] == ['run']:
            w = w[2:]
        else:
            w = w[1:]
    if not w or w[0] in _KW_NONE:
        return '', True, ''
    first = w[0].rsplit('/', 1)[-1]
    fam, script = first, None
    if first == 'sed' and any(_SHORT_I.match(x) or x == '--in-place' or x.startswith('--in-place=') for x in w[1:]):
        fam = 'sed-i'  # edits in place: not read-only (a 'sed ...' family would be, by prefix)
    elif first in ('awk', 'gawk') and _AWK_INPLACE.search(' ' + ' '.join(w[1:]) + ' '):
        fam = 'awk-i'
    elif first == 'perl' and any(_PERL_I.match(x) for x in w[1:]):
        fam = 'perl-pi'
    elif first in ('curl', 'wget'):
        return first, not writes and _in(first, READ_ONLY_BASH), _http_key(first, w)
    elif first in ('python', 'python3') and len(w) > 2 and w[1] == '-m':
        fam = w[2]
    elif first == 'command' and w[1:2] in (['-v'], ['-V']):
        fam = 'command -v'
    elif first in SUBCOMMAND_TOOLS:
        rest, tok, sus = w[1:], None, False
        while rest:
            x = rest.pop(0)
            if SUBCOMMAND_TOOLS[first] == 1 and x in ('-c', '-e'):
                tok = x
                script = rest[0] if rest else ''
                break
            if x.startswith('-'):
                if first == 'git' and x in ('-C', '-c') and rest:
                    rest.pop(0)
                continue
            if any(c in x for c in ' \t\n'):  # a quoted string is no subcommand or script
                continue
            sus = _suspicious(x)
            tok = x.rstrip('/').rsplit('/', 1)[-1] or x
            break
        if tok and not sus:
            fam = first + ' ' + tok
            # ponytail: the second token is taken only right after the first (no flag-value parsing)
            if SUBCOMMAND_TOOLS[first] == 2 and rest and not rest[0].startswith('-'):
                if _suspicious(rest[0]):
                    fam = first  # never a URL, userinfo or token in a family: the first word only
                else:
                    fam += ' ' + rest[0]
    key = fam
    if first in _HASH_INTERP and (script is not None or body):
        key = fam + '#' + _norm_hash(script if script is not None else body)
    return fam, not writes and _in(fam, READ_ONLY_BASH), key


def _clean(x):
    """A word without quotes, braces and unbalanced outer parentheses ('make)' -> 'make', 'f()' stays)."""
    x = x.replace('"', '').replace("'", '').strip('{}')
    while x.endswith(')') and x.count(')') > x.count('('):
        x = x[:-1]
    while x.startswith('(') and x.count('(') > x.count(')'):
        x = x[1:]
    return x


def _writes_to(target):
    return bool(target) and target != '/dev/null' and not target.startswith('&')


def _analyze(cmd):
    """(family, decisive, key) of a Bash command. Pipeline: the LAST stage (its exit code is the one the shell reports).
    &&, ||, ;, newline chain: the LAST NON-READ-ONLY item (a trailing read-only item never decides), else the last item;
    decisive if any item is not read-only."""
    items = []
    for it in _split_top(cmd, _CHAIN):
        stages = [x for x in _split_top(it, ('|',)) if x.strip(_WS)]
        if stages:
            fam, ro, key = _stage_family(stages[-1].strip(_WS).strip('&'))
            if fam:
                items.append((fam, ro, key))
    if not items:
        return '', True, ''
    nonro = [x for x in items if not x[1]]
    pick = nonro[-1] if nonro else items[-1]
    return pick[0], bool(nonro), pick[2]


def bash_step(cmd):
    """(family, decisive, key) of a Bash command; never raises."""
    cmd = cmd if isinstance(cmd, str) else ('' if cmd is None else str(cmd))  # the RAW command: it never leaves the plugin
    try:
        return _analyze(cmd)
    except Exception:  # ponytail: unparsable input falls back to the first word
        w = [x for x in regex_module.split('[%s]+' % _WS, cmd) if x]
        fam = w[0].rsplit('/', 1)[-1] if w else ''
        fam = '' if _suspicious(fam) else fam
        return fam, not _in(fam, READ_ONLY_BASH), fam


def command_family(cmd):
    """Bash command -> its family (docs/technical/ARCHITECTURE.md "Task outcome"). ponytail: a heuristic tokenizer,
    not a shell parser."""
    return bash_step(cmd)[0]


def mcp_writes(tool):
    """An MCP tool whose action name (after the last '__') has a MCP_WRITE_VERBS word (snake, kebab or camelCase)."""
    if not str(tool).startswith('mcp__'):
        return False
    act = regex_module.sub(r'([a-z])([A-Z])', r'\1_\2', str(tool).rsplit('__', 1)[-1]).lower()
    return any(x in MCP_WRITE_VERBS for x in regex_module.split(r'[^a-z0-9]+', act))


ACTION_MAX, FAMILY_MAX = 200, 60


def visible_family(cmd):
    """The family to SEND: computed from the raw command (as the rule uses it), kept only if every word of it is still in
    the redacted command and holds no secret; else its first word under the same test; else 'unknown'."""
    fam, red = command_family(cmd), redact(cmd)
    ok = lambda w: w in red and redact(w) == w and not _suspicious(w)
    if fam and all(ok(w) for w in fam.split(' ')):
        return fam
    first = fam.split(' ')[0] if fam else ''
    return first if first and ok(first) else 'unknown'


def bash_action(cmd):
    """The Bash trajectory action: '<family> :: <command>', the family first (cut to FAMILY_MAX), the redacted command
    with whitespace collapsed after it, the whole cut to ACTION_MAX chars; 'unknown' when there is no command."""
    cmd = cmd if isinstance(cmd, str) else ('' if cmd is None else str(cmd))
    body = ' '.join(x for x in regex_module.split('[%s]+' % _WS, redact(cmd)) if x)
    if not body:
        return 'unknown'
    fam = visible_family(cmd)
    if len(fam) > FAMILY_MAX:
        fam = fam[:FAMILY_MAX - 3] + '...'
    room = ACTION_MAX - len(fam) - 4
    if len(body) > room:
        body = body[:room - 3] + '...'
    return '%s :: %s' % (fam, body)


def _exit_code(resp):
    """The known exit code (structured, or the "Exit code N" text of error/content), else None. A code the tool
    interpreted itself (returnCodeInterpretation, e.g. grep's no-matches) counts as 0."""
    if not isinstance(resp, dict):
        return None
    if resp.get('returnCodeInterpretation'):
        return 0
    for k in ('exit_code', 'exitCode'):
        if resp.get(k) is not None:
            try:
                return int(resp[k])
            except (TypeError, ValueError):
                pass
    for k in ('error', 'content'):
        m = _EXIT_TEXT.match(resp[k]) if isinstance(resp.get(k), str) else None
        if m:
            return int(m.group(1))
    return None


_PERMISSION_DENIED = regex_module.compile(r'\s*Permission to use .{0,200}?has been denied', regex_module.S)  # the deny row text (ace_tool_accumulator._DENIED)


def _step_status(tool, tin, resp):
    """'ok' | 'failed' | 'denied' | 'interrupted'. stderr alone never fails a step; a known Bash exit code decides
    (benign exit-1 families are ok); otherwise error / is_error does. 8.4.6: a permission denial is 'denied', never a failed step."""
    if isinstance(resp, dict) and resp.get('interrupted') is True:
        return 'interrupted'
    if isinstance(resp, dict) and isinstance(resp.get('error'), str) and _PERMISSION_DENIED.match(resp['error']):
        return 'denied'
    if tool == 'Bash':
        code = _exit_code(resp)
        if code is not None:
            if code == 0 or (code == 1 and _in(command_family(tin.get('command')), BENIGN_EXIT1)):
                return 'ok'
            return 'failed'
    return 'failed' if isinstance(resp, dict) and resp.get('error') else 'ok'


def task_outcome(tools):
    """(success, failed_steps, aborted) from the 8-tuples (name, input_json, response_json, ...). docs/technical/ARCHITECTURE.md "Task outcome":
    a failed step is recovered by a LATER ok step with the same key (Bash: command family; file tools: the path;
    else the tool name). success is False only for an unrecovered failed DECISIVE step (non-read-only Bash, DECISIVE_TOOLS
    or a state-changing MCP tool, see mcp_writes) or an aborted run (last step interrupted). Returns (success, failed_steps, aborted,
    denied_steps); no tool data -> (True, 0, False, 0). end-outcome-2 (both chains, mod lib/trace.ts taskOutcome): a denied step
    counts in denied_steps only, never in failed_steps, and never fails the task."""
    steps = []
    for name, tin_json, tresp_json, *_ in tools:
        try:
            tin = json.loads(tin_json) if tin_json else {}
        except (TypeError, ValueError):
            tin = {}
        try:
            resp = json.loads(tresp_json) if tresp_json else {}
        except (TypeError, ValueError):
            resp = {}
        tin = tin if isinstance(tin, dict) else {}
        st = tin.get('_ace_bash') if name == 'Bash' else None  # the raw command's decision, stored by the accumulator (redacted input)
        if isinstance(st, list) and len(st) == 3 and isinstance(st[0], str) and isinstance(st[1], bool) and isinstance(st[2], str):
            decisive, bkey = bool(st[1]), str(st[2])
            key = 'Bash:' + bkey
        elif name == 'Bash':
            _fam, decisive, bkey = bash_step(tin.get('command'))
            key = 'Bash:' + bkey
        else:
            path = tin.get('file_path') or tin.get('notebook_path')
            key = ('file:' + str(path)) if name in _FILE_TOOLS and path else name
            decisive = name in DECISIVE_TOOLS or mcp_writes(name)
        steps.append((_step_status(name, tin, resp), key, decisive))
    # aborted (internal, not in the trace): the run's LAST step was interrupted (PostToolUseFailure is_interrupt), so
    # success is False; a mid-run interrupt the task went on from is no abort. This chain sees no user abort: Stop does
    # not fire on one. The mod sees aborts via turn.complete and on purpose sends no trace for them.
    aborted = bool(steps) and steps[-1][0] == 'interrupted'
    success = not aborted
    for i, (st, key, decisive) in enumerate(steps):
        if st == 'failed' and decisive and not any(s == 'ok' and k == key for s, k, _ in steps[i + 1:]):
            success = False
    return (success, sum(1 for s, _, _ in steps if s not in ('ok', 'denied')), aborted,
            sum(1 for s, _, _ in steps if s == 'denied'))


def summarize_tool_action(tool_name: str, tool_input: dict) -> str:
    """
    Create human-readable action summary for tool call.

    Per ACE Research Paper Page 19: Trajectory should show what tool did.
    """
    if tool_name == 'Edit':
        file_path = tool_input.get('file_path', 'unknown file')
        return f"Edited {Path(file_path).name}"

    elif tool_name == 'Write':
        file_path = tool_input.get('file_path', 'unknown file')
        return f"Wrote {Path(file_path).name}"

    elif tool_name == 'Read':
        file_path = tool_input.get('file_path', 'unknown file')
        return f"Read {Path(file_path).name}"

    elif tool_name == 'Bash':
        return bash_action(tool_input.get('command'))  # 8.1.3: '<family> :: <redacted command <= 200>'

    # Round 10 / M1: the pattern / description through redact() before the label is built and cut (mod summarizeAction)
    elif tool_name == 'Grep':
        pattern = redact(str(tool_input.get('pattern', '')))
        return f"Searched for: {pattern[:100] + '...' if len(pattern) > 100 else pattern}"

    elif tool_name == 'Glob':
        pattern = redact(str(tool_input.get('pattern', '')))
        return f"Found files matching: {pattern[:100] + '...' if len(pattern) > 100 else pattern}"

    elif tool_name == 'Task':
        description = redact(str(tool_input.get('description', tool_input.get('prompt', ''))))
        if len(description) > 60:
            description = description[:60] + '...'
        return f"Spawned task: {description}"

    elif tool_name == 'TodoWrite':
        return "Updated todo list"

    elif tool_name.startswith('mcp__'):
        # MCP tool call
        return f"Called MCP: {tool_name}"

    else:
        return f"{tool_name}"


def summarize_tool_response(tool_name: str, tool_response: dict) -> str:
    """
    Create human-readable result summary for tool response.

    Per ACE Research Paper Page 19: Trajectory should show execution feedback.
    """
    # 8.1.3: secrets out before any cut
    # Round 10 / M2: recursive (nested error / stderr / data, dicts and lists), before anything is stringified
    if isinstance(tool_response, (dict, list)):
        tool_response = deep_redact(tool_response)
    elif isinstance(tool_response, str):
        tool_response = redact(tool_response)
    if not isinstance(tool_response, dict):
        # str, or the content ARRAY MCP tools return (crashed the dict-only path)
        tool_response = redact(tool_response if isinstance(tool_response, str) else str(tool_response))
        if tool_name in ['Edit', 'Write']:  # PostToolBatch serializes the tool_result text (§9 G4)
            return "Failed" if 'tool_use_error' in tool_response else "Success"
        if len(tool_response) > 100:
            return tool_response[:100] + '...'
        return tool_response

    # Handle error responses
    # Round 10 / M2: a nested error / stderr (dict or list, common in MCP answers) is redacted as text before the cut
    if tool_response.get('error'):
        return f"Error: {redact(str(tool_response.get('error')))[:100]}"

    if tool_response.get('stderr'):
        return f"Stderr: {redact(str(tool_response.get('stderr', '')))[:100]}"

    # Handle success responses
    if tool_name in ['Edit', 'Write']:
        # Success shapes: legacy {success}, structured Output ({filePath, type|structuredPatch}),
        # transcript {content: 'File created…'}; errors were returned above ('error' key).
        c = tool_response.get('content')
        ok = (tool_response.get('success') or 'filePath' in tool_response
              or (isinstance(c, str) and 'tool_use_error' not in c))
        return "Success" if ok else "Failed"

    elif tool_name == 'Read':
        content = tool_response.get('content', '')
        lines = content.count('\n') + 1 if content else 0
        return f"Read {lines} lines"

    elif tool_name == 'Bash':
        stdout = tool_response.get('stdout', '')
        exit_code = tool_response.get('exit_code', tool_response.get('exitCode', 0))
        if exit_code != 0:
            return f"Exit code {exit_code}"
        if stdout:
            first_line = stdout.split('\n')[0]
            if len(first_line) > 60:
                first_line = first_line[:60] + '...'
            return first_line or "Success"
        return "Success"

    elif tool_name in ['Grep', 'Glob']:
        # Files found
        files = tool_response.get('files', [])
        if isinstance(files, list):
            return f"Found {len(files)} files"
        return redact(str(tool_response))[:100]

    elif tool_name == 'Task':
        return "Task completed"

    else:
        # Generic response summary
        response_str = redact(str(tool_response))
        if len(response_str) > 100:
            return response_str[:100] + '...'
        return response_str


AGENT_TRANSCRIPT_MAX_BYTES = 8 * 1024 * 1024


def parse_agent_transcript(path: str) -> list:
    """
    Parse a per-agent transcript JSONL file (CC's agent_transcript_path).

    CC writes a dedicated transcript per subagent at agent_transcript_path.
    Each line is a JSON message; tool_use / tool_result blocks live inside
    message.content[].

    Returns:
        List of 8-tuples compatible with get_session_tools (timing fields are
        not available from the transcript, so they are padded with None):
        (tool_name, tool_input_json, tool_response_json, tool_use_id, agent_id,
         start_ms, end_ms, duration_ms)

    Raises:
        Exceptions are propagated to caller so it can fall back.
    """
    transcript_file = Path(path).expanduser()
    with open(transcript_file, 'rb') as fb:
        size = fb.seek(0, os.SEEK_END)
        start = max(0, size - AGENT_TRANSCRIPT_MAX_BYTES)  # size guard: keep the tail only
        fb.seek(start)
        raw_lines = fb.read().decode('utf-8', 'replace').splitlines()
    if start:
        raw_lines = raw_lines[1:]  # first line is cut mid-record

    # Derive agent_id from filename: agent-{uuid}.jsonl
    agent_id = None
    try:
        stem = Path(path).stem
        if stem.startswith('agent-'):
            agent_id = stem[len('agent-'):] or None
    except Exception:
        agent_id = None
    return _tools_from_transcript_lines(raw_lines, agent_id)


def _tools_from_transcript_lines(raw_lines, agent_id):
    """8-tuples of the tool_use blocks in transcript lines (with their tool_result, if any)."""
    tool_uses = {}   # tool_use_id -> (tool_name, tool_input_json)
    tool_results = {}  # tool_use_id -> tool_response_json
    order = []  # preserve encounter order by tool_use_id
    if raw_lines:
        for line in raw_lines:
            if not line.strip():
                continue
            try:
                entry = json.loads(line)
            except json.JSONDecodeError:
                continue

            message = entry.get('message') or {}
            content = message.get('content')
            if not isinstance(content, list):
                continue

            for block in content:
                if not isinstance(block, dict):
                    continue
                btype = block.get('type')
                if btype == 'tool_use':
                    tu_id = block.get('id') or ''
                    tname = block.get('name', '')
                    tinput = block.get('input', {})
                    try:
                        tinput_json = json.dumps(tinput)
                    except (TypeError, ValueError):
                        tinput_json = '{}'
                    if tu_id and tu_id not in tool_uses:
                        tool_uses[tu_id] = (tname, tinput_json)
                        order.append(tu_id)
                elif btype == 'tool_result':
                    tu_id = block.get('tool_use_id') or ''
                    tcontent = block.get('content', '')
                    if isinstance(tcontent, list):
                        parts = []
                        for c in tcontent:
                            if isinstance(c, dict) and c.get('type') == 'text':
                                parts.append(c.get('text', ''))
                            elif isinstance(c, str):
                                parts.append(c)
                        tresp = {'content': '\n'.join(parts)}
                        if block.get('is_error'):
                            tresp['error'] = tresp.get('content', '')
                        try:
                            tresp_json = json.dumps(tresp)
                        except (TypeError, ValueError):
                            tresp_json = '{}'
                    elif isinstance(tcontent, str):
                        payload = {'content': tcontent}
                        if block.get('is_error'):
                            payload['error'] = tcontent
                        tresp_json = json.dumps(payload)
                    else:
                        try:
                            tresp_json = json.dumps(tcontent)
                        except (TypeError, ValueError):
                            tresp_json = '{}'
                    if tu_id:
                        tool_results[tu_id] = tresp_json

    results = []
    for tu_id in order:
        tname, tinput_json = tool_uses[tu_id]
        tresp_json = tool_results.get(tu_id, '{}')
        # 8-tuple to match get_session_tools(); transcript has no timing data,
        # so start_ms/end_ms/duration_ms are None (build_trajectory skips None).
        results.append((tname, tinput_json, tresp_json, tu_id, agent_id, None, None, None))
    return results


def _late_main_tools(transcript_path, have_ids):
    """Item 8: PostToolBatch is async (no ordering guarantee vs Stop), so the last batch may not be in the
    db yet. The main agent's tool calls after the LAST user text in the transcript tail (2 MB), minus the
    ids the db already has. Never raises."""
    try:
        with open(Path(transcript_path).expanduser(), 'rb') as f:
            size = f.seek(0, os.SEEK_END)
            start = max(0, size - TRANSCRIPT_TAIL_BYTES)
            f.seek(start)
            lines = f.read().decode('utf-8', 'replace').splitlines()
        if start:
            lines = lines[1:]
        cut = None
        for i in range(len(lines) - 1, -1, -1):
            try:
                e = json.loads(lines[i])
            except ValueError:
                continue
            m = e.get('message') if isinstance(e, dict) else None
            if not isinstance(m, dict) or m.get('role') != 'user' or e.get('isSidechain'):
                continue
            c = m.get('content')
            if isinstance(c, str) or (isinstance(c, list) and not any(
                    isinstance(b, dict) and b.get('type') == 'tool_result' for b in c)):
                cut = i
                break
        if cut is None:
            return []
        keep = []
        for line in lines[cut + 1:]:
            try:
                if json.loads(line).get('isSidechain'):
                    continue
            except (ValueError, AttributeError):
                continue
            keep.append(line)
        return [t for t in _tools_from_transcript_lines(keep, None) if t[3] not in have_ids]
    except Exception:
        return []


def _agent_id_from_transcript_path(path):
    """v7.1.3 R1: derive the subagent's work agent_id from its transcript filename.

    Returns Optional[str] (uuid or None).  Annotation omitted (no PEP 604 union)
    to stay import-safe on Python 3.9, matching the rest of this module.

    CC names per-subagent transcripts as `agent-{uuid}.jsonl`.  The {uuid} is
    the authoritative work agent_id used when writing the patterns-used state
    file at SubagentStart / PreToolUse domain-shift.  Reuses the stem extraction
    approach from parse_agent_transcript (lines ~326-330).

    Returns the {uuid} string on match, None otherwise.  Never raises.
    """
    try:
        stem = Path(str(path)).stem
        if stem.startswith('agent-'):
            uid = stem[len('agent-'):]
            return uid if uid else None
    except Exception:
        pass
    return None


def build_trajectory_from_accumulated_tools(session_id: str, working_dir: str = None, agent_transcript_path: str = None,
                                            scope_agent_id=None, main_transcript_path: str = None) -> tuple:
    """
    Build REAL trajectory from PostToolUse accumulated data or per-agent transcript.

    Per-agent transcript (CC's agent_transcript_path) is preferred when present
    because the session-wide SQLite accumulator cross-contaminates subagents.

    Args:
        session_id: Claude Code session ID
        working_dir: Project working directory (optional)
        agent_transcript_path: CC per-agent transcript path (optional)

    Returns:
        Tuple of (trajectory_list, tools_list)
    """
    # Import accumulator functions
    sys.path.insert(0, str(Path(__file__).parent))
    from ace_tool_accumulator import get_session_tools

    tools = None
    if agent_transcript_path:
        try:
            p = Path(agent_transcript_path).expanduser()
            if p.exists():
                tools = parse_agent_transcript(agent_transcript_path)
        except Exception as _e:
            try:
                log_hook_error(
                    location="agent_transcript_parse_failed",
                    session_id=session_id,
                    project_id=None,
                    hook="Stop",
                    error=_e,
                    extra={"agent_transcript_path": agent_transcript_path},
                )
            except Exception:
                pass
            tools = None

    from_transcript = 0  # steps after this index came from a transcript (its parser stores '{}' for a tool_use without tool_result)
    if tools is None:
        tools = get_session_tools(session_id, working_dir, agent_id=scope_agent_id)
        from_transcript = len(tools)
        if main_transcript_path:
            tools = list(tools) + _late_main_tools(main_transcript_path, {t[3] for t in tools if t[3]})
    trajectory = []

    for i, (tool_name, tool_input_json, tool_response_json, tool_use_id, agent_id, start_ms, end_ms, duration_ms) in enumerate(tools, 1):
        try:
            tool_input = json.loads(tool_input_json) if tool_input_json else {}
        except json.JSONDecodeError:
            tool_input = {}

        try:
            tool_response = json.loads(tool_response_json) if tool_response_json else {}
        except json.JSONDecodeError:
            tool_response = {}

        # Build trajectory step with REAL data
        step = {
            "step": i,
            "tool": tool_name,
            "action": summarize_tool_action(tool_name, tool_input),
            "result": summarize_tool_response(tool_name, tool_response),
        }
        # every trajectory step carries a status: ok | failed | denied | interrupted, or unknown when no result was seen for that call; a
        # missing status key means the trace was written by an older plugin (= mod lib/trace.ts recStatus). The value is the task_outcome
        # class (_step_status), a stored denial checked before an interrupt. An accumulator row exists only after a result event
        # (PostToolBatch / PostToolUseFailure), so an empty one is 'ok'; 'unknown' only for a transcript tool_use without tool_result.
        if i > from_transcript and tool_response_json == '{}':
            step["status"] = 'unknown'
        elif isinstance(tool_response, dict) and isinstance(tool_response.get('error'), str) and _PERMISSION_DENIED.match(tool_response['error']):
            step["status"] = 'denied'
        else:
            step["status"] = _step_status(tool_name, tool_input if isinstance(tool_input, dict) else {}, tool_response)
        # v6.5.0 Item #1: include timing fields when available (SDK confirmed all 3 additive)
        if start_ms is not None:
            step["start_ms"] = start_ms
        if end_ms is not None:
            step["end_ms"] = end_ms
        if duration_ms is not None:
            step["duration_ms"] = duration_ms
        trajectory.append(step)

    return trajectory, tools


def skip_learning(reason, event=None, agent_id=None, session_id=None, working_dir=None):
    """
    Skip learning. Prints NOTHING: Stop/SubagentStop are sync hooks that only dispatch a
    detached learn; stdout would reach Claude, not the user.
    Also clears this agent's accumulator rows so a skipped turn (machine prompt, trivial,
    read-only) does not leak its tool rows into the next task's trajectory.

    v6.6.7: also reaps this agent's patterns-used state file (per-agent-pure)
    so a skipped (sub)agent doesn't leave an orphan until the SessionEnd GC.
    This path fires NO learn, so reaping here can never strip IDs from a trace
    that is sent to the server. Best-effort: a reap failure never breaks the
    skip.

    `agent_id` is the RECOVERED id (v7.1.4); a SubagentStop with no id at all
    never reaps (reap_patterns_used would resolve to the MAIN agent's file).
    The self-eval request is still written on a skipped Stop that had injected
    patterns (7.1.14 parity), read BEFORE the reap.
    """
    if event:
        hook = event.get('hook_event_name', 'Stop')
        sid = event.get('session_id', '')
        try:  # a skipped learn leaves a reason row (distinguishes "skipped" from "Stop never ran")
            if reason != "No project context found":
                from ace_relevance_logger import log_event
                log_event('learn_skipped', reason=str(reason)[:200], hook=hook, session_id=sid)
        except Exception:
            pass
        aid = agent_id or event.get('agent_id') or None
        if hook != 'SubagentStop' or aid:
            try:
                reap_patterns_used(sid, aid, hook)
            except Exception:
                pass  # reaping is best-effort; never break the skip path
            if session_id:
                try:
                    from ace_tool_accumulator import clear_session
                    clear_session(session_id, working_dir, agent_id=aid if hook == 'SubagentStop' else None)
                except Exception:
                    pass


TRANSCRIPT_TAIL_BYTES = 2 * 1024 * 1024


_SYSREM = regex_module.compile(r'<system-reminder>.*?</system-reminder>', regex_module.S)


def get_user_prompt_from_transcript(transcript_path: str) -> str:
    return _user_prompt_from_transcript(transcript_path, False)


def get_first_user_prompt_from_transcript(transcript_path: str) -> str:
    return _user_prompt_from_transcript(transcript_path, True)


def _user_prompt_from_transcript(transcript_path: str, first: bool = False) -> str:
    """
    Fallback task description: the last real user prompt in the LAST 2 MB of the
    transcript (bounded reverse read, never a full parse). The primary source is
    the `user_prompt` UPS stores in the session state (contract C1).
    first=True (SubagentStop): the FIRST real user text from the head of the transcript, so
    follow-up turns (SendMessage/resume) never replace the original task.
    """
    try:
        transcript_file = Path(transcript_path).expanduser()
        if not transcript_file.exists():
            return "No user prompt found"

        with open(transcript_file, 'rb') as f:
            size = f.seek(0, os.SEEK_END)
            start = 0 if first else max(0, size - TRANSCRIPT_TAIL_BYTES)
            f.seek(start)
            lines = f.read(TRANSCRIPT_TAIL_BYTES).decode('utf-8', 'replace').splitlines()
        if start:
            lines = lines[1:]  # first line is cut mid-record
        if first:
            lines = lines[:-1] if size > TRANSCRIPT_TAIL_BYTES else lines  # last line may be cut

        # Find LAST user message (task start) - search backwards
        # Skip tool_result messages - they have role=user but are not user prompts
        for line in (lines if first else reversed(lines)):
            try:
                entry = json.loads(line)
            except json.JSONDecodeError:
                continue
            message = entry.get('message', {}) if isinstance(entry, dict) else {}
            if message.get('role') == 'user':
                content = message.get('content', '')

                if isinstance(content, list):
                    if any(isinstance(b, dict) and b.get('type') == 'tool_result' for b in content):
                        continue
                    content = '\n'.join(
                        b.get('text', '') for b in content
                        if isinstance(b, dict) and b.get('type') == 'text')
                    min_len = 0
                else:
                    min_len = 10
                if isinstance(content, str):
                    # CC injects CLAUDE.md as <system-reminder> blocks in the first user entry
                    content = _SYSREM.sub('', content).strip()
                    if len(content) > min_len:
                        return content  # full steps: the whole request; the trace's text cap (cap_text) decides

        return "No user prompt found"

    except Exception:
        return "No user prompt found"


def review_of(message):
    """{'quality_pct', 'time_saved'} of an `ACE_REVIEW: N% | Xm saved | ...` line, else None (mod parseAceReview)."""
    m = regex_module.search(r'ACE_REVIEW:\s*(\d+)', message or '')
    if not m:
        return None
    t = regex_module.search(r'\d+m\d*s? saved|\d+s saved|\d+ ?min', message)
    return {'quality_pct': int(m.group(1)), 'time_saved': t.group(0).replace(' saved', '') if t else ''}


def learn_line(review):
    """Item 2: the ONE end-of-task line, unknown parts left out (mod learnLine)."""
    line = 'ACE · learning sent'
    if review and isinstance(review.get('quality_pct'), int):
        line += ' · %d%%' % review['quality_pct']
    m = regex_module.search(r'(\d+)\s*m', str((review or {}).get('time_saved') or ''))
    if m and int(m.group(1)) > 0:
        line += ' · ~%dm saved' % int(m.group(1))
    return line


def parse_ace_review(message, review_file=None):
    """`ACE_REVIEW: N% | Xm saved | ...` in the last assistant message -> review file
    (read by the statusline). Pure Python: a message without a time phrase used to
    abort the old bash parse (set -eo pipefail) before learning ran."""
    r = review_of(message)
    if not r:
        return
    try:
        from ace_project_context import log_root, logs_dir
        f = plugin_data_dir.open_project_log(review_file or os.path.join(logs_dir(), 'ace-review-result.json'),
                                             append=False, base=None if review_file else log_root())  # §24
        if f is not None:
            with f:
                f.write(json.dumps(r))
    except Exception:
        pass


def _resolve_effort_level(event):
    """Resolve the effort signal to a hashable STRING for the weight lookup.

    CC 2.1.133+ delivers effort as a dict {"level": "high"} in the hook event;
    older versions and the CLAUDE_EFFORT env give a bare string. Using the raw
    dict as a dict key raised `TypeError: unhashable type: 'dict'` and killed
    after_task BEFORE the trace was sent. Always returns a non-empty string.
    """
    raw = event.get("effort") if isinstance(event, dict) else None
    if isinstance(raw, dict):
        raw = raw.get("level")
    if raw is None:
        raw = os.environ.get("CLAUDE_EFFORT", "normal")
    return raw if isinstance(raw, str) and raw else "normal"


def run_learn_job(job):
    """The slow part (ace-cli learn, up to 120 s) under the per-agent in-flight lock, then metrics.
    Prints nothing. Runs inline (tests: ACE_LEARN_INLINE=1) or in the detached child."""
    lock = Path(job['lock'])
    response = None
    try:
        lock.touch()
    except OSError:
        pass
    try:
        # X-ACE-Client attribution: set at the shared root (ace_cli._env), nothing to do here.
        response, _ms = run_learn(
            job['trace'], retrieval_id=job.get('retrieval_id'), applied_log_ids=job.get('applied_log_ids'),
            org=job['org'], project=job['project'], verbosity=job.get('verbosity', 'detailed'),
            hook_event_name=job['hook_event_name'])
    except Exception as e:
        log_hook_exception('AfterTask.learn', e)
    finally:
        try:  # the metrics row first, the lock last (as the mod's learn child): a released lock means the row is there
            log_execution_metrics(learning_sent=response is not None, hook=job.get('hook_event_name') or 'Stop', **job['metrics'])
        except Exception:
            pass
        try:
            lock.unlink()
        except OSError:
            pass


def dispatch_learn(job, session_id):
    """Start the learn fully detached so `claude -p` teardown cannot kill it
    (cc_hooks_reference.md:4086). The job travels via a file in the plugin-data session dir
    (no /tmp); the learn lock is taken BEFORE the spawn so SessionEnd leaves the dir alone."""
    # ACE_LEARN_INLINE: ONLY FOR TESTS (runs the learn inline). Never set it in production.
    # Round 10 / L1: with ACE_TRACE_SINK the learn runs inline (ace_cli._sink writes the file): no signed learn-job file on disk
    # that a later session WITHOUT a sink could pick up (SessionStart sweep) and send
    if not os.environ.get('ACE_LEARN_INLINE') and not (os.environ.get('ACE_TRACE_SINK') or '').strip():
        try:
            import uuid
            f = plugin_data_dir.session_dir(job['project'], session_id) / ('learn-job-%s.json' % uuid.uuid4().hex)
            try:  # 8.1.4: signed, so the SessionStart sweep may queue it when the child never started
                import ace_trace_queue
                job = dict(job)
                job.pop('sig', None)
                key = ace_trace_queue.load_key(plugin_data_dir.data_root() / 'trace-queue')
                if key:
                    job['sig'] = ace_trace_queue.sign(key, job)
            except Exception:
                pass
            plugin_data_dir.private_write(f, json.dumps(job))  # §24: the job holds the trace (user prompt)
            try:
                Path(job['lock']).touch()
            except OSError:
                pass
            try:
                subprocess.Popen([sys.executable, os.path.abspath(__file__), '--learn-from', str(f)],
                                 stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                 start_new_session=True)
            except Exception:
                try:
                    f.unlink()  # no child will consume the job file
                except OSError:
                    pass
                raise
            return
        except Exception as e:
            log_hook_exception('AfterTask.dispatch', e)
    run_learn_job(job)


def learn_child(path):
    try:
        job = json.loads(Path(path).read_text())
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass
    run_learn_job(job)


def _delegated_running(bg) -> bool:
    return isinstance(bg, list) and any(
        isinstance(b, dict) and b.get('type') in ('subagent', 'workflow') and b.get('status') == 'running' for b in bg)


from patterns_used_state import APPLIED_LOG_IDS_CAP, USED_MESSAGE_CAP  # noqa: E402  (mod parity: used check reads the full report)


# full steps (mod parity: lib/trace.ts TEXT_HARD_CAP_CHARS / capText): task and result.summary carry the WHOLE text, redacted
# first; one hard cap in characters, env ACE_TEXT_HARD_CAP_CHARS (default 200000): head + '<truncated: N chars>', one
# text-free `text_cap_hit` row (field, chars_before, chars_after).
TEXT_HARD_CAP_CHARS = 200_000


def text_cap_chars():
    try:
        n = int(os.environ.get('ACE_TEXT_HARD_CAP_CHARS', '').strip())
    except ValueError:
        return TEXT_HARD_CAP_CHARS
    return n if n > 0 else TEXT_HARD_CAP_CHARS


def cap_text(field, text, **row):
    cap = text_cap_chars()
    if len(text) <= cap:
        return text
    out = text[:cap] + '<truncated: %d chars>' % len(text)
    try:
        log_event('text_cap_hit', field=field, chars_before=len(text), chars_after=len(out), source='python', **row)
    except Exception:
        pass  # telemetry never costs the learn
    return out


def full_steps_on():
    """Round 5: full steps unless ACE_TRACE_FULL_STEPS is 0/false/off/no (any case; mod lib/switches.ts switchOff) or the
    server's full_steps:false is stored (< 7 days, plugin_data_dir.stored_full_steps). A server true never beats the env.
    Off = the 8.3.0 Python chain: task 2000, summary 2000 (handback 4000), legacy_truncate_trace."""
    if str(os.environ.get('ACE_TRACE_FULL_STEPS', '')).strip().lower() in ('0', 'false', 'off', 'no'):
        return False  # without the import, so a broken data dir never re-enables an opt-out
    try:
        return plugin_data_dir.full_steps_enabled()
    except Exception:
        return True


def handback_summary(path, cap=None):
    """§16 P1: the LAST `SubagentHandback` tool_use `message` of a subagent transcript (CC >= 2.1.271), else None.
    Bounded tail read: the handback is the final act of the agent."""
    try:
        with open(path, 'rb') as f:
            f.seek(0, 2)
            size = f.tell()
            f.seek(max(0, size - 1048576))
            lines = f.read().decode('utf-8', 'replace').splitlines()
        found = None
        for line in lines:
            if 'SubagentHandback' not in line:
                continue
            try:
                content = json.loads(line).get('message', {}).get('content')
            except (ValueError, AttributeError):
                continue
            for b in content if isinstance(content, list) else []:
                if isinstance(b, dict) and b.get('type') == 'tool_use' and b.get('name') == 'SubagentHandback':
                    m = (b.get('input') or {}).get('message')
                    if isinstance(m, str) and m.strip():
                        found = m
        return (found[:cap] if cap else found) if found else None  # full steps: the whole message by default
    except Exception:  # a summary must never cost the learn
        return None


def _learn_context(cwd_ctx, session_id, agent_id, hook, no_agent_state, prompt_id=None):
    """8.2.6: (context, cross_org) for the learn. The server scores a search row only when trace and search share
    (org, project, retrieval_id), so the learn goes to the project the task's SEARCH ran in (load_search_binding), not
    to the hook cwd's. Rules:
    - no stored binding, or the cwd's own: the cwd's context, as before;
    - a main Stop: only with the binding of THIS task (state task_session_id == the Stop's prompt_id, the G2 anchor);
      no prompt_id, or another task's state: the cwd's context, as before;
    - the cwd project has a project disabled.flag: never rebound away from it;
    - unbound or gated (session disabled.flag) cwd: only a SubagentStop rebinds (its agent file is written by its own SubagentStart). A main
      Stop keeps the old skip: the UPS in such a cwd exits before its anchor write, so a main binding there belongs to
      an earlier task;
    - another org than the cwd's: the cwd project, cross_org=True (the caller drops the other org's F-080 ids)."""
    if no_agent_state:
        return cwd_ctx, False
    try:
        b = load_search_binding(session_id, agent_id, hook, anchor=prompt_id)
    except Exception:
        b = None
    cur = cwd_ctx or {}
    if not b or b == (cur.get('org'), cur.get('project')):
        return cwd_ctx, False
    if cwd_ctx and (plugin_data_dir.project_dir(cur['project'], create=False) / 'disabled.flag').exists():
        return cwd_ctx, False
    # S3: the mod's presence gates nothing here: when the mod learns this stop, the stop claim (main) exits right after;
    # on a guarded seat (mod-active fresh, classic.* filtered) this hook IS the learn and rebinds like any Python Stop.
    gated = not cwd_ctx or plugin_data_dir.is_disabled(cur['project'], session_id)
    if gated and hook != 'SubagentStop':
        return cwd_ctx, False
    so, sp = b
    row = dict(session_id=session_id, hook=hook, agent_id=agent_id if hook == 'SubagentStop' else None)
    if cwd_ctx and cur.get('org') != so:
        try:
            log_event('learn_rebound_skipped_cross_org', cwd_org=cur.get('org'), cwd_project=cur.get('project'),
                      search_org=so, search_project=sp, **row)
        except Exception:
            pass
        return cwd_ctx, True
    try:
        log_event('learn_rebound', from_project=cur.get('project'), to_project=sp, org=so, **row)
    except Exception:
        pass
    return dict(cur, org=so, project=sp), False


def main():
    """
    ACE After Task Hook (Stop / SubagentStop) — dispatches learning to a detached child
    (the hook is SYNC, timeout 15 - do not restore `async`: async hooks are killed at `claude -p`
    teardown, doc :4084-4087; the learn trace goes through a temp file the child removes;
    nothing under ~/.claude/logs).

    1. Early exits (stop_hook_active, SubagentStop with empty agent_type, disabled flag)
    2. Task = state `user_prompt` (C1), else bounded transcript tail; trivial/machine prompts skip
    3. Trajectory from the accumulator (or the subagent transcript), build trace
    4. `ace-cli learn` under a per-agent in-flight lock, eval request, cleanup
    """
    hook_name = 'AfterTask'
    lock_taken = handed_off = False
    lock_file = None
    try:
        # Track execution start time for metrics
        execution_start_time = time.time()

        # Read hook event from stdin
        event = read_event()
        if not isinstance(event, dict):
            raise ValueError('hook event is not a JSON object')

        # Extract event metadata
        hook_event_name = hook_name = event.get('hook_event_name', 'Stop')
        session_id = event.get('session_id') or plugin_data_dir.resolve_session_id(event)
        transcript_path = event.get('transcript_path', '')
        last_assistant_message = event.get('last_assistant_message', '')  # v5.5.0: CC 2.1.51+

        # Project context (.claude/settings.json, relevance log) is resolved relative to the
        # HOOK cwd — shims do not cd. (The old transcript_path-derived fallback is gone: CC
        # always sends cwd.)
        working_dir = event.get('cwd') or event.get('working_directory')
        if working_dir and os.path.isdir(working_dir):
            os.chdir(working_dir)

        # Continuation stops / CC-internal agents (prompt suggestions, /btw: agent_type "")
        # fire the same events: exit before any state, transcript or db work.
        # doc cc_hooks_reference.md (Stop / SubagentStop input: stop_hook_active, agent_type)
        if event.get('stop_hook_active'):
            sys.exit(0)
        # (agent_type "" WITH an agent_id = CC-internal agent, doc :2593. Both empty = the
        # v7.1.4 degenerate fan-out event, left to Stage 1 recovery / Stage 2 skip below.)
        if hook_event_name == 'SubagentStop' and not event.get('agent_type') and event.get('agent_id'):
            sys.exit(0)

        # Handle SubagentStop: use agent's transcript. transcript_path is the MAIN session's
        # (cc_hooks_reference.md:2591); a degenerate event without agent_transcript_path must
        # not read the main prompt (v7.1.4 -main fallback) -> Stage 2 skip below.
        if hook_event_name == 'SubagentStop':
            transcript_path = event.get('agent_transcript_path') or ''

        # v6.0.0: Read agent_type natively from hook event (CC 2.1.69+)
        agent_type = event.get('agent_type', 'main')
        # v6.4.0: Per-agent scope — None for main agent, UUID for subagents
        agent_id = event.get('agent_id') or None

        # v7.1.4 Stage 1 — SubagentStop agent_id recovery from transcript filename.
        # High fan-out can deliver SubagentStop with an empty agent_id; derive it from
        # "agent-{uuid}.jsonl" BEFORE every per-agent state read. Fully guarded — non-fatal.
        _agent_id_recovered = False
        if hook_event_name == 'SubagentStop' and not agent_id:
            try:
                _recovered = _agent_id_from_transcript_path(event.get('agent_transcript_path'))
                if _recovered:
                    agent_id = _recovered
                    _agent_id_recovered = True
            except Exception:
                pass  # non-fatal — fall back to original (empty) agent_id

        # No recoverable agent_id: every per-agent state read would resolve to the MAIN agent's
        # file (prompt, tsid, F-080 ids, and load_playbook_used would delete it) -> read none.
        no_agent_state = hook_event_name == 'SubagentStop' and not agent_id

        # Project context: the cwd's, unless the task's search ran in another project of the same org (8.2.6).
        cwd_ctx = get_context()
        context, _cross_org = _learn_context(cwd_ctx, session_id, agent_id, hook_event_name, no_agent_state,
                                             event.get('prompt_id') or None)
        # the UPS side files (rejection downvote, learn-deferred) live under the cwd project, where the UPS reads them
        ups_project = (cwd_ctx or context or {}).get('project')
        if not context:
            skip_learning("No project context found", event)
            sys.exit(0)
        if plugin_data_dir.is_disabled(context['project'], session_id):
            sys.exit(0)  # session flag (CLI unusable), project flag (P-26)
        if not plugin_data_dir.stop_claim([context['project'], ups_project], session_id, event):
            sys.exit(0)  # S3: the mod's classic.Stop claimed this stop first (its session dir: the learn's or the cwd's project)

        # Self-eval answer in the last message -> review file for the statusline (after the gates)
        if hook_event_name == 'Stop':
            parse_ace_review(last_assistant_message)

        # Telemetry: real learn-lock state at hook start + background task count
        lock_file = plugin_data_dir.learn_lock(
            context['project'], session_id, agent_id if hook_event_name == 'SubagentStop' else None)
        try:
            lock_age = int(time.time() - lock_file.stat().st_mtime)
            lock_present = True
        except OSError:
            lock_age, lock_present = None, False
        bg = event.get('background_tasks')
        log_stop_telemetry(session_id=session_id, hook_type=hook_event_name,
                           background_tasks_count=len(bg) if isinstance(bg, list) else 0,
                           learn_lock_present=lock_present, learn_lock_age_seconds=lock_age)
        # §16 P2: delegated work of THIS task still runs -> the "waiting" turn is not learned. State, tool rows
        # and F-080 ids stay for the Stop that follows the <task-notification>. Monitors/shells are long-lived: no.
        if hook_event_name == 'Stop' and _delegated_running(bg):
            types = {}
            for b in bg:
                t = b.get('type') if isinstance(b, dict) else None
                types[str(t)] = types.get(str(t), 0) + 1
            try:
                log_event("learn_deferred", session_id=session_id, types=types)
                plugin_data_dir.session_dir(ups_project, session_id).joinpath('learn-deferred').touch()
            except Exception:
                pass
            sys.exit(0)
        if hook_event_name == 'Stop':
            try:
                plugin_data_dir.session_dir(ups_project, session_id, create=False).joinpath('learn-deferred').unlink()
            except OSError:
                pass
        # S9: hold the learn lock BEFORE reading any session state so a SessionEnd in between keeps
        # the dir (released in `finally` on every skip path; the learn job owns it once dispatched).
        if not lock_present:  # a lock that was there (the mod's, another learn's, a stale one) is not ours: untouched
            try:
                lock_file.touch()
                lock_taken = True
            except OSError:
                pass

        # STEP 1: task description — state `user_prompt` (C1), else bounded transcript tail
        # SubagentStop: the subagent's own transcript prompt first, the stored query (the mod's agent.spawn) is the fallback.
        stored = '' if no_agent_state else (load_state(session_id, agent_id, hook_event_name).get('user_prompt') or '').strip()
        own = ''
        if hook_event_name == 'SubagentStop' and transcript_path:
            own = get_first_user_prompt_from_transcript(transcript_path)
            if own == "No user prompt found":
                own = ''
        user_prompt = own or stored
        if not user_prompt:
            user_prompt = get_user_prompt_from_transcript(transcript_path) \
                if transcript_path else "No user prompt found"

        # STEP 2: QUALITY GATE - trivial / machine-generated prompts (before any db work)
        # 8.4.7: a machine-origin task (the mod's state carries task_origin) is learned by the mod only; a guarded seat's Python Stop
        # keeps the old rule for machine turns (skipped), never learns it as a human task
        machine_state = (not no_agent_state) and bool(load_state(session_id, agent_id, hook_event_name).get('task_origin'))
        # 8.4.9: the mod stores a sub-agent's whole brief (8.4.8: its first 500 characters); a task taken from that store is gated on
        # those 500 characters, as before. The task sent stays the whole brief; the own-transcript prompt is gated whole, as before.
        gate_text = stored[:500] if hook_event_name == 'SubagentStop' and not own and user_prompt == stored else user_prompt
        if machine_state or is_trivial_task(gate_text):
            _note_main_skipped(ups_project, session_id, agent_id, hook_event_name)  # before skip_learning reaps the state
            skip_learning("Trivial task (ACE command or simple query)", event, agent_id,
                          session_id=session_id, working_dir=working_dir)
            sys.exit(0)

        # STEP 3: trajectory from accumulated tools (GROUND TRUTH).
        # v6.4.0: prefer CC's per-agent transcript to avoid cross-agent contamination.
        agent_transcript_path = event.get('agent_transcript_path') or None
        trajectory, tools = build_trajectory_from_accumulated_tools(
            session_id, working_dir, agent_transcript_path=agent_transcript_path,
            scope_agent_id=agent_id if hook_event_name == 'SubagentStop' else None,
            main_transcript_path=transcript_path if hook_event_name == 'Stop' else None,
        )

        # STEP 4: QUALITY GATE - Check for substantial work
        if not has_substantial_work_from_accumulated(tools):
            _note_main_skipped(ups_project, session_id, agent_id, hook_event_name)  # before skip_learning reaps the state
            skip_learning("No substantial work (no Edit/Write/Bash tools)", event, agent_id,
                          session_id=session_id, working_dir=working_dir)
            sys.exit(0)

        # STEP 5: Build ExecutionTrace (ACE Paper compliant format)
        # 8.1.3: success = the END outcome (docs/technical/ARCHITECTURE.md "Task outcome"), failed_steps = failed steps (informational)
        try:
            task_success, failed_steps, aborted, denied_steps = task_outcome(tools)
        except Exception:
            task_success, failed_steps, aborted, denied_steps = True, 0, False, 0
        has_errors = not task_success

        # v7.1.3 R1 — SubagentStop read_key==transcript_uuid invariant monitor.
        # Guarded — never break the learn pipeline.
        _keymap_telemetry = None  # populated below for SubagentStop only
        if hook_event_name == 'SubagentStop':
            try:
                _read_key = event.get('agent_id') or None
                _transcript_uuid = _agent_id_from_transcript_path(
                    event.get('agent_transcript_path')
                )
                _keymap_telemetry = {
                    "event": "subagent_stop_keymap",
                    "hook": "SubagentStop",
                    "session_id": session_id,
                    "read_key": _read_key,
                    "transcript_uuid": _transcript_uuid,
                    "invariant_ok": (_read_key == _transcript_uuid),
                    "agent_id_recovered": _agent_id_recovered,
                }
            except Exception:
                pass  # non-fatal — never break the learn pipeline

        # F-080: Read retrieval metadata BEFORE load_playbook_used unlinks the file.
        # load_retrieval_ids is read-only (does NOT unlink). Must call it first so
        # the state file is still present when load_playbook_used later unlinks it.
        retrieval_log_map = {} if no_agent_state else load_retrieval_ids(session_id, agent_id, hook_event_name)
        _stored_layout = None   # layout-a arm: 'a' when the layout rendered (state key render_layout)
        _stored_control_pct = None  # the share the mod stored next to render_variant
        _stored_variant = None  # §28: the variant rendered at search time (read before the state is reaped)
        _contents = {}          # §31: injected pattern contents, for the "actually used" check
        _start_head = None      # 8.4.6: HEAD at task start ('' = none); absent = no session_commits
        if not no_agent_state:
            try:
                _st = load_state(session_id, agent_id, hook_event_name)
                _stored_variant = _st.get('render_variant')
                _stored_control_pct = _st.get('render_control_pct')
                _stored_layout = _st.get('render_layout')
                _start_head = _st.get('start_head')
                _contents = _st.get('pattern_contents') if isinstance(_st.get('pattern_contents'), dict) else {}
            except Exception:
                pass
        # Also read retrieval_id and task_session_id from the state file (before unlink).
        # Both load_retrieval_ids and load_task_session_id are read-only.
        _retrieval_id_from_state = None
        try:
            from patterns_used_state import _read_state_file, state_file_path
            _sf = state_file_path(session_id, agent_id if hook_event_name == 'SubagentStop' else None, find=True)
            if _sf.exists() and not no_agent_state:
                _, _retrieval_id_from_state, _, _ = _read_state_file(_sf)
        except Exception:
            pass  # non-fatal
        # Read task_session_id before load_playbook_used unlinks the state file.
        task_session_id = None if no_agent_state else load_task_session_id(session_id, agent_id, hook_event_name)
        if not task_session_id and not no_agent_state and hook_event_name != 'SubagentStop':
            task_session_id = event.get('prompt_id') or None  # failed/skipped UPS search: keep correlation
        _parent_task_id = None
        if hook_event_name == 'SubagentStop' and not no_agent_state:
            _parent_task_id = load_state(session_id, agent_id, hook_event_name).get('parent_task_id')

        # Load pattern IDs for reinforcement learning (per-agent scope in v6.4.0).
        # Delegated to patterns_used_state.load_playbook_used (single source of
        # truth). PER-AGENT-PURE — each agent owns its own trace, never merged:
        # the terminal main Stop reads ONLY -{session}-main.json (forces the 'main'
        # suffix, ignoring any agent_id CC stamps on Stop, which fixes the agent_id
        # asymmetry); a SubagentStop reads ONLY its own -{agent_id} file. Neither
        # consumes another agent's file (no state steal, no cross-agent merge);
        # orphans are reaped by the SessionEnd GC. GAP3 self-heal: a per-file error
        # routes to log_hook_error via on_error.
        playbook_used = [] if no_agent_state else load_playbook_used(
            session_id,
            agent_id,
            hook_event_name,
            on_error=lambda f, e: log_hook_error(
                location="load_playbook_used",
                session_id=session_id,
                project_id=None,
                hook=hook_event_name,
                error=e,
                extra={"state_file": str(f)},
            ),
        )

        # §31: render_variant = what was rendered ('budget'|'full'), OMITTED when unknown (never defaulted).
        # 8.2.1: render_path = the chain that rendered: the mod, the only renderer since S1b (guarded seat, crashed mod);
        # without a stored variant the conversation's frozen arm (render-arm.json), as the mod's trace reads it.
        _render_path = 'mod'
        try:
            from ace_pattern_render import trace_render_label
            _render_variant, _render_control = trace_render_label(_stored_variant, _stored_control_pct,
                                                                  [context['project'], ups_project], session_id)
        except Exception:
            _render_variant, _render_control = None, 0
        # §31 / item H2: applied_log_ids = only the injected patterns ACTUALLY USED, for every variant: its id in the
        # final message / handback report, or >= 2 of its distinctive tokens in THIS agent's tool-call inputs.
        # Order follows playbook_used.
        _handback_full = handback_summary(agent_transcript_path) if hook_event_name == 'SubagentStop' and agent_transcript_path else None
        try:
            from patterns_used_state import tool_haystack, used_pattern_ids
            _inputs = []
            for _t in tools:
                try:
                    _inputs.append(json.loads(_t[1]) if _t[1] else {})
                except ValueError:
                    pass
            _used = used_pattern_ids(playbook_used, _contents, "\n".join(x for x in (_handback_full, last_assistant_message) if x),
                                     tool_haystack(_inputs))
        except Exception:
            _used = []  # false positives are worse than misses
        applied_log_ids = [retrieval_log_map[pid] for pid in _used if pid in retrieval_log_map]
        # Server 5.15.8: more than 20 applied_log_ids in one trace count as "all shown" (the trace falls to COLD).
        _capped = len(applied_log_ids) > APPLIED_LOG_IDS_CAP
        applied_log_ids = applied_log_ids[:APPLIED_LOG_IDS_CAP]
        # Use retrieval_id read from state file (before load_playbook_used unlinked it).
        retrieval_id = _retrieval_id_from_state
        if _cross_org:  # 8.2.6: ids of the other org's search can never join here and must not travel into this org
            retrieval_id, applied_log_ids, playbook_used, _used, _capped = None, [], [], [], False
            task_session_id = None  # its task pin too

        # v7.1.3 R1: emit invariant monitor record (SubagentStop only).
        # Emitted BEFORE Stage 2 so the keymap record is always written even when
        # Stage 2 exits early (degenerate skip).  Guarded + non-fatal.
        if _keymap_telemetry is not None:
            try:
                log_event(**_keymap_telemetry)
            except Exception:
                pass  # non-fatal

        # v7.1.4 Stage 2 — hygiene: skip anchorless degenerate SubagentStop traces.
        # Concurrent fan-out can deliver SubagentStop events where Stage 1 recovery
        # also failed (no parseable transcript path) AND no state file was ever written
        # (the subagent never got to search → no task_session_id / retrieval_id) AND the
        # transcript is missing/empty → user_prompt stays the default sentinel.
        # Sending such a trace is pure server noise: it cannot be credited (no session_id,
        # no retrieval_id, task = "No user prompt found").
        # Precision: skip ONLY when ALL four conditions hold simultaneously so we never
        # drop a trace that has ANY anchor or a real prompt.
        if hook_event_name == 'SubagentStop':
            _is_degenerate = (
                not task_session_id
                and not retrieval_id
                and not applied_log_ids
                and (not user_prompt or user_prompt == "No user prompt found")
            )
            if _is_degenerate:
                try:
                    if agent_id:  # no id -> reap would resolve to the MAIN agent's file
                        reap_patterns_used(session_id, agent_id, hook_event_name)
                except Exception:
                    pass  # reaping is best-effort
                try:
                    log_event("subagent_degenerate_skip", session_id=session_id,
                              agent_id=event.get('agent_id') or None, agent_id_recovered=_agent_id_recovered,
                              reason="fully anchorless: no session_id/retrieval_id/prompt")
                except Exception:
                    pass  # non-fatal telemetry
                sys.exit(0)  # sync hook: print nothing

        # agent_id-contract proof: record which agent_id the READ side used and how
        # many IDs it recovered. Diffing this against the wrapper's write-side
        # 'agent_id' on ace-relevance.jsonl proves per-agent attribution end-to-end
        # on a live subagent session. Guarded + non-fatal — never fail the learn pipeline.
        try:
            log_event("playbook_load", hook=hook_event_name, session_id=session_id,
                      agent_id=agent_id, count=len(playbook_used))
        except Exception:
            pass  # non-fatal

        # Build the trace
        _full = full_steps_on()
        trace = {
            "task": "User request: " + (cap_text('task', redact(user_prompt), hook=hook_event_name, session_id=session_id) if _full
                                        else redact(user_prompt)[:2000]),  # full steps off: the 8.3.0 cap
            "trajectory": trajectory,
            "result": {
                "success": not has_errors,
                "failed_steps": failed_steps,
                "output": f"Executed {len(tools)} tool calls",
                "summary": (cap_text('summary', redact(_handback_full or last_assistant_message), hook=hook_event_name, session_id=session_id)
                            if (_handback_full or last_assistant_message) else None) if _full  # v5.5.0: CC 2.1.51+; full steps: whole text
                           else (redact(_handback_full)[:4000] if _handback_full else None)
                           or (redact(last_assistant_message)[:2000] if last_assistant_message else None),  # off: the 8.3.0 caps
            },
            "playbook_used": playbook_used,
            "agent_type": agent_type,  # v5.4.11: Attribute learning to agent type
            "chain": "python",  # round 4: which chain built the trace ('mod' | 'python'), never omitted (server: one top-level field)
        }
        _stamp_trace(trace, OUTCOME_RULE)  # 8.1.4: result.plugin_version + result.outcome_rule
        if denied_steps:  # 8.4.6: permission denials, their own count, never in failed_steps (only when > 0, as the mod)
            trace["result"]["denied_steps"] = denied_steps
        # per-task session_id: use task_session_id if stored; else OMIT session_id entirely.
        # Do NOT fall back to CC conversation session_id — that creates false correlation
        # across tasks (the exact bug this fixes). NULL on the server is better than wrong.
        if task_session_id:
            trace["session_id"] = task_session_id
        # else: omit — server leaves session_id NULL, no false cross-task correlation
        # §31: render_variant only when known; conversation_id = the stable CC session id (subagents share it)
        if _render_variant:
            trace["render_variant"] = _render_variant
            trace["render_path"] = _render_path
            trace["render_control_pct"] = _render_control  # the share that decided the arm (0 = off); the server derives propensity
        if _stored_layout in LAYOUT_A_VALUES:
            trace["render_layout"] = _stored_layout  # layout-a arm: own optional field; render_variant stays budget|full
        if session_id:
            trace["conversation_id"] = str(session_id)[:512]
        if agent_id:
            trace["agent_id"] = agent_id
        if _parent_task_id:
            trace["parent_agent_id"] = _parent_task_id  # §12/P3: parent prompt_id (server field name), never the pin
        # F-080: Enrich trace with retrieval provenance (omit keys when absent/empty).
        if retrieval_id:
            trace["retrieval_id"] = retrieval_id
        trace["applied_log_ids"] = applied_log_ids  # server contract: [] when nothing was used, never omitted
        trace["used_ids_model"] = 0  # per-source counters for the server (the Python chain has no Haiku source)
        trace["used_ids_tokens"] = len(_used)
        trace["used_ids_model_list"] = []  # 8.2.7: the ids per source (ids only, injected order, <= 50), mod parity
        trace["used_ids_tokens_list"] = list(_used)[:50]
        if hook_event_name == 'Stop':  # rejection downvote: the previous main task's evidenced ids, consumed once
            try:
                import ace_feedback
                _down = ace_feedback.take_pending_downvote(ups_project, session_id)
                if _down:
                    trace["feedback"] = {"kind": "downvote", "applied_log_ids": _down}
                ace_feedback.record_main_applied(ups_project, session_id, task_session_id, applied_log_ids)
            except Exception:
                pass

        # v6.5.0 Item #9: effort level signal (CC 2.1.133+ provides this in hook input).
        # Plugin-side weight mapping per SDK-team guidance (Q4):
        # auto/low/normal → 1.0 (baseline), high → 1.5, xhigh/max → 2.0
        # Sent in the trace; the server stores it, it does not evaluate it yet.
        _EFFORT_WEIGHT = {
            "auto": 1.0, "low": 1.0, "normal": 1.0,
            "high": 1.5,
            "xhigh": 2.0, "max": 2.0,
        }
        # v6.6.5: CC 2.1.133+ sends effort as a dict {"level": ...}; resolve to a
        # hashable string (using the raw dict as a key crashed after_task before
        # the trace was ever sent — for main and subagent stops alike).
        effort_level = _resolve_effort_level(event)
        trace["effort_level"] = effort_level
        trace["effort_weight"] = _EFFORT_WEIGHT.get(effort_level, 1.0)

        # STEP 5.5: Git context capture (Issue #6)
        # Extract git context for AI-Trail correlation
        git_context = None
        try:
            git_context = get_git_context(working_dir)
            # 8.4.6: HEAD at task start (state start_head, ace_before_task) .. HEAD now; no start record or a rewritten history = no list
            commits = session_commits(working_dir, _start_head or None, git_context.get('commit_hash')) if isinstance(_start_head, str) and git_context else None
            if commits is not None:
                git_context['session_commits'] = commits
        except Exception:
            pass  # git context is optional

        git_context = valid_git_context(git_context)  # the one guard: no non-empty commit_hash = no git key (422)
        if git_context:
            trace["git"] = git_context

        # Full steps (round 4): ONE hard cap before the wire-send, as the mod's capTrace (utils/trace_truncate.cap_trace):
        # ACE_TRACE_HARD_CAP_BYTES (4 MiB). Nothing is cut below it; a text-free trace_cap_hit row only when it bites.
        try:
            import sys as _sys
            _self_dir = os.path.dirname(os.path.abspath(__file__))
            if _self_dir not in _sys.path:
                _sys.path.insert(0, _self_dir)
            from utils.trace_truncate import cap_trace, legacy_truncate_trace
            trace, _cap_hit = cap_trace(trace) if _full else (legacy_truncate_trace(trace), None)
            if _cap_hit:
                try:
                    log_event("trace_cap_hit", hook=hook_event_name, session_id=session_id, source="python", **_cap_hit)
                except Exception:
                    pass  # telemetry never costs the learn
        except Exception:
            pass  # never fail the learn pipeline on truncation issues

        # STEP 8: hand the learn to a detached child (see dispatch_learn) - the 120 s learn must not run
        # inside this process (Stop is sync, timeout 15; async hooks die at `claude -p` teardown,
        # cc_hooks_reference.md:4086). Prints only the one systemMessage line below (main Stop, item 2).
        try:
            state_changing_tools = ['Edit', 'Write', 'Bash', 'mcp__', 'NotebookEdit']
            job = {
                "trace": trace, "retrieval_id": retrieval_id, "applied_log_ids": applied_log_ids,
                "org": context['org'], "project": context['project'],
                "verbosity": os.environ.get('ACE_VERBOSITY', 'detailed'),
                "hook_event_name": hook_event_name, "lock": str(lock_file),
                "metrics": {
                    "session_id": session_id, "patterns_used": playbook_used,
                    "tools_executed": len(tools),
                    "state_changing_tools": sum(1 for t in tools if any(x in t[0] for x in state_changing_tools)),
                    "success": not has_errors, "failed_steps": failed_steps, "outcome_rule": OUTCOME_RULE,
                    "execution_time_seconds": time.time() - execution_start_time,
                    "project_id": context.get('project'), "agent_type": agent_type,
                    "used_ids_count": len(_used), "used_source": "tokens" if _used else "none",
                    **({"used_ids_capped": True} if _capped else {}),
                    # 8.1.0 audit: the same correlation fields as the mod's execution row
                    "agent_id": agent_id or None, "task_session_id": task_session_id or None,
                    "render_cohort": _render_variant + layout_a_label(_stored_layout) if _render_variant else _render_variant,
                },
            }
        except Exception as e:
            log_hook_exception(hook_name, e)
            job = None

        # STEP 9: Clear accumulated tools (cleanup)
        # Scope to this agent: a subagent stop must not wipe the main agent's rows; a
        # degenerate SubagentStop (no id at all) clears nothing.
        from ace_tool_accumulator import clear_session
        if hook_event_name != 'SubagentStop' or agent_id:
            clear_session(session_id, working_dir, agent_id=agent_id if hook_event_name == 'SubagentStop' else None)

        if job:
            handed_off = True
            dispatch_learn(job, session_id)
            if hook_event_name == 'Stop':  # item 2: one line, main agent only (sync hook: CC shows systemMessage)
                print(json.dumps({"systemMessage": learn_line(review_of(last_assistant_message))}))
        sys.exit(0)

    except Exception as e:
        # Log error but don't block
        log_hook_exception(hook_name, e)
        sys.exit(0)
    finally:
        if lock_taken and not handed_off:
            try:
                lock_file.unlink()
            except OSError:
                pass


if __name__ == '__main__':
    if len(sys.argv) > 2 and sys.argv[1] == '--learn-from':
        try:
            learn_child(sys.argv[2])
        except Exception as e:
            log_hook_exception('AfterTask.child', e)
        sys.exit(0)
    main()
