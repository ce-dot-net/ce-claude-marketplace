"""--mode stations of the insights analyzer: for every main task of the window and for every failed step that repeats an earlier
mistake, the ONE station where the lesson flow got stuck (the first that applies in the order below; 7 with a closed reason when a fact
is missing). Reads the local relevance log and, read-only, local transcripts; prints and writes counts, closed words, timestamps,
server versions and ids only: never a prompt, command, error or lesson text.

Optional local additions (none ships with the plugin): --causes (hand-made causes: call / error / two fit patterns), --stock-cache
(lessons of the stock, fetched by a separate local script), --key-helper (a local program that prints the plugin's step key per call).
Without them only the log and the transcripts are read: no network, no process."""
import collections
import datetime
import json
import os
import re
import statistics

# ---------------- the task rule (moved here from the model-free measuring tool): a main task = a task_session_id whose FIRST prompt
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
            'task_not_found_for_call', 'transcript_unreadable', 'key_not_logged', 'time_not_logged', 'text_not_logged')
LATE = 'came too late'
ORDER_I = ('server returned nothing', '3', '4', LATE, '5', 'used') + tuple('7 ' + r for r in REASONS7)
ORDER_A = ('first time', 'earlier occurrence not sent', '1', '2', '3', '4', LATE, '5', '6') + tuple('7 ' + r for r in REASONS7)
B_NAMES, B_OTHER, B_NONE = 'a lesson naming the program was shown before the call', 'lessons were shown, none names the program', 'no lessons shown before the call'
ORDER_B = ('first time', 'earlier occurrence not sent', 'B5', 'B6', LATE, B_OTHER, B_NONE) + tuple('7 ' + r for r in REASONS7)
TEST_DIRS = re.compile(r'^/(private/)?(var|tmp)(/|$)')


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


def _malformed(r):
    if any(r.get(k) is not None and not isinstance(r[k], str) for k in ('task_session_id', 'session_id')):
        return True
    if any(r.get(k) is not None and not isinstance(r[k], list) for k in _LISTS):
        return True
    return any(r.get(k) is not None and not num(r[k]) for k in _NUM)


def group_of(row):
    o = row.get('searched_origin') or row.get('origin')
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
    out = {}
    for tid in tasks:
        kinds, execs = collections.defaultdict(list), []
        for t, r in by[tid]:
            ev = r.get('event')
            if ev == 'execution' and is_main(r):
                execs.append(r)
                kinds[CLASSES[1] if r.get('partial') else CLASSES[0]].append(r)
            elif ev in _KIND_EVENT and is_main(r):
                kinds[_KIND_EVENT[ev]].append(r)
        cls = next((c for c in CLASSES if c in kinds), CLASSES[-1])
        full, part = [x for x in execs if not x.get('partial')], [x for x in execs if x.get('partial')]
        last = full[-1] if cls == CLASSES[0] else part[-1] if cls == CLASSES[1] else None
        st = [(t, r) for t, r in by[tid] if is_prompt_search(r)]
        fr = first[tid][1]
        out[tid] = {'sess': fr.get('session_id'), 'group': group_of(fr), 'first': fr, 'first_t': first[tid][0], 'searches_t': st,
                    'shown': any((r.get('patterns_injected') or 0) > 0 for _, r in st), 'cls': cls, 'last': last,
                    'used': last is not None and used_of(last) > 0}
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
_ID = re.compile(r'^[A-Za-z0-9_.:-]{6,80}\Z')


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
def _search_station(r, seen_before, seen_logged):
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
    ret = r.get('patterns_returned')
    top = r.get('top_patterns')
    if not isinstance(top, list) or not seen_logged:
        return '7 ids_not_logged' if seen_before or not isinstance(top, list) else '3'
    ids = [p.get('id') for p in top if isinstance(p, dict) and isinstance(p.get('id'), str)]
    if not seen_before or any(i not in seen_before for i in ids):
        return '3'
    return '4' if num(ret) and ret <= len(ids) and ids else '7 ids_not_logged'


def task_station(p, session_rows):
    """session_rows: (t, row) of the task's session, time order"""
    sts = [r for _, r in p['searches_t']]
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
    res = []
    for t, r in got:
        earlier = [x for u, x in session_rows if u < t and x.get('event') in ('search', 'action_trigger')]
        seen = set().union(*[row_ids(x)[1] for x in earlier]) if earlier else set()
        had = any((x.get('patterns_injected') or 0) > 0 or row_ids(x)[1] for x in earlier)
        logged = all('shown_ids' in x or isinstance(x.get('fate'), dict) for x in earlier if (x.get('patterns_injected') or 0) > 0)
        res.append(_search_station(r, seen if had else set(), logged))
    det = [x for x in res if not x.startswith('7')]
    return min(det, key=ORDER_I.index) if det else res[0]


# ---------------- transcripts ----------------
def project_dir_of(cwd, base=None):
    """~/.claude/projects/<the working folder with every character other than a letter or digit as '-'>"""
    base = base or os.path.expanduser('~/.claude/projects')
    return os.path.join(base, re.sub(r'[^A-Za-z0-9]', '-', cwd))


def transcript_files(dirs, newer_than):
    out = []
    for d in dirs:
        try:
            names = os.listdir(d)
        except OSError:
            continue
        for n in names:
            f = os.path.join(d, n)
            if n.endswith('.jsonl') and os.path.isfile(f):
                out.append(f)
            elif os.path.isdir(os.path.join(f, 'subagents')):
                sd = os.path.join(f, 'subagents')
                out += [os.path.join(sd, g) for g in os.listdir(sd) if g.endswith('.jsonl')]
    res = []
    for f in out:
        try:
            m = os.path.getmtime(f)
        except OSError:
            continue
        if newer_than is None or m >= newer_than:
            res.append((m, f))
    return [f for _, f in sorted(res)]


_ENTRY = re.compile(r'^\s*-\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b(.*)$', re.M)
_BLOCK = re.compile(r'<ace-patterns[a-z-]*\b[^>]*>(.*?)(</ace-patterns[a-z-]*>|$)', re.S)


def _text(c):
    if isinstance(c, str):
        return c
    if isinstance(c, list):
        return '\n'.join(x if isinstance(x, str) else str(x.get('text', '')) if isinstance(x, dict) else '' for x in c)
    return ''


def lesson_entries(s):
    """[(id, text)] of the lesson blocks in a delivered text (the text stays inside the process)"""
    out = []
    for b in _BLOCK.finditer(s):
        out += [(m.group(1), m.group(2)) for m in _ENTRY.finditer(b.group(1))]
    return out


def read_transcript(path):
    """{sid, sub, agent, project, cwd, calls: [...], lessons: [(t, [(id, text)])]} or None when unreadable"""
    sub = os.sep + 'subagents' + os.sep in path
    agent = re.sub(r'^agent-|\.jsonl$', '', os.path.basename(path)) if sub else None
    proj = os.path.basename(os.path.dirname(os.path.dirname(os.path.dirname(path))) if sub else os.path.dirname(path))
    sid = os.path.basename(os.path.dirname(os.path.dirname(path))) if sub else os.path.basename(path)[:-6]
    d = {'sid': sid, 'sub': sub, 'agent': agent, 'project': proj, 'cwd': None, 'calls': [], 'lessons': [], 'path': path}
    open_ = {}
    try:
        fh = open(path, encoding='utf-8', errors='replace')
    except OSError:
        return None
    with fh:
        for line in fh:
            if d['cwd'] is None and '"cwd"' in line:
                m = re.search(r'"cwd":\s*"((?:[^"\\]|\\.)*)"', line)
                if m:
                    d['cwd'] = m.group(1)
                    if TEST_DIRS.match(d['cwd']):
                        d['test_run'] = True
                        return d
            if '<ace-patterns' not in line and '"tool_use' not in line and '"tool_result' not in line:
                continue
            if line.startswith('{"type":"api-request'):
                continue
            try:
                j = json.loads(line)
            except ValueError:
                continue
            if not isinstance(j, dict):
                continue
            t = P(j.get('timestamp'))
            typ = j.get('type')
            if '<ace-patterns' in line and t is not None:
                txt = ''
                if typ == 'attachment' and str((j.get('attachment') or {}).get('type', '')).startswith('hook_'):
                    a = j['attachment']
                    txt = _text(a.get('content')) or str(a.get('stdout') or '')
                elif typ == 'user':
                    c = (j.get('message') or {}).get('content')
                    txt = c if isinstance(c, str) else '\n'.join(x.get('text', '') for x in c if isinstance(x, dict) and x.get('type') == 'text') if isinstance(c, list) else ''
                    if not re.search(r'<ace-patterns[a-z-]*[^>]*shown=', txt):
                        txt = ''
                if txt:
                    e = lesson_entries(txt)
                    if e:
                        d['lessons'].append((t, e))
            if typ not in ('assistant', 'user'):
                continue
            c = (j.get('message') or {}).get('content')
            for x in c if isinstance(c, list) else []:
                if not isinstance(x, dict):
                    continue
                if x.get('type') == 'tool_use' and isinstance(x.get('id'), str):
                    open_[x['id']] = {'id': x['id'], 'tool': str(x.get('name')), 'input': x.get('input') if isinstance(x.get('input'), dict) else {}, 't': t}
                elif x.get('type') == 'tool_result' and x.get('tool_use_id') in open_:
                    call = open_.pop(x['tool_use_id'])
                    pd = j.get('permissionDecision') if isinstance(j.get('permissionDecision'), dict) else {}
                    call['refused'] = j.get('toolDenialKind') is not None or pd.get('decision') == 'reject'
                    call['failed'] = x.get('is_error') is True
                    if call['failed']:
                        call['result'] = _text(x.get('content'))
                    else:
                        call['input'] = None
                    d['calls'].append(call)
    return d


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
    return ' '.join(v for v in (inp.get(k) for k in ('command', 'file_path', 'path', 'pattern', 'glob')) if isinstance(v, str))


def cause_of(call, causes):
    """the first cause the failed call makes: its call pattern, its own error line in the result, and that line not merely in the command"""
    arg, res = _arg(call['input'] or {}), call.get('result') or ''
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
    return bool(c['fit'][0].search(text) and c['fit'][1].search(text))


# ---------------- the log by session ----------------
class Log:
    def __init__(self, rows):
        self.by_sess = collections.defaultdict(list)
        for t, _, r in timed(rows):
            if r.get('session_id'):
                self.by_sess[r['session_id']].append((t, r))

    def task_of(self, sid, t):
        """the main task of the session that the call at t lies in: the latest task whose first main row lies at or before t"""
        starts = {}
        for u, r in self.by_sess.get(sid, []):
            tid = r.get('task_session_id')
            if tid and is_main(r) and r.get('event') in ('search', 'search_skipped') and r.get('hook') == 'UserPromptSubmit':
                starts.setdefault(tid, u)
        best = [(u, tid) for tid, u in starts.items() if u <= t]
        return max(best)[1] if best else None

    def task_rows(self, sid, tid):
        return [(u, r) for u, r in self.by_sess.get(sid, []) if r.get('task_session_id') == tid]

    def end_row(self, sid, tid=None, agent=None):
        """(execution row or None, skipped): main = the task's last main execution; sub-agent = the SubagentStop execution of its agent id"""
        rs = self.by_sess.get(sid, [])
        if agent is not None:
            ex = [r for _, r in rs if r.get('event') == 'execution' and r.get('agent_id') == agent]
            sk = any(r.get('event') == 'learn_skipped' and r.get('agent_id') == agent for _, r in rs)
        else:
            ex = [r for _, r in rs if r.get('event') == 'execution' and is_main(r) and r.get('task_session_id') == tid]
            sk = any(r.get('event') == 'learn_skipped' and is_main(r) and r.get('task_session_id') == tid for _, r in rs)
        return (ex[-1] if ex else None), sk

    def sent(self, sid, tid=None, agent=None):
        """'sent' = an execution row with learning_sent not false, or a trace_sinked row without error, of the task (main) / of the agent id"""
        for _, r in self.by_sess.get(sid, []):
            mine = r.get('agent_id') == agent if agent is not None else (r.get('task_session_id') == tid and is_main(r))
            if not mine or tid is None and agent is None:
                continue
            if r.get('event') == 'execution' and r.get('learning_sent') is not False:
                return True
            if r.get('event') == 'trace_sinked' and r.get('error') is None:
                return True
        return False

    def in_flight(self, sid, t):
        """(late, time missing): an action search of the session that started before the step and answered (or gave up) after it"""
        missing = False
        for u, r in self.by_sess.get(sid, []):
            if r.get('event') != 'action_trigger' or u <= t:
                continue
            ms = r.get('search_ms')
            if not num(ms):
                if (u - t).total_seconds() <= 60:
                    missing = True
                continue
            if u - datetime.timedelta(milliseconds=ms) <= t and (r.get('timed_out') is True or r.get('task_ended') is True or r.get('shown') is True):
                return True, False
        return False, missing


# ---------------- kind II: repeated failed steps ----------------
def _program(key):
    k = key[5:] if key.startswith('Bash:') else key
    return re.split(r'[\s#]', k, maxsplit=1)[0]


def _names(word, text):
    return bool(word) and re.search(r'(?<![A-Za-z0-9_])%s(?![A-Za-z0-9_])' % re.escape(word), text, re.I) is not None


def stations(rows, transcript_dirs, start, end=None, excludes=(), causes=None, stock=None, keyer=None, versions=None, now=None,
             grace_minutes=60, newer_than=None):
    s, e = P(start), P(end) if end else None
    xs = [(P(a), P(b)) for a, b in excludes]
    inwin = lambda t: t is not None and s <= t and (e is None or t < e) and not any(a <= t < b for a, b in xs)  # noqa: E731
    log = Log(rows)
    # kind I
    tasks = []
    for tid, p in main_tasks(rows, start, end, excludes, grace_minutes).items():
        tasks.append({'id': tid, 't': iso(p['first_t']), 'group': p['group'], 'version': version_at(p['first_t'], versions),
                      'station': task_station(p, log.by_sess.get(p['sess'], []))})
    # kind II
    read = collections.Counter()
    seen_ids, files = set(), transcript_files(transcript_dirs, newer_than)
    trs = []
    for f in files:
        d = read_transcript(f)
        if d is None:
            read['transcripts_unreadable'] += 1
            continue
        if d.get('test_run'):
            read['sessions_left_out_test_runs'] += 1
            continue
        d['calls'] = [c for c in d['calls'] if c['id'] not in seen_ids]  # a call in several files counts once, in the oldest
        seen_ids.update(c['id'] for c in d['calls'])
        trs.append(d)
        read['transcripts'] += 1
        read['tool_calls_in_files'] += len(d['calls'])
    read['sessions'] = len({d['sid'] for d in trs if not d['sub']})
    read['sub_agents'] = sum(1 for d in trs if d['sub'])
    fails = []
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
            if c['failed']:
                fails.append((d, c))
    # kind A first, then the step key for the rest
    for d, c in fails:
        k = cause_of(c, causes) if causes else None
        c['cause'] = k['id'] if k else None
        c['_cause'] = k
    rest = [(d, c) for d, c in fails if c['cause'] is None]
    keys = keyer([{'tool': c['tool'], 'input': {'command': (c['input'] or {}).get('command')} if c['tool'] == 'Bash' else {}} for _, c in rest]) if (keyer and rest) else [None] * len(rest)
    for (d, c), k in zip(rest, keys):
        c['key'] = k if isinstance(k, str) and k else None
    occ = collections.defaultdict(list)  # (project, A:cause / B:key) -> [(t, d, c)]
    for d, c in fails:
        m = ('A:' + c['cause']) if c['cause'] else ('B:' + c['key']) if c.get('key') else None
        if m:
            occ[(d['project'], m)].append((c['t'], d, c))
    fitting = collections.defaultdict(set)  # cause -> ids of delivered lesson texts that fit (any transcript)
    if causes:
        for d in trs:
            for _, es in d['lessons']:
                for i, txt in es:
                    for k in causes:
                        if fits(k, txt):
                            fitting[k['id']].add(i)
    units = []
    for d, c in fails:
        t = c['t']
        if not inwin(t):
            continue
        read['failed'] += 1
        kind = 'A' if c['cause'] else 'B'
        u = {'id': c['id'], 'kind': kind, 't': iso(t), 'version': version_at(t, versions), 'session': d['sid']}
        units.append(u)
        main_tid = None if d['sub'] else log.task_of(d['sid'], t)
        p_tid = main_tid if not d['sub'] else log.task_of(d['sid'], t)
        grp = SUBAGENT if d['sub'] else NOT_LINKED
        if p_tid and not d['sub']:
            ft = [r for _, r in log.task_rows(d['sid'], p_tid) if is_prompt_search(r)]
            grp = group_of(ft[0]) if ft else NOT_LINKED
        u['group'] = grp
        if kind == 'B' and not c.get('key'):
            u['station'] = '7 key_not_logged'
            continue
        m = ('A:' + c['cause']) if kind == 'A' else ('B:' + c['key'])
        earlier = [(t2, d2, c2) for t2, d2, c2 in occ[(d['project'], m)] if t2 < t and d2['sid'] != d['sid']]
        if not earlier:
            u['station'] = 'first time'
            continue
        if not any(log.sent(d2['sid'], None if d2['sub'] else log.task_of(d2['sid'], t2), d2['agent'] if d2['sub'] else None) for t2, d2, _ in earlier):
            u['station'] = 'earlier occurrence not sent'
            continue
        read['repeated_' + kind] += 1
        shown = [(i, txt) for u2, es in d['lessons'] if u2 < t for i, txt in es]
        has_log = bool(log.by_sess.get(d['sid']))

        def end_station(ids):
            if not has_log:
                return '7 no_log_for_session'
            if not d['sub'] and main_tid is None:
                return '7 task_not_found_for_call'
            ex, sk = log.end_row(d['sid'], main_tid, d['agent'] if d['sub'] else None)
            if ex is None:
                return '7 subagent_not_in_log' if d['sub'] and not sk else '7 learn_skipped' if sk else '7 no_end_row'
            used = {i for i in (ex.get('used_ids') or []) if isinstance(i, str)}
            return ('6' if kind == 'A' else 'B6') if used & ids else ('5' if kind == 'A' else 'B5')

        late, tmiss = log.in_flight(d['sid'], t) if has_log else (False, False)
        if kind == 'B':
            w = _program(c['key'])
            named = {i for i, txt in shown if _names(w, txt)}
            u['station'] = (end_station(named) if named else LATE if late else '7 time_not_logged' if tmiss
                            else B_OTHER if shown else B_NONE)
            continue
        k = c['_cause']
        fit_shown = {i for i, txt in shown if fits(k, txt)}
        if fit_shown:
            u['station'] = end_station(fit_shown)
            continue
        cache = (stock or {}).get(k['id'])
        stock_fit = {x['id'] for x in (cache or {}).get('lessons', []) if isinstance(x, dict) and isinstance(x.get('text'), str) and fits(k, x['text'])}
        known = fitting[k['id']] | stock_fit
        if not has_log:
            u['station'] = '7 no_log_for_session'
            continue
        srows = [(u2, r) for u2, r in log.by_sess.get(d['sid'], []) if u2 <= t and r.get('event') in ('search', 'action_trigger')]
        if not d['sub']:
            srows = [(u2, r) for u2, r in srows if r.get('task_session_id') in (main_tid, None)]
        hit = None
        for u2, r in srows:
            listed, _, f = row_ids(r)
            for i in listed & known:
                if f is not None:
                    w = fate_word(f, i)
                    hit = hit or ('4' if w == 'held_seen' else LATE if w in ('held_task_ended', 'shown') else '3' if w else None)
                else:
                    before = set().union(*[row_ids(x)[1] for v, x in log.by_sess.get(d['sid'], []) if v < u2]) if u2 else set()
                    hit = hit or ('4' if i in before or i in row_ids(r)[1] else '3')  # delivered in the session (by the log), not in this transcript
        if hit:
            u['station'] = hit
            continue
        sp = next((r.get('project_id') for _, r in log.by_sess.get(d['sid'], []) if isinstance(r.get('project_id'), str)), None)
        if cache is None or (cache.get('project') is not None and cache.get('project') != sp):  # a stock answer counts for its own server project only
            u['station'] = '7 stock_not_asked'
            continue
        fit_l = [x for x in cache.get('lessons', []) if isinstance(x, dict) and x.get('id') in stock_fit]
        before_t = [x for x in fit_l if P(x.get('created_at')) is not None and P(x['created_at']) < t]
        if not before_t and any(P(x.get('created_at')) is None for x in fit_l):
            u['station'] = '7 time_not_logged'  # a fitting stock lesson without its creation time: 1 or 2 is not known
            continue
        u['station'] = '1' if not before_t else LATE if late else '7 time_not_logged' if tmiss else '2'
    read['first_time'] = sum(1 for x in units if x['station'] == 'first time')
    read['earlier_not_sent'] = sum(1 for x in units if x['station'] == 'earlier occurrence not sent')
    need = sorted({c['cause'] for d, c in fails if c['cause'] and inwin(c['t'])} - set((stock or {}).keys()))
    return {'tasks': tasks, 'units': units, 'read': dict(read), 'causes_needing_stock': need}


# ---------------- the timing table ----------------
def _p90(v):
    v = sorted(v)
    return v[max(0, -(-9 * len(v) // 10) - 1)] if v else None


def timing(rows, start, end=None, excludes=(), versions=None):
    """per UTC day and server version: prompt searches and action searches, their search_ms median / p90, how many the plugin gave up on,
    how many the server answered empty by its closed word"""
    s, e = P(start), P(end) if end else None
    xs = [(P(a), P(b)) for a, b in excludes]
    cell = lambda: {'n': 0, 'ms': [], 'gave_up': 0, 'task_ended_first': 0, 'empty': dict.fromkeys(EMPTY_WORDS + ('other',), 0)}  # noqa: E731
    tab = collections.defaultdict(lambda: {'prompt': cell(), 'action': cell()})
    for t, _, r in timed(rows):
        if t < s or (e is not None and t >= e) or any(a <= t < b for a, b in xs):
            continue
        ev = r.get('event')
        key = '%s | %s' % (t.strftime('%Y-%m-%d'), version_at(t, versions))
        if is_prompt_search(r):
            c = tab[key]['prompt']
        elif ev == 'error' and r.get('hook') == 'UserPromptSubmit' and r.get('location') == 'mod.search':
            tab[key]['prompt']['gave_up'] += 1
            continue
        elif ev == 'action_trigger' and r.get('tool_failed') is not True:
            c = tab[key]['action']
        else:
            continue
        c['n'] += 1
        if num(r.get('search_ms')):
            c['ms'].append(r['search_ms'])
        if r.get('timed_out') is True:
            c['gave_up'] += 1
        if r.get('task_ended') is True:
            c['task_ended_first'] += 1
        er = r.get('empty_reason')
        if er is not None:
            c['empty'][er if er in EMPTY_WORDS else 'other'] += 1
    out = {}
    for k in sorted(tab):
        out[k] = {}
        for side, c in tab[k].items():
            ms = c.pop('ms')
            c['with_time'] = len(ms)
            c['median_ms'] = statistics.median(ms) if ms else None
            c['p90_ms'] = _p90(ms) if len(ms) >= 10 else None
            out[k][side] = c
    return out


# ---------------- output: counts, shares, closed words, ids ----------------
def table(items, order, cols=('version', 'group')):
    n = len(items)
    rows = {}
    for stn in order:
        xs = sorted((x for x in items if x['station'] == stn), key=lambda x: (x['t'] or '', x['id']))
        if not xs:
            continue
        rows[stn] = {'n': len(xs), 'share': round(len(xs) / n, 4) if n else None, 'examples': [x['id'] for x in xs[:3]],
                     'by': {c: dict(collections.Counter(x[c] for x in xs)) for c in cols}}
    other = sorted({x['station'] for x in items} - set(order))
    for stn in other:
        rows[stn] = {'n': sum(1 for x in items if x['station'] == stn)}
    return rows


def result(res, timing_tab):
    by_kind = {}
    for kind, order in (('A', ORDER_A), ('B', ORDER_B)):
        xs = [x for x in res['units'] if x['kind'] == kind]
        if xs or kind == 'B':
            by_kind[kind] = table(xs, order)
    return {'tasks_by_station': table(res['tasks'], ORDER_I), 'units_by_station': by_kind, 'read': res['read'],
            'causes_needing_stock': res['causes_needing_stock'], 'timing': timing_tab, 'main_tasks': len(res['tasks'])}


def _lines(title, tab):
    tot = sum(v['n'] for v in tab.values())
    out = ['', title + ' (%d units; station | number | share | three example ids | by server version | by group)' % tot]
    for stn, v in tab.items():
        out.append('  %-45s %5d  %6s  %s  | %s | %s' % (stn, v['n'], '%.1f%%' % (100 * v['share']) if v.get('share') is not None else '-',
                                                     ' '.join(v.get('examples', [])),
                                                     ', '.join('%s %d' % kv for kv in sorted(v.get('by', {}).get('version', {}).items())),
                                                     ', '.join('%s %d' % kv for kv in sorted(v.get('by', {}).get('group', {}).items()))))
    return out


def render(out, header):
    lines = ['[ACE stations] ' + header,
             'Each unit gets one station: the first that applies; 7 = a needed fact is not in the logs (closed reason). Counts only: no causal claim.']
    lines += _lines('Main tasks by station (the task\'s own prompt searches)', out['tasks_by_station'])
    for kind, tab in out['units_by_station'].items():
        name = 'Repeated mistakes, kind A (hand-made causes)' if kind == 'A' else 'Failed steps, kind B (the plugin\'s step key; %s, %s and %s together = no lesson about this key was shown or returned)' % (LATE, B_OTHER, B_NONE)
        lines += _lines(name, tab)
    r = out['read']
    lines += ['', 'Read: ' + ', '.join('%s %d' % kv for kv in sorted(r.items()))]
    if out['causes_needing_stock']:
        lines.append('Causes with mistakes in the window and no stock answer: %d' % len(out['causes_needing_stock']))
    lines += ['', 'Timing (per UTC day | server version): prompt and action searches, search_ms median / p90 (p90 from 10 values), gave up, server empty by word']
    for k, v in out['timing'].items():
        for side in ('prompt', 'action'):
            c = v[side]
            if not c['n'] and not c['gave_up']:
                continue
            lines.append('  %s %-6s n %d (with time %d) median %s p90 %s gave up %d%s empty %s' % (
                k, side, c['n'], c['with_time'], c['median_ms'], c['p90_ms'], c['gave_up'],
                ' task ended first %d' % c['task_ended_first'] if side == 'action' else '',
                ', '.join('%s %d' % kv for kv in c['empty'].items() if kv[1]) or 'none'))
    return '\n'.join(lines) + '\n'


def key_helper_keyer(key_helper):
    """the step key from a local helper program (one JSON line {tool, input} in, one JSON string or null out per call); any failure: no keys"""
    import subprocess

    def keyer(items):
        try:
            p = subprocess.run([key_helper], input=''.join(json.dumps(x) + '\n' for x in items), capture_output=True, text=True, timeout=600)
            ks = [json.loads(x) for x in p.stdout.splitlines()] if p.returncode == 0 else []
        except (OSError, ValueError, Exception):
            ks = []
        return ks if len(ks) == len(items) else [None] * len(items)
    return keyer
