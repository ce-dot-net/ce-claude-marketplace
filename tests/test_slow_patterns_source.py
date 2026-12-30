"""Source guard against patterns whose time grows with the square of their text (a hook has 10 s; past that the host skips it).

1. mod/lib/refused.ts (the refusal rule):
   (a) no `new RegExp(...)` built by `.map(...)` over the characters of a phrase and `.join(...)` whose pieces carry a repeated class
       (`]+`, `]*`, `]{n,}`, `\\s+`, `\\s*`): the former `loose` shape, which took seconds on a few hundred zero-width marks;
   (b) no regular-expression literal with two ADJACENT quantified atoms (the first `*`, `+` or `{n,}`, the second the same; only group
       brackets may stand between them) that can match a common character: `\\s*(.+?)` or `[^\\]]*\\s+`. Overlap is decided on a sample
       of characters (U+0000..U+30FF and a few more), each atom translated to a Python pattern.
   Not caught: patterns built at run time in any other way; overlap across an alternation, a lookaround or a back-reference; nested
   quantifiers such as `(a+)+`; an atom pair separated by anything but group brackets (`\\s*,?\\s*` is not seen); classes Python cannot
   translate (`\\p{..}` is read as a letter or digit class).
2. The quadratic spots fixed since the 2026-12-30 survey (its eleven, two of the git config, and the third round: the time-saved phrase, the fake-reply
   cut, the diff-stat counts, the CLI version, the trailing whitespace of typed arguments, the .env line's trailing '=', the home path's slashes; round 4: the learn line's minutes, the
   trailing slashes of model paths and env values, the stale-check lesson trims). The guard against a revert where a growth test is blind (bun's
   fast path for a non-global trailing-whitespace replace: lib/approved.ts, io/usermsg.ts) is this list: each old pattern (or the old loop), as a literal string, no longer occurs in its file.
   Compared with ALL whitespace removed from both sides, so a re-added pattern with other spacing (or split over lines) is still seen.
What it cannot catch, plainly: a pattern rebuilt in another form (another class order, other escapes, a `new RegExp('...')` string or `RegExp(`
without `new`, a per-character piece made in a helper function, a `split().join()` builder); the loose-shape rule (a) and the overlap rule (b) read
lib/refused.ts only; the literal list names one file per pattern, so the same pattern moved to another file is not seen; and any NEW quadratic
pattern that is not on the list.
(A Python test: a mod test file cannot read a source file as text.)"""
import re
from pathlib import Path

MOD = Path(__file__).resolve().parents[1] / 'plugins/ace/mod'

OLD_SPOTS = {
    'context/resolve.ts': [r'/^\s*gitdir:\s*(.+?)\s*$/', r'/^url\s*=\s*(.+)$/', r'/^\/+|\/+$/g'],
    'io/usermsg.ts': [r"text.replace(/\s+$/, '')"],
    'lib/humanpart.ts': [r'/\S+$/'],
    'lib/paste.ts': [r'/<pasted_content\s+(?:[^<>]*>|(?=[^\s>/]))/gi', r'/\[(?:redacted(?::[^\]\s]*)?|pasted block, \d+ chars)\]/g'],
    'lib/text.ts': [r'/<\/?(?:cross-session-message|agent-message|task-notification)\b[^>]*>/gi'],
    'lib/trace.ts': [r'/caveat:.*messages below were generated/i', "while (x.endsWith(')') && count(x, ')') > count(x, '('))"],
    'lib/redact.ts': [r'/\[redacted(?::[^\]\s]*)?\]/g'],
    'lib/state.ts': [r'/<task-id>[\s\S]*?<\/task-id>/gi'],
    'lib/evidence.ts': [r"""/^[`'"<\[(]+|[`'">\]).]+$/g""", r'/\d+m\d*s? saved|\d+s saved|\d+ ?min/'],
    'lib/rejection.ts': [r'/\{[^{}]*(label|confidence)[^{}]*\}/gi'],
    'context/index.ts': [r'/(\d+)\.(\d+)\.(\d+)/', r'/\d+\.\d+\.\d+/'],
    'lib/approved.ts': [r".replace(/\s+$/, '')"],
    'lib/sh.ts': [r"h.replace(/\/+$/, '')"],
}
EXTRA = {  # second literals of files already listed above
    'lib/trace.ts': [r'/(\d+)\s+insertions?\(\+\)/', r'/(\d+)\s+deletions?\(-\)/'],
    'lib/redact.ts': [r'/[ \t]*=[ \t]*$/'],
}
ROUND4 = {  # the minutes of the learn line, the trailing-slash trims of model paths and env values, the stale lesson trims
    'ui/status.ts': [r'/(\d+)\s*m/'],
    'lib/trace.ts': [r".replace(/\/+$/, '')"],
    'io/usermsg.ts': [r".replace(/\/+$/, '')"],
    'handlers/action_trigger.ts': [r".replace(/\/+$/, '')"],
    'lib/update.ts': [r".replace(/\/+$/, '')"],
    'handlers/turn.ts': [r".replace(/\/+$/, '')"],
    'handlers/permission.ts': [r".replace(/\/+$/, '')"],
    'lib/stale.ts': [r'/[.!?]+$/', r'/\S+$/'],
}
for _extra in (EXTRA, ROUND4):
    for _f, _olds in _extra.items():
        OLD_SPOTS[_f] = OLD_SPOTS.get(_f, []) + _olds
NO_WS = re.compile(r'\s+')


def regex_literals(src):
    """the regular-expression literals of a TS source (bodies without slashes and flags); strings, templates and comments skipped"""
    out, i, n, prev = [], 0, len(src), '('
    while i < n:
        c = src[i]
        if src.startswith('//', i):
            j = src.find('\n', i); i = n if j < 0 else j; continue
        if src.startswith('/*', i):
            j = src.find('*/', i + 2); i = n if j < 0 else j + 2; continue
        if c in '\'"`':
            j = i + 1
            while j < n and src[j] != c:
                j += 2 if src[j] == '\\' else 1
            i = j + 1; prev = 'x'; continue
        if c == '/' and (prev in '(,=:[!&|?{};+-*%<>~^' or re.search(r'\breturn\s*$', src[max(0, i - 8):i])):
            j, cls = i + 1, False
            while j < n and src[j] != '\n':
                if src[j] == '\\': j += 2; continue
                if src[j] == '[': cls = True
                elif src[j] == ']': cls = False
                elif src[j] == '/' and not cls: break
                j += 1
            if j < n and src[j] == '/':
                out.append(src[i + 1:j]); i = j + 1
                while i < n and src[i].isalpha(): i += 1
                prev = 'x'; continue
        if not c.isspace(): prev = c
        i += 1
    return out


QUANT = re.compile(r'\*\??|\+\??|\?\??|\{\d+(,\d*)?\}\??')


def atoms(body):
    """[(atom text or None for a group bracket / alternation, quantifier text)] of one pattern body, flat"""
    out, i, n = [], 0, len(body)
    while i < n:
        c = body[i]
        if c == '\\':
            a = body[i:i + 2]
            m = re.match(r'\\[pP]\{[^}]*\}|\\u[0-9a-fA-F]{4}|\\x[0-9a-fA-F]{2}', body[i:])
            if m: a = m.group(0)
            i += len(a)
        elif c == '[':
            j = i + 1
            if j < n and body[j] == '^': j += 1
            if j < n and body[j] == ']': j += 1
            while j < n and body[j] != ']':
                j += 2 if body[j] == '\\' else 1
            a = body[i:j + 1]; i = j + 1
        elif c == '(':
            m = re.match(r'\(\?(?:[:=!]|<[=!]|<[^>]*>)?', body[i:])
            look = m and m.group(0) in ('(?=', '(?!', '(?<=', '(?<!')
            out.append(('|' if look else None, '')); i += len(m.group(0)) if m else 1; continue
        elif c == ')':
            out.append((None, '')); i += 1
            q = QUANT.match(body, i)
            if q: out.append(('|', '')); i = q.end()  # a quantified group breaks adjacency (not judged)
            continue
        elif c == '|':
            out.append(('|', '')); i += 1; continue
        else:
            a = c; i += 1
        q = QUANT.match(body, i)
        out.append((a, q.group(0) if q else '')); i = q.end() if q else i
    return out


def unbounded(q):
    return q[:1] in ('*', '+') or bool(re.match(r'\{\d+,\}', q))


SAMPLE = [chr(c) for c in range(0, 0x3100) if not 0xd800 <= c <= 0xdfff] + ['\ufeff', '\uff01', '\U0001F600']


def char_set(atom):
    py = atom.replace('.', '[^\\n\\r\\u2028\\u2029]') if atom == '.' else atom
    py = re.sub(r'\\[pP]\{[^}]*\}', r'\\w', py)
    try:
        rx = re.compile(py)
    except re.error:
        return set(SAMPLE)  # untranslatable: assume it overlaps
    return {ch for ch in SAMPLE if rx.fullmatch(ch)}


def adjacent_overlaps(body):
    """pairs of adjacent unbounded atoms of one pattern body that share a character"""
    flat, bad, last = atoms(body), [], None
    for a, q in flat:
        if a == '|': last = None; continue
        if a is None: continue  # a group bracket keeps adjacency
        if unbounded(q):
            if last and char_set(last[0]) & char_set(a): bad.append(f'{last[0]}{last[1]} then {a}{q}')
            last = (a, q)
        else:
            last = None
    return bad


def loose_builds(src):
    """`new RegExp(` calls (the text up to the balanced closing bracket, over lines; brackets inside strings are counted too) that map and join
    per-character pieces with a repeated class"""
    bad, k = [], src.find('new RegExp(')
    while k >= 0:
        depth, j = 0, k + len('new RegExp')
        while j < len(src):
            depth += {'(': 1, ')': -1}.get(src[j], 0)
            if depth == 0: break
            j += 1
        call = src[k:j + 1]
        if '.map(' in call and '.join(' in call and re.search(r"\]\+|\]\*|\]\{\d+,\}|\\\\s\+|\\\\s\*", call):
            bad.append(' '.join(call.split()))
        k = src.find('new RegExp(', k + 1)
    return bad


def test_guards_catch_their_shapes():
    old_loose = "const loose = (p: string) => new RegExp([...p].map(c => c === ' ' ? `[\\\\s${ZW}]+` : c).join(''), 'i')"
    assert loose_builds(old_loose)
    assert loose_builds("const loose = (p: string) => new RegExp([...p].map(c => c === ' ' ? `[\\\\s${ZW}]+` : c === \"'\" ? \"['\\\\u2019]\"\n  : c).join(''), 'i')")
    assert not loose_builds("const plain = (p: string) => new RegExp([...p].map(c => c === ' ' ? '\\\\s?' : c).join(''), 'i')")
    assert adjacent_overlaps(regex_literals(r"const m = /^\s*gitdir:\s*(.+?)\s*$/.exec(t)")[0])
    assert adjacent_overlaps(r'\[redacted(?::[^\]]*\s+)?\]')
    assert not adjacent_overlaps(r'\[redacted(?::[^\]\s]*\s+)?\]')  # disjoint classes
    assert not adjacent_overlaps(r'[\s\u0085\u180E]+')
    assert not adjacent_overlaps(r'a+b+')
    assert not adjacent_overlaps(r'\s+(?!\s)[^<>]*')  # a lookahead between them: not judged (see the docstring)
    assert regex_literals("x.replace(/[\"']/g, '') // a/b/c") == ['["\']']


def test_refused_has_no_loose_build_and_no_overlapping_adjacent_classes():
    src = (MOD / 'lib/refused.ts').read_text()
    assert loose_builds(src) == []
    lits = regex_literals(src)
    assert lits, 'no regular-expression literal found: the scanner is broken'
    assert [(b, adjacent_overlaps(b)) for b in lits if adjacent_overlaps(b)] == []


def test_the_old_quadratic_patterns_are_gone():
    left = [(f, old) for f, olds in OLD_SPOTS.items() for old in olds if NO_WS.sub('', old) in NO_WS.sub('', (MOD / f).read_text())]
    assert left == []


def test_the_spacing_blind_compare_sees_a_respaced_pattern():
    src = "const t = / \\d+m\\d*s? saved|\\d+s saved|\\d+ ?min /.exec(msg)"  # spaces moved, one added at each end
    old = OLD_SPOTS['lib/evidence.ts'][1]
    assert old not in src and NO_WS.sub('', old) in NO_WS.sub('', src)
