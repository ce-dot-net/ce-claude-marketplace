"""Step status property test (Python chain): the frozen 8.4.8 ace_after_task (tests/fixtures/step-status-base-e192dfd6, guarded by
test_frozen_848_guard.py) and the current code give the SAME task_outcome and the SAME trajectory except the added `status` key, over the
shared task-outcome fixture (cases + 400 random) and 3000 seeded random rows (denials, interrupts, is_error with a denial / interrupt
phrase, exit codes, empty / unparsable results). Every step carries `status`; an accumulator row is never unknown."""
import importlib.util
import json
import random
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / 'plugins/ace/shared-hooks'))
sys.path.insert(0, str(REPO / 'plugins/ace/shared-hooks/utils'))

import ace_after_task as cand  # noqa: E402
import ace_tool_accumulator  # noqa: E402

_spec = importlib.util.spec_from_file_location('ace_after_task_848', REPO / 'tests/fixtures/step-status-base-e192dfd6/ace_after_task.py')
frozen = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(frozen)

FIX = REPO / 'plugins/ace/tests-fixtures/task-outcome'
FIXTURE = json.loads((FIX / 'cases.json').read_text())['cases'] + json.loads((FIX / 'random_cases.json').read_text())
VALUES = {'ok', 'failed', 'interrupted', 'denied'}
DENY = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file)."
INTR = '[Request interrupted by user for tool use]'
PERM = 'Permission to use Bash has been denied.'


def native(step, i):  # = tests/test_task_outcome.py native()
    tool, tin = step['tool'], {}
    for k in ('command', 'file_path'):
        if k in step:
            tin[k] = step[k]
    code, stderr = step.get('exit'), step.get('stderr', '')
    if step.get('interrupted'):
        resp = {'interrupted': True}
    elif step.get('denied'):
        text = 'Permission to use %s has been denied.' % tool
        resp = {'content': text, 'error': text}
    elif step.get('is_error'):
        resp = {'error': ('Exit code %d\n%s' % (code, stderr)) if code is not None else (stderr or 'failed')}
    elif tool == 'Bash':
        resp = {'stdout': step.get('stdout', ''), 'stderr': stderr}
        if code is not None:
            resp['exit_code'] = code
    else:
        resp = {'content': 'ok'}
    return (tool, json.dumps(tin), json.dumps(resp), 'toolu_%d' % i, None, None, None, None)


TOOLS = ['Bash', 'Bash', 'Bash', 'Edit', 'Write', 'Read', 'Grep', 'mcp__gh__create_issue', 'Task']
CMDS = ['make', 'pytest -q', 'grep -rn x .', 'ls nope', 'rm -rf build', 'git push', 'echo hi', 'cat f | grep -c y', 'npm test']
RESP = [
    lambda r: '{}', lambda r: '', lambda r: 'null', lambda r: 'not json', lambda r: json.dumps('hi'),
    lambda r: json.dumps({'interrupted': True}), lambda r: json.dumps({'error': PERM}), lambda r: json.dumps({'content': PERM, 'error': PERM}),
    lambda r: json.dumps({'content': DENY, 'error': DENY}), lambda r: json.dumps({'content': INTR, 'error': INTR}),
    lambda r: json.dumps({'error': DENY + '\nExit code 1'}), lambda r: json.dumps({'content': DENY}), lambda r: json.dumps(DENY), lambda r: json.dumps(INTR),
    lambda r: json.dumps({'error': 'Exit code %d\nboom' % r.choice([0, 1, 2, 127])}),
    lambda r: json.dumps({'stdout': 'x', 'stderr': 'y', 'exit_code': r.choice([0, 1, 2])}),
    lambda r: json.dumps({'interrupted': True, 'error': PERM}), lambda r: json.dumps({'error': '<tool_use_error>nope</tool_use_error>'}),
    lambda r: json.dumps({'filePath': '/p/a.ts'}), lambda r: json.dumps([{'type': 'text', 'text': 'x'}]),
]


def rand_row(r, i):
    tool = r.choice(TOOLS)
    tin = {'command': r.choice(CMDS)} if tool == 'Bash' else {'file_path': r.choice(['/p/a.ts', '/p/b.ts'])} if tool in ('Edit', 'Write', 'Read') else {'q': 'x'}
    if tool == 'Bash' and r.random() < 0.1:
        tin['_ace_bash'] = ['make', True, 'make']
    return (tool, json.dumps(tin), r.choice(RESP)(r), 'toolu_%d' % i, None, i, i + 1, 1)


def corpus():
    out = [[native(s, i) for i, s in enumerate(c['steps'])] for c in FIXTURE]
    r = random.Random(848)
    out += [[rand_row(r, i) for i in range(r.randint(0, 8))] for _ in range(3000)]
    return out


def traj(mod, monkeypatch, rows):
    monkeypatch.setattr(ace_tool_accumulator, 'get_session_tools', lambda *a, **k: rows)
    return mod.build_trajectory_from_accumulated_tools('sess-prop')


def want(row):
    """The 8.4.8 step class (frozen _step_status, what task_outcome counts), with a stored denial checked before an interrupt."""
    tin = json.loads(row[1])
    try:
        resp = json.loads(row[2]) if row[2] else {}
    except ValueError:
        resp = {}
    tin = tin if isinstance(tin, dict) else {}
    if isinstance(resp, dict) and isinstance(resp.get('error'), str) and frozen._PERMISSION_DENIED.match(resp['error']):
        return 'denied'
    return frozen._step_status(row[0], tin, resp)


def test_current_equals_frozen_8_4_8_except_the_status_key(monkeypatch):
    seqs = corpus()
    assert len(seqs) == len(FIXTURE) + 3000 and len(FIXTURE) == 522
    n_steps = n_status = 0
    for rows in seqs:
        assert cand.task_outcome(rows) == frozen.task_outcome(rows)
        ct, ctools = traj(cand, monkeypatch, rows)
        ft, ftools = traj(frozen, monkeypatch, rows)
        assert ctools == ftools
        assert [{k: v for k, v in s.items() if k != 'status'} for s in ct] == ft
        for s, row in zip(ct, rows):
            n_steps += 1  # an accumulator row exists only after a result event: always one of the four, never unknown
            n_status += s.get('status') in VALUES
            assert s.get('status') == want(row)
    assert n_steps > 10000 and n_status == n_steps
