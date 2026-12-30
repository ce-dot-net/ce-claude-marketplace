"""mod/register.ts names every hook in its on(<name>, ...) registration and counts it in that registration's own body with
track(enterPart(P, '<name>' ...)); the registered set is seed(P, HOOKS) with HOOKS the one list in mod/io/parts.ts. The four background jobs
(JOBS in the same file) are each counted in exactly one enterPart( call of mod/. Read as text (comments stripped) and held together.
(A Python test: a mod test file may import only relative modules and "claude-code", and cannot read a source file as text.)"""
import re
from pathlib import Path

MOD = Path(__file__).resolve().parents[1] / 'plugins/ace/mod'
SRC = (MOD / 'register.ts').read_text()
PARTS = (MOD / 'io/parts.ts').read_text()


def strip_comments(src):
    """the text with // and /* */ comments blanked; quotes (', ", `) are honoured so a // inside a string stays"""
    out, i, q, n = [], 0, None, len(src)
    while i < n:
        c = src[i]
        if q:
            out.append(c)
            if c == '\\' and i + 1 < n:
                out.append(src[i + 1]); i += 2; continue
            if c == q:
                q = None
            i += 1
        elif c in '\'"`':
            q = c; out.append(c); i += 1
        elif src.startswith('//', i):
            j = src.find('\n', i); j = n if j < 0 else j
            out.append(' ' * (j - i)); i = j
        elif src.startswith('/*', i):
            j = src.find('*/', i + 2); j = n if j < 0 else j + 2
            out.append(re.sub(r'[^\n]', ' ', src[i:j])); i = j
        else:
            out.append(c); i += 1
    return ''.join(out)


ON = re.compile(r"(?<![\w.$])on\(\s*(['\"])([^'\"]+)\1")


def regs(src=SRC):
    code = strip_comments(src)
    at = list(ON.finditer(code))
    return [(m.group(2), code[m.start():(at[i + 1].start() if i + 1 < len(at) else len(code))]) for i, m in enumerate(at)]


def const_list(text, name):
    m = re.search(r"export const %s\s*=\s*\[([^\]]*)\]" % name, strip_comments(text))
    return re.findall(r"'([^']+)'", m.group(1)) if m else None


def problems(src=SRC, parts=PARTS, mod_texts=None):
    r = regs(src)
    names = [n for n, _ in r]
    hooks, jobs = const_list(parts, 'HOOKS') or [], const_list(parts, 'JOBS') or []
    code = strip_comments(src)
    out = ['registered twice: %s' % n for n in sorted({n for n in names if names.count(n) > 1})]
    out += ['registered, not in HOOKS: %s' % n for n in names if n not in hooks]
    out += ['in HOOKS, not registered: %s' % n for n in hooks if n not in names]
    out += ['registered, not counted with track(enterPart(P, <its name>) in its own body: %s' % n for n, body in r
            if not re.search(r"track\(\s*enterPart\(\s*P,\s*'%s'" % re.escape(n), body)]
    out += ['counted, not registered: %s' % n for n in re.findall(r"enterPart\(\s*P,\s*'([^']+)'", code) if n not in names]
    if not re.search(r"seed\(\s*P,\s*HOOKS\s*\)", code):
        out.append('the registered set is not seed(P, HOOKS)')
    texts = mod_texts if mod_texts is not None else {str(p.relative_to(MOD)): strip_comments(p.read_text()) for p in MOD.rglob('*.ts') if 'tests' not in p.parts}
    for j in jobs:
        n = sum(len(re.findall(r"enterPart\([^)]*'%s'" % re.escape(j), t)) for t in texts.values())
        if n != 1:
            out.append('job %s counted in %d enterPart( calls, not 1' % (j, n))
    if sorted(jobs) != ['job.heartbeat', 'job.learn_dispatch', 'job.receipt_drain', 'job.vote_send']:
        out.append('JOBS is not the four jobs')
    return out


def test_registrations_hooks_counters_and_jobs_are_the_same_names():
    assert len(regs()) == 18
    assert problems() == []
    assert set(const_list(PARTS, 'HOOKS')) == {n for n, _ in regs()}


def test_mutation_a_counter_removed_is_named():
    m = SRC.replace("track(enterPart(P, 'session.compact'), sessionCompact($, L, e, next))", "sessionCompact($, L, e, next)")
    assert m != SRC and problems(m) == ['registered, not counted with track(enterPart(P, <its name>) in its own body: session.compact']


def test_mutation_a_name_only_in_a_comment_does_not_count():
    m = SRC.replace("track(enterPart(P, 'session.compact'), sessionCompact($, L, e, next))", "sessionCompact($, L, e, next) /* track(enterPart(P, 'session.compact'), x) */")
    m = m.replace("sessionCompact($, L, e, next) /*", "sessionCompact($, L, e, next) // track(enterPart(P, 'session.compact'), x)\n /*", 1)
    assert m != SRC and 'registered, not counted with track(enterPart(P, <its name>) in its own body: session.compact' in problems(m)


def test_mutation_double_quotes_split_lines_and_after_a_semicolon_are_parsed():
    dq = SRC.replace("on('session.compact'", 'on("session.compact"')
    assert dq != SRC and problems(dq) == []  # parsed: still registered and counted
    split = SRC.replace("on('session.compact', ", "on(\n    'session.compact',\n    ")
    assert split != SRC and problems(split) == []
    extra = SRC.replace("  on('session.compact'", '  void 0; on("extra.event", ($, e, next) => next(e)); on(\'session.compact\'')
    assert extra != SRC
    p = problems(extra)
    assert 'registered, not in HOOKS: extra.event' in p and 'registered, not counted with track(enterPart(P, <its name>) in its own body: extra.event' in p


def test_mutation_a_job_counted_twice_or_not_at_all_is_named():
    texts = {str(p.relative_to(MOD)): strip_comments(p.read_text()) for p in MOD.rglob('*.ts') if 'tests' not in p.parts}
    gone = {k: v.replace("enterPart(L?.health?.parts, 'job.vote_send')", "(() => () => {})()") for k, v in texts.items()}
    assert 'job job.vote_send counted in 0 enterPart( calls, not 1' in problems(mod_texts=gone)
    twice = dict(texts); twice['x.ts'] = "enterPart(P, 'job.heartbeat')"
    assert 'job job.heartbeat counted in 2 enterPart( calls, not 1' in problems(mod_texts=twice)
