"""Every string a person can see is English: one version, no switch by language.

Scans the string literals (not comments) of the shipped sources: the mod (plugins/ace/mod, tests and tests-bun excluded), the engine
scripts and the Python helpers. A literal fails when it holds an umlaut / sharp s or a word from a closed list of German
words. This lives on the Python side because the mod test kit has no file access to read sources.

The only escape hatch is EXEMPT below, by file name, each with its reason."""
import ast
import re
from pathlib import Path

PLUGIN = Path(__file__).resolve().parents[1] / 'plugins' / 'ace'

# Files whose German is not shown to anyone: lists that match what a person (or the model) TYPES.
EXEMPT = {
    'mod/lib/redact_rules.ts': 'redaction rules matched against typed text (German secret words)',
    'mod/lib/redact.ts': 'redaction engine regexes over typed text (umlauts in secret names: passwort_für, kennwörter)',
    'mod/lib/redact_key_words.ts': 'redaction key word list matched against typed text (key words of other languages, accent fold table)',
    'mod/lib/declare.ts':"NONE_WORDS parses the model's declaration line ('keine' is what the model may write)",
}

UMLAUT = re.compile(r'[äöüÄÖÜß]')
GERMAN_WORDS = (
    'nicht nichts kein keine keinen keiner ist sind wird werden wurde bitte oder und mit ohne für noch schon gilt dann jetzt '
    'nur eine einen dem der das wenn aber auch beim vom zum zur '
    'fehlgeschlagen erledigt angemeldet verbunden geschrieben entfernt datei dateien fehler projekt anmeldung bindung hinweis '
    'achtung bestätigen verbinden anmelden wählen installieren installiert aktualisieren aktualisiert leeren senden löschen '
    'unbekannt aufgaben ergebnis erfolgreich zeichen gekürzt brachten suchergebnisse etwas erneut versuchen tippen geändert '
    'exportiert exportieren starten gefunden fertig extrahiert startet sagt entfernen bereinigt neu schreiben unerwartete '
    'antwort reparieren einstellungen nach kompression empfohlen berechtigungs'
).split()
GERMAN = re.compile(r'(?<!\w)(?:' + '|'.join(map(re.escape, GERMAN_WORDS)) + r')(?!\w)', re.I)

_REGEX_PREV = set('(,=:[!&|?{};+-*%<>~^') | {''}


def ts_literals(src):
    """String, template and (skipped) regex literals of a TS/JS source; comments dropped. Yields (line, text)."""
    i, n, line, prev = 0, len(src), 1, ''
    out = []
    while i < n:
        c = src[i]
        if c == '\n':
            line += 1
        if src.startswith('//', i):
            j = src.find('\n', i)
            i = n if j < 0 else j
            continue
        if src.startswith('/*', i):
            j = src.find('*/', i + 2)
            j = n if j < 0 else j + 2
            line += src.count('\n', i, j)
            i = j
            continue
        if c in '\'"`':
            start_line, j, buf, depth = line, i + 1, [], 0
            while j < n:
                d = src[j]
                if d == '\\':
                    buf.append(src[j:j + 2])
                    j += 2
                    continue
                if d == '\n':
                    line += 1
                if c == '`' and src.startswith('${', j):
                    depth += 1
                if c == '`' and d == '}' and depth:
                    depth -= 1
                if d == c and not depth:
                    break
                buf.append(d)
                j += 1
            out.append((start_line, ''.join(buf)))
            i, prev = j + 1, c
            continue
        if c == '/' and (prev in _REGEX_PREV or re.search(r'\b(?:return|typeof|case|in|of)\s*$', src[max(0, i - 8):i])):
            j, cls = i + 1, False
            while j < n and src[j] != '\n':
                if src[j] == '\\':
                    j += 2
                    continue
                if src[j] == '[':
                    cls = True
                elif src[j] == ']':
                    cls = False
                elif src[j] == '/' and not cls:
                    break
                j += 1
            i, prev = j + 1, '/'
            continue
        if not c.isspace():
            prev = c
        i += 1
    return out


def py_literals(src):
    """String constants of a Python source (f-string parts included), docstrings excluded. Yields (line, text)."""
    tree = ast.parse(src)
    docs = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and node.body:
            first = node.body[0]
            if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant) and isinstance(first.value.value, str):
                docs.add(id(first.value))
    return [(n.lineno, n.value) for n in ast.walk(tree)
            if isinstance(n, ast.Constant) and isinstance(n.value, str) and id(n) not in docs]


def sources():
    for p in sorted((PLUGIN / 'mod').rglob('*.ts')):
        rel = p.relative_to(PLUGIN).as_posix()
        if not rel.startswith(('mod/tests/', 'mod/tests-bun/')):  # test inputs, not shown to a person
            yield rel, p
    for p in sorted((PLUGIN / 'engine').glob('*.js')):
        yield p.relative_to(PLUGIN).as_posix(), p
    for p in sorted((PLUGIN / 'shared-hooks').rglob('*.py')):
        yield p.relative_to(PLUGIN).as_posix(), p


def german_hits():
    hits = []
    for rel, p in sources():
        if rel in EXEMPT:
            continue
        src = p.read_text(encoding='utf-8')
        lits = py_literals(src) if p.suffix == '.py' else ts_literals(src)
        for line, text in lits:
            m = UMLAUT.search(text) or GERMAN.search(text)
            if m:
                hits.append(f'{rel}:{line}: {m.group(0)!r} in {text[:90]!r}')
    return hits


def test_exempt_files_exist():
    for rel in EXEMPT:
        assert (PLUGIN / rel).is_file(), rel


def test_scanner_sees_strings_not_comments():
    lits = [t for _, t in ts_literals("// nicht\n/* keine */ const a = 'x'; const r = /oder/g; const t = `a ${b} c`\n")]
    assert lits == ['x', 'a ${b} c']
    assert [t for _, t in py_literals('"""Doc nicht."""\nx = "bitte"\n')] == ['bitte']


def test_person_visible_strings_are_english():
    hits = german_hits()
    assert not hits, f'{len(hits)} German string literal(s):\n' + '\n'.join(hits)
