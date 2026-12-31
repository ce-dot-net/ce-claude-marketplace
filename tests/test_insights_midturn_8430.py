"""Mid-turn words (user_message_check), vote offers (vote_row_shown), show receipts and shown per task. Synthetic rows only."""
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'plugins/ace/shared-hooks/utils'))
import ace_insights_analyzer as ai  # noqa: E402
from test_insights_origins_8430 import search, execu, ev, sub, cells, block  # noqa: E402


def test_1a_mid_turn_words_by_kept_reason_origin_and_truncation():
    rows = [ev('user_message_check', 't', kept=True, reason=None, origin_kind='composer', truncated=False, user_text='secretmark'),
            ev('user_message_check', 't', kept=True, reason=None, origin_kind='composer', truncated=True, truncated_chars=40),
            ev('user_message_check', 't', kept=False, reason='not_human', origin_kind='peer', truncated=False),
            ev('user_message_check', kept=False, reason='no_running_task', origin_kind='composer'),
            ev('user_message_check', kept=False, reason='SECRETMARK x', origin_kind=None)]
    t = ai.relevance_report(rows)
    assert ('Texts typed or delivered mid-turn (user_message_check rows): 5 · by origin_kind: composer 3, none 1, peer 1 · kept 2 (truncated 1, 40 chars cut)'
            ' · not kept 3 by reason: no_running_task 1, not_human 1, other 1') in t
    assert 'SECRETMARK' not in t and 'secretmark' not in t
    assert 'user_message_check' not in t.split('rows not read by this tool:')[1].split('\n')[0]


def test_1b_vote_offers_followed_by_a_vote_or_not():
    rows = [ev('vote_row_shown', 'a', sess='v', target_kind='task', target_state='final'),
            ev('vote_row_shown', 'a', sess='v', target_kind='task', target_state='final'),          # a reload repeats it: one offer per task
            ev('vote_cast', sess='v', reaction_id='R1', task_session_id='a', path='key'),
            ev('vote_row_shown', 'b', sess='w', target_kind='task', target_state='final'),
            ev('vote_cast', sess='w', reaction_id='R2', task_session_id='zz', path='typed'),          # same session, other task
            ev('vote_row_shown', 'c', sess='x', target_kind='none', target_state='aborted'),
            ev('vote_cast', sess='y', reaction_id='R3', task_session_id='c')]                         # earlier offer? no: other session, same task
    t = ai.relevance_report(rows)
    assert ('Vote offers (vote_row_shown, one per task): 3 (task/final 2, none/aborted 1) · followed by a vote of the same task 2 · '
            'of the same session only 1 · by none 0') in t


def test_1c_show_receipts_counted_join_not_possible():
    rows = [search('s1', 3), search('s2', 0), ev('action_trigger', ok=True, arm='treatment', shown=True, delivered_step=0, retrieval_id='r9'),
            ev('show_receipt', status='enqueued', origin='prompt', ids=3, nothing_shown=False), ev('show_receipt', status='enqueued', origin='prompt', ids=0, nothing_shown=True),
            ev('show_receipt', status='sent', origin='prompt', ids=3, attempts=1), ev('show_receipt', status='dead', origin='action', reason='max_attempts', attempts=6),
            ev('show_receipt', status='skipped', origin='prompt', reason='no_log_ids')]
    t = ai.relevance_report(rows)
    assert ('Show receipts (one receipt = one enqueued, skipped or dropped row; the rows carry no receipt id): 3 · by origin: prompt 3 · '
            'enqueued with lessons 1, with nothing shown 1') in t
    assert '  rows: 5 by status: enqueued 2, dead 1, sent 1, skipped 1 · with a failure word: max_attempts 1, no_log_ids 1' in t
    assert 'showings that need a receipt: prompt searches 1, searches while an action runs 1' in t
    assert 'no join by retrieval id: show_receipt rows and prompt search rows carry none' in t


def test_1_none_in_this_log():
    t = ai.relevance_report([search('only', 1)])
    for k in ('Texts typed or delivered mid-turn (user_message_check rows): none in this log', 'Vote offers (vote_row_shown): none in this log',
              'Show receipts (show_receipt rows): none in this log'):
        assert k in t, k


def _tasks(prefix, shown_used, origin='composer', ver=None):
    out = []
    for i, (s, u) in enumerate(shown_used):
        out += [search('%s%d' % (prefix, i), s, origin=origin, ver=ver), execu('%s%d' % (prefix, i), s, u)]
    return out


def test_2_shown_per_task_and_nothing_used_next_to_at_least_one_used():
    rows = _tasks('p', [(2, 1), (4, 0), (6, 0), (0, 0), (10, 3)]) + sub('sa', 5, 0) + sub('sb', 3, 1)
    lines = block(ai.relevance_report(rows), 'Shown per task and nothing used')
    tab = [cells(x) for x in lines[2:]]
    assert tab[0] == ['before 8.4.24 / unknown', 'person (typed)', '5', '4', '2/4 (n < 20)', '2/4 (n < 20)', '4 (n < 20)', '-']
    assert tab[1] == ['before 8.4.24 / unknown', 'sub-agent', '2', '2', '1/2 (n < 20)', '1/2 (n < 20)', '4 (n < 20)', '-']


def test_2_split_by_era_and_shares_at_20():
    rows = _tasks('a', [(2, 1)] * 10 + [(2, 0)] * 10, ver='8.4.29') + _tasks('b', [(1, 0)] * 3, ver='8.4.25')
    lines = block(ai.relevance_report(rows), 'Shown per task and nothing used')
    tab = [cells(x) for x in lines[2:] if not x.strip().startswith('----')]
    assert tab[0][:2] == ['8.4.25', 'person (typed)'] and tab[0][4] == '0/3 (n < 20)'
    assert tab[1] == ['8.4.29', 'person (typed)', '20', '20', '10/20 (50.0%)', '10/20 (50.0%)', '2', '2']
    assert any('definition break' in x for x in lines)
