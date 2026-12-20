"""8.4.20 bounded child processes for the test helpers.

run_bounded: like subprocess.run, but the child gets its own session, its output goes to FILES (no pipe a surviving grandchild could
hold open), the wait has a timeout, and the whole process group is killed afterwards (timeout or not). A timeout raises
CommandTimeout (a RuntimeError) naming the command. kill_group: kill a start_new_session child's group even when the leader is
already gone, with bounded waits; it returns the list of problems (empty = group dead) and never fails silently.
"""
import os
import signal
import subprocess
import sys
import tempfile
import time


class CommandTimeout(RuntimeError):
    pass


def _group_alive(pgid):
    try:
        os.killpg(pgid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:  # macOS: a group of only zombies answers EPERM; treat as alive until it is reaped
        return True


def kill_group(proc, wait=10.0):
    """SIGKILL the group of a child started with start_new_session=True (pgid == leader pid), in BOTH cases: leader running or
    already exited. poll() first: it reaps an exited leader (macOS: killpg on a group whose only member is an unreaped zombie raises
    EPERM). Every wait is bounded. Returns problems (also written to stderr); a second call is a no-op (no reused pid is signalled)."""
    if getattr(proc, '_ace_group_killed', False):
        return []
    problems = []
    proc.poll()
    try:
        os.killpg(proc.pid, signal.SIGKILL)  # the whole group: nothing may outlive the test
    except ProcessLookupError:
        pass  # group already empty
    except PermissionError as e:
        problems.append('killpg(%d) refused: %s' % (proc.pid, e))
        try:
            proc.kill()  # fall back to the leader alone
        except (ProcessLookupError, PermissionError):
            pass
    try:
        proc.wait(timeout=wait)
    except subprocess.TimeoutExpired:
        problems.append('leader %d not reaped within %ss after SIGKILL' % (proc.pid, wait))
    end = time.time() + min(wait, 5.0)
    while _group_alive(proc.pid) and time.time() < end:
        time.sleep(0.05)
    if _group_alive(proc.pid) and not problems:
        problems.append('process group %d still has members' % proc.pid)
    proc._ace_group_killed = not problems  # a failed kill may be retried
    for p in problems:
        print('kill_group: ' + p, file=sys.stderr)
    return problems


def run_bounded(cmd, *, timeout=60, input=None, cwd=None, env=None, check=False, text=False, capture_output=True):
    """subprocess.run(cmd, capture_output=True, ...) with a hard bound and no pipes. capture_output is accepted for drop-in use
    (output is always captured, to files)."""
    with tempfile.TemporaryDirectory(prefix='ace-proc-') as d:
        stdin = subprocess.DEVNULL
        if input is not None:
            data = input.encode() if isinstance(input, str) else input
            with open(os.path.join(d, 'in'), 'wb') as f:
                f.write(data)
            stdin = open(os.path.join(d, 'in'), 'rb')
        try:
            with open(os.path.join(d, 'out'), 'wb') as fo, open(os.path.join(d, 'err'), 'wb') as fe:
                proc = subprocess.Popen(cmd, stdin=stdin, stdout=fo, stderr=fe, cwd=cwd, env=env, start_new_session=True)
                try:
                    proc.wait(timeout=timeout)
                except subprocess.TimeoutExpired:
                    kill_group(proc)
                    raise CommandTimeout('command timed out after %ss: %s' % (timeout, ' '.join(map(str, cmd)))) from None
                finally:
                    kill_group(proc)  # a child that left a background process behind must not outlive the call
        finally:
            if stdin is not subprocess.DEVNULL:
                stdin.close()
        out, err = open(os.path.join(d, 'out'), 'rb').read(), open(os.path.join(d, 'err'), 'rb').read()
    if text:
        out, err = out.decode(errors='replace'), err.decode(errors='replace')
    r = subprocess.CompletedProcess(cmd, proc.returncode, out, err)
    if check:
        r.check_returncode()
    return r
