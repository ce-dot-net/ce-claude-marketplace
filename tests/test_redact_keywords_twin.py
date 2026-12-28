"""The key word list of the redaction (plugins/ace/tests-fixtures/redact-keywords/key_words_v1.json) and the shared key word case file beside it
agree with their generated .ts twins (the mod and its test runner load only code files), and both files keep their shape."""
import json
import shutil
import subprocess
import unicodedata
from pathlib import Path

import pytest

ACE = Path(__file__).resolve().parents[1] / 'plugins/ace'
DIR = ACE / 'tests-fixtures/redact-keywords'
NODE = shutil.which('node')


@pytest.mark.skipif(not NODE, reason='node not on PATH')
def test_redact_keywords_twins_agree():
    p = subprocess.run([NODE, str(ACE / 'mod/tests/fixtures/redact_keywords_twin.mjs')], capture_output=True, text=True, timeout=60)
    assert p.returncode == 0, p.stderr


def test_key_word_list_shape():
    w = json.loads((DIR / 'key_words_v1.json').read_text(encoding='utf-8'))
    assert set(w) == {'_doc', 'secret', 'key', 'fold'}
    assert all(len(k) == 1 and not k.isascii() and v.isascii() and v.isalpha() and v == v.lower() for k, v in w['fold'].items())
    for cls in ('secret', 'key'):
        words = w[cls]
        assert words and len(set(words)) == len(words), cls
        assert all(x == x.strip() and '  ' not in x and x == x.lower() and x == unicodedata.normalize('NFC', x) for x in words), cls
    assert not set(w['secret']) & set(w['key'])


def test_key_word_cases_shape():
    cases = json.loads((DIR / 'cases_keywords_v1.json').read_text(encoding='utf-8'))
    assert isinstance(cases, list) and len({c['id'] for c in cases}) == len(cases)
    assert all({'id', 'group', 'input', 'must_hide', 'must_keep'} <= set(c) <= {'id', 'group', 'input', 'must_hide', 'must_keep', 'note', 'source'} for c in cases)
    assert {c['group'] for c in cases} == {'hide', 'keep', 'engine_trap', 'readable_by_design'}
    assert all(c.get('note') and not c['must_hide'] and c['must_keep'] for c in cases if c['group'] == 'readable_by_design')
    assert all(c['must_hide'] for c in cases if c['group'] == 'hide')
    assert all(not c['must_hide'] and c['must_keep'] for c in cases if c['group'] == 'keep')
