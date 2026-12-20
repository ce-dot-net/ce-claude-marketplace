"""8.4.20 CI hang guard. Fact: on main after the 8.4.19 merge (run 50627759138) `pytest (macos-latest, 3.10)` hung 42 min in the step
'Hook e2e' (normal 8.5 min) until cancelled; GitHub kept no log, so the CAUSE IS NOT PROVEN. These guards make a recurrence bounded
(job + step timeouts), diagnosable (faulthandler dumps every thread stack of a test stuck > 300 s) and remove the unbounded waits /
leaked children found in tests/e2e (a leak that is fixed; it is not an explanation of the hang, since the runner's capture redirects both descriptors to files)."""
import ast
import os
import re
import signal
import subprocess
import sys
import time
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
    body = _func('tests/_proc.py', 'kill_group') if (REPO / 'tests/_proc.py').exists() else _func('tests/engine_harness.py', 'kill_group')
    assert 'os.killpg' in body and '.poll()' in body and 'SIGKILL' in body and 'PermissionError' in body and 'ProcessLookupError' in body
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


# ---- 8.4.20 behaviour tests (never hang the suite: every child runs under a hard limit and in its own process group) ----
TESTS = str(REPO / 'tests')


def _alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    try:  # a zombie answers kill 0: look at its state
        st = subprocess.run(['ps', '-o', 'stat=', '-p', str(pid)], capture_output=True, text=True, timeout=10).stdout.strip()
    except Exception:
        return True
    return bool(st) and not st.startswith('Z')


def _wait_dead(pid, secs=5.0):
    end = time.time() + secs
    while time.time() < end and _alive(pid):
        time.sleep(0.05)
    return not _alive(pid)


def _hard(code, env=None, limit=20, args=()):
    """Run python `code` in its own session with a hard wall-clock limit; returns (returncode or None on hang, stdout, stderr).
    On a hang the whole group (the helper and everything it spawned) is killed, so the suite itself can never hang."""
    import tempfile
    with tempfile.TemporaryFile() as fo, tempfile.TemporaryFile() as fe:
        p = subprocess.Popen([sys.executable, '-c', code, *args], stdout=fo, stderr=fe, stdin=subprocess.DEVNULL, env=env, start_new_session=True)
        try:
            rc = p.wait(timeout=limit)
        except subprocess.TimeoutExpired:
            rc = None
        finally:
            try:
                os.killpg(p.pid, signal.SIGKILL)  # own group only
            except (ProcessLookupError, PermissionError):
                pass
            p.wait(timeout=10)
        fo.seek(0), fe.seek(0)
        return rc, fo.read().decode(errors='replace'), fe.read().decode(errors='replace')


_E2E_GIT = ("import sys; sys.path[:0] = [%r, %r + '/e2e']; import test_e2e_context as t, pathlib; "
            "p = pathlib.Path(sys.argv[1]); p.mkdir(); import time, os; t0 = time.time()\n"
            "t.GIT_TIMEOUT = float(os.environ.get('T', '60'))\n"
            "try:\n    t.git(p, *sys.argv[2:]); print('OK')\nexcept Exception as e:\n    print(type(e).__name__, e)\n"
            "print('SECS', round(time.time() - t0, 1))\n") % (TESTS, TESTS)


def _fake_git(tmp_path):
    d = tmp_path / 'bin'
    d.mkdir()
    g = d / 'git'
    g.write_text('#!/bin/sh\ncase "$*" in\n*init*) sleep 30 & echo $! > "%s/bg.pid" ;;\n*hang*) sleep 30 ;;\nesac\nexit 0\n' % tmp_path)
    g.chmod(0o755)
    return dict(os.environ, PATH=str(d) + os.pathsep + os.environ['PATH'], ACE_E2E='1')


def test_e2e_git_with_a_child_that_outlives_git_returns_and_kills_the_child(tmp_path):
    """A git that leaves `sleep 30 &` behind (holding its stdout) used to block subprocess.run(capture_output=True) for 30 s."""
    rc, out, err = _hard(_E2E_GIT, env=_fake_git(tmp_path), limit=20, args=(str(tmp_path / 'r'), 'init'))
    pidf = tmp_path / 'bg.pid'
    pid = int(pidf.read_text()) if pidf.exists() else None
    try:
        assert rc == 0 and 'OK' in out, 'e2e git() hung or failed: rc=%r out=%r err=%r' % (rc, out, err[-300:])
        secs = float(out.split('SECS')[1])
        assert secs < 10, 'git() waited for the leftover child (%ss)' % secs
        assert pid and _wait_dead(pid), 'the child git left behind is still alive'
    finally:
        if pid and _alive(pid):
            os.kill(pid, signal.SIGKILL)  # the sleep this test's fake git started


def test_e2e_git_that_hangs_ends_with_a_named_error(tmp_path):
    env = _fake_git(tmp_path)
    env['T'] = '2'
    rc, out, err = _hard(_E2E_GIT, env=env, limit=20, args=(str(tmp_path / 'r'), 'hang'))
    assert rc == 0 and 'CommandTimeout' in out and 'git' in out and 'hang' in out, (rc, out, err[-300:])
    assert float(out.split('SECS')[1]) < 10


def _spawn(code):
    return subprocess.Popen(['/bin/sh', '-c', code], start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def _child_pid(tmp_path, name='kid.pid'):
    f = tmp_path / name
    end = time.time() + 10
    while time.time() < end and not (f.exists() and f.read_text().strip()):
        time.sleep(0.05)
    return int(f.read_text())


def test_kill_group_kills_a_child_that_outlives_an_exited_leader(tmp_path):
    sys.path.insert(0, TESTS)
    import engine_harness as E
    p = _spawn('sleep 30 & echo $! > "%s/kid.pid"; exit 0' % tmp_path)
    kid = _child_pid(tmp_path)
    try:
        p.wait(timeout=10)  # leader gone, child alive in the group
        assert _alive(kid)
        assert E.kill_group(p) == []
        assert _wait_dead(kid), 'child of an exited leader survived kill_group'
    finally:
        if _alive(kid):
            os.kill(kid, signal.SIGKILL)


def test_kill_group_kills_a_group_that_ignores_sigterm(tmp_path):
    sys.path.insert(0, TESTS)
    import engine_harness as E
    p = _spawn('trap "" TERM; sleep 30 & echo $! > "%s/kid.pid"; wait' % tmp_path)
    kid = _child_pid(tmp_path)
    try:
        os.killpg(p.pid, signal.SIGTERM)
        time.sleep(0.3)
        assert p.poll() is None and _alive(kid), 'the test group must survive SIGTERM'
        t0 = time.time()
        assert E.kill_group(p) == [] and time.time() - t0 < 10
        assert p.returncode == -signal.SIGKILL and _wait_dead(kid)
    finally:
        if _alive(kid):
            os.kill(kid, signal.SIGKILL)


def test_kill_group_is_bounded_and_reports_a_kill_that_failed(tmp_path, monkeypatch, capsys):
    sys.path.insert(0, TESTS)
    import _proc
    p = _spawn('sleep 30')
    real = os.killpg

    def refuse(pg, sig):
        if sig == 0 or pg != p.pid:
            return real(pg, sig)
        raise PermissionError(1, 'Operation not permitted')

    monkeypatch.setattr(_proc.os, 'killpg', refuse)
    try:
        t0 = time.time()
        problems = _proc.kill_group(p, wait=1.0)
        assert time.time() - t0 < 8, 'kill_group blocked past its bound'
        assert problems and 'refused' in problems[0]  # reported, not swallowed
        assert 'kill_group' in capsys.readouterr().err
    finally:
        monkeypatch.undo()
        try:
            real(p.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass  # the leader fallback already killed it
        p.wait(timeout=10)


def test_kill_group_wait_never_blocks_beyond_the_bound(tmp_path):
    sys.path.insert(0, TESTS)
    import _proc

    class Stuck:  # a leader that never dies and whose group cannot be signalled: pid of a throwaway group
        pid = 2 ** 22 + 12345  # no such group
        returncode = None
        def poll(self): return None
        def kill(self): raise ProcessLookupError
        def wait(self, timeout=None): raise subprocess.TimeoutExpired('x', timeout)

    t0 = time.time()
    problems = _proc.kill_group(Stuck(), wait=1.0)
    assert time.time() - t0 < 5 and problems and 'not reaped' in problems[0]


def test_run_bounded_names_the_command_on_timeout():
    sys.path.insert(0, TESTS)
    import _proc
    t0 = time.time()
    try:
        _proc.run_bounded(['sleep', '30'], timeout=1)
    except RuntimeError as e:
        assert 'sleep 30' in str(e) and time.time() - t0 < 8
    else:
        raise AssertionError('no timeout error')


def test_worker_timeout_is_above_every_single_wait_a_healthy_slow_e2e_test_may_use():
    """rstest --worker-timeout is PER TEST: a worker stuck on ONE test longer than N seconds is killed and the test failed. A test that
    legitimately waits longer than N (claude plugin test allows 900 s) would be cut while healthy; keep N above every literal bound."""
    step = next(s for j in _jobs() for s in _steps(j) if 'rstest tests/e2e' in s)
    worker = int(re.search(r'--worker-timeout[ =](\d+)', step).group(1))
    longest, drain = 0, {}
    for path in sorted((REPO / 'tests/e2e').glob('*.py')):
        for n in ast.walk(ast.parse(path.read_text())):
            if isinstance(n, ast.Call):
                for k in n.keywords:
                    if k.arg == 'timeout' and isinstance(k.value, ast.Constant) and isinstance(k.value.value, (int, float)):
                        longest = max(longest, k.value.value)
            if isinstance(n, ast.FunctionDef) and n.name == '_drain':  # rounds x one replay wait
                drain['rounds'] = n.args.defaults[0].value
    src = (REPO / 'tests/e2e/test_e2e_trace_delivery.py').read_text()
    replay = int(re.search(r'p\.wait\(timeout=(\d+)\)', src.split('def replay', 1)[1]).group(1))
    assert longest < worker, 'an e2e call may wait %ss but --worker-timeout is %ss: a healthy slow test would be killed' % (longest, worker)
    assert drain['rounds'] * replay < worker, 'the drain waits up to %ss, --worker-timeout is %ss' % (drain['rounds'] * replay, worker)
