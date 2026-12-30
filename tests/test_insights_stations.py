"""--mode stations of the insights analyzer: where the lesson flow got stuck, per main task and per repeated failed step.
Made-up log rows and made-up transcripts in a temp folder only; the stock search is a made-up cache; the step key a fake helper."""
import ast
import json
import os
import socket
import subprocess
import sys
import urllib.request
from pathlib import Path

import pytest

UT = Path(__file__).resolve().parents[1] / 'plugins/ace/shared-hooks/utils'
sys.path.insert(0, str(UT))
import ace_insights_analyzer as ai  # noqa: E402
import ace_stations as st  # noqa: E402

M = 'ZZPRIVMARKZZ'  # planted in every free-text field: never in any output
START, END, NOW = '2026-01-01T00:00:00Z', '2026-01-03T00:00:00Z', '2026-01-03T00:00:00Z'


def T(d, h, m=0, s=0):
    return '2026-01-%02dT%02d:%02d:%02d.000Z' % (d, h, m, s)


def U(n):
    return '%08x-0000-4000-8000-%012x' % (n, n)


# ---------------- made-up log rows ----------------
def S(tid, ts, sess, inj=0, ret=None, top=None, shown=None, origin='composer', **kw):
    r = {'event': 'search', 'hook': 'UserPromptSubmit', 'agent_type': 'main', 'timestamp': ts, 'session_id': sess, 'task_session_id': tid,
         'searched_origin': origin, 'patterns_injected': inj, 'patterns_returned': inj if ret is None else ret, 'search_ms': 300,
         'user_prompt': M + ' prompt', 'search_query': M + ' query',
         'top_patterns': [{'id': i} for i in (top or [])], 'shown_ids': list(shown or [])}
    r.update(kw)
    return r


def X(tid, ts, sess, used=(), sent=True, **kw):
    r = {'event': 'execution', 'hook': 'Stop', 'agent_type': 'main', 'timestamp': ts, 'session_id': sess, 'task_session_id': tid,
         'used_ids': list(used), 'used_ids_count': len(used), 'learning_sent': sent}
    r.update(kw)
    return r


def E(event, tid, ts, sess, **kw):
    r = {'event': event, 'timestamp': ts, 'session_id': sess, 'task_session_id': tid}
    r.update(kw)
    return r


def A(ts, sess, ms, **kw):
    r = {'event': 'action_trigger', 'hook': 'PostToolUse', 'timestamp': ts, 'session_id': sess, 'search_ms': ms, 'ok': True}
    r.update(kw)
    return r


# ---------------- made-up transcripts ----------------
class P:
    """one made-up project folder under a made-up ~/.claude/projects"""
    def __init__(self, root, name):
        self.d = Path(root) / name
        self.d.mkdir(parents=True, exist_ok=True)

    def session(self, sid, items, sub=None, cwd='/work/proj', mtime=None):
        f = self.d / (sid + '.jsonl') if sub is None else self.d / sid / 'subagents' / ('agent-%s.jsonl' % sub)
        f.parent.mkdir(parents=True, exist_ok=True)
        lines = [{'type': 'user', 'cwd': cwd, 'sessionId': sid, 'timestamp': items[0][1] if items else T(1, 0),
                  'message': {'role': 'user', 'content': M + ' typed prompt'}}]
        for it in items:
            kind, ts = it[0], it[1]
            if kind == 'call':  # ('call', ts, id, tool, command, error or None, denial, structured result)
                _, _, uid, tool, cmd, err, deny, tur = (it + (None,) * 8)[:8]
                lines.append({'type': 'assistant', 'sessionId': sid, 'timestamp': ts,
                              'message': {'model': 'm', 'content': [{'type': 'tool_use', 'id': uid, 'name': tool,
                                                                     'input': {'command': cmd + ' ' + M} if tool == 'Bash' else {'file_path': '/w/' + M}}]}})
                res = {'type': 'user', 'sessionId': sid, 'timestamp': ts, 'message': {'content': [
                    {'type': 'tool_result', 'tool_use_id': uid, 'is_error': err is not None, 'content': (err or 'ok') + '\n' + M + ' output'}]}}
                if deny:
                    res['toolDenialKind'] = deny
                if tur is not None:
                    res['toolUseResult'] = tur
                lines.append(res)
            elif kind == 'lessons':  # ('lessons', ts, [(id, text)], as_user_message)
                body = '<ace-patterns shown="%d">\n' % len(it[2]) + ''.join('- %s [x] %s %s\n' % (i, t, M) for i, t in it[2]) + '</ace-patterns>'
                if len(it) > 3 and it[3]:
                    lines.append({'type': 'user', 'sessionId': sid, 'timestamp': ts, 'message': {'role': 'user', 'content': body.replace('ace-patterns', 'ace-patterns-subagent')}})
                else:
                    lines.append({'type': 'attachment', 'sessionId': sid, 'timestamp': ts, 'attachment': {'type': 'hook_additional_context', 'content': [body]}})
        f.write_text(''.join(json.dumps(x) + '\n' for x in lines))
        if mtime:  # the order of the files (oldest first), inside the window's days
            os.utime(f, (1767225600 + mtime, 1767225600 + mtime))
        return f


CAUSES = [{'id': c, 'kind': 'k', 'tool': 'Bash', 'use': {'re': r'\b%s\b' % c.lower(), 'flags': ''},
           'err': {'re': r'^%s: bad thing' % c.lower(), 'flags': 'm'},
           'fit': [{'re': c.lower(), 'flags': 'i'}, {'re': 'remedy', 'flags': 'i'}], 'query': c.lower() + ' error'}
          for c in ('CA', 'CB', 'CC', 'CD', 'CE', 'CF', 'CG', 'CH', 'CI', 'CJ')]
FIT = lambda c: '%s needs the remedy word' % c.lower()  # noqa: E731
STOCK = {'CA': {'asked_at': T(2, 0), 'lessons': [{'id': U(900), 'created_at': T(1, 1), 'text': 'other ' + M}]},              # none fits: 1
         'CB': {'asked_at': T(2, 0), 'lessons': [{'id': U(901), 'created_at': T(1, 1), 'text': FIT('cb') + M}]},            # fits, before: 2
         'CF': {'asked_at': T(2, 0), 'lessons': [{'id': U(902), 'created_at': T(1, 1), 'text': FIT('cf') + M}]},            # fits: then in flight -> late
         'CC': {'asked_at': T(2, 0), 'lessons': [{'id': U(903), 'created_at': T(1, 1), 'text': FIT('cc') + M}]},
         'CD': {'asked_at': T(2, 0), 'lessons': [{'id': U(904), 'created_at': T(1, 1), 'text': FIT('cd') + M}]},
         'CJ': {'asked_at': T(2, 0), 'lessons': [{'id': U(908), 'created_at': T(1, 1), 'text': FIT('cj') + M}]}}


def fake_keyer(items):
    """the step key by a made-up rule (the program word): 'nokey' gets none (the helper could not give one)"""
    out = []
    for x in items:
        w = (x.get('input') or {}).get('command', '').split()[:1]
        out.append(None if w == ['nokey'] else 'Bash:' + w[0] if x['tool'] == 'Bash' and w else x['tool'])
    return out


def repeated(root, rows, case, cmd, err, later_items, early_sent=True, later_end=None, sub=None, later_rows=(), early_x_t=None, later_log=True,
             later_search_t=None, sub_end=()):
    """one earlier session (the same step failed, its task sent or not) and one later session with the unit at day 2, 12:00"""
    e, l = case + '-e', case + '-l'
    proj = P(root, 'p-' + case)
    proj.session(e, [('call', T(1, 10), case + '-u0', 'Bash', cmd, err)], mtime=1)
    rows += [S(e + 't', T(1, 9, 59), e), X(e + 't', early_x_t or T(1, 10, 10), e) if early_sent else E('learn_skipped', e + 't', T(1, 10, 10), e, hook='Stop', reason='trivial_task')]
    items = later_items + [('call', T(2, 12), case + '-u1', 'Bash', cmd, err)]
    if sub:
        proj.session(l, [('call', T(2, 11), case + '-m0', 'Read', '', None)], mtime=2)
        proj.session(l, items, sub=sub, mtime=3)
    else:
        proj.session(l, items, mtime=2)
    if later_log:
        rows += [S(l + 't', later_search_t or T(2, 11, 59), l, **(later_rows[0] if later_rows else {}))]
        rows += later_end if later_end is not None else [X(l + 't', T(2, 12, 10), l)]
        rows += list(later_rows[1:]) + list(sub_end)
    return case + '-u1'


@pytest.fixture(scope='module')
def world(tmp_path_factory):
    root = tmp_path_factory.mktemp('w')
    projects = root / 'projects'
    rows = []
    # ---- kind I: main tasks (project folder K has no failed calls)
    rows += [S('k-nothing', T(1, 1), 'ks1', ret=0),
             S('k-gate', T(1, 2), 'ks2', ret=3, top=[U(1), U(2), U(3)]),
             S('k-first', T(1, 3), 'ks3', inj=2, shown=[U(10), U(11)]), X('k-first', T(1, 3, 5), 'ks3', used=[U(10)]),
             S('k-seen', T(1, 4), 'ks3', ret=2, top=[U(10), U(11)]),
             S('k-cut', T(1, 5), 'ks3', ret=8, top=[U(10), U(11), U(10), U(11), U(10)]),
             S('k-unused', T(1, 6), 'ks4', inj=1, shown=[U(20)]), X('k-unused', T(1, 6, 5), 'ks4'),
             S('k-open', T(1, 7), 'ks5', inj=1, shown=[U(21)]),
             S('k-skip', T(1, 8), 'ks6', inj=1, shown=[U(22)]), E('learn_skipped', 'k-skip', T(1, 8, 5), 'ks6', hook='Stop', reason='trivial_task'),
             S('k-late', T(1, 9), 'ks7', ret=0, timed_out=True),
             S('k-fseen', T(1, 10), 'ks8', ret=2, fate={'shown': [], 'held_seen': [U(30), U(31)]}),
             S('k-fgate', T(1, 11), 'ks8', ret=2, fate={'shown': [], 'held_seen': [U(30)], 'held_budget': [U(32)]}),
             S('k-noids', T(1, 12), 'ks9', ret=2),
             S('k-machine', T(1, 13), 'ks10', ret=0, origin='peer')]
    rows += [S('k-noret', T(1, 14), 'ks11')]
    for r in rows:
        if r['task_session_id'] == 'k-noids':
            del r['top_patterns']
        if r['task_session_id'] == 'k-noret':
            del r['patterns_returned']
    pa = projects
    u = {}
    # ---- kind A (hand-made causes)
    u['A1'] = repeated(pa, rows, 'a1', 'ca run', 'ca: bad thing', [])
    u['A2'] = repeated(pa, rows, 'a2', 'cb run', 'cb: bad thing', [])
    u['A3'] = repeated(pa, rows, 'a3', 'cc run', 'cc: bad thing', [], later_rows=[{'ret': 2, 'top': [U(903), U(5)]}])
    u['A4'] = repeated(pa, rows, 'a4', 'cd run', 'cd: bad thing', [], sub='s4', later_rows=[
        {'inj': 1, 'shown': [U(904)]}, {'event': 'search', 'hook': 'SubagentStart', 'timestamp': T(2, 11, 59, 40), 'session_id': 'a4-l',
                                        'patterns_injected': 0, 'patterns_returned': 1, 'top_patterns': [{'id': U(904)}]}])
    u['ALATE'] = repeated(pa, rows, 'al', 'cf run', 'cf: bad thing', [], later_rows=[{}, A(T(2, 12, 0, 5), 'al-l', 9000, shown=True, delivered_step=2)])
    u['A5'] = repeated(pa, rows, 'a5', 'ce run', 'ce: bad thing', [('lessons', T(2, 11, 59, 30), [(U(905), FIT('ce'))])])
    u['A6'] = repeated(pa, rows, 'a6', 'cg run', 'cg: bad thing', [('lessons', T(2, 11, 59, 30), [(U(906), FIT('cg'))])],
                       later_end=[X('a6-lt', T(2, 12, 10), 'a6-l', used=[U(906)])])
    u['A7'] = repeated(pa, rows, 'a7', 'ch run', 'ch: bad thing', [])        # not in the stock cache: stock_not_asked
    u['A7END'] = repeated(pa, rows, 'a8', 'ci run', 'ci: bad thing', [('lessons', T(2, 11, 59, 30), [(U(907), FIT('ci'))])], later_end=[])
    u['ANOTSENT'] = repeated(pa, rows, 'an', 'ca go', 'ca: bad thing', [], early_sent=False)
    P(projects, 'p-af').session('af-l', [('call', T(2, 12), 'af-u1', 'Bash', 'cb once', 'cb: bad thing')], mtime=4)     # only occurrence: first time
    rows += [S('af-lt', T(2, 11, 59), 'af-l'), X('af-lt', T(2, 12, 10), 'af-l')]
    P(projects, 'p-ar').session('ar-l', [('call', T(2, 12), 'ar-u1', 'Bash', 'ca refused', 'denied', 'user-rejected')], mtime=5)
    rows += [S('ar-lt', T(2, 11, 59), 'ar-l'), X('ar-lt', T(2, 12, 10), 'ar-l')]
    # ---- kind B (the step key)
    pb = projects
    u['B6'] = repeated(pb, rows, 'b6', 'zed one', 'boom', [('lessons', T(2, 11, 59, 30), [(U(950), 'use `zed` with care')])],
                       later_end=[X('b6-lt', T(2, 12, 10), 'b6-l', used=[U(950)])])
    u['B5'] = repeated(pb, rows, 'b5', 'yak one', 'boom', [('lessons', T(2, 11, 59, 30), [(U(951), 'use `yak` with care')])])
    u['BOTHER'] = repeated(pb, rows, 'bo', 'xen one', 'boom', [('lessons', T(2, 11, 59, 30), [(U(952), 'unrelated words')])])
    u['BNONE'] = repeated(pb, rows, 'bn', 'wok one', 'boom', [])
    u['BLATE'] = repeated(pb, rows, 'bl', 'vim one', 'boom', [], later_rows=[{}, A(T(2, 12, 0, 5), 'bl-l', 9000, timed_out=True, ok=False)])
    u['BNOTSENT'] = repeated(pb, rows, 'bs', 'urn one', 'boom', [], early_sent=False)
    u['BNOKEY'] = repeated(pb, rows, 'bk', 'nokey one', 'boom', [])
    u['BTIME'] = repeated(pb, rows, 'bt', 'tan one', 'boom', [], later_rows=[{}, {'event': 'action_trigger', 'timestamp': T(2, 12, 0, 20), 'session_id': 'bt-l', 'ok': True}])
    P(projects, 'p-bf').session('bf-l', [('call', T(2, 12), 'bf-u1', 'Bash', 'sol one', 'boom')], mtime=6)
    rows += [S('bf-lt', T(2, 11, 59), 'bf-l'), X('bf-lt', T(2, 12, 10), 'bf-l')]
    P(projects, 'p-tmp').session('tmp-l', [('call', T(2, 12), 'tmp-u1', 'Bash', 'zed one', 'boom')], cwd='/tmp/x', mtime=7)   # a test run: left out
    # ---- review round: one case per finding
    named = lambda w, n: [('lessons', T(2, 11, 59, 30), [(U(n), 'run `%s` with care' % w)])]  # noqa: E731
    u['SENTTIME'] = repeated(pb, rows, 'st', 'pip one', 'boom', [], early_x_t=T(1, 9, 59, 59))           # the learn row lies BEFORE the earlier failure
    u['NOUSEDIDS'] = repeated(pb, rows, 'nu', 'zip one', 'boom', named('zip', 960),
                              later_end=[{k: v for k, v in X('nu-lt', T(2, 12, 10), 'nu-l', used=[U(960)]).items() if k != 'used_ids'}])
    u['NOLOG'] = repeated(pb, rows, 'nl', 'tar one', 'boom', named('tar', 961), later_log=False)
    u['SUBNOLOG'] = repeated(pb, rows, 'sn', 'rsync one', 'boom', named('rsync', 962), sub='s9')
    u['NOTASK'] = repeated(pb, rows, 'nt', 'curl one', 'boom', named('curl', 963), later_search_t=T(2, 12, 30))
    u['MAKE'] = repeated(pb, rows, 'mk', 'make one', 'boom', named('make', 964))
    u['LS'] = repeated(pb, rows, 'lz', 'ls one', 'boom', named('ls', 965))
    u['DIGITAL'] = repeated(pb, rows, 'dg', 'git one', 'boom', [('lessons', T(2, 11, 59, 30), [(U(966), 'a digital note, see git-lfs docs')])])
    u['GITCODE'] = repeated(pb, rows, 'gc', 'git two', 'boom', [('lessons', T(2, 11, 59, 30), [(U(967), 'before `git push` pull')])])
    pr = P(projects, 'p-rd')                                                                              # a file tool: no program word
    pr.session('rd-e', [('call', T(1, 10), 'rd-u0', 'Read', '', 'boom')], mtime=1)
    pr.session('rd-l', [('lessons', T(2, 11, 59, 30), [(U(968), 'read the file first')]), ('call', T(2, 12), 'rd-u1', 'Read', '', 'boom')], mtime=2)
    rows += [S('rd-et', T(1, 9, 59), 'rd-e'), X('rd-et', T(1, 10, 10), 'rd-e'), S('rd-lt', T(2, 11, 59), 'rd-l'), X('rd-lt', T(2, 12, 10), 'rd-l')]
    u['READ'] = 'rd-u1'
    ps = P(projects, 'p-sp')                                                                              # a sub-agent repeats its parent's failure
    ps.session('sp-l', [('call', T(2, 11), 'sp-u0', 'Bash', 'qux one', 'boom')], mtime=2)
    ps.session('sp-l', [('call', T(2, 12), 'sp-u1', 'Bash', 'qux one', 'boom')], sub='s1', mtime=3)
    rows += [S('sp-lt', T(2, 10, 59), 'sp-l'), X('sp-lt', T(2, 12, 10), 'sp-l')]
    u['SUBPARENT'] = 'sp-u1'
    u['LATEOTHER'] = repeated(pb, rows, 'lo', 'nim one', 'boom', [], later_rows=[{}, A(T(2, 12, 0, 5), 'lo-l', 3700000, timed_out=True, ok=False),
                              S('lo-prev', T(2, 10, 50), 'lo-l')])                                     # the action search started in the task before
    u['ATEXT'] = repeated(pa, rows, 'at', 'cj run', 'cj: bad thing', [],
                          later_rows=[{'inj': 1, 'fate': {'shown': [U(908)]}}])                         # the row says shown, the transcript has no text
    P(projects, 'p-www').session('www-l', [('call', T(2, 12), 'www-u1', 'Bash', 'sol two', 'boom')], cwd='/var/www/app', mtime=8)
    rows += [S('www-lt', T(2, 11, 59), 'www-l')]
    P(projects, 'p-id').session('id-l', [('call', T(1, 0, 30), 'toolu_bad ' + M + ' words', 'Bash', 'odd one', 'boom')], mtime=1)
    rows += [S('task ' + M + ' sentence', T(1, 0, 10), 'id-l', ret=0)]
    bad = P(projects, 'p-unread').session('ur-l', [('call', T(2, 12), 'ur-u1', 'Bash', 'sol three', 'boom')], mtime=9)
    bad.chmod(0)
    log = root / 'log.jsonl'
    log.write_text(''.join(json.dumps(r) + '\n' for r in rows))
    stock = root / 'stock.json'
    stock.write_text(json.dumps(STOCK))
    causes = root / 'causes.json'
    causes.write_text(json.dumps(CAUSES))
    res = st.stations(rows, sorted(str(x) for x in projects.iterdir()), START, END, causes=st.load_causes(str(causes)),
                      stock=json.loads(stock.read_text()), keyer=fake_keyer, now=NOW)
    return {'res': res, 'u': u, 'root': root, 'log': log, 'stock': stock, 'causes': causes, 'projects': projects}


def unit(res, uid):
    hits = [x for x in res['units'] if x['id'] == uid]
    assert len(hits) == 1, (uid, hits)
    return hits[0]


def task(res, tid):
    hits = [x for x in res['tasks'] if x['id'] == tid]
    assert len(hits) == 1, (tid, hits)
    return hits[0]


@pytest.mark.parametrize('tid,station', [
    ('k-nothing', 'server returned nothing'), ('k-gate', '3'), ('k-seen', '4'), ('k-cut', '7 ids_not_logged'), ('k-unused', '5'),
    ('k-first', 'used'), ('k-open', '7 no_end_row'), ('k-skip', '7 learn_skipped'), ('k-late', 'came too late'),
    ('k-fseen', '4'), ('k-fgate', '3'), ('k-noids', '7 ids_not_logged'), ('k-noret', '7 returned_not_logged')])
def test_main_task_station(world, tid, station):
    assert task(world['res'], tid)['station'] == station


def test_main_task_groups(world):
    assert task(world['res'], 'k-machine')['group'] == st.MACHINE and task(world['res'], 'k-first')['group'] == st.PERSON


@pytest.mark.parametrize('case,station', [
    ('A1', '1'), ('A2', '2'), ('A3', '3'), ('A4', '4'), ('ALATE', 'came too late'), ('A5', '5'), ('A6', '6'),
    ('A7', '7 stock_not_asked'), ('A7END', '7 no_end_row'), ('ANOTSENT', 'earlier occurrence not sent')])
def test_kind_a_station(world, case, station):
    x = unit(world['res'], world['u'][case])
    assert (x['kind'], x['station']) == ('A', station)


@pytest.mark.parametrize('case,station', [
    ('B6', 'B6'), ('B5', 'B5'), ('BOTHER', 'lessons were shown, none names the program'), ('BNONE', 'no lessons shown before the call'),
    ('BLATE', 'came too late'), ('BNOTSENT', 'earlier occurrence not sent'), ('BTIME', '7 time_not_logged')])
def test_kind_b_class(world, case, station):
    x = unit(world['res'], world['u'][case])
    assert (x['kind'], x['station']) == ('B', station)


def test_first_time_refused_no_key_and_test_runs(world):
    r = world['res']
    assert unit(r, 'af-u1')['station'] == st.FIRST and unit(r, 'bf-u1')['station'] == st.FIRST
    assert unit(r, world['u']['BNOKEY'])['station'] == '7 key_not_logged'
    assert r['read']['refused'] == 1 and not any(x['id'] == 'ar-u1' for x in r['units'])
    assert not any(x['id'] == 'tmp-u1' for x in r['units']) and r['read']['sessions_left_out_test_runs'] == 1
    assert {x['station'] for x in r['units'] if x['id'].endswith('-u0') and not x['id'].startswith(('bk', 'sp'))} == {st.FIRST}  # the earlier occurrences
    assert r['read']['failed'] == len(r['units']) and r['read']['refused'] == 1


# ---------------- the task rule moved from the earlier standalone count: same numbers on the same made-up rows ----------------
def _tc_rows():
    t = lambda h, m: '2026-01-01T%02d:%02d:00.000Z' % (h, m)  # noqa: E731
    s = lambda tid, ts, sess='s1', origin='composer', inj=1, ret=None, **kw: dict(  # noqa: E731
        {'event': 'search', 'hook': 'UserPromptSubmit', 'agent_type': 'main', 'timestamp': ts, 'session_id': sess, 'task_session_id': tid,
         'searched_origin': origin, 'patterns_injected': inj, 'patterns_returned': inj if ret is None else ret}, **kw)
    x = lambda tid, ts, sess='s1', partial=False, used=0: dict(  # noqa: E731
        {'event': 'execution', 'hook': 'Stop', 'agent_type': 'main', 'timestamp': ts, 'session_id': sess, 'task_session_id': tid,
         'used_ids_count': used}, **({'partial': True} if partial else {}))
    e = lambda ev, tid, ts, **kw: dict({'event': ev, 'timestamp': ts, 'session_id': 's1', 'task_session_id': tid}, **kw)  # noqa: E731
    rows = [s(c, t(10, i)) for i, c in enumerate('abcdefghij')]
    rows += [x('a', t(10, 30)), x('a', t(10, 20), partial=True), e('learn_deferred', 'a', t(10, 19)),
             x('b', t(10, 30), partial=True), e('task_replaced', 'b', t(10, 31)),
             e('learn_skipped', 'c', t(10, 30), hook='Stop', reason='no_substantial_work'), e('turn_end', 'c', t(10, 30)),
             e('machine_task_closed_by_peer', 'd', t(10, 30), why='skipped'), e('task_replaced', 'd', t(10, 31)),
             e('task_replaced', 'e', t(10, 30)), e('turn_dropped', 'e', t(10, 31), why='anchor_mismatch'),
             e('turn_dropped', 'f', t(10, 30), why='anchor_mismatch'), e('session_end_pending', 'f', t(10, 31)),
             e('session_end_pending', 'g', t(10, 30)), e('learn_deferred', 'g', t(10, 29)),
             e('learn_deferred', 'h', t(10, 30)), e('turn_end', 'i', t(10, 30)),
             s('k', t(9, 59)), s('m', t(10, 59), sess='s2', origin='peer'), x('m', t(11, 30)), x('m', t(12, 30), used=2),
             s('n', t(10, 45)), s('n', t(10, 46), inj=0, ret=3), s('o', t(10, 50), mid_turn=True, inj=0, ret=0)]
    return rows


def test_task_rule_equals_the_earlier_count():
    """golden numbers of the earlier standalone count on these rows: analyze(rows, '2026-01-01T10:00:00Z', '2026-01-01T11:00:00Z', [('…10:44:00Z', '…10:45:30Z')], 60) on these rows"""
    pt = st.main_tasks(_tc_rows(), '2026-01-01T10:00:00Z', '2026-01-01T11:00:00Z', [('2026-01-01T10:44:00Z', '2026-01-01T10:45:30Z')], 60)
    assert len(pt) == 12
    c = {k: sum(1 for p in pt.values() if p['cls'] == k) for k in st.CLASSES}
    assert c == {'learned, full trace': 2, 'learned, partial trace': 1, 'learn skipped': 1, 'closed by a peer message (machine task)': 1, 'replaced': 1,
                 'turn dropped': 1, 'session end pending': 1, 'deferred, not yet learned': 1, 'turn ended, nothing else': 1, 'no end row (open or lost)': 2}
    got = {k: (v['cls'], v['group'], v['shown'], v['last'] is not None, v['used']) for k, v in pt.items()}
    assert got['m'] == ('learned, full trace', st.MACHINE, True, True, False)  # the used row lies after the grace
    assert got['o'] == ('no end row (open or lost)', st.PERSON, False, False, False) and 'n' not in got and 'k' not in got


# ---------------- the timing table ----------------
def test_timing_table_by_day_and_version():
    rows = [S('t1', T(1, 1), 'x', search_ms=100), S('t2', T(1, 2), 'x', search_ms=300, ret=0, empty_reason='encode_timeout'),
            {'event': 'error', 'hook': 'UserPromptSubmit', 'location': 'mod.search', 'timestamp': T(1, 3), 'session_id': 'x'},
            A(T(1, 4), 'x', 5000, timed_out=True, ok=False), A(T(2, 4), 'x', 200, task_ended=True), A(T(2, 5), 'x', 400, empty_reason='unjudged')]
    tab = st.timing(rows, START, END, versions=[['2026-01-02T00:00:00Z', 'v2']])
    d1 = tab['2026-01-01 | before v2']
    assert (d1['prompt']['n'], d1['prompt']['median_ms'], d1['prompt']['gave_up'], d1['prompt']['empty']['encode_timeout']) == (2, 200, 1, 1)
    assert (d1['action']['n'], d1['action']['gave_up']) == (1, 1)
    d2 = tab['2026-01-02 | v2']
    assert (d2['action']['n'], d2['action']['task_ended_first'], d2['action']['empty']['unjudged']) == (2, 1, 1)


# ---------------- the command: output holds no private text; no network, no process without the local additions ----------------
def _cli(world, *extra):
    import contextlib
    import io
    out = io.StringIO()
    js = world['root'] / ('out%d.json' % len(extra))
    with contextlib.redirect_stdout(out):
        rc = ai.main(['--mode', 'stations', '--logs', str(world['log']), '--transcripts'] + sorted(str(x) for x in world['projects'].iterdir())
                     + ['--start', START, '--end', END, '--now', NOW, '--json', str(js)] + list(extra))
    return rc, out.getvalue(), js.read_text()


def test_cli_output_has_no_private_text(world, tmp_path):
    helper = tmp_path / 'keyhelper.py'
    helper.write_text('#!%s\nimport sys, json\nfor l in sys.stdin:\n    x = json.loads(l); w = (x.get("input") or {}).get("command", "").split()[:1]\n'
                      '    print(json.dumps("Bash:" + w[0] if x["tool"] == "Bash" and w else x["tool"]))\n' % sys.executable)
    helper.chmod(0o700)
    rc, out, js = _cli(world, '--causes', str(world['causes']), '--stock-cache', str(world['stock']), '--key-helper', str(helper))
    assert rc == 0 and 'station' in out
    assert M not in out and M not in js
    for w in ('bad thing', 'remedy', 'typed prompt', 'with care', '/w/'):
        assert w not in out and w not in js
    j = json.loads(js)
    assert j['units_by_station']['A']['1']['n'] == 1 and j['units_by_station']['B']['B6']['n'] == 1


def test_without_local_additions_no_network_and_no_process(world, monkeypatch):
    def boom(*a, **k):
        raise AssertionError('network or process call')
    for mod, name in ((socket, 'socket'), (socket, 'create_connection'), (urllib.request, 'urlopen'), (subprocess, 'run'),
                      (subprocess, 'Popen'), (os, 'system'), (os, 'popen')):
        monkeypatch.setattr(mod, name, boom)
    rc, out, js = _cli(world)
    assert rc == 0
    j = json.loads(js)
    assert j['units_by_station']['B'].get('7 key_not_logged', {}).get('n', 0) > 0 and 'A' not in j['units_by_station']


def test_station_module_source_has_no_network_and_one_process_call():
    src = (UT / 'ace_stations.py').read_text()
    names = {n.names[0].name.split('.')[0] for n in ast.walk(ast.parse(src)) if isinstance(n, (ast.Import, ast.ImportFrom)) and n.names}
    mods = {n.module.split('.')[0] for n in ast.walk(ast.parse(src)) if isinstance(n, ast.ImportFrom) and n.module}
    assert not (names | mods) & {'socket', 'urllib', 'requests', 'http', 'httpx', 'aiohttp', 'ssl', 'ftplib', 'smtplib'}
    assert src.count('subprocess.run(') == 1 and 'key_helper' in src.split('subprocess.run(')[0][-400:]  # the only process: the local key helper
    for w in ('curl', 'wget', 'node ', "'node'", 'search_asof', 'Popen', 'os.system'):
        assert w not in src


# private words of this project's own machine, by length and sha256 (the test must not spell them): cause pattern pieces, names, ids
PRIVATE_H = [(4, '4ab2475373a1a60b'), (4, 'b02e06485c54bb8d'), (5, '400b15599de3e311'), (6, '72a3d5a0fb309fdb'), (6, '7a1d52fb50521758'), (6, 'a522822e2aad5e7e'), (6, 'c83a3ee1f544e170'), (6, 'ed5dadddd0d3d41f'), (6, 'ee23d76367181d9f'), (7, '9b26c65fe33bf161'), (7, 'b14395be9dd8534d'), (7, 'bf559201246e719d'), (8, 'f14c1f358fa0ad37'), (9, 'ad81deffa955345f'), (9, 'e129b018a716e348'), (9, 'e2073645cb0dbbdd'), (11, '195dd6a010a6059b'), (11, '7deb87182980640b'), (13, '0dc93dfd9d1d30f7'), (13, '4e7be007783e0d79'), (13, '65c1237dbf1b0993')]


def _holds(text, hashes):
    import hashlib
    for n, h in hashes:
        for i in range(len(text) - n + 1):
            if hashlib.sha256(text[i:i + n].encode()).hexdigest()[:16] == h:
                return True
    return False


def test_shipped_code_and_fixtures_hold_no_private_material():
    import re as _re
    for f in (UT / 'ace_stations.py', UT / 'ace_insights_analyzer.py', Path(__file__)):
        s = f.read_text()
        assert not _re.search(r'\b(?:org|prj)_[A-Za-z0-9]{7,}', s), f.name  # made-up fixtures use none
        assert ('/Us' + 'ers/') not in s and ('/ho' + 'me/') not in s, f.name
        assert not _holds(s, PRIVATE_H), f.name


def test_a_stock_answer_of_another_server_project_is_not_asked(world):
    stock = json.loads(json.dumps(STOCK))
    stock['CA']['project'] = 'p-other'
    rows = [json.loads(x) for x in world['log'].read_text().splitlines()]
    for r in rows:
        if r.get('session_id') == 'a1-l':
            r['project_id'] = 'p-mine'
    res = st.stations(rows, sorted(str(x) for x in world['projects'].iterdir()), START, END, causes=st.load_causes(str(world['causes'])),
                      stock=stock, keyer=fake_keyer, now=NOW)
    assert unit(res, world['u']['A1'])['station'] == '7 stock_not_asked'
    stock['CA']['project'] = 'p-mine'
    res = st.stations(rows, sorted(str(x) for x in world['projects'].iterdir()), START, END, causes=st.load_causes(str(world['causes'])),
                      stock=stock, keyer=fake_keyer, now=NOW)
    assert unit(res, world['u']['A1'])['station'] == '1'


def test_a_fitting_stock_lesson_without_its_creation_time_is_not_guessed(world):
    stock = json.loads(json.dumps(STOCK))
    stock['CB']['lessons'][0]['created_at'] = None
    res = st.stations([json.loads(x) for x in world['log'].read_text().splitlines()], sorted(str(x) for x in world['projects'].iterdir()), START, END,
                      causes=st.load_causes(str(world['causes'])), stock=stock, keyer=fake_keyer, now=NOW)
    assert unit(res, world['u']['A2'])['station'] == '7 time_not_logged'


# ---------------- review round ----------------
@pytest.mark.parametrize('case,station', [
    ('SENTTIME', 'earlier occurrence not sent'), ('NOUSEDIDS', '7 ids_not_logged'), ('NOLOG', '7 no_log_for_session'),
    ('SUBNOLOG', '7 subagent_not_in_log'), ('NOTASK', '7 task_not_found_for_call'), ('MAKE', st.B_COMMON), ('LS', st.B_COMMON),
    ('DIGITAL', st.B_OTHER), ('GITCODE', 'B5'), ('READ', st.B_NOT_SHELL), ('SUBPARENT', st.SAME_SESSION), ('LATEOTHER', st.B_NONE),
    ('ATEXT', '7 text_not_logged')])
def test_review_cases(world, case, station):
    assert unit(world['res'], world['u'][case])['station'] == station


AS_ROOT = hasattr(os, 'geteuid') and os.geteuid() == 0
ROOT_WHY = 'run as root: a chmod 0 file or folder stays readable, so unreadable cannot be made here'


@pytest.mark.skipif(AS_ROOT, reason=ROOT_WHY)
def test_var_www_is_no_test_run_and_unreadable_is_counted(world):
    assert unit(world['res'], 'www-u1')['station'] == st.FIRST
    assert world['res']['read']['transcripts_unreadable'] == 1


def test_names_program_is_a_command_token():
    assert st.names_program('Bash:git push', 'before `git push` pull') and st.names_program('Bash:git', '$ git status')
    assert st.names_program('Bash:git', 'git status first')
    assert not st.names_program('Bash:git', 'a digital note') and not st.names_program('Bash:git', 'see git-lfs docs')
    assert not st.names_program('Bash:git', 'we use git here')  # prose, not a command-like token
    assert st.program_testable('Bash:git') and not st.program_testable('Bash:make') and not st.program_testable('Bash:ls')
    assert not st.program_testable('Read') and not st.program_testable('Bash:go')


def test_ids_are_shown_only_in_a_strict_shape():
    assert st.safe_id(U(1)) == U(1) and st.safe_id('toolu_01AbC') == 'toolu_01AbC'
    for bad in ('toolu_bad words', 'task ' + M, 'x' * 300, None, ['a'], 'toolu_' + 'a' * 100):
        assert st.safe_id(bad) == 'id withheld'


def test_cli_ids_withheld_header_and_history(world, tmp_path):
    rc, out, js = _cli(world)
    assert 'id withheld' in out and 'id withheld' in js and M not in out + js
    assert 'history: transcript files changed in the 30 days' in out


def test_malformed_lines_are_skipped_and_counted(tmp_path):
    d = tmp_path / 'proj'
    d.mkdir()
    lines = [{'type': 'user', 'cwd': '/w', 'sessionId': 'm1', 'timestamp': T(2, 1)},
             {'type': 'user', 'sessionId': 'm1', 'timestamp': T(2, 1), 'message': {'content': [{'type': 'tool_result', 'tool_use_id': ['x'], 'is_error': True}]}},
             {'type': 'attachment', 'sessionId': 'm1', 'timestamp': T(2, 1), 'attachment': '<ace-patterns shown="1"> - x'},
             {'type': 'assistant', 'sessionId': 'm1', 'timestamp': T(2, 2), 'message': {'content': [{'type': 'tool_use', 'id': 'toolu_1', 'name': 'Bash', 'input': {'command': 'zed'}}]}},
             {'type': 'user', 'sessionId': 'm1', 'timestamp': T(2, 2), 'message': {'content': [{'type': 'tool_result', 'tool_use_id': 'toolu_1', 'is_error': True, 'content': 'boom'}]}}]
    (d / 'm1.jsonl').write_text(''.join(json.dumps(x) + '\n' for x in lines) + 'not json at all\n')
    rows = [S('m1t', T(2, 0), 'm1', origin=['x']), S('m2t', T(2, 0), 'm1', searched_origin={'a': 1})]
    res = st.stations(rows, [str(d)], START, END, keyer=fake_keyer)
    assert res['read']['lines_skipped'] >= 2 and len(res['units']) == 1
    assert {t['group'] for t in res['tasks']} == {st.OTHER}


@pytest.mark.skipif(AS_ROOT, reason=ROOT_WHY)
def test_unreadable_subagent_folder_prints_no_path(tmp_path, capsys):
    d = tmp_path / 'proj'
    (d / 's1' / 'subagents').mkdir(parents=True)
    (d / 's1' / 'subagents').chmod(0)
    try:
        assert st.transcript_files([str(d)], None) == []
    finally:
        (d / 's1' / 'subagents').chmod(0o700)
    o = capsys.readouterr()
    assert str(tmp_path) not in o.out + o.err


def test_text_parsing_grows_linearly():
    import time
    def cost(n):
        s = ('<ace-patterns-x' + ' a' * 50) * n + '\n' + (' ' * 40 + '-') * n
        t0 = time.perf_counter()
        for _ in range(3):
            st.lesson_entries(s)
            st.delivered_text(s)
        return time.perf_counter() - t0
    cost(200)
    a, b = min(cost(2000) for _ in range(2)), min(cost(4000) for _ in range(2))
    assert b / max(a, 1e-6) < 3.0, (a, b)


def _many(n, sessions, root):
    d = root / ('g%d' % n)
    d.mkdir(parents=True)
    rows = []
    per = n // sessions
    for k in range(sessions):
        sid = 'g%d-%d' % (n, k)
        lines = [{'type': 'user', 'cwd': '/w', 'sessionId': sid, 'timestamp': T(2, 0)}]
        for i in range(per):
            ts = '2026-01-02T%02d:%02d:%02d.000Z' % (1 + k * 20 // sessions, (i // 60) % 60, i % 60)
            uid = 'toolu_%d%05d%05d' % (n, k, i)
            lines += [{'type': 'assistant', 'sessionId': sid, 'timestamp': ts, 'message': {'content': [{'type': 'tool_use', 'id': uid, 'name': 'Bash', 'input': {'command': 'zed x'}}]}},
                      {'type': 'user', 'sessionId': sid, 'timestamp': ts, 'message': {'content': [{'type': 'tool_result', 'tool_use_id': uid, 'is_error': True, 'content': 'boom'}]}}]
        (d / (sid + '.jsonl')).write_text(''.join(json.dumps(x) + '\n' for x in lines))
        rows += [S(sid + 't', T(2, 0, k % 60), sid), X(sid + 't', T(2, 23), sid)]
        rows += [S(sid + 'x%d' % j, T(2, 0, k % 60, j % 60), sid) for j in range(10)]
    return rows, [str(d)]


def _lines_run(fn):
    """the number of executed lines of ace_stations while fn runs (sys.settrace: no clock, the same count on a loaded machine)"""
    n = [0]
    src = st.__file__

    def tr(frame, event, arg):
        if frame.f_code.co_filename != src:
            return None
        if event == 'line':
            n[0] += 1
        return tr
    old = sys.gettrace()
    sys.settrace(tr)
    try:
        fn()
    finally:
        sys.settrace(old)
    return n[0]


def test_kind_ii_grows_near_linearly(tmp_path):
    def cost(n):
        rows, dirs = _many(n, 20, tmp_path / ('n%d' % n))
        return _lines_run(lambda: st.stations(rows, dirs, START, END, keyer=fake_keyer))
    a, b = cost(800), cost(1600)
    assert a > 0 and b / a < 2.5, (a, b)  # linear doubles; a walk over every earlier occurrence grows fourfold


def test_key_helper_failure_is_reported(world, tmp_path):
    h = tmp_path / 'bad.py'
    h.write_text('#!%s\nimport sys\nsys.exit(3)\n' % sys.executable)
    h.chmod(0o700)
    rc, out, js = _cli(world, '--key-helper', str(h))
    assert json.loads(js)['read']['key_helper_failed'] > 0 and 'key helper failed' in out


def test_no_transcripts_and_config_dir(world, tmp_path, monkeypatch):
    import contextlib
    import io
    e = tmp_path / 'empty'
    e.mkdir()
    o = io.StringIO()
    with contextlib.redirect_stdout(o):
        ai.main(['--mode', 'stations', '--logs', str(world['log']), '--transcripts', str(e), '--start', START, '--end', END, '--now', NOW])
    assert 'no transcripts found for this project' in o.getvalue()
    monkeypatch.setenv('CLAUDE_CONFIG_DIR', str(tmp_path / 'cfg'))
    assert st.project_dir_of('/a/b') == str(tmp_path / 'cfg' / 'projects' / '-a-b')


def test_json_is_private_and_never_through_a_link(world, tmp_path):
    import contextlib
    import io
    target = tmp_path / 'target.json'
    target.write_text('keep')
    link = tmp_path / 'link.json'
    link.symlink_to(target)
    with contextlib.redirect_stdout(io.StringIO()):
        rc = ai.main(['--mode', 'stations', '--logs', str(world['log']), '--transcripts', str(world['projects'] / 'p-af'),
                      '--start', START, '--end', END, '--now', NOW, '--json', str(link)])
    assert target.read_text() == 'keep' and rc != 0
    j = tmp_path / 'open.json'
    j.write_text('{}')
    j.chmod(0o644)
    with contextlib.redirect_stdout(io.StringIO()):
        ai.main(['--mode', 'stations', '--logs', str(world['log']), '--transcripts', str(world['projects'] / 'p-af'),
                 '--start', START, '--end', END, '--now', NOW, '--json', str(j)])
    assert (j.stat().st_mode & 0o777) == 0o600


def _frozen_rule(rows, start, end, excludes, grace):
    """a frozen copy of the earlier standalone count's task rule (kept here, never imported): tid -> (end class, group, shown, has last, used)"""
    import datetime as dt
    cls_ = st.CLASSES
    kind_ev = {'learn_skipped': cls_[2], 'machine_task_closed_by_peer': cls_[3], 'task_replaced': cls_[4], 'turn_dropped': cls_[5],
               'session_end_pending': cls_[6], 'learn_deferred': cls_[7], 'turn_end': cls_[8]}
    p = lambda x: dt.datetime.fromisoformat(x.replace('Z', '+00:00'))  # noqa: E731
    s0, e0 = p(start), p(end)
    xs = [(p(a), p(b)) for a, b in excludes]
    lim = e0 + dt.timedelta(minutes=grace)
    exc = lambda t: any(a <= t < b for a, b in xs)  # noqa: E731
    tr = sorted(((p(r['timestamp']), i, r) for i, r in enumerate(rows)), key=lambda x: (x[0], x[1]))
    ps = lambda r: r.get('event') == 'search' and r.get('hook') == 'UserPromptSubmit' and r.get('agent_type', 'main') in (None, 'main')  # noqa: E731
    im = lambda r: r.get('hook') not in ('SubagentStop', 'SubagentStart') and r.get('agent_type', 'main') in (None, 'main')  # noqa: E731
    first = {}
    for t, _, r in tr:
        if ps(r) and r.get('task_session_id') and r['task_session_id'] not in first:
            first[r['task_session_id']] = (t, r)
    tasks = [k for k, (t, _) in first.items() if s0 <= t < e0 and not exc(t)]
    out = {}
    for tid in tasks:
        trs = [(t, r) for t, _, r in tr if not exc(t) and t <= lim and r.get('task_session_id') == tid]
        kinds, ex = {}, []
        for t, r in trs:
            if r.get('event') == 'execution' and im(r):
                ex.append(r)
                kinds.setdefault(cls_[1] if r.get('partial') else cls_[0], []).append(r)
            elif r.get('event') in kind_ev and im(r):
                kinds.setdefault(kind_ev[r['event']], []).append(r)
        c = next((k for k in cls_ if k in kinds), cls_[-1])
        full, part = [x for x in ex if not x.get('partial')], [x for x in ex if x.get('partial')]
        last = full[-1] if c == cls_[0] else part[-1] if c == cls_[1] else None
        o = first[tid][1].get('searched_origin') or first[tid][1].get('origin')
        g = st.PERSON if o in ('composer', 'bridge') else st.MACHINE if o in ('peer', 'peer-send-message', 'coordinator', 'scheduled-trigger', 'task-notification', 'hand-back') else st.OTHER
        u = last is not None and ((last.get('used_ids_count') if isinstance(last.get('used_ids_count'), int) else len(last.get('used_ids') or [])) > 0)
        out[tid] = (c, g, any((r.get('patterns_injected') or 0) > 0 for t, r in trs if ps(r)), last is not None, u)
    return out


def test_task_rule_equals_the_frozen_earlier_rule_on_random_rows():
    import random
    rnd = random.Random(20261230)
    evs = ['search', 'search', 'execution', 'learn_skipped', 'task_replaced', 'turn_end', 'learn_deferred', 'turn_dropped', 'session_end_pending',
           'machine_task_closed_by_peer', 'partial_trace_taken']
    for _ in range(200):
        rows = []
        for i in range(rnd.randint(1, 40)):
            r = {'event': rnd.choice(evs), 'timestamp': '2026-01-01T%02d:%02d:00.000Z' % (rnd.randint(9, 12), rnd.randint(0, 59)),
                 'task_session_id': rnd.choice('abcdefg'), 'session_id': rnd.choice(('s1', 's2')),
                 'hook': rnd.choice(('UserPromptSubmit', 'Stop', 'SubagentStop', None)), 'agent_type': rnd.choice(('main', 'main', None, 'x')),
                 'searched_origin': rnd.choice(('composer', 'peer', None)), 'patterns_injected': rnd.randint(0, 2)}
            if r['event'] == 'execution':
                r['partial'] = rnd.random() < 0.3
                r['used_ids_count'] = rnd.randint(0, 2)
            rows.append(r)
        ex = [('2026-01-01T10:40:00Z', '2026-01-01T10:45:00Z')]
        got = {k: (v['cls'], v['group'], v['shown'], v['last'] is not None, v['used'])
               for k, v in st.main_tasks(rows, '2026-01-01T10:00:00Z', '2026-01-01T11:00:00Z', ex, 60).items()}
        assert got == _frozen_rule(rows, '2026-01-01T10:00:00Z', '2026-01-01T11:00:00Z', ex, 60)


# ---------------- the plugin's own step status (lib/trace.ts stepStatus), ported; ONE table read by both sides ----------------
# plugins/ace/tests-fixtures/step-status/table.json: the mod test step_status_table.test.ts runs every row through the real toolRec + recStatus
# (with the row's command, and checks that it gives the row's key); here the port runs it with the key. want = the TypeScript result.
TABLE_FILE = UT.parents[1] / 'tests-fixtures/step-status/table.json'
TWIN_FILE = UT.parents[1] / 'mod/tests/fixtures/step_status_table.ts'


def test_step_status_port_equals_the_shared_table():
    rows = json.loads(TABLE_FILE.read_text())['rows']
    assert len(rows) >= 100
    bad = []
    for i, r in enumerate(rows):
        for res in (r['res'], st._slim(r['res'])):  # as read, and as the transcript reader keeps it
            if st.step_status(r['tool'], r['key'], res, r['is_error'], r['text'], r.get('denied')) != r['want']:
                bad.append((i, r['note']))
    assert bad == []


def test_the_table_twin_the_mod_test_loads_holds_the_same_rows():
    head = 'export const TABLE: any = '
    ts = TWIN_FILE.read_text()
    assert ts.splitlines()[1].startswith(head)
    assert json.loads(ts.splitlines()[1][len(head):]) == json.loads(TABLE_FILE.read_text())


def test_step_status_needs_the_key_only_for_a_shell_exit_1():
    assert st.step_status('Bash', None, {}, True, 'Exit code 1\n') is None
    assert st.step_status('Bash', None, {}, True, 'Exit code 2\n') == 'failed'
    assert st.step_status('Bash', None, {'stdout': ''}, False, None) == 'ok'


def test_failed_means_the_plugin_status(tmp_path):
    d = P(tmp_path, 'p-st')
    d.session('st-e', [('call', T(1, 10), 'st-u0', 'Bash', 'grep one', 'Exit code 1\n'), ('call', T(1, 10, 1), 'st-v0', 'Bash', 'zed one', 'Exit code 1\nz'),
                       ('call', T(1, 10, 2), 'st-w0', 'Bash', 'nokey one', 'Exit code 1\n')], mtime=1)
    d.session('st-l', [('call', T(2, 12), 'st-u1', 'Bash', 'grep one', 'Exit code 1\n'), ('call', T(2, 12, 1), 'st-v1', 'Bash', 'zed one', 'Exit code 1\nz'),
                       ('call', T(2, 12, 2), 'st-x1', 'Edit', '', None, None, {'error': 'String to replace not found'})], mtime=2)
    rows = [S('st-et', T(1, 9, 59), 'st-e'), X('st-et', T(1, 10, 10), 'st-e'), S('st-lt', T(2, 11, 59), 'st-l'), X('st-lt', T(2, 12, 10), 'st-l')]
    res = st.stations(rows, [str(d.d)], START, END, keyer=fake_keyer)
    ids = {u['id']: u['station'] for u in res['units']}
    assert 'st-u0' not in ids and 'st-u1' not in ids                     # grep without a match: ok by the plugin's rule, no mistake
    assert ids['st-v1'] in ('B5', 'B6', st.B_OTHER, st.B_NONE)             # exit 1 of another program: failed, repeated
    assert ids['st-w0'] == '7 status_not_determinable'                     # exit 1 and no key: the benign list cannot be read
    assert ids['st-x1'] == st.FIRST                                        # no error flag, but the result carries an error: failed
    assert res['read']['benign_or_ok_by_status'] >= 2


# ---------------- the second read's low findings ----------------
@pytest.mark.parametrize('res,err,text,want', [
    ({'returnCodeInterpretation': {'a': 1}}, True, 'boom', 'ok'),        # a truthy object: exit 0 in TypeScript
    ({'returnCodeInterpretation': []}, True, 'boom', 'ok'),              # an empty array is truthy too
    ({'exit_code': [0]}, True, 'boom', 'ok'),                            # Number([0]) = 0
    ({'exit_code': []}, True, 'boom', 'ok'),                             # Number([]) = 0
    ({'exit_code': [None]}, True, 'boom', 'ok'),                         # Number([null]) = 0
    ({'exit_code': {}}, True, 'boom', 'failed'),                         # Number({}) = NaN: no code, the error flag decides
    ({'exit_code': [True]}, False, None, 'ok'),                          # Number([true]) = NaN: no code
    ({'exit_code': '1_0'}, False, None, 'ok'),                           # Number('1_0') = NaN
    ({'exit_code': '٣'}, False, None, 'ok'),                        # Number of an Arabic-Indic digit = NaN
    ('Exit code ٣', False, None, 'ok'),                             # \\d of TypeScript is ASCII only
    ({}, True, 'Exit code ١\n', 'failed'),                          # not 'exit 1 of grep': no code at all
])
def test_status_of_object_codes_and_other_digits_matches_typescript(res, err, text, want):
    assert st.step_status('Bash', 'Bash:npm test', res, err, text) == want
    assert st.step_status('Bash', 'Bash:npm test', st._slim(res), err, text) == want  # the slimmed result keeps what the status reads


def test_an_other_script_digit_is_no_exit_code():
    assert st.exit_code(None, 'Exit code \u0661\n') is None and st.exit_code({'error': 'Exit code \uff11'}) is None
    assert st.step_status('Bash', 'Bash:grep', {}, True, 'Exit code \u0661\n') == 'failed'  # not 'exit 1 of grep': no code at all


def test_a_failed_step_that_is_no_shell_step_has_its_own_class(world):
    assert st.B_NOT_SHELL == 'not a shell step' and st.B_NOT_SHELL in st.ORDER_B
    assert unit(world['res'], world['u']['READ'])['station'] == st.B_NOT_SHELL


def _growth_world(root, n):
    """one earlier failure of 'zed', sent; a later session with n lesson blocks and 2.5 n repeats of the same failed step"""
    d = P(root, 'g%d' % n)
    d.session('ge', [('call', T(1, 10), 'ge-u0', 'Bash', 'zed one', 'boom')], mtime=1)
    items = [('lessons', T(2, 10, i // 60, i % 60), [(U(5000 + i), 'note number %d' % i)]) for i in range(n)]
    items += [('call', T(2, 12, i // 60, i % 60), 'gl-u%d' % i, 'Bash', 'zed one', 'boom') for i in range(n * 5 // 2)]
    d.session('gl', items, mtime=2)
    rows = [S('get', T(1, 9, 59), 'ge'), X('get', T(1, 10, 10), 'ge'), S('glt', T(2, 9, 59), 'gl'), X('glt', T(2, 23), 'gl')]
    return rows, [str(d.d)]


def test_program_word_is_tested_once_per_lesson_text(tmp_path, monkeypatch):
    """the count of names_program calls (no clock): doubled sizes double it (before: per repeat against every earlier lesson, fourfold)"""
    calls = []
    real = st.names_program
    monkeypatch.setattr(st, 'names_program', lambda k, t: calls.append(1) or real(k, t))

    def cost(n):
        rows, dirs = _growth_world(tmp_path, n)
        del calls[:]
        res = st.stations(rows, dirs, START, END, keyer=fake_keyer)
        assert sum(1 for x in res['units'] if x['station'] == st.B_OTHER) == n * 5 // 2
        return len(calls)
    a, b = cost(40), cost(80)
    assert a > 0 and b / a < 3.0, (a, b)


def test_header_says_the_history_goes_by_the_file_time(world):
    rc, out, js = _cli(world)
    assert 'history: transcript files changed in the 30 days before the window start (by the file time, not the row time)' in out


def _exit1_world(root):
    d = P(root, 'p-x1')
    d.session('x1-l', [('call', T(2, 12), 'x1-u1', 'Bash', 'zed one', 'Exit code 1\n'), ('call', T(2, 12, 1), 'x1-u2', 'Bash', 'zed two', 'Exit code 1\n')], mtime=1)
    rows = [S('x1-t', T(2, 11, 59), 'x1-l', ret=2, top=[U(1)]), X('x1-t', T(2, 12, 10), 'x1-l'),
            S('x2-t', T(2, 13), 'x1-l', ret=2, fate={'shown': [], 'held_gate': [U(2)]})]
    log = root / 'x1.jsonl'
    log.write_text(''.join(json.dumps(r) + '\n' for r in rows))
    return log, d.d


def test_text_says_what_the_public_mode_cannot_determine(tmp_path):
    import contextlib
    import io
    log, d = _exit1_world(tmp_path)
    o = io.StringIO()
    with contextlib.redirect_stdout(o):
        ai.main(['--mode', 'stations', '--logs', str(log), '--transcripts', str(d), '--start', START, '--end', END, '--now', NOW])
    out = o.getvalue()
    assert 'shell failures with exit code 1: not determinable without the key helper (2 units, station 7 status_not_determinable); this is not "no failures"' in out
    assert ('lesson flow of main tasks: needs rows of a plugin version that logs the lessons\' fate (field fate on the prompt search row); '
            'main tasks from older rows: 1 of 2') in out


# ---------------- the plugin's own new row fields (start_ms, arrived_ms, delivered_ms, shown_ids, task_session_id, key times t) ----------------
def MS(ts):
    import datetime as dt
    return int(dt.datetime.fromisoformat(ts.replace('Z', '+00:00')).timestamp() * 1000)


def test_came_too_late_from_the_logged_start_and_arrival(tmp_path):
    rows = []
    # written 5 s after the step with search_ms 100: by the estimate it started after the step; the logged start and arrival say late
    new = repeated(tmp_path, rows, 'n1', 'vim one', 'boom', [], later_rows=[{}, A(T(2, 12, 0, 5), 'n1-l', 100, timed_out=True, ok=False,
                                                                                    start_ms=MS(T(2, 11, 59, 58)), arrived_ms=MS(T(2, 12, 0, 4)))])
    old = repeated(tmp_path, rows, 'o1', 'vim one', 'boom', [], later_rows=[{}, A(T(2, 12, 0, 5), 'o1-l', 100, timed_out=True, ok=False)])
    # by the estimate late (9 s back from the row), by the logged times answered before the step: not late
    early = repeated(tmp_path, rows, 'e1', 'vim one', 'boom', [], later_rows=[{}, A(T(2, 12, 0, 5), 'e1-l', 9000, shown=True,
                                                                                      start_ms=MS(T(2, 11, 59, 50)), arrived_ms=MS(T(2, 11, 59, 55)))])
    est = repeated(tmp_path, rows, 'm1', 'vim one', 'boom', [], later_rows=[{}, A(T(2, 12, 0, 5), 'm1-l', 9000, timed_out=True, ok=False)])
    res = st.stations(rows, sorted(str(x) for x in tmp_path.iterdir()), START, END, keyer=fake_keyer)
    got = {k: unit(res, v)['station'] for k, v in (('new', new), ('old', old), ('early', early), ('est', est))}
    assert got == {'new': st.LATE, 'old': st.B_NONE, 'early': st.B_NONE, 'est': st.LATE}
    assert (res['read'].get('late_by_logged_times'), res['read'].get('late_by_estimate')) == (1, 1)


def test_timing_uses_start_to_arrival_where_logged():
    rows = [A(T(1, 4), 'x', 5000, start_ms=MS(T(1, 4)) - 700, arrived_ms=MS(T(1, 4)) - 200),   # logged: 500 ms (not 5000)
            A(T(1, 5), 'x', 300),                                                                # estimate: search_ms 300
            {'event': 'search', 'hook': 'SubagentStart', 'agent_type': 'x', 'late': True, 'timestamp': T(1, 6), 'session_id': 'x',
             'start_ms': MS(T(1, 6)) - 900, 'arrived_ms': MS(T(1, 6)) - 100},
            {'event': 'error', 'hook': 'SubagentStart', 'location': 'mod.search', 'late': True, 'timestamp': T(1, 7), 'session_id': 'x',
             'start_ms': MS(T(1, 7)) - 900, 'arrived_ms': MS(T(1, 7))},
            {'event': 'error', 'hook': 'UserPromptSubmit', 'location': 'mod.search', 'timestamp': T(1, 8), 'session_id': 'x', 'task_session_id': 'tq'},
            {'event': 'error', 'hook': 'UserPromptSubmit', 'location': 'mod.search', 'timestamp': T(1, 8, 1), 'session_id': 'x', 'task_session_id': 'tq'},
            {'event': 'error', 'hook': 'UserPromptSubmit', 'location': 'mod.search', 'timestamp': T(1, 9), 'session_id': 'x'}]
    c = st.timing(rows, START, END)['2026-01-01 | not given']
    assert (c['action']['n'], c['action']['median_ms'], c['action']['ms_logged'], c['action']['ms_estimate']) == (2, 400, 1, 1)
    assert (c['late']['n'], c['late']['median_ms'], c['late']['gave_up'], c['late']['ms_logged']) == (1, 800, 1, 1)
    assert (c['prompt']['gave_up'], c['prompt']['gave_up_tasks'], c['prompt']['gave_up_without_task_id']) == (3, 1, 1)


def test_action_answer_lessons_by_shown_ids():
    rows = []
    for sid, extra in (('new', {'shown_ids': [U(1), U(2)]}), ('old', {}), ('flag', {'patterns_injected': None})):
        a = A(T(1, 1), sid, 300, shown=True, patterns_injected=2, delivered_step=1, task_session_id=sid + 't0')
        a.update(extra)
        if a.get('patterns_injected') is None:
            del a['patterns_injected']
        rows += [S(sid + 't0', T(1, 0, 59), sid), a, S(sid + 't1', T(1, 2), sid, ret=2, top=[U(1), U(2)])]
    res = st.stations(rows, [], START, END)
    assert {x['id']: x['station'] for x in res['tasks'] if x['id'].endswith('t1')} == {'newt1': '4', 'oldt1': '7 ids_not_logged', 'flagt1': '7 ids_not_logged'}
    assert (res['read'].get('action_deliveries_by_shown_ids'), res['read'].get('action_deliveries_not_listed')) == (1, 2)


def K(tid, ts, sess, keys, event='execution', sent=True, **kw):
    r = {'event': event, 'hook': 'Stop', 'agent_type': 'main', 'timestamp': ts, 'session_id': sess, 'task_session_id': tid, 'failed_keys': keys,
         'learning_sent': sent}
    r.update(kw)
    return r


def FK(k, ts=None, n=1):
    x = {'k': k, 'n': n, 'rec': False, 'last': True}
    if ts:
        x['t'] = MS(ts)
    return x


def _key_rows():
    k1, k2, k3, k4, k5 = 'a' * 12, 'b' * 12, 'c' * 12, 'd' * 12, 'e' * 12
    return [
        S('e1t', T(1, 9, 59), 'e1'), K('e1t', T(1, 10, 10), 'e1', [FK(k1, T(1, 10)), FK(k3, T(1, 10)), FK(k4, T(1, 10))]),
        S('e2t', T(1, 9, 59), 'e2'), K('e2t', T(1, 10, 10), 'e2', [FK(k2, T(1, 10))], event='learn_skipped', reason='trivial_task'),
        # later: k1 with a lesson shown before its time; k2 earlier not sent; k3 old row without t (row time); k4 with no lesson
        S('l1t', T(2, 11, 59), 'l1', inj=1, shown=[U(70)]), K('l1t', T(2, 12, 10), 'l1', [FK(k1, T(2, 12)), FK(k2, T(2, 12)), FK('Z' * 12, T(2, 12))]),
        S('l2t', T(2, 11, 59), 'l2'), K('l2t', T(2, 12, 10), 'l2', [FK(k3), FK(k4, T(2, 12))]),
        S('l3t', T(2, 11, 59), 'l3'), K('l3t', T(2, 12, 10), 'l3', [FK(k5, T(2, 12), n=2)]),            # twice in one task only
        S('l4t', T(2, 13, 59), 'l4'), K('l4t', T(2, 14, 10), 'l4', [FK(k4, T(2, 14))]),                  # in flight at its time
        A(T(2, 14, 0, 5), 'l4', 100, timed_out=True, ok=False, start_ms=MS(T(2, 13, 59, 59)), arrived_ms=MS(T(2, 14, 0, 4))),
        K('l4t', T(2, 14, 20), 'l4', [], event='trace_sinked', refused_keys=[FK('f' * 12, T(2, 14))]),
    ]


def test_repeated_failures_from_the_plugins_own_keys_without_any_helper():
    res = st.stations(_key_rows(), [], START, END)
    got = {(x['task'], x['key_slot']): x['station'] for x in res['key_units']}
    assert got == {('l1t', 0): st.K_SHOWN, ('l1t', 1): st.NOT_SENT, ('l2t', 0): st.K_NO_TIME, ('l2t', 1): st.B_NONE, ('l3t', 0): st.SAME_SESSION,
                   ('l4t', 0): st.LATE, ('e1t', 0): st.FIRST, ('e1t', 1): st.FIRST, ('e1t', 2): st.FIRST, ('e2t', 0): st.FIRST}
    assert (res['read']['key_units_time_logged'], res['read']['key_units_time_from_row']) == (9, 1)
    assert res['read']['refused_keys_in_window'] == 1 and res['read']['failed_keys_bad_entry'] == 1


def test_cli_prints_the_key_table_apart_and_says_why_no_program_test(tmp_path):
    import contextlib
    import io
    log = tmp_path / 'k.jsonl'
    rows = _key_rows()
    rows[0]['user_prompt'] = M
    log.write_text(''.join(json.dumps(r) + '\n' for r in rows))
    o = io.StringIO()
    with contextlib.redirect_stdout(o):
        ai.main(['--mode', 'stations', '--logs', str(log), '--transcripts', str(tmp_path), '--start', START, '--end', END, '--now', NOW])
    out = o.getvalue()
    assert "Repeated failed commands (not: mistakes), the plugin's own failure keys" in out and 'a hash cannot be turned back into a program word' in out
    assert st.K_SHOWN in out and M not in out and 'a' * 12 not in out


# ---------------- learn skips with the plugin's new fields (shown_n, pointed_n, pointed_ids on learn_skipped) ----------------
def _skip_rows():
    sk = lambda tid, ts, sess, **kw: E('learn_skipped', tid, ts, sess, hook='Stop', reason='trivial_task', **kw)  # noqa: E731
    return [
        S('sp', T(1, 1), 'q1', inj=2, shown=[U(1), U(2)]), sk('sp', T(1, 1, 5), 'q1', shown_n=2, pointed_n=1, pointed_ids=[U(1)]),
        S('sn', T(1, 2), 'q2', inj=1, shown=[U(3)]), sk('sn', T(1, 2, 5), 'q2', shown_n=1, pointed_n=0, pointed_ids=[]),
        S('s0', T(1, 3), 'q3', ret=0), sk('s0', T(1, 3, 5), 'q3', shown_n=0, pointed_n=0),
        S('o0', T(1, 4), 'q4', ret=0), sk('o0', T(1, 4, 5), 'q4'),                                            # older row, nothing shown
        S('o1', T(1, 5), 'q5', inj=1, shown=[U(4)]), sk('o1', T(1, 5, 5), 'q5'),                              # older row, shown
        S('ox', T(1, 6), 'q5', ret=0), sk('ox', T(1, 6, 5), 'q5'),                       # older row, shown earlier in the session: not 'nothing to say'
        S('u1', T(1, 7), 'q6', inj=1, shown=[U(5)]), X('u1', T(1, 7, 5), 'q6', used=[U(5)]),
        S('u5', T(1, 8), 'q7', inj=1, shown=[U(6)]), X('u5', T(1, 8, 5), 'q7'),
        S('n7', T(1, 9), 'q8', inj=1, shown=[U(7)])]


def test_learn_skips_by_the_new_fields_and_older_rows():
    res = st.stations(_skip_rows(), [], START, END)
    got = {x['id']: x['station'] for x in res['tasks']}
    assert got == {'sp': st.SHORT_POINTED, 'sn': st.SHORT_NOT_POINTED, 's0': st.NOTHING, 'o0': st.NOTHING, 'o1': '7 learn_skipped',
                   'ox': 'server returned nothing', 'u1': 'used', 'u5': '5', 'n7': '7 no_end_row'}
    assert (st.SHORT_POINTED, st.SHORT_NOT_POINTED, st.NOTHING) == ('short answer: pointed to', 'short answer: not pointed to', 'nothing to say')
    assert res['read']['learn_skips_without_the_new_fields'] == 3


def test_short_answers_are_never_used_and_the_not_determinable_share_has_two_bases():
    out = st.result(st.stations(_skip_rows(), [], START, END), {})
    tab = out['tasks_by_station']
    assert tab['used']['n'] == 1 and tab['5']['n'] == 1                        # the two short-answer classes add to neither
    txt = st.render(out, 'h')
    assert ("short answer: pointed to / not pointed to are learn skips (no learn ran): never counted as used or as 5; 'pointed to' is the "
            "plugin's token test on the answer's words") in txt
    assert 'not determinable (7): 2 of 9 main tasks (n < 20); of the 7 that could have said something (all but nothing to say): 2 (n < 20)' in txt
    assert 'learn-skipped main tasks from rows without shown_n / pointed_n: 3' in txt


# ---------------- hand check of 21 cases: three faults and the table titles ----------------
def test_an_end_row_written_before_the_step_is_no_end_of_the_unit(tmp_path):
    rows = []
    # the task's only execution row lies 30 s BEFORE the failed step: the unit's end is unknown
    u = repeated(tmp_path, rows, 'eb', 'zed one', 'boom', [('lessons', T(2, 11, 59, 20), [(U(980), 'use `zed` with care')])],
                 later_end=[X('eb-lt', T(2, 11, 59, 30), 'eb-l', used=[U(980)])])
    ok = repeated(tmp_path, rows, 'ea', 'zed one', 'boom', [('lessons', T(2, 11, 59, 20), [(U(981), 'use `zed` with care')])],
                  later_end=[X('ea-lt', T(2, 11, 59, 30), 'ea-l'), X('ea-lt', T(2, 12, 10), 'ea-l', used=[U(981)])])
    res = st.stations(rows, sorted(str(x) for x in tmp_path.iterdir()), START, END, keyer=fake_keyer)
    assert unit(res, u)['station'] == '7 no_end_row' and unit(res, ok)['station'] == 'B6'


def test_a_used_lesson_naming_the_program_in_prose_counts(tmp_path):
    rows = []
    used = repeated(tmp_path, rows, 'pu', 'zed one', 'boom', [('lessons', T(2, 11, 59, 20), [(U(982), 'we call zed here only after a build')])],
                    later_end=[X('pu-lt', T(2, 12, 10), 'pu-l', used=[U(982)])])
    shown = repeated(tmp_path, rows, 'ps', 'zed one', 'boom', [('lessons', T(2, 11, 59, 20), [(U(983), 'we call zed here only after a build')])])
    inword = repeated(tmp_path, rows, 'pw', 'zed one', 'boom', [('lessons', T(2, 11, 59, 20), [(U(984), 'the zedx tool and zed-like names')])],
                      later_end=[X('pw-lt', T(2, 12, 10), 'pw-l', used=[U(984)])])
    res = st.stations(rows, sorted(str(x) for x in tmp_path.iterdir()), START, END, keyer=fake_keyer)
    assert (unit(res, used)['station'], unit(res, shown)['station'], unit(res, inword)['station']) == ('B6', st.B_OTHER, st.B_OTHER)


NO_TOOL = '<tool_use_error>Error: No such tool available: GetTask. GetTask is not a tool you can call.</tool_use_error>'
NO_INPUT = '<tool_use_error>InputValidationError: Bash failed due to the following issue: The required parameter `command` is missing</tool_use_error>'


def test_a_call_the_host_never_ran_has_its_own_class_apart_from_failed_steps(tmp_path):
    d = P(tmp_path, 'p-nr')
    d.session('nr-e', [('call', T(1, 10), 'nr-u0', 'GetTask', '', NO_TOOL)], mtime=1)
    d.session('nr-l', [('call', T(2, 12), 'nr-u1', 'GetTask', '', NO_TOOL), ('call', T(2, 12, 1), 'nr-u2', 'Bash', 'zed one', NO_INPUT)], mtime=2)
    rows = [S('nr-et', T(1, 9, 59), 'nr-e'), X('nr-et', T(1, 10, 10), 'nr-e'), S('nr-lt', T(2, 11, 59), 'nr-l'), X('nr-lt', T(2, 12, 10), 'nr-l')]
    res = st.stations(rows, [str(d.d)], START, END, keyer=fake_keyer)
    assert {x['id']: x['station'] for x in res['units']} == {'nr-u0': st.NEVER_RAN, 'nr-u1': st.NEVER_RAN, 'nr-u2': st.NEVER_RAN}
    assert st.NEVER_RAN == 'call that never ran' and res['read']['calls_that_never_ran'] == 3 and res['read'].get('failed', 0) == 0


def test_the_repeated_failure_tables_say_a_failed_command_is_no_mistake(world):
    rc, out, js = _cli(world, '--causes', str(world['causes']))
    for kind in ('kind A', 'kind B', "the plugin's own failure keys"):
        i = next(k for k, x in enumerate(out.splitlines()) if x.startswith('Repeated failed commands (not: mistakes), ' + kind))
        assert out.splitlines()[i + 1] == '  a failed command is not a mistake: it can be waiting, a question or the work being checked'


# ---------------- second read of the round: learn skips never hide a station; key times; small fixes ----------------
def test_a_skip_with_nothing_shown_keeps_the_station_that_says_where_lessons_got_stuck():
    sk = lambda tid, ts, sess, **kw: E('learn_skipped', tid, ts, sess, hook='Stop', reason='trivial_task', **kw)  # noqa: E731
    rows = [S('h1', T(1, 1), 'r1', ret=3, top=[U(90), U(91)]), sk('h1', T(1, 1, 5), 'r1', shown_n=0, pointed_n=0),     # held back: 3
            S('h2', T(1, 2), 'r2', ret=3, top=[U(92)]), sk('h2', T(1, 2, 5), 'r2'),                                     # older row: 3
            S('h3', T(1, 3), 'r3', ret=0, timed_out=True), sk('h3', T(1, 3, 5), 'r3', shown_n=0, pointed_n=0),           # gave up: late
            S('h4', T(1, 4), 'r4', ret=0), sk('h4', T(1, 4, 5), 'r4', shown_n=0, pointed_n=0),                          # nothing at all
            S('h5', T(1, 5), 'r5', inj=1, shown=[U(93)]), sk('h5', T(1, 5, 5), 'r5', shown_n=0, pointed_n=0)]           # the row disagrees
    odd = [{'shown_n': -1, 'pointed_n': 0}, {'shown_n': 'x', 'pointed_n': 0}, {'shown_n': True, 'pointed_n': 0}, {'shown_n': 1.5, 'pointed_n': 0},
           {'shown_n': float('nan'), 'pointed_n': 0}, {'shown_n': 1, 'pointed_n': 3}]
    for i, f in enumerate(odd):
        rows += [S('d%d' % i, T(1, 10 + i), 'z%d' % i, inj=1, shown=[U(100 + i)]), sk('d%d' % i, T(1, 10 + i, 5), 'z%d' % i, **f)]
    res = st.stations(rows, [], START, END)
    got = {x['id']: x['station'] for x in res['tasks']}
    assert {k: got[k] for k in ('h1', 'h2', 'h3', 'h4', 'h5')} == {'h1': '3', 'h2': '3', 'h3': st.LATE, 'h4': st.NOTHING, 'h5': '7 learn_skipped'}
    assert all(got['d%d' % i] == '7 learn_skipped' for i in range(6))           # odd values: as an older row with lessons shown
    assert (res['read']['skip_row_disagrees'], res['read']['skip_fields_odd']) == (1, 6)
    assert res['read']['learn_skips_without_the_new_fields'] == 7                  # h2 and the six odd rows


def test_seconds_are_no_epoch_ms_and_are_counted(tmp_path):
    assert st.epoch_ms(1.7e9) is None and st.epoch_ms(1.7e12) is not None
    rows = [S('tt', T(2, 11, 59), 'tq'), A(T(2, 12, 0, 5), 'tq', 100, timed_out=True, ok=False, start_ms=1767355200, arrived_ms=1767355205),
            K('tt', T(2, 12, 10), 'tq', [FK('a' * 12)])]
    rows[-1]['failed_keys'][0]['t'] = 1767355200
    res = st.stations(rows, [], START, END)
    assert res['read']['times_not_usable'] == 3


def test_the_key_table_groups_per_project():
    rows = _key_rows()
    for r in rows:
        r['_ace_project'] = 'p/one' if r.get('session_id') in ('e1', 'e2') else 'p/two'
    got = {(x['task'], x['key_slot']): x['station'] for x in st.stations(rows, [], START, END)['key_units']}
    assert got[('l1t', 0)] == st.FIRST and got[('l2t', 1)] == st.FIRST         # the same hash in another project is no repeat
    assert got[('l4t', 0)] == st.LATE                                            # l2 -> l4 inside p/two: a repeat


def test_cli_key_table_note_names_the_data_roots(tmp_path):
    import contextlib
    import io
    log = tmp_path / 'k.jsonl'
    log.write_text(''.join(json.dumps(r) + '\n' for r in _key_rows()))
    o = io.StringIO()
    with contextlib.redirect_stdout(o):
        ai.main(['--mode', 'stations', '--logs', str(log), '--transcripts', str(tmp_path), '--start', START, '--end', END, '--now', NOW])
    assert 'keys of different data roots never match; grouped per project' in o.getvalue()


def test_the_header_names_the_error_type_when_the_task_count_fails(monkeypatch):
    from datetime import datetime, timezone
    def boom(*a, **k):
        raise ValueError('x')
    monkeypatch.setattr(st, 'main_tasks', boom)
    now = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
    line = ai.generate_text_report([dict(S('a', now, 's'), timestamp=now)], hours=1).splitlines()[0]
    assert line == '[ACE Recap] Last 1h: Tasks: unknown (error class: ValueError) · Main searches: 1'


@pytest.mark.parametrize('v,want', [('\x1c1', None), ('\x851', None), ('\ufeff1', 1.0), ('\u20001\u3000', 1.0), ('\xa0 2\t', 2.0), ('1\x1f', None)])
def test_number_strips_only_the_javascript_whitespace(v, want):
    assert st._js_number(v) == want


def test_the_twin_comment_says_what_is_true():
    first = TWIN_FILE.read_text().splitlines()[0]
    assert 'GENERATED' not in first and 'copied' in first and 'test_insights_stations.py' in first


# ---------------- the server's own duration (server_ms) and degraded answers ----------------
def _sv(n, **kw):
    return S('t%d' % n, T(1, 1, n), 's', **kw)


def test_server_ms_median_p90_unknown_and_degraded():
    rows = [_sv(i, server_ms=ms) for i, ms in enumerate([10, 20, 30, 40, 50, 60, 70, 80, 90, 100])]
    rows += [_sv(20), _sv(21, server_ms='40'), _sv(22, server_ms=True), _sv(23, server_ms=None), _sv(24, server_ms=-5), _sv(25, server_ms=float('nan')),
             _sv(26, degraded=True), _sv(27, server_ms=55, degraded=True), _sv(28, degraded=False, server_ms=5), _sv(29, degraded='yes')]
    p = st.timing(rows, START, END)['2026-01-01 | not given']['prompt']
    assert (p['server_ms_n'], p['server_ms_unknown'], p['server_ms_degraded']) == (12, 8, 2)
    assert (p['server_ms_median'], p['server_ms_p90']) == (52.5, 90)  # 12 values: 5 10 20 30 40 50 55 60 70 80 90 100


def test_server_ms_none_carried_says_unknown_and_gives_no_number():
    rows = [_sv(1), _sv(2, server_ms=True), _sv(3, server_ms='9'), _sv(4, degraded=True)]
    out = st.result(st.stations(rows, [], START, END), st.timing(rows, START, END))
    p = out['timing']['2026-01-01 | not given']['prompt']
    assert (p['server_ms_n'], p['server_ms_median'], p['server_ms_p90'], p['server_ms_unknown'], p['server_ms_degraded']) == (0, None, None, 4, 1)
    line = [x for x in st.render(out, 'h').splitlines() if 'server_ms' in x and '2026-01-01' in x]
    assert len(line) == 1 and 'unknown (none in the row) 4' in line[0] and 'median' not in line[0] and 'degraded 1' in line[0]


def test_server_ms_line_with_values():
    rows = [_sv(i, server_ms=ms) for i, ms in enumerate([100, 300])] + [_sv(5)]
    out = st.result(st.stations(rows, [], START, END), st.timing(rows, START, END))
    line = [x for x in st.render(out, 'h').splitlines() if 'server_ms' in x and '2026-01-01' in x][0]
    assert 'n 2' in line and 'median 200' in line and 'unknown (none in the row) 1' in line and 'degraded 0' in line


# ---------------- tasks judged at an interim end: every end row partial (with or without deferred), no non-partial end row (mod turn.ts:229/302;
# a deferred-only row is the full learn after the background work: turn.ts:665) ----------------
def _interim_rows():
    sh = lambda tid, ts, sess, n, **kw: S(tid, ts, sess, inj=1, shown=[U(n)], **kw)  # noqa: E731
    return [
        sh('u1', T(1, 1), 'r1', 1), X('u1', T(1, 1, 5), 'r1', used=[U(1)], deferred=True),                         # deferred only = a full end: not interim
        sh('n1', T(1, 2), 'r2', 2), X('n1', T(1, 2, 5), 'r2', partial=True, deferred=True),                        # both marks, none used
        sh('u2', T(1, 3), 'r3', 3), X('u2', T(1, 3, 5), 'r3', used=[U(3)], partial=True),                          # partial only, used
        sh('m1', T(1, 4), 'r4', 4), X('m1', T(1, 4, 5), 'r4', partial=True, deferred=True), X('m1', T(1, 4, 9), 'r4', deferred=True),   # partial, then deferred only: not interim
        sh('f1', T(1, 5), 'r5', 5), X('f1', T(1, 5, 5), 'r5', deferred=True), X('f1', T(1, 5, 9), 'r5', used=[U(5)]),  # a full end later
        sh('f2', T(1, 6), 'r6', 6, origin='peer'), X('f2', T(1, 6, 5), 'r6', partial=True, deferred=True), X('f2', T(1, 6, 9), 'r6'),
        S('z1', T(1, 7), 'r7', ret=0), X('z1', T(1, 7, 5), 'r7', partial=True, deferred=True),                     # server returned nothing
        sh('pu', T(1, 8), 'r8', 8, origin='peer'), X('pu', T(1, 8, 5), 'r8', used=[U(8)], partial=True, deferred=True),
        sh('pn', T(1, 9), 'r9', 9, origin='peer'), X('pn', T(1, 9, 5), 'r9', partial=True)]


def _interim():
    res = st.stations(_interim_rows(), [], START, END)
    return {x['id']: x['station'] for x in res['tasks']}, st.result(res, {})


def test_main_table_is_the_old_rule_and_the_side_count_is_beside_it():
    got, out = _interim()
    assert got == {'u1': 'used', 'n1': '5', 'u2': 'used', 'm1': '5', 'f1': 'used', 'f2': '5', 'z1': 'server returned nothing', 'pu': 'used', 'pn': '5'}
    tab = out['tasks_by_station']
    assert sum(v['n'] for v in tab.values()) == out['main_tasks'] == 9
    assert tab['used']['n'] == 4 and tab['5']['n'] == 4
    assert out['interim_end'] == {'used': 2, '5': 2, 'by_group': {st.PERSON: {'used': 1, '5': 1}, st.MACHINE: {'used': 1, '5': 1}}}


def test_a_full_end_after_a_deferred_one_and_an_earlier_station_are_not_counted():
    res = st.stations([r for r in _interim_rows() if r['task_session_id'] in ('f1', 'f2', 'z1')], [], START, END)
    assert st.result(res, {})['interim_end'] == {'used': 0, '5': 0, 'by_group': {}}


def test_each_kind_alone_is_counted_once():
    for tid, want in (('u1', {'used': 0, '5': 0}), ('n1', {'used': 0, '5': 1}), ('u2', {'used': 1, '5': 0}), ('m1', {'used': 0, '5': 0})):
        res = st.stations([r for r in _interim_rows() if r['task_session_id'] == tid], [], START, END)
        o = st.result(res, {})['interim_end']
        assert {k: o[k] for k in ('used', '5')} == want


def test_side_lines_and_the_sentence_with_and_without_the_count():
    txt = st.render(_interim()[1], 'h')
    assert 'judged at an interim end (background work still running): used 2, shown not used 2' in txt
    assert '    person (typed): used 1, shown not used 1' in txt and '    peer or notification: used 1, shown not used 1' in txt
    assert 'shown but not used: 4 of 9 tasks; without those judged at an interim end: 2' in txt
    rows = [r for r in _interim_rows() if r['task_session_id'] in ('f1', 'f2')]
    none = st.render(st.result(st.stations(rows, [], START, END), {}), 'h')
    assert 'used 0, shown not used 0' in none and 'shown but not used: 1 of 2 tasks; without those judged at an interim end: 1' in none
    assert 'ended early' not in txt and 'no judgement' not in txt


def test_the_early_end_flag_is_gone_and_the_json_has_the_object(tmp_path):
    import contextlib
    import io
    log = tmp_path / 'l.jsonl'
    log.write_text(''.join(json.dumps(r) + '\n' for r in _interim_rows()))
    js = tmp_path / 'o.json'
    with contextlib.redirect_stdout(io.StringIO()):
        assert ai.main(['--mode', 'stations', '--logs', str(log), '--transcripts', str(tmp_path), '--start', START, '--end', END, '--now', NOW, '--json', str(js)]) == 0
    assert json.loads(js.read_text())['interim_end']['used'] == 2
    with pytest.raises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
        ai.main(['--mode', 'stations', '--early-end', 'old'])
