"""Labels that say what the numbers are: the headline era rule, inferred versus carried origin, the self_eval truth table on the
released writers' field set, repeats per context, and the smaller label fixes. Synthetic rows only."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'plugins/ace/shared-hooks/utils'))
import ace_insights_analyzer as ai  # noqa: E402
from test_insights_origins_8430 import search, execu, ev, sub, cells, block, headline, hrow, ts  # noqa: E402


def released_search(t, ver, sess='s'):
    """a main search row with the field set of the released writer (no searched_origin before the unreleased branch)"""
    return {'timestamp': ts(), 'event': 'search', 'hook': 'UserPromptSubmit', 'agent_type': 'main', 'session_id': sess, 'project_id': 'prj',
            'task_session_id': t, 'patterns_injected': 2, 'rendered_n': 2, 'gate_mode': 'rerank', 'pool_n': 10, 'hidden_in_gaps_n': 0,
            'engine': 'lib', 'engine_reason': 'ok', 'source': 'mod', 'plugin_version': ver, 'user_prompt': 'secretmark', 'shown_ids': ['ace-1', 'ace-2']}


def released_exec(t, ver, word=None, sess='s', used=1):
    """the execution row of plugins/ace/mod/handlers/turn.ts at v8.4.29 (row()): exactly its keys; self_eval only from 8.4.28, used_evidence from 8.4.26;
    the learn child writes it, so it carries no plugin_version"""
    r = {'timestamp': ts(), 'event': 'execution', 'hook': 'Stop', 'session_id': sess, 'project_id': 'prj', 'agent_type': 'main',
         'patterns_used_count': 2, 'pattern_ids': ['ace-1', 'ace-2'], 'tools_executed': 3, 'state_changing_tools': 1, 'success': None, 'failed_steps': 0,
         'outcome_rule': 'r1', 'execution_time_seconds': 1.25, 'learning_sent': True, 'used_ids_count': used, 'used_source': 'model' if used else 'none',
         'source': 'mod', 'agent_id': None, 'task_session_id': t, 'render_cohort': None}
    if used:
        r['used_ids'] = ['ace-1']
    v = tuple(int(x) for x in ver.split('.'))
    if v >= (8, 4, 26):
        r['used_evidence'] = {'declared': 0, 'mentioned': 0, 'self_eval': used, 'token': 0}
    if word is not None:
        r['self_eval'] = word
        if word == 'not_run_partial':
            r['partial'] = True  # notRun is not_run_partial only for a partial trace, whose row carries partial: true
    return r


def test_truth_table_of_the_self_eval_word_per_released_version():
    want = {}
    rows = []
    for ver in ('8.4.24', '8.4.25', '8.4.26', '8.4.27'):
        t = 'x' + ver
        rows += [released_search(t, ver, sess=t), released_exec(t, ver, sess=t)]
        want[t] = 'main, origin other or not logged'                     # no word: the rows do not say who opened the task
    words = {'not_run_machine': 'peer or notification', 'not_run_partial': 'partial trace (main)'}
    for w in ('answered', 'answered_none', 'unparsable', 'timeout', 'failed', 'flushed', 'not_run_none_shown', 'not_run_headless', 'not_run_switch'):
        words[w] = ai.G_INFER
    for ver in ('8.4.28', '8.4.29'):
        for w, g in words.items():
            t = '%s-%s' % (ver, w)
            rows += [released_search(t, ver, sess=t), released_exec(t, ver, w, sess=t)]
            want[t] = g
    got = {r['tsid']: r['group'] for r in ai.task_records(rows)}
    assert got == want
    t = ai.relevance_report(rows)
    tab = block(t, 'By plugin version')
    assert all(cells(x)[1] != 'person (typed)' for x in tab[2:] if len(cells(x)) > 2)   # released rows never claim a typed person
    assert '  8.4.24 to 8.4.27: the rows do not say who opened a main task' in t
    i = next(k for k, x in enumerate(tab) if 'the rows do not say who opened' in x)
    assert cells(tab[i + 1])[0] == '8.4.24' and 'secretmark' not in t


def _many(prefix, n, ver, sess):
    out = []
    for i in range(n):
        out += [search('%s%d' % (prefix, i), 1, origin='composer', sess=sess, ver=ver), execu('%s%d' % (prefix, i), 1, 1, sess=sess)]
    return out


def test_headline_is_the_newest_released_version_with_20_tasks_private_builds_apart():
    rows = _many('a', 21, '8.4.25', 'a') + _many('b', 25, '8.4.28', 'b') + _many('c', 3, '8.4.29', 'c') + _many('p', 3, '8.4.99', 'p')
    t = ai.relevance_report(rows)
    h = headline(t)
    assert h[0].startswith('Did the search results help? (versions: 8.4.28, chosen as the newest released version with at least 20 tasks')
    assert hrow(t, 'person (typed)')[1] == '25'
    # the private-builds rows are printed ONCE, in 'By plugin version'; the headline block only points there
    assert "  private builds: 3 tasks (8.4.99 (private build)), their own rows in 'By plugin version' below" in h
    assert 'private builds (never the headline; their own rows):' not in t
    tables = [x for x in t.splitlines() if cells(x)[:3] == ['8.4.99 (private build)', 'person (typed)', '3'] and len(cells(x)) == 14]
    assert len(tables) == 1 and tables[0] in block(t, 'By plugin version')
    # none has 20: the released version with the most tasks; private builds never
    t2 = ai.relevance_report(_many('a', 5, '8.4.25', 'a') + _many('b', 3, '8.4.28', 'b') + _many('p', 9, '8.4.99', 'p'))
    assert headline(t2)[0].startswith('Did the search results help? (versions: 8.4.25, chosen as no released version has 20 tasks: the one with the most (5)')
    t3 = ai.relevance_report(_many('p', 4, '8.4.99', 'p'))
    assert t3.splitlines()[0] == 'Did the search results help? none in this log (no released version in this log: private builds only, see below)'


def test_tasks_without_a_learn_row_and_the_long_prompt_hint():
    rows = [search('n1', 1), ev('learn_skipped', 'n1', reason='no_substantial_work'), search('n2', 1), ev('task_replaced', 'n2', by='human_prompt'),
            search('i1', 1), execu('i1', 1, 1, self_eval='answered'),
            ev('rejection_check', failed='too_long_for_judge'), ev('rejection_check', failed='no_phrase'), ev('rejection_check', failed='no_phrase')]
    h = headline(ai.relevance_report(rows))
    assert '  main tasks without a learn row: 2 (person or machine unknown): replaced 1, skipped as no substantial work 1' in h
    assert any(("long typed prompts (often automation or pasted briefs): 1/3 (n < 20)" in x) and ai.G_INFER in x for x in h)


def test_sink_prompt_origin_when_task_origin_is_absent(tmp_path):
    d = tmp_path / 'sink'
    d.mkdir()
    (d / 'ace-trace-q1.json').write_text(json.dumps({'session_id': 'k1', 'playbook_used': ['a'], 'applied_log_ids': [1], 'prompt_origin': 'sdk',
                                                     'human_prompt_count': 0, 'interactive': False, 'applied_evidence': {'1': 'declared_own'}}))
    (d / 'ace-trace-q2.json').write_text(json.dumps({'session_id': 'k2', 'playbook_used': ['a'], 'applied_log_ids': [], 'prompt_origin': 'composer'}))
    (d / 'ace-trace-q3.json').write_text(json.dumps({'session_id': 'k3', 'playbook_used': ['a', 'b'], 'applied_log_ids': [3]}))
    rows = [search('k1', 1), ev('trace_sinked', 'k1', trace_id='q1'), search('k2', 1), ev('trace_sinked', 'k2', trace_id='q2'),
            search('k3', 2), ev('trace_sinked', 'k3', trace_id='q3')]
    recs = {r['tsid']: r for r in ai.task_records(rows, ai.load_sink_dir(str(d)))}
    assert recs['k1']['group'] == 'main, origin other or not logged' and recs['k1']['ev']['declared'] == 1 and recs['k1']['mode'] is False
    assert recs['k2']['group'] == 'person (typed)'
    assert recs['k3']['group'] == ai.G_INFER and recs['k3']['ev']['unknown'] == 1      # no evidence word: unknown evidence, never 'both'


def test_carried_origin_other_than_composer_is_never_person():
    rows = [search('s1', 1, origin='sdk'), execu('s1', 1, 1), search('s2', 1, origin='slack-ping'), execu('s2', 1, 1),
            search('s3', 1, origin='channel'), execu('s3', 1, 1, self_eval='answered')]
    assert {r['group'] for r in ai.task_records(rows)} == {'main, origin other or not logged'}


def test_repeats_per_context_two_sub_agents_of_one_session():
    L = 'lessonid-zz9'
    rows = sub('sa', 1, 0, sess='S', shown_ids=[L]) + sub('sb', 1, 0, sess='S', shown_ids=[L])
    s = ai.repeat_stats(ai.task_records(rows))
    assert (s['in_context']['never'], s['across_subs']['never'], s['across_sessions']['never'], s['showings']) == (0, 1, 0, 2)
    t = ai.relevance_report(rows)
    tab = block(t, 'Repeated showing without use')
    assert 'the same lesson shown to another sub-agent of the session' in tab[1]
    assert cells(tab[2])[:6] == ['total', '1', '2', '0/2 (n < 20)', '1/2 (n < 20)', '0/2 (n < 20)'] and L not in t


def test_execution_rows_without_a_task_id_attach_by_session_order_and_are_counted():
    rows = [search('x1', 2, origin='composer', sess='q'), execu(None, 2, 1, sess='q'), execu(None, 1, 0, sess='q')]  # in time order
    recs = ai.task_records(rows)
    assert [(r['tsid'], r['countable'], r['used']) for r in recs] == [('x1', True, 1), (None, True, 0)]   # first to x1, the second its own task
    assert 'execution rows without a task id (old rows; attached to the latest earlier task of their session without one, else their own task): 2' in ai.relevance_report(rows)


def test_the_later_execution_row_wins_same_moment_keeps_the_max():
    rows = [search('d', 3, origin='composer'), execu('d', 3, 3), execu('d', 3, 0, src='none')]
    m = ai.analyze_relevance(rows)['main']
    assert (m['used_tasks'], m['used_total']) == (0, 0)


def test_a_task_crossing_a_version_change_is_listed_once():
    rows = [search('v', 1, origin='composer', ver='8.4.28'), execu('v', 1, 1), ev('learn_dispatched', 'v', plugin_version='8.4.29')]
    recs = ai.task_records(rows)
    assert [(r['version'], r['crossing']) for r in recs] == [((8, 4, 28), True)]
    assert 'tasks crossing a version change: 1 (listed once, under their first version)' in ai.relevance_report(rows)


def test_unknown_evidence_when_the_row_has_no_word():
    r = execu('u', 2, 2, origin=None)
    r.pop('used_source')
    rows = [search('u', 2, origin='composer'), r]
    assert hrow(ai.relevance_report(rows), 'person (typed)')[5:10] == ['0', '0', '0', '0', '0'] and \
        hrow(ai.relevance_report(rows), 'person (typed)')[10] == '2'


def test_action_search_is_split_at_8427():
    rows = [ev('action_trigger', ok=False, timed_out=True, plugin_version='8.4.25', search_ms=750),
            ev('action_trigger', ok=True, arm='treatment', shown=True, delivered_step=1, plugin_version='8.4.28', search_ms=2500)]
    tab = block(ai.relevance_report(rows), 'Search while an action runs, for the next steps')  # the label as renamed in 29fbb26e
    assert any(x.startswith('  before 8.4.27 (blocking, 750 ms; rows without a version too): started 1 · delivered 0') for x in tab)
    assert any(x.startswith('  8.4.27 and later (non-blocking, 6 s): started 1 · delivered 1 (step 1 1)') for x in tab)


def test_project_label_drops_the_home_directory_name(monkeypatch):
    monkeypatch.setenv('HOME', '/x/alice')
    assert ai.project_of('/x/alice/proj/.claude/data/logs/ace-relevance.jsonl')[1] == 'proj'
    assert ai.project_of('/x/alice/repos/proj/.claude/data/logs/ace-relevance.jsonl')[1] == 'repos/proj'


def test_recap_first_line_counts_tasks_by_the_stations_task_rule():
    """a task counts when its FIRST main prompt search lies in the window (the task rule of --mode stations): 'a' began before the window"""
    from datetime import datetime, timedelta, timezone
    iso = lambda m: (datetime.now(timezone.utc) - timedelta(minutes=m)).isoformat().replace('+00:00', 'Z')  # noqa: E731
    rows = [dict(search('a', 1, origin='composer'), timestamp=iso(120)), dict(search('a', 1, origin='composer'), timestamp=iso(10)),
            dict(search('b', 1, origin='composer'), timestamp=iso(5))]
    lines = ai.generate_text_report(rows, hours=1).splitlines()
    assert lines[0] == '[ACE Recap] Last 1h: Tasks: 1 · Main searches: 2'
    assert lines[1] == ('  a task = one task id whose first main prompt search lies in these hours (the task rule of --mode stations); '
                        'a task that began earlier is not counted, its searches here are')
