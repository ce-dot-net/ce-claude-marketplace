"""8.4.17: the insights / recap report answers 'did the search results bring anything?' from the 8.4.x log schema.
Synthetic rows only (no real logs, no text fields). One test per item of the brief."""
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'plugins/ace/shared-hooks/utils'))
import ace_insights_analyzer as ai  # noqa: E402

NOW = datetime.now(timezone.utc)
_n = [0]


def ts():
    _n[0] += 1
    return (NOW - timedelta(minutes=600 - _n[0])).isoformat().replace('+00:00', 'Z')


def search(t, shown=None, hook='UserPromptSubmit', **kw):
    r = {'timestamp': ts(), 'event': 'search', 'hook': hook, 'agent_type': 'main' if hook == 'UserPromptSubmit' else 'Explore',
         'session_id': 's', 'task_session_id': t}
    if shown is not None:
        r['rendered_n'] = shown
    r.update(kw)
    return r


def execu(t, shown, used, src='tokens', hook='Stop', **kw):
    r = {'timestamp': ts(), 'event': 'execution', 'hook': hook, 'agent_type': 'main' if hook == 'Stop' else 'Explore', 'session_id': 's',
         'task_session_id': t, 'patterns_used_count': shown, 'used_ids_count': used, 'used_source': src}
    r.update(kw)
    return r


def ev(name, t=None, **kw):
    r = {'timestamp': ts(), 'event': name, 'session_id': 's'}
    if t:
        r['task_session_id'] = t
    r.update(kw)
    return r


def used_rows():
    return [search('t1', 5), execu('t1', 5, 2), search('t2', 4), execu('t2', 4, 0, 'none', success=True),
            search('t3', 0), execu('t3', 0, 0, 'none'),
            search('sa', 9, hook='SubagentStart'), execu('sa', 9, 3, hook='SubagentStop')]


def test_1_used_share_per_main_task_subagents_apart_success_not_truth():
    d = ai.analyze_relevance(used_rows())
    m, s = d['main'], d['sub']
    assert (m['tasks'], m['used_tasks'], m['shown_tasks'], m['used_of_shown_tasks']) == (3, 1, 2, 1)
    assert (m['shown_total'], m['used_total']) == (9, 2) and m['sources'] == {'tokens': 1}
    assert abs(m['used_share'] - 1 / 3) < 1e-9          # shown>0 is NOT the share (old 'applied share' would say 2/3)
    assert (s['executions'], s['used_tasks'], s['shown_total'], s['used_total']) == (1, 1, 9, 3)  # the subagent never enters the main share
    t = ai.relevance_report(used_rows())
    assert 'USED share 1/3 (33.3%)' in t and 'shown 9 (of which executions with known usage 9) · used 2' in t and 'Subagents: 1 executions · tasks with used 1 · lessons used 3' in t
    assert 'success' not in t.lower()                     # absent or present, the key is never a truth here
    # an execution without any used count is unknown, left out of the denominator
    d2 = ai.analyze_relevance([search('u1', 3), execu('u1', 3, None, None)])
    assert d2['main']['used_unknown'] == 1 and d2['main']['used_share'] is None
    # old rows: model + tokens fields
    d3 = ai.analyze_relevance([search('o1'), {**execu('o1', 3, 0), 'used_ids_count': None, 'used_ids_model': 1, 'used_ids_tokens': 0}])
    assert d3['main']['used_tasks'] == 1


def test_2_search_path():
    rows = [search('a', 3, gate_mode='rerank', pool_n=30, hidden_in_gaps_n=2),
            search('b', 5, gate_mode='cosine_fallback', pool_n=10, hidden_in_gaps_n=0, cache_hit=True),
            search('c', 0, hook='SubagentStart', gate_mode='rerank', pool_n=20, hidden_in_gaps_n=4, late=True),
            ev('error', location='mod.search', error='SECRET TEXT'), ev('error', location='mod.search'), ev('error', location='other.place'),
            ev('search_skipped', reason='machine_prompt'), ev('native_crash_after_answer')]
    d = ai.analyze_relevance(rows)['search']
    assert d['gate_mode'] == {'rerank': 2, 'cosine_fallback': 1}
    assert d['rendered_n_mean'] == 8 / 3 and d['pool_n_mean'] == 20 and d['hidden_in_gaps_n_mean'] == 2
    assert (d['cache_hit'], d['late'], d['errors'], d['native_crash_after_answer'], d['search_skipped']) == (1, 1, 2, 1, 1)
    t = ai.relevance_report(rows)
    assert 'rerank 2' in t and 'cosine_fallback 1' in t and 'errors 2' in t and 'native_crash_after_answer 1' in t
    assert 'SECRET' not in t


def test_3_learn_outcome_per_task():
    r = []
    for t in ('d', 's', 'df', 'lo', 'rp', 'se', 'sk', 'nn', 'dp'):
        r.append(search(t, 1))
    r += [ev('learn_dispatched', 'd'), ev('trace_sinked', 's'), ev('learn_deferred', 'df'), ev('learn_deferred_lost', 'lo'),
          ev('task_replaced', 'rp', by='human_prompt'), ev('session_end_pending', 'se', deferred=False),
          ev('learn_skipped', 'sk', reason='trivial_task'), ev('turn_dropped', 'dp', why='anchor_mismatch')]
    o = ai.analyze_relevance(r)['outcomes']
    assert o == {'dispatched': 1, 'sinked': 1, 'deferred_never_finished': 1, 'lost': 1, 'replaced': 1, 'session_end_pending': 1,
                 'skipped:trivial_task': 1, 'dropped': 1, 'neither': 1}
    # old rows: a skip without a task id goes to the latest earlier main search of its session without outcome
    old = [search('x1', 1), search('x2', 1), ev('learn_skipped', reason='no_substantial_work'),
           ev('learn_skipped', reason='free text with a prompt in it')]
    o2 = ai.analyze_relevance(old)['outcomes']
    assert o2 == {'skipped:no_substantial_work': 1, 'skipped:other': 1}
    # every reason of the brief prints by name, a subagent skip row is counted apart
    names = ['trivial_task', 'no_substantial_work', 'no_task_state', 'state_unreadable', 'turn_aborted', 'turn_error', 'machine_prompt']
    rows = [x for i, n in enumerate(names) for x in (search('k%d' % i, 1), ev('learn_skipped', 'k%d' % i, reason=n))]
    rows.append(ev('learn_skipped', 'zz', reason='trivial_task', agent_id='a1'))
    d = ai.analyze_relevance(rows)
    assert all(d['outcomes']['skipped:' + n] == 1 for n in names) and d['sub']['skip_rows'] == {'trivial_task': 1}
    t = ai.relevance_report(rows)
    assert 'skipped:state_unreadable 1' in t and 'skipped:turn_error 1' in t


def test_4_what_changed_footer():
    t = ai.relevance_report([search('a', 1)])
    for k in ('8.4.9', '8.4.10', '8.4.12', '8.4.13', '8.4.16', 'rows carry no plugin version'):
        assert k in t, k
    assert t.index('What changed') < t.index('8.4.9') < t.index('8.4.16')


def test_5_summary_line_and_too_small():
    t = ai.relevance_report(used_rows() + [ev('learn_dispatched', 't1'), ev('learn_dispatched', 't2')])
    line = [x for x in t.splitlines() if x.startswith('Brachten die Suchergebnisse etwas?')][0]
    assert 'USED 1/3 (33.3%)' in line and 'Lernergebnis 2/3 (66.7%)' in line and 'größter Verlust: neither (1)' in line
    assert 'TOO SMALL' in line and '3 Aufgaben' in line
    big = []
    for i in range(30):
        big += [search('b%d' % i, 2), execu('b%d' % i, 2, 1)]
    line2 = [x for x in ai.relevance_report(big).splitlines() if x.startswith('Brachten')][0]
    assert 'TOO SMALL' not in line2 and 'USED 30/30 (100.0%)' in line2 and 'Lernergebnis 0/30 (0.0%)' in line2
    assert 'größter Verlust: neither (30)' in line2
    assert 'Ziel' not in line2 and 'target' not in line2   # no invented thresholds


def test_6_in_text_and_html_reports():
    t = ai.generate_text_report(used_rows(), hours=12)
    assert 'Brachten die Suchergebnisse etwas?' in t and 'What changed' in t and 'Tasks: 3' in t
    h = ai.format_insights_html({}, {}, [], {}, hours=12, raw_entries=used_rows())
    assert 'Brachten die Suchergebnisse etwas?' in h and 'USED share 1/3' in h


def test_7_headline_names_tasks_without_execution_and_both_denominators():
    rows = used_rows() + [search('n1', 2), search('n2', 0), search('sb', 3, hook='SubagentStart')]
    d = ai.analyze_relevance(rows)
    assert d['main']['tasks'] == 5 and d['main']['no_execution'] == 2
    assert d['sub']['starts'] == 2 and d['sub']['executions'] == 1
    line = [x for x in ai.relevance_report(rows).splitlines() if x.startswith('Brachten')][0]
    assert 'USED 1/3 (33.3%) der Hauptaufgaben mit Ausführungszeile' in line
    assert 'über alle Hauptaufgaben 1/5 (20.0%)' in line
    assert 'ohne Ausführungszeile: 2 von 5 Hauptaufgaben, nicht im Anteil' in line
    assert 'Subagenten: USED 1/1 (100.0%) der Ausführungen, über alle 2 Einheiten (Start oder Ausführung) 1/2 (50.0%)' in line


def _at(row, iso):
    row['timestamp'] = iso
    return row


def test_8_split_windows_by_task_start():
    rows = [_at(search('w1', 2), '2026-12-10T10:00:00Z'), _at(execu('w1', 2, 1), '2026-12-10T10:05:00Z'),
            _at(search('w2', 2), '2026-12-17T10:00:00Z'), _at(execu('w2', 2, 0, 'none'), '2026-12-17T10:05:00Z'),
            _at(search('w3', 2), '2026-12-18T21:00:00Z'), _at(execu('w3', 2, 2), '2026-12-18T21:30:00Z'),  # starts in w2, ends after the split: w2 by task start
            _at(search('w4', 2), '2026-12-19T09:00:00Z'),
            _at(search('sa', 1, hook='SubagentStart'), '2026-12-19T09:00:00Z'), _at(execu('sa', 1, 1, hook='SubagentStop'), '2026-12-19T09:01:00Z')]
    w = ai.analyze_relevance(rows, splits=['2026-12-16T21:30:00Z', '2026-12-18T21:21:41Z'])['windows']
    assert [x['main']['tasks'] for x in w] == [1, 2, 1]
    assert [(x['main']['used_tasks'], x['main']['with_exec']) for x in w] == [(1, 1), (1, 2), (0, 0)]
    assert [(x['sub']['used_tasks'], x['sub']['executions']) for x in w] == [(0, 0), (0, 0), (1, 1)]
    t = ai.relevance_report(rows, splits=['2026-12-16T21:30:00Z', '2026-12-18T21:21:41Z'])
    assert [x['main']['shown_total'] for x in w] == [2, 4, 0] and [x['main']['used_total'] for x in w] == [1, 2, 0]
    assert 'Used per window' in t and 'main used 1/1' in t and 'main used 1/2' in t and 'subagents used 1/1' in t


def test_9_named_agent_prompts_are_counted_apart_with_subagents():
    rows = [search('m1', 1), search('c1', 1, agent_type='ace-coach:po'), search('c2', 1, agent_type='ace-coach:po'), execu('c1', 1, 1, agent_type='ace-coach:po')]
    d = ai.analyze_relevance(rows)
    assert d['main']['tasks'] == 1 and d['search']['named_agent_prompts'] == 2 and d['sub']['executions'] == 1
    assert 'named-agent prompts (agent_type not main, counted with subagents): 2' in ai.relevance_report(rows)


# ---------- review blockers (items 1-7) ----------
def _norm(d):
    d = dict(d)
    d.pop('windows', None)
    return d


def test_10_no_raw_text_in_the_relevance_block():
    rows = [search('p1', 1), execu('p1', 1, 1, src='SECRET prompt text'), ev('learn_skipped', 'p1', reason='SECRET reason text'),
            ev('learn_skipped', 'p1x', reason='SECRET2', agent_id='a'), search('p2', 1, user_prompt='SECRET prompt', gate_mode='SECRET gate')]
    rows[0]['user_prompt'] = 'SECRET prompt'
    t = ai.relevance_report(rows)
    assert 'SECRET' not in t
    assert ai.analyze_relevance(rows)['main']['sources'] == {'other': 1}


def test_11_lost_learning_is_not_counted_as_dispatched():
    rows = [search('l1', 1), ev('learn_dispatched', 'l1'), ev('learn_lost', 'l1', reason='enqueue_failed'), search('l2', 1), ev('learn_dispatched', 'l2')]
    d = ai.analyze_relevance(rows)
    assert d['outcomes'] == {'lost': 1, 'dispatched': 1}
    line = [x for x in ai.relevance_report(rows).splitlines() if x.startswith('Brachten')][0]
    assert 'Lernergebnis 1/2' in line


def test_12_subagent_units_are_deduplicated_and_used_never_exceeds_executions():
    rows = [search('sx', 3, hook='SubagentStart'), execu('sx', 3, 1, hook='SubagentStop'), execu('sx', 3, 1, hook='SubagentStop'),
            search('c1', 2, agent_type='ace-coach:po'), execu('c1', 2, 1, agent_type='ace-coach:po')]
    s = ai.analyze_relevance(rows)['sub']
    assert s['executions'] == 2 and s['used_tasks'] == 2 and s['starts'] == 2
    assert s['used_tasks'] <= s['executions'] <= s['starts']
    assert '200' not in ai.relevance_report(rows).split('\n')[0]


def test_12b_a_resumed_subagent_with_the_same_agent_id_is_two_runs():
    rows = [execu('r1', 1, 1, hook='SubagentStop', agent_id='A'), execu('r2', 1, 0, 'none', hook='SubagentStop', agent_id='A')]
    s = ai.analyze_relevance(rows)['sub']
    assert (s['executions'], s['used_tasks']) == (2, 1)


def test_13_legacy_execution_attaches_only_to_an_earlier_search():
    rows = [execu(None, 2, 1), search(None, 2)]   # execution first, its only matching search comes later
    for r in rows:
        r.pop('task_session_id', None)
    m = ai.analyze_relevance(rows)['main']
    assert m['tasks'] == 2 and m['with_exec'] == 1 and m['no_execution'] == 1
    ok = [search(None, 2), execu(None, 2, 1)]
    for r in ok:
        r.pop('task_session_id', None)
    m2 = ai.analyze_relevance(ok)['main']
    assert m2['tasks'] == 1 and m2['with_exec'] == 1


def test_14_legacy_linking_does_not_depend_on_file_order():
    rows = [search(None, 1), search(None, 2), ev('learn_skipped', reason='no_substantial_work'), ev('learn_skipped', reason='trivial_task'),
            execu(None, 2, 1)]
    for r in rows:
        r.pop('task_session_id', None)
    a = _norm(ai.analyze_relevance(rows))
    b = _norm(ai.analyze_relevance(list(reversed(rows))))
    assert a == b and a['outcomes'] == {'skipped:no_substantial_work': 1, 'skipped:trivial_task': 1}


def test_15_subagent_crossing_a_boundary_stays_in_one_window():
    rows = [_at(search('sa', 1, hook='SubagentStart'), '2026-12-16T21:29:00Z'), _at(execu('sa', 1, 1, hook='SubagentStop'), '2026-12-16T21:31:00Z'),
            _at(search('sb', 1, hook='SubagentStart'), '2026-12-17T10:00:00Z'), _at(execu('sb', 1, 0, 'none', hook='SubagentStop'), '2026-12-17T10:01:00Z')]
    w = ai.analyze_relevance(rows, splits=['2026-12-16T21:30:00Z'])['windows']
    assert [(x['sub']['executions'], x['sub']['used_tasks'], x['sub']['starts']) for x in w] == [(1, 1, 1), (1, 0, 1)]
    for x in w:
        assert x['sub']['used_tasks'] <= x['sub']['executions'] <= x['sub']['starts']


BAD = [[], {}, 5, 'x', None, True, [1], {'a': 1}, 1.5]


def test_16_fuzz_wrong_types_never_raise_and_never_print_text():
    import itertools
    fields = ['event', 'hook', 'agent_type', 'agent_id', 'session_id', 'task_session_id', 'reason', 'used_source', 'used_ids_count',
              'used_ids_model', 'used_ids_tokens', 'patterns_used_count', 'rendered_n', 'pool_n', 'hidden_in_gaps_n', 'gate_mode', 'cache_hit',
              'late', 'location', 'timestamp', 'patterns_injected', 'render_cohort', 'engine_reason', 'success', 'learning_sent']
    base = used_rows() + [ev('learn_skipped', 't1', reason='trivial_task'), ev('error', location='mod.search'), ev('learn_dispatched', 't2')]
    for f, bad in itertools.product(fields, BAD):
        rows = []
        for r in base:
            r = dict(r)
            if f in r or f in ('reason', 'used_source', 'gate_mode', 'cache_hit', 'late'):
                r[f] = bad
            rows.append(r)
        rows.append({'timestamp': 5, 'event': []})
        rows.append({'event': 'learn_skipped', 'reason': [], 'session_id': {}})
        t = ai.relevance_report(rows)                      # must not raise
        assert 'SECRET' not in t
        ai.relevance_report(rows, splits=['2026-12-16T21:30:00Z'])
        d = ai.analyze_relevance(rows)
        assert d['sub']['used_tasks'] <= d['sub']['executions'] <= d['sub']['starts']
        ai.generate_text_report(rows, hours=100000)       # the shared text report must not raise either
    for r in ({'event': 'search'}, 5, 'x', None, [], {'event': 'execution', 'agent_id': []}):
        ai.relevance_report([r])


# ---------- review round 2 ----------
def test_17_only_closed_sets_are_printed():
    rows = [search('c1', 1, gate_mode='private_gate'), execu('c1', 1, 1, src='private_client_name'), search('c2', 1), execu('c2', 1, 1, src='model'),
            ev('learn_skipped', 'c3', reason='private_reason'), ev('learn_skipped', 'c4', reason='opt_out'), ev('learn_skipped', 'x', reason='private_sub', agent_id='a')]
    d = ai.analyze_relevance(rows)
    assert d['main']['sources'] == {'other': 1, 'model': 1}
    t = ai.relevance_report(rows)
    assert d['sub']['skip_rows'] == {'other': 1}
    assert 'private' not in t


def test_18_equal_timestamps_do_not_depend_on_input_order():
    import itertools
    t0 = '2026-12-10T10:00:00Z'
    base = [_at(search(None, 2), t0), _at(execu(None, 2, 1), t0), _at(ev('learn_skipped', reason='trivial_task'), t0), _at(ev('learn_lost', reason='gave_up'), t0)]
    for r in base:
        r.pop('task_session_id', None)
    res = {repr(sorted(_norm(ai.analyze_relevance(list(p))).items(), key=str)) for p in itertools.permutations(base)}
    assert len(res) == 1
    d = ai.analyze_relevance(base)
    assert d['main']['tasks'] == 1 and d['main']['with_exec'] == 1


def test_19_legacy_lost_after_dispatch_makes_the_task_lost():
    rows = [search(None, 1), ev('learn_dispatched'), ev('learn_lost', reason='gave_up')]
    for r in rows:
        r.pop('task_session_id', None)
    d = ai.analyze_relevance(rows)
    assert d['outcomes'] == {'lost': 1} and d['outcomes_unlinked'] == 0


def test_20_unparsable_timestamp_is_never_in_a_window():
    rows = [_at(search('g1', 1), 'garbage'), _at(execu('g1', 1, 1), 'garbage'), _at(search('g2', 1), '2026-12-17T10:00:00Z'),
            _at(search('gs', 1, hook='SubagentStart'), 5)]
    d = ai.analyze_relevance(rows, splits=['2026-12-16T21:30:00Z'])
    assert sum(w['main']['tasks'] for w in d['windows']) == 1 and d['windows'][0]['main']['tasks'] == 0
    assert d['no_timestamp']['main']['tasks'] == 1 and d['no_timestamp']['sub']['starts'] == 1
    assert 'no_timestamp' in ai.relevance_report(rows, splits=['2026-12-16T21:30:00Z'])


def test_21_only_real_true_counts_as_cache_hit_or_late():
    rows = [search('a', 1, cache_hit='false', late='false'), search('b', 1, cache_hit=1, late='yes'), search('c', 1, cache_hit=True, late=True)]
    s = ai.analyze_relevance(rows)['search']
    assert (s['cache_hit'], s['late']) == (1, 1)


def test_22_huge_or_bad_numbers_are_ignored_and_counted():
    rows = [search('h', 10 ** 309, pool_n=-5, hidden_in_gaps_n=1e308), execu('h', 10 ** 309, 10 ** 12), search('k', 4), execu('k', 4, 1)]
    d = ai.analyze_relevance(rows)
    assert d['search']['rendered_n_mean'] == 4 and d['search']['bad_value'] >= 4
    assert d['main']['shown_total'] == 4 and d['main']['used_total'] == 1
    assert 'bad_value' in ai.relevance_report(rows)


# ---------- review round 3 ----------
def test_23_subagent_stop_loss_never_overrides_a_main_dispatch():
    rows = [search('m', 1), ev('learn_dispatched', 'm', hook='Stop'), ev('learn_lost', hook='SubagentStop', reason='gave_up'),
            ev('learn_lost', 'm', hook='SubagentStop', reason='gave_up')]
    rows[2].pop('task_session_id', None)
    d = ai.analyze_relevance(rows)
    assert d['outcomes'] == {'dispatched': 1}
    assert d['sub']['outcome_rows'] == {'lost': 2}


def test_24_a_failed_sink_is_not_successful_learning():
    rows = [search('s1', 1), ev('trace_sinked', 's1', error='write_failed'), search('s2', 1), ev('trace_sinked', 's2', error=None),
            search('s3', 1), ev('trace_sinked', 's3', error='')]
    d = ai.analyze_relevance(rows)
    assert d['outcomes'] == {'sink_failed': 1, 'sinked': 2}
    assert 'Lernergebnis 2/3' in ai.relevance_report(rows)


def test_25_duplicate_executions_with_different_used_counts_take_the_max_in_any_order():
    import itertools
    t0 = '2026-12-10T10:00:00Z'
    base = [_at(search('d', 2), t0), _at(execu('d', 2, 0, 'none'), t0), _at(execu('d', 2, 3), t0),
            _at(search('z', 1, hook='SubagentStart'), t0), _at(execu('z', 1, 0, 'none', hook='SubagentStop'), t0), _at(execu('z', 1, 2, hook='SubagentStop'), t0)]
    res = set()
    for p in itertools.permutations(base):
        d = ai.analyze_relevance(list(p))
        res.add((d['main']['used_tasks'], d['main']['used_total'], d['sub']['used_tasks'], d['sub']['used_total'], d['main']['with_exec']))
    assert res == {(1, 3, 1, 2, 1)}


def test_26_log_loader_survives_huge_integers_and_deep_nesting(tmp_path):
    p = tmp_path / 'l.jsonl'
    p.write_text('{"event":"search","rendered_n":' + '9' * 5000 + '}\n' + '[' * 400000 + ']' * 400000 + '\n{"event":"search","rendered_n":4}\nnot json\n')
    st = {}
    rows = ai._load_relevance_log(str(p), st)
    assert len(rows) == 2 and st['bad_line'] == 2          # the nested line and the text line
    d = ai.analyze_relevance(rows)
    assert d['search']['bad_value'] == 1 and d['search']['rendered_n_mean'] == 4


# ---------- review round 4 ----------
def test_27_invalid_utf8_does_not_abort_the_report(tmp_path):
    p = tmp_path / 'u.jsonl'
    good = b'{"event":"search","hook":"UserPromptSubmit","agent_type":"main","task_session_id":"a","rendered_n":3,"timestamp":"2026-12-10T10:00:00Z"}\n'
    p.write_bytes(good + b'{"event":"search","note":"x\xffy"}\n' + b'{"event":\xff1}\n' + good.replace(b'"a"', b'"b"'))
    st = {}
    rows = ai._load_relevance_log(str(p), st)
    assert len(rows) == 3 and st['bad_line'] == 1       # the 0xff inside a string value still parses; the one outside a string breaks the line
    assert ai.analyze_relevance(rows)['main']['tasks'] == 2


def test_28_deep_nesting_never_reaches_repr_or_the_sort(tmp_path):
    for depth in (991, 5000):
        deep = '{"event":"search","x":' + '[' * depth + ']' * depth + '}'
        p = tmp_path / ('d%d.jsonl' % depth)
        p.write_text(deep + '\n{"event":"search","hook":"UserPromptSubmit","task_session_id":"t"}\n')
        st = {}
        rows = ai._load_relevance_log(str(p), st)
        assert len(rows) == 1 and st['bad_line'] == 1
    nested = []
    for _ in range(3000):
        nested = [nested]
    ai.relevance_report([{'event': 'search', 'x': nested}, {'event': 'search', 'x': nested}])  # direct rows: bounded tie-break, no RecursionError


def test_29_the_relevance_block_never_raises(monkeypatch):
    def boom(*a, **k):
        raise ValueError('SECRET detail')
    monkeypatch.setattr(ai, 'analyze_relevance', boom)
    t = ai.relevance_report(used_rows())
    assert 'Relevanz-Analyse nicht möglich (Fehlerklasse: ValueError)' in t and 'SECRET' not in t
    full = ai.generate_text_report(used_rows(), hours=12)
    assert 'Relevanz-Analyse nicht möglich' in full and 'Learn health' in full and 'Tasks: 3' in full


# ---------- review round 5 ----------
def test_30_shown_is_summed_over_all_executions_used_only_over_known():
    rows = [search('k', 4), execu('k', 4, 1), search('u', 6), execu('u', 6, None, None)]
    rows[3].pop('used_ids_count')
    rows[3].pop('used_source')
    m = ai.analyze_relevance(rows)['main']
    assert m['shown_total'] == 10 and m['shown_total_known'] == 4 and m['used_unknown'] == 1 and m['used_total'] == 1
    t = ai.relevance_report(rows)
    assert 'shown 10 (of which executions with known usage 4)' in t


def test_31_string_numbers_are_ignored_before_the_tie_break_in_any_order():
    import itertools
    t0 = '2026-12-10T10:00:00Z'
    base = [_at(search('d'), t0), _at(execu('d', 3, 1), t0), _at(execu('d', '3', 1), t0)]
    res = set()
    for p in itertools.permutations(base):
        d = ai.analyze_relevance(list(p))
        res.add((d['main']['shown_total'], d['main']['used_total'], d['search']['bad_value']))
    assert res == {(3, 1, 1)}


def test_32_window_is_the_minimum_time_over_all_rows_of_the_unit():
    cut = ['2026-12-17T08:11:42Z']
    rows = [_at(execu('X', 1, 1), '2026-12-17T08:00:00Z'), _at(search('X', 1), '2026-12-17T09:00:00Z'),
            _at(execu('S', 1, 1, hook='SubagentStop'), '2026-12-17T08:00:00Z'), _at(search('S', 1, hook='SubagentStart'), '2026-12-17T09:00:00Z'),
            _at(search('Y', 1), '2026-12-17T09:00:00Z'), _at(ev('learn_dispatched', 'Y'), '2026-12-17T07:00:00Z')]
    w = ai.analyze_relevance(rows, splits=cut)['windows']
    assert [x['main']['tasks'] for x in w] == [2, 0] and [x['sub']['starts'] for x in w] == [1, 0]


# ---------- review round 6: permission-gate traces never belong to a task ----------
def _perm(kind, **kw):
    if kind == 'sink':
        return ev('trace_sinked', hook='PermissionDenied', trace_id='x', error=None, **kw)
    return ev('learn_lost', hook='PermissionDenied', agent_type='permission_gate', reason='no_python', **kw)


def test_33_permission_gate_traces_are_not_learning_of_a_main_task():
    import itertools
    for kind, want in (('sink', {'sinked': 1}), ('lost', {'lost': 1})):
        rows = [search('m', 1), _perm(kind), ev('learn_skipped', reason='no_substantial_work')]
        for p in itertools.permutations(rows):
            d = ai.analyze_relevance(list(p))
            assert d['outcomes'] == {'skipped:no_substantial_work': 1}, (kind, d['outcomes'])
            assert d['permission'] == want and d['outcomes_unlinked'] == 0
            line = [x for x in ai.relevance_report(list(p)).splitlines() if x.startswith('Brachten')][0]
            assert 'Lernergebnis 0/1' in line
        t = ai.relevance_report(rows)
        assert 'Berechtigungs-Traces: sinked %d, lost %d, skipped 0' % (want.get('sinked', 0), want.get('lost', 0)) in t
    # a main dispatch with an id is not overridden either; no subagent unit is created or hit
    rows = [search('m', 1), ev('learn_dispatched', 'm'), _perm('lost'), _perm('sink')]
    d = ai.analyze_relevance(rows)
    assert d['outcomes'] == {'dispatched': 1} and d['sub']['outcome_rows'] == {} and d['sub']['starts'] == 0


# ---------- final gaps: domain shift, cache, subagent outcomes, Last task / Learn health ----------
def _ds(**kw):
    r = {'timestamp': ts(), 'event': 'domain_shift', 'hook': 'PostToolUse', 'session_id': 's'}
    r.update(kw)
    return r


def test_40_domain_shift_searches_are_their_own_line():
    rows = [search('m', 2), _ds(rendered_n=5, gate_mode='rerank', cache_hit=True), _ds(rendered_n=0, gate_mode='cosine_fallback'),
            _ds(patterns_injected=3), _ds(search_succeeded=False, agent_id='a1'), _ds(gate_mode='private_mode', rendered_n='x')]
    d = ai.analyze_relevance(rows)
    ds = d['domain_shift']
    assert (ds['n'], ds['rendered'], ds['cache_hit'], ds['failed'], ds['in_subagents']) == (5, 2, 1, 1, 1)
    assert ds['gate_mode'] == {'rerank': 1, 'cosine_fallback': 1}
    assert d['search']['main_searches'] == 1 and d['search']['sub_searches'] == 0     # not mixed into main or sub
    t = ai.relevance_report(rows)
    assert 'Domain-shift searches (apart from main and sub): 5' in t and 'rendered 2' in t and 'private' not in t


def test_41_search_cache_is_one_line():
    rows = [search('m', 1, cache_hit=True), _ds(cache_hit=True), ev('search_cache_hit', kind='domain', cache_age_s=30), ev('search_cache_hit', kind='sub', cache_age_s=90),
            ev('search_cache_miss', kind='domain', reason='absent'), ev('search_cache_miss', kind='domain', reason='expired'), ev('search_cache_miss', reason='SECRET why'),
            ev('search_cache_store', kind='domain'), ev('search_cache_store_failed', kind='domain', reason='SECRET detail', bytes=5)]
    c = ai.analyze_relevance(rows)['search']['cache']
    assert (c['hit'], c['miss'], c['store'], c['store_failed'], c['flag_search'], c['flag_domain_shift']) == (2, 3, 1, 1, 1, 1)
    assert c['miss_reason'] == {'absent': 1, 'expired': 1, 'other': 1} and c['age_mean'] == 60
    t = ai.relevance_report(rows)
    assert 'Search cache: ' in t and 'SECRET' not in t and len([x for x in t.splitlines() if x.strip().startswith('Search cache:')]) == 1


def test_42_subagent_runs_have_their_own_learn_outcome():
    rows = [search('a', 1, hook='SubagentStart'), ev('learn_dispatched', 'a', agent_id='ag'),
            search('b', 1, hook='SubagentStart'), ev('learn_skipped', 'b', agent_id='ag2', reason='trivial_task'),
            search('c', 1, hook='SubagentStart'), ev('learn_lost', 'c', agent_id='ag3', reason='gave_up'),
            search('d', 1, hook='SubagentStart'), search('e', 1, hook='SubagentStart'), ev('learn_deferred', 'e', agent_id='ag5'),
            execu('f', 1, 1, hook='SubagentStop', agent_id='ag6'), ev('trace_sinked', 'f', agent_id='ag6')]
    s = ai.analyze_relevance(rows)['sub']
    assert s['outcomes'] == {'dispatched': 1, 'skipped:trivial_task': 1, 'lost': 1, 'neither': 1, 'deferred_never_finished': 1, 'sinked': 1}
    t = ai.relevance_report(rows)
    assert 'Subagent learn outcome per run' in t and 'skipped:trivial_task 1' in t


def test_43_legacy_subagent_skip_links_by_agent_id_then_latest_earlier_start():
    s1 = search('x', 1, hook='SubagentStart', agent_id='A1')
    s2 = search('y', 1, hook='SubagentStart', agent_id='A2')
    rows = [s1, s2, ev('learn_skipped', reason='no_substantial_work', agent_id='A1', hook='SubagentStop'),
            ev('learn_skipped', reason='trivial_task', agent_id='Z', hook='SubagentStop')]
    s = ai.analyze_relevance(rows)['sub']
    assert s['outcomes'] == {'skipped:no_substantial_work': 1, 'skipped:trivial_task': 1}      # A1 by agent id, unknown agent: latest earlier start without outcome (y)


def test_44_last_task_and_learn_health_have_no_text_and_split_main_sub():
    rows = [search('m', 4, user_prompt='SECRET prompt'), execu('m', 4, 1, tools_executed=7, success=None, learning_sent=True), ev('learn_dispatched', 'm', applied_log_ids_count=0),
            execu('z', 2, 0, 'none', hook='SubagentStop', agent_id='g', learning_sent=False), ev('learn_dispatched', 'z', agent_id='g', applied_log_ids_count=0),
            ev('learn_lost', 'z', agent_id='g', reason='gave_up'), ev('search_skipped', reason='SECRET raw reason'),
            search('q', 1, engine_reason='lib failed: SECRET exit 1'), ev('context', state='SECRET state', source='SECRET src')]
    t = ai.generate_text_report(rows, hours=12)
    assert 'SECRET' not in t
    assert 'Last task: ' in t and 'tools executed 7' in t and 'Ergebnis unbekannt' in t and 'outcome dispatched' in t
    assert 'success' not in t.split('Last task:')[1].split('\n')[1].lower()
    assert 'main · learning_sent false: 0 · learns with 0 applied ids: 1' in t and 'subagents · learning_sent false: 1 · learns with 0 applied ids: 1' in t
    assert 'lost: 1' in t.split('subagents ·')[1].split('\n')[0] and 'lib_failed' in t
    k = [execu('k', 1, 1, tools_executed=2, success=True), search('k', 1)]
    assert 'Ergebnis erfolgreich' in ai.generate_text_report(k, hours=12)


# ---------- final review: the queue's id-less learn_lost row after a dispatch ----------
def _qlost(trace_id='q1', hook='Stop', agent_type='main'):
    # shape of ace_trace_queue._row(...) plus the session id the writer adds: no task id, no agent id
    return {'timestamp': ts(), 'event': 'learn_lost', 'reason': 'gave_up', 'error_class': 'not_sent', 'attempts': 3, 'trace_id': trace_id,
            'agent_type': agent_type, 'hook': hook, 'project_id': 'prj', 'session_id': 's', 'source': 'mod'}


def test_50_a_queue_loss_after_a_dispatch_makes_main_and_sub_runs_lost_in_any_order():
    import itertools
    main = [search('m', 1), ev('learn_dispatched', 'm', hook='Stop'), _qlost()]
    sub = [search('a', 1, hook='SubagentStart'), ev('learn_dispatched', 'a', agent_id='ag', hook='SubagentStop'), _qlost(hook='SubagentStop', agent_type='Explore')]
    for p in itertools.permutations(main):
        d = ai.analyze_relevance(list(p))
        assert d['outcomes'] == {'lost': 1} and d['outcomes_unlinked'] == 0
        assert 'Lernergebnis 0/1' in ai.relevance_report(list(p))
    for p in itertools.permutations(sub):
        s = ai.analyze_relevance(list(p))['sub']
        assert s['outcomes'] == {'lost': 1} and s['outcomes_unlinked'] == 0


def test_51_trace_id_links_the_loss_to_the_right_task_not_the_latest_one():
    import itertools
    rows = [search('m1', 1), ev('learn_parked', 'm1', trace_id='q1', reason='auth_held'), search('m2', 1), ev('learn_dispatched', 'm2'), _qlost('q1')]
    for p in itertools.permutations(rows):
        d = ai.analyze_relevance(list(p))
        assert d['outcomes'] == {'lost': 1, 'dispatched': 1}, d['outcomes']


def test_52_execution_only_tasks_take_part_in_the_loss_fallback_and_the_headline_is_consistent():
    import itertools
    rows = [execu('x', 2, 1), ev('learn_dispatched', 'x'), _qlost()]          # the search of x lies outside the reporting window
    for p in itertools.permutations(rows):
        d = ai.analyze_relevance(list(p))
        assert d['outcomes'] == {'lost': 1} and d['outcomes_unlinked'] == 0, d['outcomes']
        assert sum(d['outcomes'].values()) == d['main']['tasks']
        line = [x for x in ai.relevance_report(list(p)).splitlines() if x.startswith('Brachten')][0]
        assert 'Lernergebnis 0/1' in line and 'größter Verlust: lost (1)' in line
    # mixed window: the same invariants over many tasks (searched, execution-only, lost, skipped, sinked)
    mix = [search('a', 1), ev('learn_dispatched', 'a'), execu('b', 1, 0, 'none'), ev('learn_dispatched', 'b'), _qlost('q9'),
           search('c', 1), ev('learn_skipped', 'c', reason='trivial_task'), search('d', 1), ev('trace_sinked', 'd', error=None)]
    d = ai.analyze_relevance(mix)
    assert sum(d['outcomes'].values()) == d['main']['tasks']
    learned = d['outcomes'].get('dispatched', 0) + d['outcomes'].get('sinked', 0)
    assert d['outcomes'].get('lost', 0) == 1 and learned == 2
    assert 'Lernergebnis %d/%d' % (learned, d['main']['tasks']) in ai.relevance_report(mix)


def test_53_a_loss_with_a_known_trace_id_of_a_task_outside_the_window_stays_unlinked():
    import itertools
    # the parked row (trace q1, task OLD) is outside the window, a newer task was dispatched, then the parked trace is lost
    rows = [search('new', 1), ev('learn_dispatched', 'new'), _qlost('q1')]
    outside = ev('learn_parked', 'OLD', trace_id='q1', reason='auth_held')
    for p in itertools.permutations(rows):
        # the log (and its trace map) knows q1, the task OLD itself is not in the analysed rows: the map comes from the parked row, which is in scope
        d = ai.analyze_relevance(list(p) + [outside])
        assert d['outcomes'] == {'dispatched': 1} and d['outcomes_unlinked'] == 1, d
        assert 'Lernergebnis 1/1' in ai.relevance_report(list(p) + [outside])
    # an unknown trace id still takes the dispatched fallback
    d = ai.analyze_relevance([search('new', 1), ev('learn_dispatched', 'new'), _qlost('unknown')])
    assert d['outcomes'] == {'lost': 1} and d['outcomes_unlinked'] == 0


def test_54_the_same_holds_for_subagent_runs():
    import itertools
    rows = [search('n', 1, hook='SubagentStart'), ev('learn_dispatched', 'n', agent_id='ag', hook='SubagentStop'), _qlost('q2', hook='SubagentStop', agent_type='Explore')]
    outside = ev('learn_parked', 'OLD', trace_id='q2', reason='auth_held', agent_id='ag0')
    for p in itertools.permutations(rows):
        s = ai.analyze_relevance(list(p) + [outside])['sub']
        assert s['outcomes'] == {'dispatched': 1} and s['outcomes_unlinked'] == 1, s
