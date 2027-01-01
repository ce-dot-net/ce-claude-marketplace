// 8.4.39 fix-up of the home alignment: the open-quote state is judged on the whole text (an http(s) address before the home no longer resets it),
// and an apostrophe between two letters belongs to the name (the server's r243 _HOME_NAME / _MORE_WORDS). Names and values are invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact, redactSafe } from '../lib/redact.ts'
import { cleanName, cleanText } from '../lib/clean.ts'
import { homeSpans, maskHome } from '../lib/home.ts'

const check = (rows: readonly (readonly [string, string])[]) => { for (const [t, want] of rows) expect([t, maskHome(t)]).toEqual([t, want]) }

test('8.4.39 fix-up: a quote opened before an http(s) address on the same line still holds the words after the home', () => {
  check([
    ['"https://h.test/x" "/Users/max Mustermann/"', '"https://h.test/x" "<HOME>/"'],
    ["'https://h.test/x' '/home/jane Doe/'", "'https://h.test/x' '<HOME> Doe/'"],
    ['{"url": "https://h.test/a", "cwd": "/Users/jane Doe/"}', '{"url": "https://h.test/a", "cwd": "<HOME>/"}'],
    ['"see https://h.test/x then /home/jane Doe/"', '"see https://h.test/x then <HOME> Doe/"'],  // the address sits inside the open quote
    // as before: unquoted after an address, the word after the home stays (the named command-line limit)
    ['https://h.test/x /home/jdoe Backup/', 'https://h.test/x <HOME> Backup/'],
    // a new line ends the quote
    ['"https://h.test/x\n/home/jdoe Backup/', '"https://h.test/x\n<HOME> Backup/'],
  ])
})

test('8.4.39 fix-up: an apostrophe between two letters is part of the home name', () => {
  check([
    ["C:/Users/qzo'neil/x", '<HOME>/x'],
    ["C:\\Users\\qzo'neil\\x", '<HOME>\\x'],
    ["/home/qzo'neil/x", '<HOME>/x'],
    ["/Users/d'angelo/x", '<HOME>/x'],
    ["C:\\Users\\Jane O'Neil\\x", '<HOME>\\x'],  // a further word with an apostrophe
    // a quote around the path is no part of the name
    ["'/home/jane'", "'<HOME>'"],
    ["echo '/Users/jane/x' it's", "echo '<HOME>/x' it's"],
  ])
})

test('8.4.39 fix-up: the new forms in every outgoing path (redact, redactSafe, cleanName, cleanText) and in homeSpans', () => {
  for (const t of ['"https://h.test/x" "/Users/max Mustermann/"', "C:/Users/qzo'neil/x", "/home/qzo'neil/x"]) {
    for (const [fn, o] of [['redact', redact(t)], ['redactSafe', redactSafe(t)], ['cleanName', cleanName(t)], ['cleanText', cleanText(t)?.text ?? '']] as const)
      expect([fn, t, /Mustermann|qzo|neil/.test(o)]).toEqual([fn, t, false])
    const spans = homeSpans(t)
    expect([t, spans.length > 0 && spans.every(([a, b]) => a < b)]).toEqual([t, true])
  }
})

test('8.4.39 fix-up: a second masking changes nothing', () => {
  for (const t of ['"https://h.test/x" "/Users/max Mustermann/"', "C:/Users/qzo'neil/x", "C:\\Users\\Jane O'Neil\\x", 'https://h.test/x /home/jdoe Backup/'])
    expect([t, maskHome(maskHome(t))]).toEqual([t, maskHome(t)])
})
