"""--mode stations of the insights analyzer: for every main task of the window and for every failed step that repeats an earlier
mistake, the ONE station where the lesson flow got stuck (the first that applies in the order below; 7 with a closed reason when a fact
is missing). Reads the local relevance log and, read-only, local transcripts; prints and writes counts, closed words, timestamps,
server versions and ids of a strict shape only: never a prompt, command, error or lesson text.

Optional local additions (none ships with the plugin): --causes (hand-made causes: call / error / two fit patterns), --stock-cache
(lessons of the stock, fetched by a separate local script), --key-helper (a local program that prints the plugin's step key per call).
Without them only the log and the transcripts are read: no network, no process."""
import bisect
import collections
import datetime
import json
import os
import re
import statistics

# ---------------- the task rule (moved here from the earlier standalone count): a main task = a task_session_id whose FIRST prompt
# search lies in the window and in no excluded span; rows of the task up to grace minutes after the end decide its end class ----------------
CLASSES = ('learned, full trace', 'learned, partial trace', 'learn skipped', 'closed by a peer message (machine task)',
           'replaced', 'turn dropped', 'session end pending', 'deferred, not yet learned', 'turn ended, nothing else',
           'no end row (open or lost)')
_KIND_EVENT = {'learn_skipped': 'learn skipped', 'machine_task_closed_by_peer': CLASSES[3], 'task_replaced': 'replaced',
               'turn_dropped': 'turn dropped', 'session_end_pending': 'session end pending',
               'learn_deferred': 'deferred, not yet learned', 'turn_end': 'turn ended, nothing else'}
PERSON, MACHINE, OTHER, SUBAGENT, NOT_LINKED = 'person (typed)', 'peer or notification', 'other origin or not logged', 'sub-agent', 'not linked'
_PERSON_KINDS = {'composer', 'bridge'}
_MACHINE_KINDS = {'peer', 'peer-send-message', 'coordinator', 'scheduled-trigger', 'task-notification', 'hand-back'}
_NUM = ('patterns_injected', 'patterns_returned', 'patterns_filtered', 'used_ids_count', 'patterns_used_count', 'withheld_zero', 'search_ms', 'hook_ms')
_LISTS = ('used_ids', 'pattern_ids', 'shown_ids')
EMPTY_WORDS = ('no_use', 'unjudged', 'encode_timeout', 'scored_too_few')  # the server's closed empty_reason words
REASONS7 = ('ids_not_logged', 'returned_not_logged', 'no_end_row', 'learn_skipped', 'no_log_for_session', 'stock_not_asked', 'subagent_not_in_log',
            'task_not_found_for_call', 'transcript_unreadable', 'key_not_logged', 'time_not_logged', 'text_not_logged', 'status_not_determinable')
LATE = 'came too late'
FIRST = 'not seen before in the files read'
SAME_SESSION = 'repeated inside the same session only (a sub-agent counts as its parent session)'
NOT_SENT = 'earlier occurrence not sent'
B_NAMES, B_OTHER, B_NONE = 'a lesson naming the program was shown before the call', 'lessons were shown, none names the program', 'no lessons shown before the call'
B_COMMON = 'program word too common to test'
B_NOT_SHELL = 'not a shell step'  # a failed step of another tool (Read, Edit, an MCP tool ...): it has no program word
NEVER_RAN = 'call that never ran'  # the host refused the call before running it: counted apart from failed steps
# the host's own result texts for such a call (Claude Code 2.1.358: an unknown tool name, or input that failed the tool's check)
_NEVER_RAN = re.compile(r'<tool_use_error>(?:Error: No such tool available: |InputValidationError)')
REPEAT_TITLE = 'Repeated failed commands (not: mistakes), '
REPEAT_NOTE = '  a failed command is not a mistake: it can be waiting, a question or the work being checked'
K_NO_TIME = 'time of the step not logged'  # a failure key entry without its own t: no shown / late test at the end row's time
K_SHOWN = 'lessons were shown before the step (which one, if any, was about it: not testable from a hash)'
SHORT_POINTED, SHORT_NOT_POINTED, NOTHING = 'short answer: pointed to', 'short answer: not pointed to', 'nothing to say'  # learn skips, never 'used' / '5'
ORDER_I = ('server returned nothing', NOTHING, '3', '4', LATE, '5', 'used', SHORT_POINTED, SHORT_NOT_POINTED) + tuple('7 ' + r for r in REASONS7)
ORDER_A = (FIRST, SAME_SESSION, NOT_SENT, '1', '2', '3', '4', LATE, '5', '6') + tuple('7 ' + r for r in REASONS7)
ORDER_K = (FIRST, SAME_SESSION, NOT_SENT, K_NO_TIME, LATE, K_SHOWN, B_NONE) + tuple('7 ' + r for r in REASONS7)
ORDER_B = (NEVER_RAN, FIRST, SAME_SESSION, NOT_SENT, B_NOT_SHELL, B_COMMON, 'B5', 'B6', LATE, B_OTHER, B_NONE) + tuple('7 ' + r for r in REASONS7)
TEST_DIRS = re.compile(r'^/(?:private/)?(?:tmp|var/folders|var/tmp)(?:/|$)')
CAP = 65536            # every text is cut to 64 KiB before any pattern runs
LINE_MAX = 16 << 20    # a transcript line longer than 16 MiB is skipped (counted)
WITHHELD = 'id withheld'
_SAFE_ID = re.compile(r'(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|toolu_[A-Za-z0-9]{1,64})\Z')
_UUID = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\Z')


def safe_id(v):
    """an id only in a strict shape (a uuid, or toolu_ + letters / digits, bounded); anything else: the closed word"""
    return v if isinstance(v, str) and _SAFE_ID.match(v) else WITHHELD


def num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def P(ts):
    try:
        d = datetime.datetime.fromisoformat(str(ts).replace('Z', '+00:00'))
        return d if d.tzinfo else d.replace(tzinfo=datetime.timezone.utc)
    except (ValueError, TypeError):
        return None


def iso(d):
    return d.strftime('%Y-%m-%dT%H:%M:%SZ') if d else None


def epoch_ms(v):
    """a logged time (epoch ms, a number) as a UTC time; anything else None"""
    if not num(v) or not 1e11 <= v < 1e14:  # below 1e11 (March 1973 in ms) is a time in seconds or no time: not usable
        return None
    return datetime.datetime.fromtimestamp(v / 1000, tz=datetime.timezone.utc)


def _malformed(r):
    if any(r.get(k) is not None and not isinstance(r[k], str) for k in ('task_session_id', 'session_id')):
        return True
    if any(r.get(k) is not None and not isinstance(r[k], list) for k in _LISTS):
        return True
    return any(r.get(k) is not None and not num(r[k]) for k in _NUM)


def group_of(row):
    o = row.get('searched_origin') or row.get('origin')
    if not isinstance(o, str):
        return OTHER
    return PERSON if o in _PERSON_KINDS else MACHINE if o in _MACHINE_KINDS else OTHER


def is_prompt_search(r):
    return r.get('event') == 'search' and r.get('hook') == 'UserPromptSubmit' and r.get('agent_type', 'main') in (None, 'main')


def is_main(r):
    return r.get('hook') not in ('SubagentStop', 'SubagentStart') and r.get('agent_type', 'main') in (None, 'main')


def used_of(x):
    """lessons named as used: used_ids_count, else len(used_ids); never patterns_used_count (that counts lessons SHOWN)"""
    u = x.get('used_ids_count')
    return u if num(u) else len(x.get('used_ids') or [])


def timed(rows):
    out = []
    for i, r in enumerate(rows):
        if isinstance(r, dict) and not _malformed(r):
            t = P(r.get('timestamp'))
            if t is not None:
                out.append((t, i, r))
    out.sort(key=lambda x: (x[0], x[1]))
    return out


def main_tasks(rows, start, end=None, excludes=(), grace_minutes=60):
    """tid -> {sess, group, first, first_t, searches_t, shown, cls, last, used}"""
    s, e = P(start), (P(end) if end else None)
    xs = [(P(a), P(b)) for a, b in excludes]
    limit = e + datetime.timedelta(minutes=grace_minutes) if e else None
    excluded = lambda t: any(a <= t < b for a, b in xs)  # noqa: E731
    tr = timed(rows)
    first = {}
    for t, _, r in tr:
        if is_prompt_search(r) and r.get('task_session_id') and r['task_session_id'] not in first:
            first[r['task_session_id']] = (t, r)
    tasks = [tid for tid, (t, _) in first.items() if s <= t and (e is None or t < e) and not excluded(t)]
    keep = set(tasks)
    by = collections.defaultdict(list)
    for t, _, r in tr:
        if not excluded(t) and (limit is None or t <= limit) and r.get('task_session_id') in keep:
            by[r['task_session_id']].append((t, r))
    out, absorbed = {}, {}
    for tid in tasks:
        kinds, execs = collections.defaultdict(list), []
        for t, r in by[tid]:
            ev = r.get('event')
            if ev == 'execution' and is_main(r):
                execs.append(r)
                kinds[CLASSES[1] if r.get('partial') else CLASSES[0]].append(r)
            elif ev in _KIND_EVENT and is_main(r):
                kinds[_KIND_EVENT[ev]].append(r)
            elif ev == 'task_absorbed' and isinstance(r.get('into'), str):
                absorbed[tid] = r['into']
        cls = next((c for c in CLASSES if c in kinds), CLASSES[-1])
        full, part = [x for x in execs if not x.get('partial')], [x for x in execs if x.get('partial')]
        last = full[-1] if cls == CLASSES[0] else part[-1] if cls == CLASSES[1] else None
        st = [(t, r) for t, r in by[tid] if is_prompt_search(r)]
        fr = first[tid][1]
        out[tid] = {'sess': fr.get('session_id'), 'group': group_of(fr), 'first': fr, 'first_t': first[tid][0], 'searches_t': st,
                    'skip': kinds['learn skipped'][-1] if kinds.get('learn skipped') else None,
                    'shown': any((r.get('patterns_injected') or 0) > 0 for _, r in st), 'cls': cls, 'last': last,
                    'used': last is not None and used_of(last) > 0,
                    # interim end: an end row exists and every one is partial (turn.ts:229/302 write partial true on a partial trace, with
                    # deferred true as well when a deferred task is learned before its notification). A row with deferred true and no partial is
                    # the full learn after the background work (turn.ts:665): a full end
                    'interim': last is not None and all(x.get('partial') for x in execs)}
    # a prompt typed into a running turn and taken into it (task_absorbed {into}) ends with that task: its end class, end row and use are the host's
    # (a host whose first search is not in the window is not known here: the absorbed id keeps its own class)
    for tid, into in absorbed.items():
        h = out.get(into)
        if h is not None and into != tid:
            out[tid].update({k: h[k] for k in ('cls', 'last', 'used', 'interim', 'skip')})
    return out


# ---------------- server versions (a local table: [[from ISO, label], ...]; before the first: 'before <first label>') ----------------
def version_at(t, versions):
    if not versions:
        return 'not given'
    vs = sorted(((P(a), b) for a, b in versions), key=lambda x: x[0])
    lab = 'before %s' % vs[0][1]
    for a, b in vs:
        if t >= a:
            lab = b
    return lab


# ---------------- ids listed by a search / action row ----------------


def row_ids(r):
    """(listed ids, delivered ids, fate or None): top_patterns (first five), shown_ids, fate lists, lesson_ids"""
    listed, shown = set(), set()
    for p in r.get('top_patterns') or []:
        if isinstance(p, dict) and isinstance(p.get('id'), str):
            listed.add(p['id'])
    for k in ('shown_ids', 'lesson_ids'):
        for i in r.get(k) or []:
            if isinstance(i, str):
                listed.add(i)
                if k == 'shown_ids':
                    shown.add(i)
    f = r.get('fate') if isinstance(r.get('fate'), dict) else None
    if f:
        for k, v in f.items():
            if isinstance(v, list):
                listed.update(i for i in v if isinstance(i, str))
                if k == 'shown':
                    shown.update(i for i in v if isinstance(i, str))
    return listed, shown, f


def fate_word(f, i):
    for k, v in f.items():
        if isinstance(v, list) and i in v:
            return k
    return None


# ---------------- kind I: the station of a main task, by its own prompt searches ----------------


# ---------------- the log by session, indexed once ----------------
class Log:
    def __init__(self, rows):
        self.by_sess = collections.defaultdict(list)
        for t, _, r in timed(rows):
            if r.get('session_id'):
                self.by_sess[r['session_id']].append((t, r))
        self.starts = {}            # sid -> ([t], [tid]) of the task starts (first main UserPromptSubmit search / skip row per task)
        self.by_task = collections.defaultdict(list)   # (sid, tid) -> [(t, row)]
        self.ends_task = collections.defaultdict(list)  # (sid, tid) -> main execution rows
        self.ends_agent = collections.defaultdict(list)  # (sid, agent) -> execution rows
        self.skip_task, self.skip_agent = set(), set()
        self.sent_task = collections.defaultdict(list)   # (sid, tid) -> times of sent rows
        self.sent_agent = collections.defaultdict(list)
        self.actions = {}            # sid -> ([t], [row])
        self.searches = {}           # sid -> ([t], [row]) of search / action rows
        self.first_shown = collections.defaultdict(dict)  # sid -> id -> first time a row delivered it
        self.first_inject = {}       # sid -> first time a row injected lessons
        self.first_unlisted = {}     # sid -> first time an injecting row listed no ids (no shown_ids, no fate)
        self.project = {}
        self.action_listed = collections.Counter()  # delivered action answers: listed by shown_ids, by fate only, not listed
        self.bad_times = 0  # start_ms / arrived_ms present but no usable epoch ms
        for sid, rs in self.by_sess.items():
            st_t, st_id, seen, at, ar, sr_t, sr = [], [], set(), [], [], [], []
            for t, r in rs:
                tid, ev, ag = r.get('task_session_id'), r.get('event'), r.get('agent_id')
                if sid not in self.project and isinstance(r.get('project_id'), str):
                    self.project[sid] = r['project_id']
                if tid and is_main(r) and ev in ('search', 'search_skipped') and r.get('hook') == 'UserPromptSubmit' and tid not in seen:
                    seen.add(tid)
                    st_t.append(t)
                    st_id.append(tid)
                if tid:
                    self.by_task[(sid, tid)].append((t, r))
                sent = (ev == 'execution' and r.get('learning_sent') is not False) or (ev == 'trace_sinked' and r.get('error') is None)
                if ag is not None:
                    if ev == 'execution':
                        self.ends_agent[(sid, ag)].append((t, r))
                    if ev == 'learn_skipped':
                        self.skip_agent.add((sid, ag))
                    if sent:
                        self.sent_agent[(sid, ag)].append(t)
                elif tid and is_main(r):
                    if ev == 'execution':
                        self.ends_task[(sid, tid)].append((t, r))
                    if ev == 'learn_skipped':
                        self.skip_task.add((sid, tid))
                    if sent:
                        self.sent_task[(sid, tid)].append(t)
                if ev == 'action_trigger':
                    self.bad_times += sum(1 for f in ('start_ms', 'arrived_ms') if r.get(f) is not None and epoch_ms(r[f]) is None)
                    at.append(t)
                    ar.append(r)
                if ev in ('search', 'action_trigger'):
                    sr_t.append(t)
                    sr.append(r)
                    _, shown, f = row_ids(r)
                    for i in shown:
                        self.first_shown[sid].setdefault(i, t)
                    delivered = ev == 'action_trigger' and r.get('shown') is True  # an action answer says delivery by its flag
                    if delivered:
                        self.action_listed['by_shown_ids' if isinstance(r.get('shown_ids'), list) else 'by_fate' if f is not None else 'not_listed'] += 1
                    if (r.get('patterns_injected') or 0) > 0 or shown or delivered:
                        self.first_inject.setdefault(sid, t)
                        if 'shown_ids' not in r and f is None:
                            self.first_unlisted.setdefault(sid, t)
            self.starts[sid] = (st_t, st_id)
            self.actions[sid] = (at, ar)
            self.searches[sid] = (sr_t, sr)

    def task_of(self, sid, t):
        """the main task the call at t lies in: the latest task whose first main prompt row lies at or before t"""
        ts, ids = self.starts.get(sid, ([], []))
        i = bisect.bisect_right(ts, t)
        return ids[i - 1] if i else None

    def shown_before(self, sid, i, t):
        u = self.first_shown.get(sid, {}).get(i)
        return u is not None and u < t

    def end_row(self, sid, tid=None, agent=None, t=None):
        """(execution row or None, skipped): main = the task's last main execution; sub-agent = the execution of its agent id; only a row
        written at or after t (the step) counts: an earlier one is no end of the unit"""
        ex = self.ends_agent.get((sid, agent), []) if agent is not None else self.ends_task.get((sid, tid), [])
        ex = [r for u, r in ex if t is None or u >= t]
        return (ex[-1] if ex else None), ((sid, agent) in self.skip_agent if agent is not None else (sid, tid) in self.skip_task)

    def sent(self, sid, tid, agent, t_fail):
        """'sent' = an execution row with learning_sent not false, or a trace_sinked row without error, of the task (main) / of the agent id,
        written at or after the failure"""
        ts = self.sent_agent.get((sid, agent), []) if agent is not None else self.sent_task.get((sid, tid), []) if tid else []
        return bool(ts) and ts[-1] >= t_fail

    def in_flight(self, sid, tid, t, known=None):
        """(late, time missing, path): an action search of the SAME task (its start lies in the task) that started at or before the step and
        answered, gave up or delivered after it; kind A (known = fitting ids): only a row that lists a fitting id or carries no fate.
        Start and answer from the row's start_ms / arrived_ms where logged (path 'logged'), else the estimate: row time minus search_ms, the
        answer at the row's time (path 'estimate')"""
        ts, rs = self.actions.get(sid, ([], []))
        missing = False
        for j in range(bisect.bisect_right(ts, t), len(ts)):
            u, r = ts[j], rs[j]
            if (u - t).total_seconds() > 7200:
                break
            s0, arr = epoch_ms(r.get('start_ms')), epoch_ms(r.get('arrived_ms'))
            path = 'logged' if s0 is not None else 'estimate'
            if s0 is None:
                ms = r.get('search_ms')
                if not num(ms):
                    if (u - t).total_seconds() <= 60 and self.task_of(sid, u) == tid:
                        missing = True
                    continue
                s0 = u - datetime.timedelta(milliseconds=ms)
            if arr is not None and arr <= t:
                continue  # the answer was there before the step
            if s0 > t or self.task_of(sid, s0) != tid:
                continue
            if not (r.get('timed_out') is True or r.get('task_ended') is True or r.get('shown') is True):
                continue
            if known is not None:
                listed, _, f = row_ids(r)
                if f is not None and not (listed & known):
                    continue
            return True, False, path
        return False, missing, None


# ---------------- kind I: the station of a main task, by its own prompt searches ----------------
def _search_station(r, t, sid, log):
    """one prompt search that returned lessons and showed none"""
    if r.get('timed_out') is True:
        return LATE
    f = r.get('fate') if isinstance(r.get('fate'), dict) else None
    if f is not None:
        held = {k for k, v in f.items() if isinstance(v, list) and v and k != 'shown'}
        if held and held <= {'held_seen'}:
            return '4'
        if held & {'held_gate', 'held_budget', 'held_other'}:
            return '3'
        if 'held_task_ended' in held:
            return LATE
    ret, top = r.get('patterns_returned'), r.get('top_patterns')
    had = log.first_inject.get(sid) is not None and log.first_inject[sid] < t
    unl = log.first_unlisted.get(sid)
    if not isinstance(top, list) or (had and unl is not None and unl < t):
        return '7 ids_not_logged' if had or not isinstance(top, list) else '3'
    ids = [p.get('id') for p in top if isinstance(p, dict) and isinstance(p.get('id'), str)]
    if not had or any(not log.shown_before(sid, i, t) for i in ids):
        return '3'
    return '4' if num(ret) and ret <= len(ids) and ids else '7 ids_not_logged'


def _count(v):
    return isinstance(v, int) and not isinstance(v, bool) and v >= 0


def skip_fields(k):
    """(shown_n, pointed_n, odd) of a learn_skipped row: both whole counts >= 0 with pointed <= shown, else (None, None) (as an older row);
    odd = a field was there but not such a value"""
    sn, pn = k.get('shown_n'), k.get('pointed_n')
    if sn is None and pn is None:
        return None, None, False
    if _count(sn) and _count(pn) and pn <= sn:
        return sn, pn, False
    return None, None, True


def task_station(p, log, read=None):
    read = read if read is not None else collections.Counter()
    sts = [r for _, r in p['searches_t']]
    if p['cls'] == 'learn skipped' and p.get('skip') is not None:
        k = p['skip']
        sn, pn, odd = skip_fields(k)
        read['skip_fields_odd'] += odd
        if sn is None:  # missing or odd: an older-style row
            read['learn_skips_without_the_new_fields'] += 1
        elif sn == 0 and p['shown']:  # the log's own search rows show an injection: they win (counted)
            read['skip_row_disagrees'] += 1
            sn = pn = None
        if sn is not None and sn > 0:  # the skip row's own count of lessons shown to the task, and how many the answer's words point to
            return SHORT_POINTED if pn > 0 else SHORT_NOT_POINTED
        # nothing to say ONLY when no search returned anything to hold back, none gave up, nothing was shown (older row: nor earlier in the
        # session before the skip); else the normal path below says where lessons got stuck
        fi, kt = log.first_inject.get(p['sess']), P(k.get('timestamp'))
        returned_nothing = bool(sts) and all(num(r.get('patterns_returned')) and r['patterns_returned'] == 0 for r in sts)
        if (not p['shown'] and returned_nothing and not any(r.get('timed_out') is True for r in sts)
                and (sn == 0 or fi is None or (kt is not None and fi >= kt))):
            return NOTHING
    if any(r.get('timed_out') is True for r in sts) and not p['shown']:
        return LATE
    if p['shown']:
        if p['last'] is None:
            return '7 learn_skipped' if p['cls'] == 'learn skipped' else '7 no_end_row'
        return 'used' if p['used'] else '5'
    got = [(t, r) for t, r in p['searches_t'] if not (num(r.get('patterns_returned')) and r['patterns_returned'] == 0)]
    if not got:
        return 'server returned nothing'
    if all(r.get('patterns_returned') is None and r.get('fate') is None for _, r in got):
        return '7 returned_not_logged'
    res = [_search_station(r, t, p['sess'], log) for t, r in got]
    det = [x for x in res if not x.startswith('7')]
    return min(det, key=ORDER_I.index) if det else res[0]


# ---------------- transcripts ----------------
def projects_base():
    c = os.environ.get('CLAUDE_CONFIG_DIR')
    return os.path.join(c, 'projects') if c else os.path.expanduser('~/.claude/projects')


def project_dir_of(cwd, base=None):
    """<config dir>/projects/<the working folder with every character other than a letter or digit as '-'>"""
    return os.path.join(base or projects_base(), re.sub(r'[^A-Za-z0-9]', '-', cwd))


def _listdir(d):
    try:
        return os.listdir(d)
    except OSError:  # never a path in a message
        return []


def transcript_files(dirs, newer_than):
    out = []
    for d in dirs:
        for n in _listdir(d):
            f = os.path.join(d, n)
            if n.endswith('.jsonl') and os.path.isfile(f):
                out.append(f)
            elif os.path.isdir(os.path.join(f, 'subagents')):
                sd = os.path.join(f, 'subagents')
                out += [os.path.join(sd, g) for g in _listdir(sd) if g.endswith('.jsonl')]
    res = []
    for f in out:
        try:
            m = os.path.getmtime(f)
        except OSError:
            continue
        if newer_than is None or m >= newer_than:
            res.append((m, f))
    return [f for _, f in sorted(res)]


def _text(c):
    if isinstance(c, str):
        return c[:CAP]
    if isinstance(c, list):
        return '\n'.join(x if isinstance(x, str) else str(x.get('text', '')) if isinstance(x, dict) else '' for x in c)[:CAP]
    return ''


def _blocks(s):
    """(header, body) of every lesson block, by plain find (linear): a header is at most 400 characters"""
    i = 0
    while True:
        i = s.find('<ace-patterns', i)
        if i < 0:
            return
        j = s.find('>', i, i + 400)
        if j < 0:
            i += 13
            continue
        k = s.find('</ace-patterns', j)
        yield s[i:j], s[j + 1:k if k >= 0 else len(s)]
        i = j + 1 if k < 0 else k + 14


def delivered_text(s):
    """a delivered lesson text: a block whose header carries shown="""
    return any('shown=' in h for h, _ in _blocks(s[:CAP]))


def lesson_entries(s):
    """[(id, text)] of the lesson blocks in a delivered text (the text stays inside the process); linear"""
    out = []
    for _, body in _blocks(s[:CAP]):
        for line in body.split('\n'):
            x = line.lstrip()
            if not x.startswith('-'):
                continue
            x = x[1:].lstrip()
            if len(x) >= 36 and _UUID.match(x[:36]):
                out.append((x[:36], x[36:]))
    return out


def read_transcript(path):
    """{sid, sub, agent, project, cwd, calls: [...], lessons: [(t, [(id, text)])], skipped} or None when unreadable"""
    sub = os.sep + 'subagents' + os.sep in path
    agent = re.sub(r'^agent-|\.jsonl$', '', os.path.basename(path)) if sub else None
    proj = os.path.basename(os.path.dirname(os.path.dirname(os.path.dirname(path))) if sub else os.path.dirname(path))
    sid = os.path.basename(os.path.dirname(os.path.dirname(path))) if sub else os.path.basename(path)[:-6]
    d = {'sid': sid, 'sub': sub, 'agent': agent, 'project': proj, 'cwd': None, 'calls': [], 'lessons': [], 'skipped': 0}
    open_ = {}
    try:
        fh = open(path, encoding='utf-8', errors='replace')
    except OSError:
        return None
    with fh:
        try:
            for line in fh:
                if len(line) > LINE_MAX:
                    d['skipped'] += 1
                    continue
                try:
                    if _line(d, line, open_):
                        return d
                except (ValueError, TypeError, AttributeError, KeyError, RecursionError):
                    d['skipped'] += 1
        except OSError:
            return None
    return d


def _line(d, line, open_):
    """one transcript line; True = a test run (stop reading)"""
    if d['cwd'] is None and '"cwd"' in line:
        m = re.search(r'"cwd":\s*"([^"\\]{0,4096})"', line)
        if m:
            d['cwd'] = m.group(1)
            if TEST_DIRS.match(d['cwd']):
                d['test_run'] = True
                return True
    has_l = '<ace-patterns' in line
    if not has_l and '"tool_use' not in line and '"tool_result' not in line:
        return False
    if line.startswith('{"type":"api-request'):
        return False
    try:
        j = json.loads(line)
    except ValueError:
        d['skipped'] += 1
        return False
    if not isinstance(j, dict):
        d['skipped'] += 1
        return False
    t = P(j.get('timestamp'))
    typ = j.get('type')
    if has_l and t is not None:
        txt = ''
        a = j.get('attachment')
        if typ == 'attachment':
            if not isinstance(a, dict):
                d['skipped'] += 1
            elif str(a.get('type', '')).startswith('hook_'):
                txt = _text(a.get('content')) or str(a.get('stdout') or '')[:CAP]
        elif typ == 'user':
            c = (j.get('message') or {}).get('content') if isinstance(j.get('message'), dict) else None
            txt = (c[:CAP] if isinstance(c, str) else '\n'.join(str(x.get('text', '')) for x in c if isinstance(x, dict) and x.get('type') == 'text')[:CAP]
                   if isinstance(c, list) else '')
            if not delivered_text(txt):
                txt = ''
        if txt:
            e = lesson_entries(txt)
            if e:
                d['lessons'].append((t, e))
    if typ not in ('assistant', 'user'):
        return False
    msg = j.get('message') if isinstance(j.get('message'), dict) else {}
    c = msg.get('content')
    for x in c if isinstance(c, list) else []:
        if not isinstance(x, dict):
            continue
        if x.get('type') == 'tool_use' and isinstance(x.get('id'), str):
            inp = x.get('input') if isinstance(x.get('input'), dict) else {}
            open_[x['id']] = {'id': x['id'], 'tool': str(x.get('name'))[:200], 't': t,
                              'input': {k: v[:CAP] for k, v in inp.items() if k in ('command', 'file_path', 'notebook_path', 'path', 'pattern', 'glob') and isinstance(v, str)}}
        elif x.get('type') == 'tool_result':
            k = x.get('tool_use_id')
            if not isinstance(k, str):
                d['skipped'] += 1
                continue
            if k not in open_:
                continue
            call = open_.pop(k)
            pd = j.get('permissionDecision') if isinstance(j.get('permissionDecision'), dict) else {}
            call['refused'] = j.get('toolDenialKind') is not None or pd.get('decision') == 'reject'
            call['is_error'] = x.get('is_error') is True
            call['res'] = _slim(j.get('toolUseResult'))
            if _maybe_not_ok(call):
                call['result'] = _text(x.get('content'))
            else:
                call['input'], call['res'] = None, None  # ok by the rule: nothing kept
            d['calls'].append(call)
    return False


# ---------------- the plugin's own step status (lib/trace.ts stepStatus), ported ----------------
BENIGN_EXIT1 = ('grep', 'egrep', 'fgrep', 'rg', 'diff', 'cmp', 'test', '[', '[[', 'git diff', 'git grep', 'command -v', 'which', 'type', 'pgrep', 'pidof', 'jq')
_EXIT_TEXT = re.compile(r'Exit code ([0-9]+)')  # ASCII digits only, as \d of the TypeScript pattern


_JS_WS = '\t\n\v\f\r \xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'  # JavaScript's StrWhiteSpaceChar


def _js_number(v):
    """JavaScript Number(v) for the shapes a result field takes (bool, number, string, list); None = NaN"""
    if isinstance(v, bool):
        return int(v)
    if isinstance(v, (int, float)):
        return v if v == v and v not in (float('inf'), float('-inf')) else None
    if isinstance(v, str):
        x = v.strip(_JS_WS)
        if any(ch.isspace() for ch in x):  # Python's float() also strips \x1c-\x1f and \x85; Number() does not
            return None
        if not x:
            return 0
        if not x.isascii() or '_' in x:  # Python's float() takes other scripts' digits and '1_0'; Number() does not
            return None
        try:
            f = float(int(x, 0)) if x[:2].lower() in ('0x', '0o', '0b') else float(x)
        except ValueError:
            return None
        return f if f == f and f not in (float('inf'), float('-inf')) else None
    if isinstance(v, list):  # Number(String(list)): [] and [null] are '' = 0, [x] is Number(String(x)), a bool or object inside is NaN
        if len(v) > 1:
            return None
        x = v[0] if v else None
        return 0 if x is None else None if isinstance(x, (bool, dict)) else _js_number(x)
    return None


def _js_truthy(v):
    return not (v is None or v is False or v == 0 and not isinstance(v, (list, dict)) or v == '' or (isinstance(v, float) and v != v))


def exit_code(res, text=None):
    """the known exit code (structured, or the 'Exit code N' text at the start), else None; returnCodeInterpretation counts as 0"""
    if isinstance(text, str):
        m = _EXIT_TEXT.match(text)
        if m:
            return int(m.group(1))
    if isinstance(res, str):
        m = _EXIT_TEXT.match(res)
        return int(m.group(1)) if m else None
    if not isinstance(res, dict):
        return None
    if _js_truthy(res.get('returnCodeInterpretation')):
        return 0
    for k in ('exit_code', 'exitCode'):
        if res.get(k) is not None:
            c = _js_number(res[k])
            if c is not None:
                return int(c)  # Math.trunc
    for k in ('error', 'content'):
        if isinstance(res.get(k), str):
            m = _EXIT_TEXT.match(res[k])
            if m:
                return int(m.group(1))
    return None


def step_status(tool, key, res, is_error, text=None, denied=None):
    """'ok' | 'failed' | 'interrupted' | 'denied' by the plugin's rule (recStatus of toolRec); None when a shell exit 1 meets no key (the benign
    list cannot be read). The transcript reader takes refused calls out before (they never reach this)"""
    if denied:  # recStatus: denied before interrupted
        return 'denied'
    if isinstance(res, dict) and res.get('interrupted') is True:
        return 'interrupted'
    if tool == 'Bash':
        c = exit_code(res, text if is_error else None)
        if c is not None:
            if c == 0:
                return 'ok'
            if c != 1:
                return 'failed'
            if not isinstance(key, str) or not key.startswith('Bash:'):
                return None
            fam = key[5:].split('#', 1)[0]
            return 'ok' if any(fam == b or fam.startswith(b + ' ') for b in BENIGN_EXIT1) else 'failed'
    return 'failed' if is_error or (isinstance(res, dict) and _js_truthy(res.get('error'))) else 'ok'


def _slim(r):
    """the fields of a structured result that the status reads (strings cut to 64 KiB)"""
    if isinstance(r, str):
        return r[:CAP]
    if isinstance(r, list):
        return []
    if isinstance(r, dict):  # any value of the code fields (a truthy object is exit 0, Number([0]) is 0); content only as a string (the only form read)
        return {k: (v[:CAP] if isinstance(v, str) else v) for k, v in r.items()
                if k in ('interrupted', 'returnCodeInterpretation', 'exit_code', 'exitCode', 'error') or k == 'content' and isinstance(v, str)}
    return None


def _maybe_not_ok(call):
    r = call.get('res')
    if call.get('is_error'):
        return True
    if isinstance(r, str):
        return bool(_EXIT_TEXT.match(r))
    return isinstance(r, dict) and any(k in r for k in ('interrupted', 'exit_code', 'exitCode', 'error', 'content'))


# ---------------- causes (kind A) and the stock cache ----------------
def _rx(p):
    fl = 0
    for ch in (p.get('flags') or ''):
        fl |= {'i': re.I, 'm': re.M, 's': re.S}.get(ch, 0)
    return re.compile(p['re'], fl)


def load_causes(path):
    out = []
    with open(path, encoding='utf-8') as fh:
        for c in json.load(fh):
            out.append({'id': str(c['id']), 'tool': c.get('tool') or 'Bash', 'use': _rx(c['use']), 'err': _rx(c['err']),
                        'fit': [_rx(c['fit'][0]), _rx(c['fit'][1])]})
    return out


def _arg(inp):
    return ' '.join(v for v in (inp.get(k) for k in ('command', 'file_path', 'path', 'pattern', 'glob')) if isinstance(v, str))[:CAP]


def cause_of(call, causes):
    """the first cause the failed call makes: its call pattern, its own error line in the result, and that line not merely in the command"""
    arg, res = _arg(call['input'] or {}), (call.get('result') or '')[:CAP]
    for c in causes:
        if c['tool'] != 'any' and call['tool'] != c['tool']:
            continue
        if not c['use'].search(arg):
            continue
        m = c['err'].search(res)
        if m and m.group(0) not in arg:
            return c
    return None


def fits(c, text):
    text = text[:CAP]
    return bool(c['fit'][0].search(text) and c['fit'][1].search(text))


# ---------------- the program word of a step key ----------------
# ordinary English words that are also programs: a lesson "naming" them says nothing (closed list)
COMMON_PROGRAMS = frozenset((
    'make', 'go', 'read', 'test', 'time', 'find', 'cat', 'sort', 'head', 'tail', 'cut', 'more', 'less', 'kill', 'date', 'env', 'set', 'file',
    'diff', 'ls', 'cp', 'mv', 'rm', 'cd', 'echo', 'open', 'which', 'type', 'true', 'false', 'yes', 'wait', 'join', 'paste', 'split', 'look',
    'watch', 'top', 'man', 'tee', 'touch', 'comm', 'expand', 'fold', 'link', 'unlink', 'nice', 'sleep', 'stat', 'say', 'run', 'list', 'show',
    'help', 'info', 'mail', 'print', 'printf', 'history', 'export', 'source', 'exec', 'eval', 'let', 'local', 'trap', 'shift', 'jobs', 'who',
    'install', 'patch', 'script', 'units', 'view', 'write', 'base', 'start', 'stop', 'tr', 'od', 'du', 'df', 'ps', 'id', 'su'))


def _program(key):
    k = key[5:] if key.startswith('Bash:') else key
    return re.split(r'[\s#]', k, maxsplit=1)[0]


def program_testable(key):
    """only shell keys; the program word at least 3 characters and not an ordinary word"""
    if not isinstance(key, str) or not key.startswith('Bash:'):
        return False
    w = _program(key)
    return len(w) >= 3 and w.lower() not in COMMON_PROGRAMS


_SEP = re.compile(r'[\s;&|()<>]+')


def names_program(key, text):
    """the program word stands as a command-like token: the first token of a line (after a list mark, '$ ' or '> '), a token after '$ ',
    or a token inside a code span; never inside a word (digital, git-lfs) or in prose"""
    w = _program(key)
    if not w:
        return False
    text = text[:CAP]
    for line in text.split('\n'):
        x = line.strip()
        while x[:2] in ('- ', '* ', '$ ', '> '):
            x = x[2:].lstrip()
        if x.split(' ', 1)[0] == w:
            return True
    i = 0
    while True:
        i = text.find('$ ' + w, i)
        if i < 0:
            break
        tail = text[i + 2 + len(w):i + 3 + len(w)]
        if tail == '' or tail in ' \t\n;&|`':
            return True
        i += 2
    parts = text.split('`')
    for span in parts[1::2]:
        if len(span) <= 400 and w in _SEP.split(span):
            return True
    return False


# ---------------- kind II: repeated failed steps ----------------
def stations(rows, transcript_dirs, start, end=None, excludes=(), causes=None, stock=None, keyer=None, versions=None, now=None,
             grace_minutes=60, newer_than=None):
    s, e = P(start), P(end) if end else None
    xs = [(P(a), P(b)) for a, b in excludes]
    inwin = lambda t: t is not None and s <= t and (e is None or t < e) and not any(a <= t < b for a, b in xs)  # noqa: E731
    log = Log(rows)
    # kind I
    tasks = []
    read = collections.Counter()
    for tid, p in main_tasks(rows, start, end, excludes, grace_minutes).items():
        tasks.append({'id': tid, 't': iso(p['first_t']), 'group': p['group'], 'version': version_at(p['first_t'], versions),
                      'station': task_station(p, log, read), 'interim': p['interim'],
                      'fate': any('fate' in r for _, r in p['searches_t'])})
    # kind II
    seen_ids, files = set(), transcript_files(transcript_dirs, newer_than)
    trs = []
    for f in files:
        d = read_transcript(f)
        if d is None:
            read['transcripts_unreadable'] += 1
            continue
        read['lines_skipped'] += d['skipped']
        if d.get('test_run'):
            read['sessions_left_out_test_runs'] += 1
            continue
        d['calls'] = [c for c in d['calls'] if c['id'] not in seen_ids]  # a call in several files counts once, in the oldest
        seen_ids.update(c['id'] for c in d['calls'])
        trs.append(d)
        read['transcripts'] += 1
        read['tool_calls_in_files'] += len(d['calls'])
    for d in trs:  # lessons in time order, once; each lesson text is tested once per program word / cause (_first_hit)
        d['lessons'].sort(key=lambda x: x[0])
        d['_lt'], d['_hit'] = [x[0] for x in d['lessons']], {}
    read['sessions'] = len({d['sid'] for d in trs if not d['sub']})
    read['sub_agents'] = sum(1 for d in trs if d['sub'])
    fails, never = [], []
    for d in trs:
        for c in d['calls']:
            if c['t'] is None:
                continue
            if c['refused']:
                read['refused_all_times'] += 1
                if inwin(c['t']):
                    read['refused'] += 1
                continue
            if inwin(c['t']):
                read['tool_calls_in_window'] += 1
            if c['is_error'] and _NEVER_RAN.match(c.get('result') or ''):  # never ran: no failed step, no repeat walk
                if inwin(c['t']):
                    read['calls_that_never_ran'] += 1
                    never.append({'id': c['id'], 'kind': 'B', 't': iso(c['t']), 'version': version_at(c['t'], versions),
                                  'group': SUBAGENT if d['sub'] else NOT_LINKED, 'station': NEVER_RAN})
                continue
            if c['input'] is not None:
                fails.append((d, c))  # may not be ok: the status decides below
    keys = keyer([{'tool': c['tool'], 'input': {'command': (c['input'] or {}).get('command')} if c['tool'] == 'Bash' else {}} for _, c in fails]) if (keyer and fails) else [None] * len(fails)
    undecided, kept = [], []
    for (d, c), k in zip(fails, keys):
        c['key'] = k if isinstance(k, str) and k else None
        c['status'] = step_status(c['tool'], c['key'], c.get('res'), c['is_error'], c.get('result'))
        if c['status'] == 'failed':
            kept.append((d, c))
        elif c['status'] is None:
            undecided.append((d, c))
        elif inwin(c['t']):
            read['interrupted' if c['status'] == 'interrupted' else 'benign_or_ok_by_status' if c['is_error'] else 'ok_by_status'] += 1
    fails = kept
    for d, c in fails + undecided:
        k = cause_of(c, causes) if causes else None
        c['cause'] = k['id'] if k else None
        c['_cause'] = k
        if c['cause']:
            c['key'] = None
    # one ordered walk per (project, cause / key): earlier occurrences in OTHER sessions, any of them sent, earlier ones in the same session
    occ = collections.defaultdict(list)
    for d, c in fails:
        m = ('A:' + c['cause']) if c['cause'] else ('B:' + c['key']) if c.get('key') else None
        if m:
            occ[(d['project'], m)].append((c['t'], d, c))
    for lst in occ.values():
        lst.sort(key=lambda x: x[0])
        by, sent_by, tot, tot_sent = collections.Counter(), collections.Counter(), 0, 0
        i = 0
        while i < len(lst):  # calls at the same instant do not see each other
            j = i
            while j < len(lst) and lst[j][0] == lst[i][0]:
                j += 1
            for t2, d2, c2 in lst[i:j]:
                c2['_other'] = tot - by[d2['sid']] > 0
                c2['_other_sent'] = tot_sent - sent_by[d2['sid']] > 0
                c2['_same'] = by[d2['sid']] > 0
            for t2, d2, c2 in lst[i:j]:
                ok = log.sent(d2['sid'], None if d2['sub'] else log.task_of(d2['sid'], t2), d2['agent'] if d2['sub'] else None, t2)
                by[d2['sid']] += 1
                tot += 1
                if ok:
                    sent_by[d2['sid']] += 1
                    tot_sent += 1
            i = j
    fitting = collections.defaultdict(set)  # cause -> ids of delivered lesson texts that fit (any transcript)
    if causes:
        for d in trs:
            for _, es in d['lessons']:
                for i_, txt in es:
                    for k in causes:
                        if fits(k, txt):
                            fitting[k['id']].add(i_)
    units = list(never)
    key_failed = bool(keyer) and getattr(keyer, 'failed', False)
    for d, c in undecided:
        if inwin(c['t']):
            read['failed_status_not_determinable'] += 1
            units.append({'id': c['id'], 'kind': 'A' if c['cause'] else 'B', 't': iso(c['t']), 'version': version_at(c['t'], versions),
                          'group': SUBAGENT if d['sub'] else NOT_LINKED, 'station': '7 status_not_determinable'})
    for d, c in fails:
        t = c['t']
        if not inwin(t):
            continue
        read['failed'] += 1
        kind = 'A' if c['cause'] else 'B'
        u = {'id': c['id'], 'kind': kind, 't': iso(t), 'version': version_at(t, versions)}
        units.append(u)
        tid = log.task_of(d['sid'], t)
        main_tid = None if d['sub'] else tid
        grp = SUBAGENT if d['sub'] else NOT_LINKED
        if main_tid:
            ft = [r for _, r in log.by_task.get((d['sid'], main_tid), []) if is_prompt_search(r)]
            grp = group_of(ft[0]) if ft else NOT_LINKED
        u['group'] = grp
        if kind == 'B' and not c.get('key'):
            u['station'] = '7 key_not_logged'
            if key_failed:
                read['key_helper_failed'] += 1
            continue
        if not c.get('_other'):
            u['station'] = SAME_SESSION if c.get('_same') else FIRST
            continue
        if not c.get('_other_sent'):
            u['station'] = NOT_SENT
            continue
        read['repeated_' + kind] += 1
        any_shown = bisect.bisect_left(d['_lt'], t) > 0  # a lesson text delivered before the call
        has_log = bool(log.by_sess.get(d['sid']))

        def end_station(first):
            """first: id -> first time a fitting / naming text of it was delivered (only those before t count)"""
            if not has_log:
                return '7 no_log_for_session'
            if not d['sub'] and main_tid is None:
                return '7 task_not_found_for_call'
            ex, sk = log.end_row(d['sid'], main_tid, d['agent'] if d['sub'] else None, t)
            if ex is None:
                return '7 subagent_not_in_log' if d['sub'] and not sk else '7 learn_skipped' if sk else '7 no_end_row'
            if not isinstance(ex.get('used_ids'), list):
                n = ex.get('used_ids_count')
                if not (num(n) and n == 0):
                    return '7 ids_not_logged'  # used ids not listed: used or not is not known
                used = set()
            else:
                used = {i_ for i_ in ex['used_ids'] if isinstance(i_, str)}
            hit = any(first.get(i_) is not None and first[i_] < t for i_ in used)
            return ('6' if kind == 'A' else 'B6') if hit else ('5' if kind == 'A' else 'B5')

        if kind == 'B':
            if not c['key'].startswith('Bash:'):
                u['station'] = B_NOT_SHELL
                continue
            if not program_testable(c['key']):
                u['station'] = B_COMMON
                continue
            w = _program(c['key'])
            t0, first = _first_hit(d, ('B', w), lambda txt, k_=c['key']: names_program(k_, txt))
            word = re.compile(r'(?<![A-Za-z0-9_-])' + re.escape(w) + r'(?![A-Za-z0-9_-])')
            t1, prose = _first_hit(d, ('Bw', w), lambda txt, r_=word: bool(r_.search(txt[:CAP])))  # the word anywhere: counts for USED lessons only
            both = dict(prose)
            for i_, v in first.items():
                both[i_] = min(v, both.get(i_, v))
            if t0 is not None and t0 < t:
                u['station'] = end_station(both)
                continue
            if t1 is not None and t1 < t and end_station(prose) == 'B6':  # a used lesson names it in prose
                u['station'] = 'B6'
                continue
            late, tmiss, path = log.in_flight(d['sid'], main_tid, t) if has_log and main_tid else (False, False, None)
            if late:
                read['late_by_' + ('logged_times' if path == 'logged' else 'estimate')] += 1
            u['station'] = LATE if late else '7 time_not_logged' if tmiss else B_OTHER if any_shown else B_NONE
            continue
        k = c['_cause']
        t0, first = _first_hit(d, ('A', k['id']), lambda txt, k_=k: fits(k_, txt))
        if t0 is not None and t0 < t:
            u['station'] = end_station(first)
            continue
        cache = (stock or {}).get(k['id'])
        stock_fit = {x['id'] for x in (cache or {}).get('lessons', []) if isinstance(x, dict) and isinstance(x.get('text'), str) and fits(k, x['text'])}
        known = fitting[k['id']] | stock_fit
        if not has_log:
            u['station'] = '7 no_log_for_session'
            continue
        if d['sub']:
            sts, srs = log.searches.get(d['sid'], ([], []))
            srows = list(zip(sts[:bisect.bisect_right(sts, t)], srs))
        else:
            srows = [(u2, r) for u2, r in log.by_task.get((d['sid'], main_tid), []) if u2 <= t and r.get('event') in ('search', 'action_trigger')]
        hit = None
        for u2, r in srows:
            listed, rshown, f = row_ids(r)
            for i_ in sorted(listed & known):
                if f is not None:
                    w = fate_word(f, i_)
                    h = ('4' if w == 'held_seen' else LATE if w == 'held_task_ended' else '7 text_not_logged' if w == 'shown'
                         else '3' if w else None)
                elif i_ in rshown and d['sub'] and r.get('hook') != 'SubagentStart':
                    h = None  # delivered to the main agent, not to this sub-agent: counts as shown earlier in the session for a later row
                elif i_ in rshown:
                    h = '7 text_not_logged'  # this row delivered it by the log; the transcript holds no fitting text before the call
                else:
                    h = '4' if log.shown_before(d['sid'], i_, u2) else '3'
                hit = hit or h
        if hit:
            u['station'] = hit
            continue
        sp = log.project.get(d['sid'])
        if cache is None or (cache.get('project') is not None and cache.get('project') != sp):  # a stock answer counts for its own server project only
            u['station'] = '7 stock_not_asked'
            continue
        fit_l = [x for x in cache.get('lessons', []) if isinstance(x, dict) and x.get('id') in stock_fit]
        before_t = [x for x in fit_l if P(x.get('created_at')) is not None and P(x['created_at']) < t]
        if not before_t and any(P(x.get('created_at')) is None for x in fit_l):
            u['station'] = '7 time_not_logged'  # a fitting stock lesson without its creation time: 1 or 2 is not known
            continue
        if not before_t:
            u['station'] = '1'
            continue
        late, tmiss, path = log.in_flight(d['sid'], main_tid, t, known) if main_tid else (False, False, None)
        if late:
            read['late_by_' + ('logged_times' if path == 'logged' else 'estimate')] += 1
        u['station'] = LATE if late else '7 time_not_logged' if tmiss else '2'
    read['not_seen_before'] = sum(1 for x in units if x['station'] == FIRST)
    read['repeated_inside_the_same_session_only'] = sum(1 for x in units if x['station'] == SAME_SESSION)
    read['earlier_not_sent'] = sum(1 for x in units if x['station'] == NOT_SENT)
    need = sorted({c['cause'] for d, c in fails if c['cause'] and inwin(c['t'])} - set((stock or {}).keys()))
    if log.bad_times:
        read['times_not_usable'] += log.bad_times
    for k_, v_ in log.action_listed.items():
        read['action_deliveries_' + k_] += v_
    return {'tasks': tasks, 'units': units, 'key_units': key_units(rows, log, inwin, versions, read), 'read': dict(read), 'causes_needing_stock': need}


# ---------------- failed steps from the plugin's own failure keys (failed_keys on task end rows): no transcript, no helper ----------------
_K_HEX = re.compile(r'[0-9a-f]{12}\Z')


def key_units(rows, log, inwin, versions, read):
    """one unit per (key, task or sub-agent run) of the failed_keys entries (the latest end row of the task wins). Equal hash = the same step key
    on this machine (one salt). The unit's time: the entry's t (the latest such step's end, epoch ms), else its row's time (counted apart).
    Stations: first / same session only (an earlier one in the same session, or n > 1 in the task) / earlier not sent / came too late /
    lessons shown before the step / none shown; a hash names no program, so no 'names the program' test"""
    ents = {}
    for t_row, _, r in timed(rows):
        ev, sid = r.get('event'), r.get('session_id')
        if ev not in ('execution', 'learn_skipped', 'trace_sinked') or not isinstance(sid, str):
            continue
        for x in r.get('refused_keys') if isinstance(r.get('refused_keys'), list) else []:
            if isinstance(x, dict) and isinstance(x.get('k'), str) and _K_HEX.match(x['k']) and inwin(epoch_ms(x.get('t')) or t_row):
                read['refused_keys_in_window'] += 1
        if not isinstance(r.get('failed_keys'), list):
            continue
        ag = r.get('agent_id') if isinstance(r.get('agent_id'), str) and r['agent_id'] else None
        tid = r.get('task_session_id') if isinstance(r.get('task_session_id'), str) and r['task_session_id'] else None
        if ag is None and tid is None:
            read['failed_keys_without_task'] += 1
            continue
        for slot, x in enumerate(r['failed_keys']):
            if not (isinstance(x, dict) and isinstance(x.get('k'), str) and _K_HEX.match(x['k'])):
                read['failed_keys_bad_entry'] += 1
                continue
            tt = epoch_ms(x.get('t'))
            if x.get('t') is not None and tt is None:
                read['times_not_usable'] += 1
            proj = r.get('_ace_project') if isinstance(r.get('_ace_project'), str) else '-'  # one salt per data root: group per project
            ents[(proj, x['k'], sid, ag, tid if ag is None else None)] = {'proj': proj, 't': tt or t_row, 'logged': tt is not None, 'sid': sid, 'agent': ag, 'tid': tid,
                                                                    'slot': slot, 'n': x.get('n'), 'k': x['k']}
    by_k = collections.defaultdict(list)
    for e in ents.values():
        by_k[(e['proj'], e['k'])].append(e)
    for lst in by_k.values():  # the same ordered walk as for transcript units; entries of the same instant do not see each other
        lst.sort(key=lambda e: e['t'])
        by, sent_by, tot, tot_sent, i = collections.Counter(), collections.Counter(), 0, 0, 0
        while i < len(lst):
            j = i
            while j < len(lst) and lst[j]['t'] == lst[i]['t']:
                j += 1
            for e in lst[i:j]:
                e['_other'], e['_other_sent'], e['_same'] = tot - by[e['sid']] > 0, tot_sent - sent_by[e['sid']] > 0, by[e['sid']] > 0
            for e in lst[i:j]:
                by[e['sid']] += 1
                tot += 1
                if log.sent(e['sid'], None if e['agent'] else e['tid'], e['agent'], e['t']):
                    sent_by[e['sid']] += 1
                    tot_sent += 1
            i = j
    out = []
    for e in sorted(ents.values(), key=lambda e: (e['t'], e['sid'], str(e['tid']), e['slot'])):
        t = e['t']
        if not inwin(t):
            continue
        read['key_units_time_' + ('logged' if e['logged'] else 'from_row')] += 1
        main_tid = None if e['agent'] else e['tid']
        if main_tid:
            ft = [r for _, r in log.by_task.get((e['sid'], main_tid), []) if is_prompt_search(r)]
            grp = group_of(ft[0]) if ft else NOT_LINKED
        else:
            grp = SUBAGENT
        u = {'id': e['tid'] or e['agent'], 'task': e['tid'], 'key_slot': e['slot'], 'kind': 'K', 't': iso(t), 'version': version_at(t, versions), 'group': grp}
        out.append(u)
        if not e['_other']:
            u['station'] = SAME_SESSION if e['_same'] or (num(e['n']) and e['n'] > 1) else FIRST
            continue
        if not e['_other_sent']:
            u['station'] = NOT_SENT
            continue
        if not e['logged']:  # the row's time is the task end: shown / late at that time would take in everything of the task
            u['station'] = K_NO_TIME
            continue
        late, tmiss, path = log.in_flight(e['sid'], main_tid, t) if main_tid else (False, False, None)
        if late:
            u['station'] = LATE
            read['late_by_' + ('logged_times' if path == 'logged' else 'estimate')] += 1
            continue
        if tmiss:
            u['station'] = '7 time_not_logged'
            continue
        if main_tid:
            before = [r for u2, r in log.by_task.get((e['sid'], main_tid), []) if u2 <= t]
        else:
            before = [r for u2, r in log.by_sess.get(e['sid'], []) if u2 <= t and r.get('agent_id') == e['agent']]
        shown = any(r.get('event') in ('search', 'action_trigger') and ((r.get('patterns_injected') or 0) > 0 or row_ids(r)[1]
                                                                          or (r.get('event') == 'action_trigger' and r.get('shown') is True)) for r in before)
        u['station'] = K_SHOWN if shown else B_NONE
    return out


def _first_hit(d, key, test):
    """(earliest time a delivered text passes test, {id: its first such time}) over the transcript's lessons, built once per key (a program
    word or a cause): each lesson id's text is tested once"""
    if key not in d['_hit']:
        first, tested = {}, set()
        for t_, es in d['lessons']:  # time order
            for i_, txt in es:
                if i_ not in tested:
                    tested.add(i_)
                    if test(txt):
                        first[i_] = t_
        d['_hit'][key] = (min(first.values()) if first else None, first)
    return d['_hit'][key]


# ---------------- the timing table ----------------
def _p90(v):
    v = sorted(v)
    return v[max(0, -(-9 * len(v) // 10) - 1)] if v else None


def timing(rows, start, end=None, excludes=(), versions=None):
    """per UTC day and server version: prompt searches and action searches, their search_ms median / p90, how many the plugin gave up on,
    how many the server answered empty by its closed word"""
    s, e = P(start), P(end) if end else None
    xs = [(P(a), P(b)) for a, b in excludes]
    cell = lambda: {'n': 0, 'ms': [], 'gave_up': 0, 'task_ended_first': 0, 'empty': dict.fromkeys(EMPTY_WORDS + ('other',), 0),  # noqa: E731
                    'ms_logged': 0, 'ms_estimate': 0, 'sv': [], 'server_ms_unknown': 0, 'server_ms_degraded': 0}
    tab = collections.defaultdict(lambda: {'prompt': cell(), 'action': cell(), 'late': cell()})
    gave_tasks = collections.defaultdict(set)
    for t, _, r in timed(rows):
        if t < s or (e is not None and t >= e) or any(a <= t < b for a, b in xs):
            continue
        ev = r.get('event')
        key = '%s | %s' % (t.strftime('%Y-%m-%d'), version_at(t, versions))
        late_sub = r.get('late') is True and r.get('hook') == 'SubagentStart'  # a sub-agent's late search (lateInject)
        if is_prompt_search(r):
            c = tab[key]['prompt']
        elif ev == 'error' and r.get('location') == 'mod.search' and (r.get('hook') == 'UserPromptSubmit' or late_sub):
            c = tab[key]['late' if late_sub else 'prompt']
            c['gave_up'] += 1
            if not late_sub:  # since the plugin logs it: the error row's task id (one task can give up more than once)
                if isinstance(r.get('task_session_id'), str) and r['task_session_id']:
                    gave_tasks[key].add(r['task_session_id'])
                else:
                    c['gave_up_without_task_id'] = c.get('gave_up_without_task_id', 0) + 1
            continue
        elif ev == 'action_trigger' and r.get('tool_failed') is not True:
            c = tab[key]['action']
        elif ev == 'search' and late_sub:
            c = tab[key]['late']
        else:
            continue
        c['n'] += 1
        if c is tab[key]['prompt'] and ev == 'search':  # the server's own duration (server 5.15.230+): a finite number 0..600000, no bool; else unknown
            sv = r.get('server_ms')
            if num(sv) and 0 <= sv <= 600000:
                c['sv'].append(sv)
            else:
                c['server_ms_unknown'] += 1
            c['server_ms_degraded'] += r.get('degraded') is True
        a0, a1 = r.get('start_ms'), r.get('arrived_ms')
        if num(a0) and num(a1) and a1 >= a0:  # the logged start to arrival, else the row's search_ms
            c['ms'].append(a1 - a0)
            c['ms_logged'] += 1
        elif num(r.get('search_ms')):
            c['ms'].append(r['search_ms'])
            c['ms_estimate'] += 1
        if r.get('timed_out') is True:
            c['gave_up'] += 1
        if r.get('task_ended') is True:
            c['task_ended_first'] += 1
        er = r.get('empty_reason')
        if er is not None:
            c['empty'][er if isinstance(er, str) and er in EMPTY_WORDS else 'other'] += 1
    out = {}
    for k in sorted(tab):
        out[k] = {}
        tab[k]['prompt']['gave_up_tasks'] = len(gave_tasks[k])
        tab[k]['prompt'].setdefault('gave_up_without_task_id', 0)
        for side, c in tab[k].items():
            ms = c.pop('ms')
            c['with_time'] = len(ms)
            c['median_ms'] = statistics.median(ms) if ms else None
            c['p90_ms'] = _p90(ms) if len(ms) >= 10 else None
            sv = c.pop('sv')
            c['server_ms_n'] = len(sv)
            c['server_ms_median'] = statistics.median(sv) if sv else None
            c['server_ms_p90'] = _p90(sv) if len(sv) >= 10 else None
            out[k][side] = c
    return out


# ---------------- output: counts, shares, closed words, ids of a strict shape ----------------
def table(items, order, cols=('version', 'group')):
    n = len(items)
    rows = {}
    for stn in order:
        xs = sorted((x for x in items if x['station'] == stn), key=lambda x: (x['t'] or '', str(x['id'])))
        if not xs:
            continue
        rows[stn] = {'n': len(xs), 'share': round(len(xs) / n, 4) if n else None, 'examples': [safe_id(x['id']) for x in xs[:3]],
                     'by': {c: dict(collections.Counter(x[c] for x in xs)) for c in cols}}
    for stn in sorted({x['station'] for x in items} - set(order)):
        rows[stn] = {'n': sum(1 for x in items if x['station'] == stn)}
    return rows


_WORD_ID = re.compile(r'[A-Za-z0-9_-]{1,24}\Z')


def interim_end(tasks):
    """main tasks in used / 5 whose end rows are all partial (no full end row in the window): judged while background work was still running"""
    out = {'used': 0, '5': 0, 'by_group': {}}
    for x in tasks:
        if x.get('interim') and x['station'] in ('used', '5'):
            out[x['station']] += 1
            g = out['by_group'].setdefault(x['group'], {'used': 0, '5': 0})
            g[x['station']] += 1
    return out


def result(res, timing_tab):
    by_kind = {}
    for kind, order in (('A', ORDER_A), ('B', ORDER_B)):
        xs = [x for x in res['units'] if x['kind'] == kind]
        if xs or kind == 'B':
            by_kind[kind] = table(xs, order)
    by_kind['K'] = table(res.get('key_units', []), ORDER_K)
    return {'tasks_by_station': table(res['tasks'], ORDER_I), 'units_by_station': by_kind, 'read': res['read'],
            'causes_needing_stock': [c if _WORD_ID.match(c) else WITHHELD for c in res['causes_needing_stock']],
            'interim_end': interim_end(res['tasks']), 'timing': timing_tab, 'main_tasks': len(res['tasks']), 'main_tasks_without_fate': sum(1 for x in res['tasks'] if not x.get('fate'))}


def _lines(title, tab, days):
    tot = sum(v['n'] for v in tab.values())
    out = ['', title + ' (%d units; station | number | share | three example ids | by server version | by group)' % tot]
    if title.startswith(REPEAT_TITLE):
        out.append(REPEAT_NOTE)
    for stn, v in tab.items():
        name = '%s (%d days)' % (stn, days) if stn == FIRST else stn
        out.append('  %-45s %5d  %6s  %s  | %s | %s' % (name, v['n'], '%.1f%%' % (100 * v['share']) if v.get('share') is not None else '-',
                                                     ' '.join(v.get('examples', [])),
                                                     ', '.join('%s %d' % kv for kv in sorted(v.get('by', {}).get('version', {}).items())),
                                                     ', '.join('%s %d' % kv for kv in sorted(v.get('by', {}).get('group', {}).items()))))
    return out


def _pct(a, b):
    return '(n/a)' if not b else '(n < 20)' if b < 20 else '(%.1f%%)' % (100.0 * a / b)


def render(out, header, days=30):
    lines = ['[ACE stations] ' + header,
             'Each unit gets one station: the first that applies; 7 = a needed fact is not in the logs (closed reason). Counts only: no causal claim.']
    if out['read'].get('learn_skips_without_the_new_fields'):
        lines.append('learn-skipped main tasks from rows without shown_n / pointed_n: %d' % out['read']['learn_skips_without_the_new_fields'])
    if not out['read'].get('transcripts'):
        lines.append('no transcripts found for this project')
    if out['read'].get('key_helper_failed'):
        lines.append('key helper failed: %d units without a key' % out['read']['key_helper_failed'])
    nd = out['read'].get('failed_status_not_determinable', 0)
    if nd:
        lines.append('shell failures with exit code 1: not determinable %s (%d units, station 7 status_not_determinable); this is not "no failures"' % (
            'without the key helper' if not (out.get('window') or {}).get('key') else 'where the key helper gave no key', nd))
    nf = out.get('main_tasks_without_fate', 0)
    if nf:
        lines.append("lesson flow of main tasks: needs rows of a plugin version that logs the lessons' fate (field fate on the prompt search row); "
                     'main tasks from older rows: %d of %d' % (nf, out['main_tasks']))
    lines += _lines('Main tasks by station (the task\'s own prompt searches)', out['tasks_by_station'], days)
    tb = out['tasks_by_station']
    n_all = sum(v['n'] for v in tb.values())
    ie = out['interim_end']
    lines.append('  judged at an interim end (background work still running): used %d, shown not used %d' % (ie['used'], ie['5']))
    lines += ['    %s: used %d, shown not used %d' % (g, v['used'], v['5']) for g, v in sorted(ie['by_group'].items())]
    x5 = tb.get('5', {}).get('n', 0)
    lines.append('  shown but not used: %d of %d tasks; without those judged at an interim end: %d' % (x5, n_all, x5 - ie['5']))
    n7 = sum(v['n'] for k, v in tb.items() if k.startswith('7'))
    n_can = n_all - tb.get(NOTHING, {}).get('n', 0)
    lines.append("  short answer: pointed to / not pointed to are learn skips (no learn ran): never counted as used or as 5; 'pointed to' is the "
                 "plugin's token test on the answer's words")
    lines.append('  not determinable (7): %d of %d main tasks %s; of the %d that could have said something (all but %s): %d %s' % (
        n7, n_all, _pct(n7, n_all), n_can, NOTHING, n7, _pct(n7, n_can)))
    for kind, tab in out['units_by_station'].items():
        name = REPEAT_TITLE + ("the plugin's own failure keys (failed_keys on task end rows, every tool; equal hash = the same step key on this machine; keys of different data roots never match; grouped per project; "
                "a hash cannot be turned back into a program word, so no 'names the program' test here)") if kind == 'K' else \
            REPEAT_TITLE + 'kind A (hand-made causes)' if kind == 'A' else REPEAT_TITLE + 'kind B (the plugin\'s step key; %s, %s and %s together = no lesson about this key was shown or returned; %s and %s apart)' % (LATE, B_OTHER, B_NONE, B_COMMON, B_NOT_SHELL)
        lines += _lines(name, tab, days)
    r = out['read']
    lines += ['', 'Read: ' + ', '.join('%s %d' % kv for kv in sorted(r.items()))]
    if out['causes_needing_stock']:
        lines.append('Causes with mistakes in the window and no stock answer: %d' % len(out['causes_needing_stock']))
    lines += ['', 'Timing (per UTC day | server version): prompt, action and sub-agent late searches, ms median / p90 (p90 from 10 values; the logged '
              'start to arrival where the row has it, else search_ms), gave up, server empty by word']
    for k, v in out['timing'].items():
        for side in ('prompt', 'action', 'late'):
            c = v.get(side)
            if not c or (not c['n'] and not c['gave_up']):
                continue
            lines.append('  %s %-6s n %d (with time %d: logged %d, search_ms %d) median %s p90 %s gave up %d%s%s empty %s' % (
                k, side, c['n'], c['with_time'], c.get('ms_logged', 0), c.get('ms_estimate', 0), c['median_ms'], c['p90_ms'], c['gave_up'],
                ' (tasks %d, rows without a task id %d)' % (c.get('gave_up_tasks', 0), c.get('gave_up_without_task_id', 0)) if side == 'prompt' and c['gave_up'] else '',
                ' task ended first %d' % c['task_ended_first'] if side == 'action' else '',
                ', '.join('%s %d' % kv for kv in c['empty'].items() if kv[1]) or 'none'))
            if side == 'prompt':
                lines.append('  %s prompt server_ms (the server\'s own duration): %s, unknown (none in the row) %d, degraded %d' % (
                    k, 'n %d median %s p90 %s' % (c['server_ms_n'], c['server_ms_median'], c['server_ms_p90']) if c['server_ms_n'] else 'unknown, no number',
                    c['server_ms_unknown'], c['server_ms_degraded']))
    return '\n'.join(lines) + '\n'


def key_helper_keyer(key_helper):
    """the step key from a local helper program (one JSON line {tool, input} in, one JSON string or null out per call); any failure: no keys,
    and keyer.failed is set (reported as 'key helper failed')"""
    import subprocess

    def keyer(items):
        try:
            p = subprocess.run([key_helper], input=''.join(json.dumps(x) + '\n' for x in items), capture_output=True, text=True, timeout=600)
            ks = [json.loads(x) for x in p.stdout.splitlines()] if p.returncode == 0 else []
        except Exception:  # noqa: BLE001  any failure of the local helper: no keys
            ks = []
        if len(ks) != len(items):
            keyer.failed = True
            return [None] * len(items)
        return ks
    keyer.failed = False
    return keyer
