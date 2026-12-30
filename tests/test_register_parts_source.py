"""mod/register.ts names every hook three times: the on('<name>', ...) registration, the seed(...) list (the registered set, known before any
hook fires) and enterPart(P, '<name>' ...) in that registration's own hook body (the fired counter, io/parts.ts). Read as text and held together.
(A Python test: a mod test file may import only relative modules and "claude-code", and cannot read a source file as text.)"""
import re
from pathlib import Path

SRC = (Path(__file__).resolve().parents[1] / 'plugins/ace/mod/register.ts').read_text()


def regs(src=SRC):
    at = list(re.finditer(r"^\s*on\('([^']+)'", src, re.M))
    end = src.rindex('}')
    return [(m.group(1), src[m.start():(at[i + 1].start() if i + 1 < len(at) else end)]) for i, m in enumerate(at)]


def seeded(src=SRC):
    m = re.search(r"seed\(P, \[([^\]]*)\]\)", src)
    return re.findall(r"'([^']+)'", m.group(1)) if m else []


def counted(src=SRC):
    return re.findall(r"enterPart\(P, '([^']+)'", src)


def problems(src=SRC):
    r = regs(src)
    names = [n for n, _ in r]
    s, c = seeded(src), counted(src)
    out = []
    out += ['registered twice: %s' % n for n in sorted({n for n in names if names.count(n) > 1})]
    out += ['registered, not seeded: %s' % n for n in names if n not in s]
    out += ['seeded, not registered: %s' % n for n in s if n not in names]
    out += ['registered, not counted in its own body: %s' % n for n, body in r if "enterPart(P, '%s'" % n not in body]
    out += ['counted, not registered: %s' % n for n in c if n not in names]
    return out


def test_registrations_seed_and_counters_are_the_same_names():
    assert len(regs()) == 18
    assert problems() == []
    assert set(seeded()) == set(n for n, _ in regs()) == set(counted())


def test_the_check_names_a_hook_whose_counter_or_seed_entry_is_gone():
    no_count = SRC.replace("track(enterPart(P, 'session.compact'), sessionCompact($, L, e, next))", "sessionCompact($, L, e, next)")
    assert no_count != SRC
    assert problems(no_count) == ['registered, not counted in its own body: session.compact']
    no_seed = SRC.replace("'session.compact', ", "", 1)
    assert no_seed != SRC and 'registered, not seeded: session.compact' in problems(no_seed)
