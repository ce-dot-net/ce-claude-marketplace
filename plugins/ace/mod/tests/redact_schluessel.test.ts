// The German word for key ('Schlüssel' / 'Schluessel', in every name the key rule matches with it) opens a VALUE, not a block: a quoted value
// to its closing quotation mark (straight, backtick, German „…“ ‚…‘ »…« «…», English “…” ‘…’), an unquoted value to the end of its line, a block
// DIRECTLY under the word (nothing but blanks, or a YAML block header, after the separator on the word's line) keeps the window of 'password'.
// The prose on the lines after the value stays readable. Every other German key word keeps the window (no change).
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { expectLinear } from './timing.ts'
import { redact } from '../lib/redact.ts'

const R = '[redacted]'
const NEXT = '\nDanach kommt ein ganz normaler Absatz.\nUnd noch eine Zeile.'

test('schlüssel: a quoted value is hidden to its closing quotation mark, the rest of the line and the lines after it stay', () => {
  for (const [o, c] of [['"', '"'], ["'", "'"], ['`', '`'], ['„', '“'], ['„', '”'], ['‚', '‘'], ['»', '«'], ['«', '»'], ['“', '”'], ['‘', '’']])
    for (const w of ['Schlüssel', 'Schluessel', 'schlüssel', 'SCHLÜSSEL', 'API-Schlüssel', 'Zugangsschlüssel'])
      expect([w, o, redact(`${w}: ${o}rote Tür blau${c} steht hier${NEXT}`)]).toEqual([w, o, `${w}: ${R} steht hier${NEXT}`])
})

test('schlüssel: an unquoted value is hidden to the end of its line, the lines after it stay', () => {
  for (const w of ['Schlüssel', 'Schluessel', 'Schlüssels', 'API-Schlüssel', 'Zugangsschlüssel'])
    for (const v of ['Sonnenblume', 'rote Tür blau', 'Zq9xK7wPm3', 'admin / geheim, noch mehr'])
      expect([w, v, redact(`${w}: ${v}${NEXT}`)]).toEqual([w, v, `${w}: ${R}${NEXT}`])
  expect(redact(`Schlüssel = Sonnenblume${NEXT}`)).toBe(`Schlüssel = ${R}${NEXT}`)
})

test('schlüssel: prose after the value line stays readable (the point of the change)', () => {
  const t = `Der Schlüssel: zum Verständnis ist Übung nötig.${NEXT}`
  expect(redact(t)).toBe(`Der Schlüssel: ${R}${NEXT}`)
  const p = `Der Schlüssel zum Verständnis ist die Übung.${NEXT}`
  expect(redact(p)).toBe(p)
})

test('schlüssel: a block directly under the word keeps the window (every line of it hidden, the paragraph after the blank line stays)', () => {
  for (const w of ['Schlüssel', 'schluessel', 'API-Schlüssel'])
    for (const head of [':', ': ', ':  \t', ': |', ': |-', ': >+', ': |2', '=', ':**'])
      for (const body of ['\n  geheim\n  zweite\n\nrest', '\r\n  geheim\r\n  zweite\r\n\r\nrest', '\ngeheim\nzweite\n\nrest']) {
        const o = redact((head === ':**' ? `**${w}` : w) + head + body)
        expect([w, head, body, o.includes('geheim'), o.includes('zweite'), o.includes('rest')]).toEqual([w, head, body, false, false, true])
      }
  const pem = '-----BEGIN ' + 'RSA PRIVATE KEY-----\nabc def\nbodyline two\n-----END ' + 'RSA PRIVATE KEY-----'
  const o = redact(`Schlüssel:\n${pem}\n\nafter`)
  expect([o.includes('abc def'), o.includes('bodyline'), o.includes('after')]).toEqual([false, false, true])
})

test('schlüssel: the two parity cases of the measurement stay fully hidden', () => {
  for (const w of ['schlüssel', 'schluessel']) {
    const o = redact(`${w}: |\n  geheim\n  zweite\n\nrest`)
    expect([w, o.includes('geheim'), o.includes('zweite'), o.includes('rest')]).toEqual([w, false, false, true])
  }
})

test('schlüssel: an open quote that does not close on its line, or another key word in the name, keeps the window', () => {
  for (const t of ['Schlüssel: "abc\nzweite"\n\nrest', 'Schlüssel: „abc\nzweite“\n\nrest', 'schlüssel_password: abc\nzweite\n\nrest', 'Schlüssel-Token: abc\nzweite\n\nrest']) {
    const o = redact(t)
    expect([t, o.includes('zweite'), o.includes('rest')]).toEqual([t, false, true])
  }
})

test('schlüssel: a backslash inside the quotes, or pass 2 on the hidden label, ends the value no earlier than today on its line', () => {
  expect(redact('Schlüssel: "ab\\"cd" und mehr\nnext')).toBe(`Schlüssel: ${R}\nnext`)
})

test('schlüssel: the made-up soft forms stay hidden, quoted or not, one word or several', () => {
  const forms: [string, string[]][] = [['Schlüssel: Sonnenblume', ['Sonnenblume']], ['Schlüssel: rote Tür blau', ['rote', 'Tür', 'blau']],
    ['Schlüssel: "rote Tür blau"', ['rote', 'Tür', 'blau']], ['Schlüssel: „rote Tür blau“', ['rote', 'Tür', 'blau']], ['Schlüssel: »rote Tür blau«', ['rote', 'Tür', 'blau']],
    ['Schlüssel: 4711', ['4711']], ['Schlüssel: QWER TYUI ASDF ZXCV', ['QWER', 'ZXCV']],
    ['Schlüssel:\nsunshine\n\nnext paragraph', ['sunshine']], ['Schlüssel: さくら もみじ ふじやま', ['さくら', 'ふじやま']], ['Schlüssel: شمس قمر نجمة', ['شمس', 'نجمة']]]
  for (const [t, parts] of forms) { const o = redact(t); expect([t, parts.filter(p => o.includes(p))]).toEqual([t, []]) }
})

test('the other German key words keep the window (no change for them)', () => {
  for (const w of ['Passwort', 'Kennwort', 'Zugangsdaten', 'Geheimnis', 'PIN']) {
    const o = redact(`${w}: "abc" steht hier\nzweite\n\nrest`)
    expect([w, o.includes('steht'), o.includes('zweite'), o.includes('rest')]).toEqual([w, false, false, true])
  }
})

test('schlüssel: linear on a long line after the word and on many repetitions of the word', () => {
  expectLinear(f => 'Schlüssel: ' + 'ab "cd '.repeat(Math.floor(60_000 * f)), redact, 'long line after the word')
  expectLinear(f => 'Schlüssel: "'.repeat(Math.floor(30_000 * f)), redact, 'the word with an open quote, repeated')
  expectLinear(f => 'Schlüssel: „a“ '.repeat(Math.floor(30_000 * f)), redact, 'the word with a closed German quote, repeated')
  expectLinear(f => 'schlüssel'.repeat(Math.floor(30_000 * f)) + ': ' + ' '.repeat(Math.floor(30_000 * f)) + 'x', redact, 'one long name of the word, then blanks')
  expectLinear(f => 'Schlüssel: x\n'.repeat(Math.floor(30_000 * f)), redact, 'many lines of the word')
  expectLinear(f => 'Schlüssel: "a"b ( <<A \\ '.repeat(Math.floor(20_000 * f)), redact, 'ambiguous closes, open brackets, here-doc marks on one line')
})

// review of the first build: an ambiguous close, a value continued over lines, and a label typed into the original text keep today's window
const shows = (t: string, parts: string[]) => { const o = redact(t); return [t, parts.filter(p => o.includes(p))] }
test('schlüssel: an ambiguous closing quote keeps the window (no part of the value readable)', () => {
  for (const [t, parts] of [['Schlüssel: """geheim eins\nzweite geheim"""\n\nrest', ['geheim']], ['Schlüssel: ```\ngeheimcode\n```\n\nrest', ['geheimcode']],
    ['Schlüssel: ""\ngeheimzeile\n\nrest', ['geheimzeile']], ['Schlüssel: "ab""cdgeheim" mehr', ['cdgeheim']], ['Schlüssel: "abc"\'defgeheim\' x', ['defgeheim']],
    ['Schlüssel: "abc"$SUFFIX9 x', ['SUFFIX9']], ['Schlüssel: "abc"defgeheim x', ['defgeheim']], ['Schlüssel: „abc“defgeheim x', ['defgeheim']],
    ['Schlüssel: ``ab`cdgeheim`` x', ['cdgeheim']]] as [string, string[]][])
    expect(shows(t, parts)).toEqual([t, []])
  // an unambiguous close still ends the value
  for (const end of [' x', ', x', '; x', ') x', '] x', '} x', '. x', '']) expect(redact(`Schlüssel: "abc"${end}\nnext`)).toBe(`Schlüssel: ${R}${end}\nnext`)
})

test('schlüssel: a value continued over lines keeps the window (the following lines stay hidden, the paragraph after the blank line stays)', () => {
  for (const t of ['Schlüssel: [\n  "geheim1",\n  "geheim2"\n]\n\nrest', 'Schlüssel: {"a": "x",\n  "b": "geheim2"}\n\nrest', 'Schlüssel: f(a,\n  geheim2)\n\nrest',
    'Schlüssel: | # Kommentar\n  geheim2\n\nrest', 'Schlüssel: !!binary |\n  geheim2\n\nrest', 'Schlüssel: &anker >-\n  geheim2\n\nrest', 'Schlüssel: !!str &a |+2\n  geheim2\n\nrest',
    'Schlüssel: abc \\\n  geheim2\n\nrest', 'Schlüssel: cat <<EOF\ngeheim2\nEOF\n\nrest', "Schlüssel: cat <<-'END'\ngeheim2\nEND\n\nrest", 'Schlüssel: cat << "END"\ngeheim2\nEND\n\nrest']) {
    const o = redact(t)
    expect([t, o.includes('geheim2'), o.includes('rest')]).toEqual([t, false, true])
  }
})

test('schlüssel: a label typed into the original text is an ordinary value (hidden to the end of the line)', () => {
  for (const t of ['Schlüssel: [redacted] sonnenblume', 'Schlüssel: [redacted:x]sonnenblume', 'Schlüssel: [redacted:prefix:aws] sonnenblume\nnext'])
    expect(shows(t, ['sonnenblume'])).toEqual([t, []])
})
