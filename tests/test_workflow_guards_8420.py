"""8.4.20 CI hang guard. Fact: on main after the 8.4.19 merge (run 50627759138) `pytest (macos-latest, 3.10)` hung 42 min in the step
'Hook e2e' (normal 8.5 min) until cancelled; GitHub kept no log, so the CAUSE IS NOT PROVEN. These guards make a recurrence bounded
(job + step timeouts), diagnosable (faulthandler dumps every thread stack of a test stuck > 300 s) and remove the unbounded waits /
leaked children found in tests/e2e (a child that inherits the step's stdout keeps the step open after the runner is gone)."""
import ast
import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
WF = (REPO / '.github/workflows/tests.yml').read_text()
E2E = sorted((REPO / 'tests/e2e').glob('*.py')) + [REPO / 'tests/engine_harness.py']


def _blocks(text, indent, start_re):
    """Split `text` into blocks that begin at lines matching start_re (all at `indent`); a block ends at the next such line."""
    out, cur = [], None
    for line in text.splitlines():
        if re.match(start_re, line):
            cur = [line]
            out.append(cur)
        elif cur is not None:
            cur.append(line)
    return ['\n'.join(b) for b in out]


def _jobs():
    body = WF.split('\njobs:\n', 1)[1]
    return _blocks(body, 2, r'^  [a-z][\w-]*:\s*$')


def _steps(job):
    return _blocks(job, 6, r'^      - ')


def _minutes(block, indent):
    m = re.search(r'^' + ' ' * indent + r'timeout-minutes:\s*(\d+)\s*(#.*)?$', block, re.M)
    return int(m.group(1)) if m else None


def test_every_job_has_a_timeout():
    jobs = _jobs()
    assert len(jobs) >= 2
    for j in jobs:
        n = _minutes(j, 4)
        assert n is not None and n <= 60, j.splitlines()[0] + ' needs job-level timeout-minutes <= 60'


def test_e2e_and_mod_test_steps_have_a_step_timeout():
    hits = 0
    for j in _jobs():
        for s in _steps(j):
            if 'rstest tests/e2e' in s or 'claude plugin test' in s:
                hits += 1
                n = _minutes(s, 8)
                assert n is not None and n <= 30, s.splitlines()[0] + ' needs step-level timeout-minutes <= 30'
    assert hits >= 3


def test_e2e_step_dumps_thread_stacks_after_300s():
    step = [s for j in _jobs() for s in _steps(j) if 'rstest tests/e2e' in s]
    assert step and all('-o faulthandler_timeout=300' in s for s in step)
    # faulthandler only dumps; rstest's own hang backstop kills the worker and fails the named test (also a hang in fixture setup)
    assert all(re.search(r'--worker-timeout[ =]\d+', s) for s in step)


def _popens(path):
    for n in ast.walk(ast.parse(path.read_text())):
        if isinstance(n, ast.Call) and ast.unparse(n.func) == 'subprocess.Popen':
            yield path.name, n


def test_every_spawned_child_is_detached_and_never_holds_a_pipe_nobody_reads():
    seen = 0
    src = {p.name: p.read_text() for p in E2E}
    for name, call in (c for p in E2E for c in _popens(p)):
        seen += 1
        kw = {k.arg: ast.unparse(k.value) for k in call.keywords}
        assert kw.get('start_new_session') == 'True', '%s:%d needs start_new_session=True (kill the process group)' % (name, call.lineno)
        for stream in ('stdout', 'stderr'):  # inherited = holds the step's stdout; PIPE never read = deadlock past 64 KB
            v = kw.get(stream)
            assert v is not None and v != 'None', '%s:%d %s must not be inherited' % (name, call.lineno, stream)
            if v == 'subprocess.PIPE':
                assert '.communicate(' in src[name] or '.%s.read' % stream in src[name], '%s:%d unread PIPE' % (name, call.lineno)
    assert seen >= 3


def test_a_replay_that_times_out_is_killed_not_left_running():
    src = (REPO / 'tests/e2e/test_e2e_trace_delivery.py').read_text()
    assert 'kill_group' in src and 'children' in src


def _func(path, name):
    tree = ast.parse((REPO / path).read_text())
    return next(ast.unparse(n) for n in ast.walk(tree) if isinstance(n, ast.FunctionDef) and n.name == name)


def test_kill_group_helper_is_zombie_safe_and_used_at_every_stop_site():
    body = _func('tests/engine_harness.py', 'kill_group')
    assert 'os.killpg' in body and '.poll() is None' in body and 'PermissionError' in body and 'ProcessLookupError' in body
    assert 'kill_group' in _func('tests/engine_harness.py', 'stop')
    assert 'kill_group' in _func('tests/e2e/test_e2e_context.py', 'stop_server')
    assert 'kill_group' in (REPO / 'tests/e2e/test_e2e_trace_delivery.py').read_text().split('yield w', 1)[1]


def test_kill_group_on_an_exited_unreaped_child_does_not_raise():
    # macOS: killpg on a group whose only member is an unreaped zombie raises EPERM (Linux: no error)
    import subprocess, sys, time
    sys.path.insert(0, str(REPO / 'tests'))
    import engine_harness as E
    p = subprocess.Popen([sys.executable, '-c', 'pass'], start_new_session=True)
    time.sleep(1.0)  # exited, not waited
    E.kill_group(p)
    E.kill_group(p)  # a second stop must not hit a reused pid or raise
    assert p.returncode == 0


def test_fake_server_stderr_goes_to_a_file():
    for path in ('tests/engine_harness.py', 'tests/e2e/test_e2e_context.py'):
        assert 'srv.err' in (REPO / path).read_text(), path


def test_fake_server_exits_on_its_own_when_orphaned():
    assert 'os._exit' in (REPO / 'tests/engine_fake_server.py').read_text()


def test_the_mod_cli_subprocess_limit_is_below_the_step_limit():
    m = re.search(r'timeout=(\d+)', _func('tests/e2e/test_mod_claude_cli.py', '_run'))
    assert m and int(m.group(1)) <= 900
