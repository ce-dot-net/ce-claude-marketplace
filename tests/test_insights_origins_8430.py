"""The insights report follows the plugin's rows again: origin groups (a), sink sessions (b), plugin versions and definition breaks (c, d),
the newer rows (e), all logs of a machine (f), the headline per origin group (g) and repeated showing without use (h).
Synthetic rows only (no real log rows, no text fields but marker strings that must never be printed)."""
import json
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'plugins/ace/shared-hooks/utils'))
import ace_insights_analyzer as ai  # noqa: E402

T0 = datetime(2026, 12, 20, 10, 0, tzinfo=timezone.utc)
_n = [0]


def ts():
    _n[0] += 1
    return (T0 + timedelta(minutes=_n[0])).isoformat().replace('+00:00', 'Z')


def at(minutes):
    return (T0 + timedelta(minutes=minutes)).isoformat().replace('+00:00', 'Z')


def search(t, shown=1, origin=None, sess='s', ver=None, **kw):
    r = {'timestamp': ts(), 'event': 'search', 'hook': 'UserPromptSubmit', 'agent_type': 'main', 'session_id': sess, 'task_session_id': t, 'rendered_n': shown}
    if origin:
        r['searched_origin'] = origin
    if ver:
        r['plugin_version'] = ver
    r.update(kw)
    return r


def execu(t, shown, used, src='tokens', sess='s', **kw):
    r = {'timestamp': ts(), 'event': 'execution', 'hook': 'Stop', 'agent_type': 'main', 'session_id': sess, 'task_session_id': t,
         'patterns_used_count': shown, 'used_ids_count': used, 'used_source': src}
    r.update(kw)
    return r


def ev(name, t=None, sess='s', **kw):
    r = {'timestamp': ts(), 'event': name, 'session_id': sess}
    if t:
        r['task_session_id'] = t
    r.update(kw)
    return r


def sub(t, shown, used, sess='s', **kw):
    return [search(t, shown, sess=sess, hook='SubagentStart', agent_type='Explore', agent_id='ag-' + t, **kw),
            execu(t, shown, used, sess=sess, hook='SubagentStop', agent_type='Explore', agent_id='ag-' + t)]


def cells(line):
    return re.split(r'\s{2,}', line.strip())


def headline(t):
    lines = t.splitlines()
    i = next(k for k, x in enumerate(lines) if x.startswith('Did the search results help?'))
    j = lines.index(ai.FIXED_USED_LINE, i)
    return lines[i:j + 1]


def hrow(t, group):
    return next(cells(x) for x in headline(t) if cells(x)[0] == group)


def block(t, title):
    lines = t.splitlines()
    i = next(k for k, x in enumerate(lines) if x.startswith(title))
    out = [lines[i]]
    for x in lines[i + 1:]:
        if not x.startswith('  '):
            break
        out.append(x)
    return out


# ---------- a. origin groups ----------
def origin_rows():
    return [search('p1', 2, origin='composer'), execu('p1', 2, 1, src='model'),
            search('m1', 3, origin='peer'), execu('m1', 3, 0, src='none'),
            search('m2', 1, origin='scheduled-trigger'), ev('learn_skipped', 'm2', reason='no_substantial_work'),
            search('r1', 1, origin='relay', declared_machine=True), execu('r1', 1, 1, src='tokens'),  # a relay row of a private build (relay never shipped): read as 'other'
            ev('search_skipped', reason='machine_prompt', origin='task-notification', wrapper='notification', stretch_task_session_id='st1'),
            execu('st1', 0, 0, src='none'),
            ev('search_skipped', reason='machine_prompt', origin=None, wrapper='agent_message', is_meta=True, stretch_task_session_id='st2'),
            ev('trace_sinked', 'st2', trace_id='q2', error=None),
            search('pa', 2, origin='composer'), execu('pa', 2, 1, partial=True),
            search('u1', 1), execu('u1', 1, 1, src='tokens'),
            search('u2', 1), execu('u2', 1, 0, src='none', self_eval='not_run_machine'),
            search('u3', 1), execu('u3', 1, 1, src='model', self_eval='answered')] + sub('sa', 4, 2)


def test_a1_every_task_has_one_origin_group():
    g = {r['tsid']: r['group'] for r in ai.task_records(origin_rows())}
    assert g == {'p1': 'person (typed)', 'u3': ai.G_INFER, 'm1': 'peer or notification', 'm2': 'peer or notification',
                 'st1': 'peer or notification', 'st2': 'peer or notification', 'u2': 'peer or notification', 'r1': 'main, origin other or not logged',
                 'pa': 'partial trace (main)', 'u1': 'main, origin other or not logged', 'sa': 'sub-agent'}


def test_a2_headline_rows_per_group_person_first():
    t = ai.relevance_report(origin_rows())
    groups = [cells(x)[0] for x in headline(t)[2:] if cells(x)[0] in ai.GROUPS]
    assert groups == ['person (typed)', ai.G_INFER, 'peer or notification', 'sub-agent', 'partial trace (main)', 'main, origin other or not logged']
    assert 'relay' not in ai.GROUPS
    assert hrow(t, 'person (typed)') == ['person (typed)', '1', '1/1 (n < 20)', '2', '1', '0', '1', '0', '0', '0', '0', '0', '-']
    assert hrow(t, ai.G_INFER) == [ai.G_INFER, '1', '1 by construction', '1', '1', '0', '1', '0', '0', '0', '0', '0', '-']
    assert hrow(t, 'peer or notification') == ['peer or notification', '5', '3/5 (n < 20)', '4', '0', '0', '0', '0', '0', '0', '0', '1',
                                               'sinked without counts 1, skipped:no_substantial_work 1']
    assert hrow(t, 'sub-agent')[:5] == ['sub-agent', '1', '1/1 (n < 20)', '4', '2']


def test_a3_no_share_over_100_percent_numerator_and_denominator_from_one_set():
    rows = []
    for i in range(3):
        rows += [search('f%d' % i, 1, origin='composer'), execu('f%d' % i, 1, 1), ev('learn_dispatched', 'f%d' % i)]
    for i in range(5):
        rows += [search('p%d' % i, 1, origin='composer'), execu('p%d' % i, 1, 0, partial=True), ev('learn_dispatched', 'p%d' % i)]
    t = ai.relevance_report(rows)
    assert 'learn outcome 8/8 (n < 20)' in t                     # was 'learn outcome 8/3': partial tasks in the numerator only
    for x in re.findall(r'\((\d+\.\d)%\)', t):
        assert float(x) <= 100.0
    for r in ai.task_records(rows):
        assert r['group'] in ai.GROUPS


def test_a4_small_samples_print_counts_only_below_20():
    def rows(n):
        out = []
        for i in range(n):
            out += [search('n%d' % i, 1, origin='composer'), execu('n%d' % i, 1, 1)]
        return out
    r19 = hrow(ai.relevance_report(rows(19)), 'person (typed)')
    assert r19[1] == '19' and r19[2] == '19/19 (n < 20)' and not any('%' in c for c in r19)
    r20 = hrow(ai.relevance_report(rows(20)), 'person (typed)')
    assert r20[2] == '20/20 (100.0%)' and 'n < 20' not in ' '.join(r20)
    assert ai._share(3, 19) == '3/19 (n < 20)' and ai._share(3, 20) == '3/20 (15.0%)' and ai._share(0, 0) == '0/0 (n/a)'


# ---------- b. sink sessions ----------
def sink_rows():
    return [search('k1', 3, origin='composer', sess='sk', ver='8.4.99'),
            ev('trace_sinked', 'k1', sess='sk', trace_id='qa', path='/tmp/secretmarkpath/ace-trace-qa.json', bytes=10, steps=2, error=None, plugin_version='8.4.99'),
            search('k2', 2, sess='sk'), ev('trace_sinked', 'k2', sess='sk', trace_id='qb', error=None),
            search('k3', 1, origin='composer', sess='sk'), ev('trace_sinked', 'k3', sess='sk', trace_id='qc', error=None)]


def write_sink(d):
    d.mkdir()
    (d / 'ace-trace-qa.json').write_text(json.dumps({'session_id': 'k1', 'playbook_used': ['ace-a', 'ace-b', 'ace-c'], 'applied_log_ids': [11, 12],
                                                     'evidence_source': 'self_eval', 'task': 'User request: secretmark task text',
                                                     'trajectory': [{'output': 'secretmark output'}], 'interactive': True}))
    (d / 'ace-trace-other.json').write_text(json.dumps({'session_id': 'k2', 'playbook_used': ['ace-a', 'ace-d'], 'applied_log_ids': [],
                                                        'evidence_source': 'none', 'task_origin': 'peer'}))
    (d / 'ace-trace-bad.json').write_text('not json')
    (d / 'notes.txt').write_text('secretmark')
    return d


def test_b1_sinked_tasks_without_the_sink_files_are_named_not_hidden():
    recs = {r['tsid']: r for r in ai.task_records(sink_rows())}
    assert all(not recs[k]['countable'] and recs[k]['reason'] == 'sinked without counts' for k in ('k1', 'k2', 'k3'))
    t = ai.relevance_report(sink_rows())
    assert 'sinked tasks with unknown counts: 3' in t and '--sink-dir' in t
    assert 'secretmark' not in t


def test_b2_sink_dir_gives_shown_and_used_by_trace_id_else_task_id(tmp_path):
    sink = ai.load_sink_dir(str(write_sink(tmp_path / 'sink')))
    assert (sink['files'], sink['unreadable']) == (3, 1)
    recs = {r['tsid']: r for r in ai.task_records(sink_rows(), sink)}
    k1, k2, k3 = recs['k1'], recs['k2'], recs['k3']
    assert (k1['group'], k1['countable'], k1['shown'], k1['used'], k1['ev']['self_eval']) == ('person (typed)', True, 3, 2, 2)
    assert (k2['group'], k2['countable'], k2['shown'], k2['used']) == ('peer or notification', True, 2, 0)   # task_origin of the trace
    assert not k3['countable']
    t = ai.relevance_report(sink_rows(), sink=sink)
    assert 'sinked tasks with unknown counts: 1' in t and 'secretmark' not in t


def test_b3_cli_sink_dir_line(tmp_path, capsys):
    log = tmp_path / 'proj' / '.claude' / 'data' / 'logs'
    log.mkdir(parents=True)
    rows = sink_rows()
    for r in rows:
        r['timestamp'] = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
    (log / 'ace-relevance.jsonl').write_text('\n'.join(json.dumps(r) for r in rows) + '\n')
    ai.main(['--mode', 'text', '--hours', '24', '--logs', str(log / 'ace-relevance.jsonl'), '--sink-dir', str(write_sink(tmp_path / 'sink'))])
    out = capsys.readouterr().out
    assert 'sink dir: 3 trace files, 1 unreadable' in out and 'sinked tasks with unknown counts: 1' in out and 'secretmark' not in out


# ---------- c / d. plugin versions, definition breaks ----------
def version_rows():
    return [search('v4', 1, sess='d'), execu('v4', 1, 1, sess='d'),
            search('v1', 2, sess='a', ver='8.4.25'), execu('v1', 2, 1, sess='a'), ev('learn_dispatched', 'v1', sess='a', plugin_version='8.4.25'),
            search('v3', 1, origin='composer', sess='c', ver='8.4.99'), execu('v3', 1, 0, src='none', sess='c'),
            search('v2', 1, sess='b', ver='8.4.28'), execu('v2', 1, 1, sess='b', self_eval='answered')]


def test_c1_per_version_table_private_builds_apart_breaks_named():
    t = ai.relevance_report(version_rows())
    tab = block(t, 'By plugin version')
    rows = [cells(x) for x in tab[2:] if len(cells(x)) > 2]
    assert [(r[0], r[1]) for r in rows] == [('before 8.4.24 / unknown', 'main, origin other or not logged'), ('8.4.25', 'main, origin other or not logged'),
                                           ('8.4.28', ai.G_INFER), ('8.4.99 (private build)', 'person (typed)')]
    txt = '\n'.join(tab)
    assert "'before 8.4.24 / unknown' holds rows of every older version" in txt
    assert 'definition break 8.4.26, 8.4.27, 8.4.28 between 8.4.25 and 8.4.28: not comparable, not added' in txt
    assert 'private builds (patch 90 and up): their own rows, never merged with released versions' in txt
    assert txt.index('8.4.28') < txt.index('private builds') < txt.index('8.4.99 (private build)')


def test_c2_no_share_across_a_break_headline_and_detail_are_the_newest_era():
    t = ai.relevance_report(version_rows())
    assert headline(t)[0].startswith('Did the search results help? (versions: 8.4.28, chosen as no released version has 20 tasks')
    assert [cells(x)[0] for x in headline(t)[2:-2] if cells(x)[0] in ai.GROUPS] == [ai.G_INFER]
    assert 'Detail lines below: versions of the headline block only' in t
    assert 'Main tasks: 1 · with execution 1' in t
    one = ai.relevance_report([search('x', 1, ver='8.4.28'), execu('x', 1, 1)])
    assert 'Detail lines below' not in one                     # one era: nothing is left out


def test_c3_interactive_and_headless_apart():
    rows = [search('i1', 1, origin='composer', sess='i'), execu('i1', 1, 1, sess='i'), ev('session_end', sess='i', reason='clear', will_remove=True, interactive=True),
            search('h1', 1, origin='composer', sess='h'), execu('h1', 1, 1, sess='h'), ev('session_end', sess='h', reason='other', will_remove=False, interactive=False),
            search('x1', 1, origin='composer', sess='x'), execu('x1', 1, 1, sess='x')]
    tab = [cells(x) for x in block(ai.relevance_report(rows), 'By session mode')[2:]]
    assert [(r[0], r[1], r[2]) for r in tab] == [('interactive', 'person (typed)', '1'), ('headless', 'person (typed)', '1'), ('mode unknown', 'person (typed)', '1')]


def test_d_the_definition_breaks_run_to_8430_and_the_footer_is_gone():
    t = ai.relevance_report([search('a', 1)])
    assert 'What changed' not in t                                   # the footer left the ordinary output; the breaks still split the tables
    assert [v for v, _ in ai._BREAKS] == [(8, 4, 18), (8, 4, 23), (8, 4, 25), (8, 4, 26), (8, 4, 27), (8, 4, 28), (8, 4, 29), (8, 4, 30)]
    for _, x in ai._BREAKS:
        for gone in ('unreleased', 'this branch', '8.4.99', '8.4.101', '8.4.90'):
            assert gone not in x, gone
    b = dict(ai._BREAKS)[(8, 4, 30)]
    for k in ('machine stretches', 'person task counts', 'domain_shift', 'sub-agent', 'full steps off'):
        assert k in b, k


# ---------- e. the newer rows ----------
def test_e1_evidence_counters_and_declaration_rows_per_group():
    rows = [search('e1', 2, origin='composer'), execu('e1', 2, 2, src='both', used_evidence={'declared': 1, 'self_eval': 1, 'token': 0, 'mentioned': 0}),
            ev('declaration', 'e1', agent_type='main', agent_id=None, declared=2, own=1, bare=1, task=0, shown=2, not_shown=0, form='lines',
               ids=[{'id': 'ace-a', 'class': 'declared_own'}]),
            search('e2', 1, origin='composer'), execu('e2', 1, 0, src='none', used_evidence={'declared': 0, 'self_eval': 0, 'token': 0, 'mentioned': 0}),
            ev('declaration', 'e2', agent_type='main', agent_id=None, declared=0, own=0, bare=0, task=0, shown=1, not_shown=0, no_line=True)]
    t = ai.relevance_report(rows)
    assert 'used_evidence on execution rows, person (typed): rows 2 · declared 1 · self_eval 1 · token 0 · mentioned 0' in t
    assert 'declaration rows, person (typed): rows 2 · lessons shown 3 · declared ids 2 (own 1, bare 1, task 0) · no_line 1 · empty 0 · none 0 · declared but not shown 0' in t
    assert hrow(t, 'person (typed)') == ['person (typed)', '2', '2/2 (n < 20)', '3', '2', '1', '1', '0', '0', '0', '0', '0', '-']


def vote_rows():
    return [ev('session_end', sess='v', reason='clear', will_remove=True, interactive=True),
            ev('reaction_seen', sess='v', reaction_id='R1', path='typed', target_kind='task', target_state='final'),
            ev('rejection_check', sess='v', failed=None, reaction_id='R1'), ev('upvote_check', sess='v', failed='model_no'),
            ev('vote_cast', sess='v', reaction_id='R1', kind='downvote', path='typed'),
            ev('vote_flushed', sess='v', reaction_id='R1', trace_id='VT1', kind='downvote'),
            ev('vote_delivered', sess='v2', trace_id='VT1'),
            ev('vote_cast', sess='v', reaction_id='R2', path='key'),
            ev('vote_cast', sess='v', reaction_id='R3', path='key'), ev('vote_dropped', sess='v', reaction_id='R3', reason='expired'),
            ev('vote_refused', sess='v', reaction_id='R4', reason='voted'),
            ev('vote_cast', sess='v', reaction_id='R5'), ev('vote_flushed', sess='v', reaction_id='R5', trace_id='VT5'),
            ev('learn_requeued', trace_id='VT5', reason='send_failed'),
            ev('learn_lost', trace_id='OTHER', reason='gave_up'),
            ev('session_end', sess='hv', reason='other', will_remove=False, interactive=False),
            ev('reaction_seen', sess='hv', reaction_id='R6', path='typed')]


def test_e2_reaction_and_vote_funnel_last_row_decides():
    t = ai.relevance_report(vote_rows())
    assert 'reaction_seen 1 (path: typed 1) · headless chances (interactive false) 1, apart' in t
    assert 'rejection_check 1 by failed: none 1 · upvote_check 1 by failed: model_no 1' in t
    assert "rows joined by the vote's trace id: learn_requeued 1, vote_delivered 1 · vote_delivered without its vote in the rows read: 0" in t
    assert 'vote rows:' not in t and 'per vote' not in t             # the two lines left the ordinary output


def test_e3_action_search():
    rows = [ev('action_trigger', ok=True, arm='treatment', shown=True, delivered_step=0, search_ms=1000),
            ev('action_trigger', ok=True, arm='treatment', shown=True, delivered_step=2, search_ms=3000),
            ev('action_trigger', ok=False, task_ended=True, delivered_step=1, search_ms=2000),
            ev('action_trigger', ok=False, timed_out=True, search_ms=6000),
            ev('action_trigger', ok=True, arm='control', shown=False, lesson_ids=['ace-x'], search_ms=1500),
            ev('action_trigger', ok=False, timed_out=False, tool_failed=True)]
    t = ai.relevance_report(rows)
    assert ('started 6 · delivered 2 (step 0 1, step 2 1) · task ended before delivery 1 · never delivered 2 (timed_out 1, tool_failed 1) · '
            'control arm (search only, nothing shown by design) 1') in t
    assert 'search_ms median 2000 (n < 20) · p90 - (over 5 rows with a time)' in t


def test_e4_turn_ends_by_attached_word_and_group():
    rows = [search('te1', 1, origin='composer'), ev('turn_end', 'te1', agent_id=None, attached='own', tools=3),
            ev('turn_end', agent_id=None, attached='cleared', reason='aborted', tools=0), ev('turn_end', 'sx', agent_id='A', attached='own')]
    tab = block(ai.relevance_report(rows), 'Turn ends')
    assert tab[1:] == ['  person (typed): own 1', '  sub-agent: own 1', '  not linked: cleared:aborted 1']


def test_e5_session_end_rows_print_no_block_and_still_give_the_mode():
    rows = [ev('session_end', sess='s1', reason='clear', will_remove=True, interactive=True), ev('session_folder_removed', sess='s1', reason='clear'),
            ev('session_end', sess='s4', reason='resume', will_remove=True), ev('session_folder_kept', sess='s4', reason='resume', why='busy')]
    t = ai.relevance_report(rows)
    assert 'Session ends' not in t and 'session_end 2' not in t and 'session_folder' not in t
    assert ai._sess_modes(rows) == {'s1': True}                      # the mode table still reads session_end.interactive


def test_e6_machine_tasks_closed_by_a_peer_and_their_skips():
    rows = [ev('machine_task_closed_by_peer', 'mt1', was='open', sent=True), ev('machine_task_closed_by_peer', 'mt2', was='deferred', sent=False, why='no_work'),
            ev('search_skipped', reason='human_task_open', machine_kind='peer'), ev('search_skipped', reason='deferred_task_pending', machine_kind='peer')]
    t = ai.relevance_report(rows)
    assert 'Machine tasks closed by a peer message: 2 (was: deferred 1, open 1; why: no_work 1, none 1) · prompt skips human_task_open 1, deferred_task_pending 1' in t


def test_e7_prompt_skips_by_reason_kind_meta():
    rows = [ev('search_skipped', reason='machine_prompt', is_meta=True), ev('search_skipped', reason='machine_prompt', is_meta=True),
            ev('search_skipped', reason='machine_prompt', machine_kind='relay', is_meta=False, declared_machine=True),
            ev('search_skipped', reason='prompt_too_short', is_meta=False, machine_kind=None)]
    tab = [cells(x) for x in block(ai.relevance_report(rows), 'Prompt skips')[2:]]
    assert tab == [['machine_prompt', '-', 'yes', '2'], ['machine_prompt', 'relay', 'no', '1'], ['prompt_too_short', '-', 'no', '1']]  # the private-build relay row: tolerated, no column of its own


def test_e8_a_block_without_rows_is_one_line():
    t = ai.relevance_report([search('only', 1, origin='composer')])
    for k in ('Evidence (used_evidence, declaration rows): none in this log', 'Reactions and votes: none in this log',
              'Search while an action runs, for the next steps (action_trigger rows): none in this log', 'Turn ends (turn_end rows): none in this log',
              'Machine tasks closed by a peer message: none in this log',
              'Prompt skips (search_skipped): none in this log'):
        assert k in t, k


def test_e9_rows_not_read_are_named_in_one_line():
    rows = [search('a', 1), ev('brand_new_event'), ev('brand_new_event'), ev('another_one'), {'timestamp': ts(), 'event': 'SECRETMARK free text'},
            ev('vote_cast', reaction_id='z')]
    t = ai.relevance_report(rows + [5, 'x'])
    assert 'rows not read by this tool: brand_new_event 2, another_one 1 · rows without a plain event name 1' in t
    assert 'rows that are not a JSON object (skipped): 2' in t and 'SECRETMARK' not in t


# ---------- f. all logs of a machine ----------
def _w(p, rows):
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text('\n'.join(json.dumps(r) for r in rows) + '\n')


def _now():
    return datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')


def test_f1_find_logs_walks_seven_levels_and_skips_node_modules_git_worktrees(tmp_path):
    root = tmp_path / 'root'
    L = '.claude/data/logs'
    keep = [root / 'a/proj1' / L / 'ace-relevance.jsonl', root / 'a/proj1' / L / 'ace-relevance.1.jsonl', root / 'b/proj2' / L / 'ace-relevance.jsonl']
    skip = [root / 'a/proj1' / L / 'ace-relevance.prev.jsonl', root / 'node_modules/x' / L / 'ace-relevance.jsonl',
            root / 'c/.claude/worktrees/w' / L / 'ace-relevance.jsonl', root / '.git/y' / L / 'ace-relevance.jsonl',
            root / 'd1/d2/d3/d4/d5' / L / 'ace-relevance.jsonl']
    for p in keep + skip:
        _w(p, [{'event': 'search'}])
    import os
    assert ai.find_logs([str(root), str(tmp_path / 'missing')]) == sorted(os.path.realpath(str(p)) for p in keep)
    assert ai.project_of('/x/y/proj/.claude/data/logs/ace-relevance.jsonl') == ('/x/y/proj', 'y/proj')


def test_f2_all_logs_per_project_table_and_the_vote_join_across_files(tmp_path, capsys):
    root = tmp_path / 'root'
    L = '.claude/data/logs'
    p1 = [search('f1', 2, origin='composer', sess='fa'), execu('f1', 2, 1, sess='fa'),
          ev('vote_cast', sess='fa', reaction_id='RX'), ev('vote_flushed', sess='fa', reaction_id='RX', trace_id='VTX')]
    p1b = [search('f2', 1, origin='composer', sess='fa'), execu('f2', 1, 0, src='none', sess='fa')]
    p2 = [search('g1', 1, origin='composer', sess='fb'), execu('g1', 1, 1, sess='fb'), ev('vote_delivered', sess='fb', trace_id='VTX')]
    for rows in (p1, p1b, p2):
        for r in rows:
            r['timestamp'] = _now()
    _w(root / 'a/proj1' / L / 'ace-relevance.jsonl', p1)
    _w(root / 'a/proj1' / L / 'ace-relevance.1.jsonl', p1b)
    _w(root / 'a/proj1' / L / 'ace-relevance.prev.jsonl', [ev('prev_marker_event')])
    _w(root / 'node_modules/x' / L / 'ace-relevance.jsonl', [ev('nm_marker_event')])
    _w(root / 'b/proj2' / L / 'ace-relevance.jsonl', p2)
    ai.main(['--mode', 'text', '--hours', '24', '--all-logs', str(root)])
    out = capsys.readouterr().out
    assert out.index('Per project') < out.index('Did the search results help?')
    tab = [cells(x) for x in block(out, 'Per project')[2:]]
    assert [(r[0], r[2], r[3]) for r in tab] == [('a/proj1', 'person (typed)', '2'), ('b/proj2', 'person (typed)', '1')]
    assert "rows joined by the vote's trace id: vote_delivered 1 · vote_delivered without its vote in the rows read: 0" in out  # the join across files
    assert 'marker_event' not in out and 'logs read: 3 files of 2 projects' in out
    assert str(tmp_path) not in out                            # the project is its last two path parts only


def test_f3_default_call_of_the_mod_still_works(tmp_path, capsys, monkeypatch):
    log = tmp_path / '.claude/data/logs/ace-relevance.jsonl'
    rows = [search('d1', 1, origin='composer'), execu('d1', 1, 1)]
    for r in rows:
        r['timestamp'] = _now()
    _w(log, rows)
    monkeypatch.setattr(ai, '_resolve_relevance_path', lambda: log)
    assert ai.main(['--mode', 'text', '--hours', '24']) == 0
    out = capsys.readouterr().out
    assert out.startswith('[ACE Recap] Last 24h:') and 'Did the search results help?' in out and 'Per project' not in out


# ---------- g. the headline block ----------
def test_g_headline_title_header_legend_and_the_one_fixed_line():
    t = ai.relevance_report(origin_rows())
    h = headline(t)
    assert ai.FIXED_USED_LINE == ('used means the answer followed the lesson, not that the lesson made the difference '
                                  '(measured 2026-12-26 on 24 sub-agent tasks: 70 % of declared lessons were followed; 1 of 33 added something the brief did not say)')
    assert t.count(ai.FIXED_USED_LINE) == 1 and h[-1] == ai.FIXED_USED_LINE
    assert cells(h[1]) == ['group', 'tasks', 'speaks for', 'shown', 'used', 'declared', 'self-eval', 'token', 'mentioned', 'both', 'unknown evidence', 'nothing shown', 'the rest mainly']
    assert any(x.strip().startswith('legend:') for x in h)
    assert '  legend: automation that types into a terminal, and sdk or channel messages, look like a person in released rows' in h
    assert ai.relevance_report([]).splitlines()[0] == 'Did the search results help? none in this log'


# ---------- h. repeated showing without use ----------
def repeat_rows():
    L1, L2 = 'lessonid-aaa1', 'lessonid-bbb2'

    def task(t, m, ids, used, sess='r', exec_=True):
        out = [dict(search(t, len(ids), origin='composer', sess=sess, shown_ids=ids), timestamp=at(m))]
        if exec_:
            out.append(dict(execu(t, len(ids), len(used), sess=sess, used_ids=used, pattern_ids=ids), timestamp=at(m + 1)))
        return out
    rows = task('A', 0, [L1, L2], [L1]) + task('B', 60, [L1, L2], []) + task('C', 30 * 60, [L2], []) + task('D', 120, [L2], [], sess='r2') + \
        task('E', 180, [L1], [], exec_=False)
    for r in rows:
        r['_ace_project'] = 'p/one'
    return rows


def test_h_repeated_showing_without_use_ids_counted_never_printed():
    s = ai.repeat_stats(ai.task_records(repeat_rows()))
    assert (s['in_context']['never'], s['across_subs']['never'], s['across_sessions']['never'], s['showings'], s['distinct']) == (1, 0, 1, 7, 2)
    assert (s['ids_known'], s['used_known'], s['tasks_with_shown']) == (5, 4, 5)
    t = ai.relevance_report(repeat_rows())
    tab = [cells(x) for x in block(t, 'Repeated showing without use')[2:] if not x.strip().startswith('a sub-agent run')]
    assert tab == [['total', '2', '7', '1/7 (n < 20)', '0/7 (n < 20)', '1/7 (n < 20)', '0', '5/5', '4/5']]
    assert 'lessonid-' not in t


# ---------- text-free, deterministic, robust ----------
def marker_rows():
    M, m = 'SECRETMARK x', 'secretmark'
    return [search('t1', 2, origin='composer', user_prompt=m + ' prompt', search_query=m, top_patterns=[m], shown_ids=['SECRETMARK-id'], engine_reason=M, gate_mode=M),
            execu('t1', 2, 1, src=M, used_ids=['SECRETMARK-id'], used_evidence={M: 3}, self_eval=M),
            ev('learn_skipped', 't9', reason=M), ev('search_skipped', reason=M, machine_kind=M, origin=M, wrapper=M, stretch_task_session_id='st9'),
            ev('trace_sinked', 't1', trace_id='q1', path='/x/' + m + '/f.json', error=m + ' error'),
            ev('domain_shift', file_path='/x/' + m, rendered_n=1), ev('error', location='mod.search', error=m),
            ev('task_replaced', 't1', by=M), ev('turn_end', 't1', attached=M, reason=M),
            ev('rejection_check', failed=M, reaction_id=M), ev('reaction_seen', path=M, reaction_id=M), ev('vote_cast', reaction_id=M, path=M),
            ev('vote_dropped', reaction_id=M, reason=M), ev('vote_refused', reaction_id='r', reason=M),
            ev('session_end', reason=M, will_remove=True), ev('session_folder_kept', why=M),
            ev('machine_task_closed_by_peer', 't1', was=M, why=M), ev('declaration', 't1', form=M, declared=1),
            ev('action_trigger', ok=True, shown=True, delivered_step=0, arm=M), ev(M), search('t2', 1, plugin_version=M, searched_origin=M)]


def test_text_free_no_free_text_value_is_ever_printed(tmp_path):
    sink = tmp_path / 's'
    sink.mkdir()
    (sink / 'ace-trace-q1.json').write_text(json.dumps({'session_id': 't1', 'playbook_used': ['a'], 'applied_log_ids': [1], 'task': 'secretmark task',
                                                        'task_origin': 'SECRETMARK peer', 'trajectory': [{'input': 'secretmark'}]}))
    rows = marker_rows()
    for t in (ai.relevance_report(rows, sink=ai.load_sink_dir(str(sink))), ai.generate_text_report(rows, hours=10 ** 6)):
        assert 'SECRETMARK' not in t and 'secretmark' not in t
        assert 'Relevance analysis not possible' not in t


def test_deterministic_same_input_same_output_in_any_order():
    rows = origin_rows() + vote_rows() + sink_rows() + version_rows() + repeat_rows()
    a = ai.relevance_report(rows)
    assert a == ai.relevance_report(list(reversed(rows))) == ai.relevance_report(rows)


BAD = [[], {}, 5, 'x', None, True, [1], {'a': 1}, 1.5]


def test_robust_wrong_types_never_raise():
    fields = ['searched_origin', 'plugin_version', 'used_evidence', 'shown_ids', 'used_ids', 'pattern_ids', 'delivered_step', 'search_ms', 'attached',
              'will_remove', 'reaction_id', 'trace_id', 'interactive', 'headless', 'declared', 'stretch_task_session_id', 'wrapper', 'self_eval', 'was',
              'why', 'failed', 'path', 'ok', 'shown', 'task_ended', 'arm', 'machine_kind', 'is_meta', 'declared_machine', '_ace_project', 'event',
              'timestamp', 'session_id', 'task_session_id', 'agent_id']
    base = origin_rows() + vote_rows() + sink_rows() + version_rows() + repeat_rows() + marker_rows()
    for f in fields:
        for bad in BAD:
            rows = [dict(r, **{f: bad}) for r in base]
            t = ai.relevance_report(rows)
            assert 'Relevance analysis not possible' not in t, (f, bad)
            assert 'Did the search results help?' in t


def test_e10_show_receipts_count_right_on_rows_of_both_generations():
    old = [ev('show_receipt', status='enqueued', origin='prompt', ids=2), ev('show_receipt', status='sent'), ev('show_receipt', status='skipped', reason='no_ids'),
           ev('show_receipt', status='not_written', count=2)]
    new = [ev('show_receipt', status='enqueued', origin='prompt', ids=1, retrieval_id='r1', receipt_call=7), ev('show_receipt', status='sent', receipt_call=7),
           ev('show_receipt', status='not_shown', retrieval_id='r2', receipt_call=8, origin='prompt'), ev('show_receipt', status='not_written', count_up_to=3),
           search('rc', 1, receipt='queued', retrieval_id='r1', receipt_call=7)]
    tab = block(ai.relevance_report(old + new), 'Show receipts')
    assert tab[0].startswith('Show receipts (one receipt = one enqueued, skipped or dropped row; the rows carry no receipt id): 3 ')
    assert '  not shown by the host (not_shown rows, no receipt): 1 · not written at the session end: up to 5 (count_up_to, older rows count)' in tab
