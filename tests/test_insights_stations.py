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
            if kind == 'call':  # ('call', ts, id, tool, command, error or None, denial)
                _, _, uid, tool, cmd, err, deny = (it + (None,) * 7)[:7]
                lines.append({'type': 'assistant', 'sessionId': sid, 'timestamp': ts,
                              'message': {'model': 'm', 'content': [{'type': 'tool_use', 'id': uid, 'name': tool,
                                                                     'input': {'command': cmd + ' ' + M} if tool == 'Bash' else {'file_path': '/w/' + M}}]}})
                res = {'type': 'user', 'sessionId': sid, 'timestamp': ts, 'message': {'content': [
                    {'type': 'tool_result', 'tool_use_id': uid, 'is_error': err is not None, 'content': (err or 'ok') + '\n' + M + ' output'}]}}
                if deny:
                    res['toolDenialKind'] = deny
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
          for c in ('CA', 'CB', 'CC', 'CD', 'CE', 'CF', 'CG', 'CH', 'CI')]
FIT = lambda c: '%s needs the remedy word' % c.lower()  # noqa: E731
STOCK = {'CA': {'asked_at': T(2, 0), 'lessons': [{'id': U(900), 'created_at': T(1, 1), 'text': 'other ' + M}]},              # none fits: 1
         'CB': {'asked_at': T(2, 0), 'lessons': [{'id': U(901), 'created_at': T(1, 1), 'text': FIT('cb') + M}]},            # fits, before: 2
         'CF': {'asked_at': T(2, 0), 'lessons': [{'id': U(902), 'created_at': T(1, 1), 'text': FIT('cf') + M}]},            # fits: then in flight -> late
         'CC': {'asked_at': T(2, 0), 'lessons': [{'id': U(903), 'created_at': T(1, 1), 'text': FIT('cc') + M}]},
         'CD': {'asked_at': T(2, 0), 'lessons': [{'id': U(904), 'created_at': T(1, 1), 'text': FIT('cd') + M}]}}


def fake_keyer(items):
    """the step key by a made-up rule (the program word): 'nokey' gets none (the helper could not give one)"""
    out = []
    for x in items:
        w = (x.get('input') or {}).get('command', '').split()[:1]
        out.append(None if w == ['nokey'] else 'Bash:' + w[0] if x['tool'] == 'Bash' and w else x['tool'])
    return out


def repeated(root, rows, case, cmd, err, later_items, early_sent=True, later_end=None, sub=None, later_rows=()):
    """one earlier session (the same step failed, its task sent or not) and one later session with the unit at day 2, 12:00"""
    e, l = case + '-e', case + '-l'
    proj = P(root, 'p-' + case)
    proj.session(e, [('call', T(1, 10), case + '-u0', 'Bash', cmd, err)], mtime=1)
    rows += [S(e + 't', T(1, 9, 59), e), X(e + 't', T(1, 10, 10), e) if early_sent else E('learn_skipped', e + 't', T(1, 10, 10), e, hook='Stop', reason='trivial_task')]
    items = later_items + [('call', T(2, 12), case + '-u1', 'Bash', cmd, err)]
    if sub:
        proj.session(l, [('call', T(2, 11), case + '-m0', 'Read', '', None)], mtime=2)
        proj.session(l, items, sub=sub, mtime=3)
    else:
        proj.session(l, items, mtime=2)
    rows += [S(l + 't', T(2, 11, 59), l, **(later_rows[0] if later_rows else {}))]
    rows += later_end if later_end is not None else [X(l + 't', T(2, 12, 10), l)]
    rows += list(later_rows[1:])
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
    for r in rows:
        if r['task_session_id'] == 'k-noids':
            del r['top_patterns']
    pa = projects
    u = {}
    # ---- kind A (hand-made causes)
    u['A1'] = repeated(pa, rows, 'a1', 'ca run', 'ca: bad thing', [])
    u['A2'] = repeated(pa, rows, 'a2', 'cb run', 'cb: bad thing', [])
    u['A3'] = repeated(pa, rows, 'a3', 'cc run', 'cc: bad thing', [], later_rows=[{'ret': 2, 'top': [U(903), U(5)]}])
    u['A4'] = repeated(pa, rows, 'a4', 'cd run', 'cd: bad thing', [], sub='s4', later_rows=[{'inj': 1, 'shown': [U(904)]}])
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
    u['B6'] = repeated(pb, rows, 'b6', 'zed one', 'boom', [('lessons', T(2, 11, 59, 30), [(U(950), 'use zed with care')])],
                       later_end=[X('b6-lt', T(2, 12, 10), 'b6-l', used=[U(950)])])
    u['B5'] = repeated(pb, rows, 'b5', 'yak one', 'boom', [('lessons', T(2, 11, 59, 30), [(U(951), 'use yak with care')])])
    u['BOTHER'] = repeated(pb, rows, 'bo', 'xen one', 'boom', [('lessons', T(2, 11, 59, 30), [(U(952), 'unrelated words')])])
    u['BNONE'] = repeated(pb, rows, 'bn', 'wok one', 'boom', [])
    u['BLATE'] = repeated(pb, rows, 'bl', 'vim one', 'boom', [], later_rows=[{}, A(T(2, 12, 0, 5), 'bl-l', 9000, timed_out=True, ok=False)])
    u['BNOTSENT'] = repeated(pb, rows, 'bs', 'urn one', 'boom', [], early_sent=False)
    u['BNOKEY'] = repeated(pb, rows, 'bk', 'nokey one', 'boom', [])
    u['BTIME'] = repeated(pb, rows, 'bt', 'tan one', 'boom', [], later_rows=[{}, {'event': 'action_trigger', 'timestamp': T(2, 12, 0, 20), 'session_id': 'bt-l', 'ok': True}])
    P(projects, 'p-bf').session('bf-l', [('call', T(2, 12), 'bf-u1', 'Bash', 'sol one', 'boom')], mtime=6)
    rows += [S('bf-lt', T(2, 11, 59), 'bf-l'), X('bf-lt', T(2, 12, 10), 'bf-l')]
    P(projects, 'p-tmp').session('tmp-l', [('call', T(2, 12), 'tmp-u1', 'Bash', 'zed one', 'boom')], cwd='/tmp/x', mtime=7)   # a test run: left out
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
    ('k-fseen', '4'), ('k-fgate', '3'), ('k-noids', '7 ids_not_logged')])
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
    assert unit(r, 'af-u1')['station'] == 'first time' and unit(r, 'bf-u1')['station'] == 'first time'
    assert unit(r, world['u']['BNOKEY'])['station'] == '7 key_not_logged'
    assert r['read']['refused'] == 1 and not any(x['id'] == 'ar-u1' for x in r['units'])
    assert not any(x['id'] == 'tmp-u1' for x in r['units']) and r['read']['sessions_left_out_test_runs'] == 1
    assert {x['station'] for x in r['units'] if x['id'].endswith('-u0') and not x['id'].startswith('bk')} == {'first time'}  # the earlier occurrences themselves
    assert r['read']['failed'] == len(r['units']) and r['read']['refused'] == 1


# ---------------- the task rule moved from the measuring tool taskcount.py: same numbers on the same made-up rows ----------------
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


def test_task_rule_equals_taskcount():
    """golden numbers: taskcount.analyze(rows, '2026-01-01T10:00:00Z', '2026-01-01T11:00:00Z', [('…10:44:00Z', '…10:45:30Z')], 60) on these rows"""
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
    for f in (UT / 'ace_stations.py', Path(__file__)):
        s = f.read_text()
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
