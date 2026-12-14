"""TIMING-1M phase: linear-time tests at 1M (and 2M) chars. No fixed seconds (machines and their load differ): the time may grow at most
1.5 x as fast as the text, both measured on this machine in CPU time (parallel test load does not count) (a quadratic rule grows 2 x as fast), and at 1M it may take at most 10 x frozen
8.4.8 on the same text + 1 s (not where frozen 8.4.8 itself is quadratic, QUAD848; worst measured: about 5 x). Twin:
mod/tests/redact_timing_1m.test.ts (growth only)."""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "plugins" / "ace" / "shared-hooks" / "utils"))
import redact as rd  # noqa: E402


def _seconds(text, redact=rd.redact):
    import time
    t0 = time.process_time()
    redact(text)
    return time.process_time() - t0


def _linear(label, small, big, floor=0.02, redact=rd.redact):
    """big takes at most 1.5 x len(big) / len(small) x the time of small: the minimum of each over up to ten rounds, so a load spike is
    not a slow rule. Returns the time of big."""
    a = b = float("inf")
    for _ in range(10):  # stops at the first round that fits; four were too few on a shared CI runner
        a, b = min(a, _seconds(small, redact)), min(b, _seconds(big, redact))
        if b <= 1.5 * len(big) / len(small) * max(a, floor):
            return b
    raise AssertionError((label, len(small), len(big), a, b))


# Linear flag / key rules: the flag rule backtracked from every '--' (Python 8,000 chars = 1.9 s) and the key rule from
# every secret word in one name run; the narrowed auth / .key code exemption scans to the closing bracket. 1M chars each, well under 1 s.
# = LINEAR_1M in mod/tests/redact_timing_1m.test.ts
LINEAR_1M = ['-', '-a-a-a', '--password', '--pass------', '--a-', 'password', '_key', 'x.key-password', 'auth=(', "auth=('", 'auth ===',
             "auth=(f'", 'auth: {\n', '--token-limit ', '--password="}', '--password --x ', '{"c": "--password=\\"}', '.key = (', 'auth: a b c ',
             '--tokens 1 ', '--token-file ./a ', '\ue000--tokens 1 ', '--token-file ',
             'auth: x password=\n', 'tls.key:\n-----BEGIN PRIVATE KEY-----\n', 'f("--password=", ', 'x --db_password=a\n', '--api_key ',
             'echo x|a --password-stdin auth: q\n', 'auth: z\necho hi|docker login -u me --password-stdin\nok\n', 'printf x|a --with-token my-key: q\n',
             'ECHO x|a --password-stdin auth: q\n', 'auth: a\n']
# frozen 8.4.8 is quadratic on these (8,000 vs 16,000 chars): no comparison with it
QUAD848 = {'-', '--password', '--pass------', 'password', '_key'}


def _old848():
    import importlib.util
    spec = importlib.util.spec_from_file_location("redact_848_m", ROOT / "tests" / "fixtures" / "redact-base-e192dfd6" / "redact.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def _build(unit, n):
    return ('--' + 'a-' * (n // 2)) if unit == '--a-' else unit * -(-n // len(unit))




def _near_848(label, dt, text):
    assert dt <= 10 * _seconds(text, _old848().redact) + 1.0, (label, dt)


def _linear_1m(unit, redact=rd.redact):
    """Doubling sizes up to 1M, so a quadratic rule fails at a small size instead of hanging the run."""
    n, prev = 2000, None
    while True:
        t = _build(unit, min(n, 1_000_000))
        if prev is not None:
            dt = _linear(unit, prev, t, redact=redact)
        if n >= 1_000_000:
            if unit not in QUAD848:
                _near_848(unit, dt, t)
            return
        prev, n = t, n * 2


def _flag_lines_1m():
    """90,910 lines of '--tokens 1': every value goes as in 8.4.8 (one flag match per line); at 20,000 addition spans the rest of the
    text is hidden (the documented bound)."""
    t = '--tokens 1\n' * 90_910
    _linear('--tokens lines', t[:len(t) // 2], t)
    # exact: the first 20,000 lines read '--tokens [redacted]', the remainder is one run merged into the last marker
    o = rd.redact(t)
    assert o == '--tokens [redacted]\n' * 19_999 + '--tokens [redacted]', (len(o), o[-60:])


# The union step once went quadratic when the echo rule fired on many lines (its ' [redacted] |' holds a space the original does not have).
# Kept FOR GOOD: each shape at 1M and 2M chars. Frozen 8.4.8 is linear on all of these shapes.
ECHO_SHAPES = [('auth: z\n', 'echo hi|docker login -u me --password-stdin\nok\n'), ('', 'echo x|a --password-stdin auth: q\n'),
               ('', 'printf x|a --with-token my-key: q\n'), ('', 'ECHO x|a --password-stdin auth: q\n'), ('auth: z\n', 'printf hi|gh auth login --with-token\nok\n'),
               ('', 'echo|a --password-stdin x\n'), ('auth: z\n', 'echo|docker login --password-stdin\nok\n'), ('', 'printf|a --with-token auth: q\n')]




def _echo_linear(head, unit):
    t1, t2 = (head + unit * (n // len(unit)) for n in (1_000_000, 2_000_000))
    _linear(unit, t1, t2)
    _near_848(unit, _seconds(t1), t1)


# Value spans of the key additions (quote / bracket / clear-rest scans): backslash runs after an opening quote once went quadratic (a
# quote-token regex retried from every position of the run). Kept FOR GOOD, = VALUE_SHAPES in mod/tests/redact_timing_1m.test.ts. A cheap
# doubling check first (20,000 and 40,000 chars), so a quadratic path fails in seconds; then 500k against 1M.
VALUE_SHAPES = [
    ('password: "', '\\', ''),
    ('auth: "', '\\', ''),
    ("auth=('", '\\', ''),
    ('{"auth": "', '\\', ''),
    ('auth: (', '\\', ''),
    ('auth: ["', '\\', ''),
    ('auth: ', '"', ''),
    ('auth: ', "'", ''),
    ('auth: "x"', ' ', 'Z'),
    ('auth: "x"', ' ', '#'),
    ('auth: "x"', ',', 'Z'),
    ('auth: "x"', '}', 'Z'),
    ('auth: "x"', ')', 'Z'),
    ('auth: "x", ', 'A', ''),
    ('auth: x,', ' ', 'Z'),
    ('auth: ', '1', 'Z'),
    ('auth: "x\n', '\\', ''),
    ('', 'auth: x, ', ''),
    ('', 'auth: "x" ', ''),
    ('', 'auth: "x"\r\n', ''),
    ('auth: "', '\\"', ''),
    ('{', '"auth": "\\\\", ', '}')]


def _value_shape(head, unit, tail):
    def text(n):
        return head + unit * max(1, (n - len(head) - len(tail)) // len(unit)) + tail
    _linear((head, unit), text(20_000), text(40_000), floor=0.002)
    t = text(1_000_000)
    _near_848((head, unit), _linear((head, unit), text(500_000), t), t)


def test_timing_1m_phase():
    """ONE test, every timing shape one after another: parallel workers would make the timing shapes compete with each other."""
    for unit in ['--db-pass ', '--a-pass=', '--authorization ', 'auth ===', 'auth=', 'x.key(', '.key = (', 'auth']:
        _linear(unit, _build(unit, 500_000), _build(unit, 1_000_000))
    for unit in LINEAR_1M:
        _linear_1m(unit)
    _flag_lines_1m()
    for head, unit in ECHO_SHAPES:
        _echo_linear(head, unit)
    for head, unit, tail in VALUE_SHAPES:
        _value_shape(head, unit, tail)
