// TIMING-1M phase (full sizes again, 1M / 2M: judged by a growth RATIO over n/16, n/4, n (timing.ts expectGrowth), which costs ~4 runs per test and still sees a mild n^2/64 scan): judged by timing.ts (fitted growth exponent, safe on a loaded host). Twin:
// tests/test_redact_timing_1m.py.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact } from '../lib/redact.ts'
import { expectGrowth, prefix } from './timing.ts'

const fill = (unit: string, n: number) => unit.repeat(Math.ceil(n / unit.length))
test('timing-1m: 1M-char adversarial inputs for the flag / auth / .key rules grow linearly', { timeoutMs: 600_000 }, () => {
  for (const unit of ['--db-pass ', '--a-pass=', '--authorization ', 'auth ===', 'auth=', 'x.key(', '.key = (', 'auth'])
    expectGrowth(f => fill(unit, 1_000_000 * f), redact, unit)
})
// Linear flag / key rules: 1M chars each well under 1 s (= LINEAR_1M in tests/test_redact_timing_1m.py)
const LINEAR_1M = ['-', '-a-a-a', '--password', '--pass------', '--a-', 'password', '_key', 'x.key-password', 'auth=(', "auth=('", 'auth ===',
  "auth=(f'", 'auth: {\n', '--token-limit ', '--password="}', '--password --x ', '{"c": "--password=\\"}', '.key = (', 'auth: a b c ',
  '--tokens 1 ', '--token-file ./a ', '\ue000--tokens 1 ', '--token-file ',
  'auth: x password=\n', 'tls.key:\n-----BEGIN PRIVATE KEY-----\n', 'f("--password=", ', 'x --db_password=a\n', '--api_key ',
  'echo x|a --password-stdin auth: q\n', 'auth: z\necho hi|docker login -u me --password-stdin\nok\n', 'printf x|a --with-token my-key: q\n',
  'ECHO x|a --password-stdin auth: q\n', 'auth: a\n',
  'sk-ant-api03-', 'sk-ant-', 'pat-eu1-', 'eyJ', 'eyJa.eyJ', '.eyJaaaaa', 'AKIA', 'AQ.', 'ghp_', 'sk-proj-', 'xoxb-', 'pylf_v1_eu_', 'passwort:', 'pin=', 'passwort ist ', 'PIN: a ',
  'pin:', 'pin: (', '"passwort":"', 'passwort: \\', 'kennwort: x, ', 'passwort ist **', 'pin ist a\'',
  'passwort lautet:\n\n', 'password:\n\n\n', 'Kennwort ist\n \n', 'token =\r\n\r\n']  // 8.4.22: key word, value on a later line
const build = (unit: string, n: number) => unit === '--a-' ? '--' + 'a-'.repeat(n / 2) : fill(unit, n)
for (const unit of LINEAR_1M)
  test(`timing-1m: linear 1M chars of ${JSON.stringify(unit)}`, { timeoutMs: 600_000 }, () => { expectGrowth(f => build(unit, 1_000_000 * f), redact, unit) })

test('timing-1m: 90,910 lines of --tokens 1: the first 20,000 read --tokens [redacted], the remainder is one run', { timeoutMs: 600_000 }, () => {
  const t = '--tokens 1\n'.repeat(90_910)
  expectGrowth(prefix(t), redact, '--tokens lines')
  const o = redact(t)
  // at 20,000 addition spans the rest of the text is hidden (the documented bound) as one run merged into the last marker
  expect([o === '--tokens [redacted]\n'.repeat(19_999) + '--tokens [redacted]', o.length]).toEqual([true, 20 * 20_000 - 1])
})
// The union step once went quadratic when the echo rule fired on many lines (its ' [redacted] |' holds a space the original does not have).
// Kept FOR GOOD: each shape at 1M and 2M chars (= tests/test_redact_timing_1m.py).
const ECHO_SHAPES: [string, string][] = [['auth: z\n', 'echo hi|docker login -u me --password-stdin\nok\n'], ['', 'echo x|a --password-stdin auth: q\n'],
  ['', 'printf x|a --with-token my-key: q\n'], ['', 'ECHO x|a --password-stdin auth: q\n'], ['auth: z\n', 'printf hi|gh auth login --with-token\nok\n'],
  ['', 'echo|a --password-stdin x\n'], ['auth: z\n', 'echo|docker login --password-stdin\nok\n'], ['', 'printf|a --with-token auth: q\n']]
for (const [head, unit] of ECHO_SHAPES)
  test(`timing-1m: echo shape linear up to 2M: ${JSON.stringify(unit)}`, { timeoutMs: 600_000 }, () => {
    // 6 s sampling budget (limit unchanged): a busy Linux host once read ratio 6.27 vs 6.0; only the minimum counts, a pass still stops at the first good round
    expectGrowth(f => head + unit.repeat(Math.floor(2_000_000 * f / unit.length)), redact, unit, { budgetMs: 6000 })
  })
// Value spans of the key additions (quote / bracket / clear-rest scans): backslash runs after an opening quote once went quadratic (a
// quote-token regex retried from every position of the run; in mod also past the line end). Kept FOR GOOD (= VALUE_SHAPES in
// tests/test_redact_timing_1m.py).
const VALUE_SHAPES: [string, string, string][] = [
  ["password: \"", "\\", ""],
  ["auth: \"", "\\", ""],
  ["auth=('", "\\", ""],
  ["{\"auth\": \"", "\\", ""],
  ["auth: (", "\\", ""],
  ["auth: [\"", "\\", ""],
  ["auth: ", "\"", ""],
  ["auth: ", "'", ""],
  ["auth: \"x\"", " ", "Z"],
  ["auth: \"x\"", " ", "#"],
  ["auth: \"x\"", ",", "Z"],
  ["auth: \"x\"", "}", "Z"],
  ["auth: \"x\"", ")", "Z"],
  ["auth: \"x\", ", "A", ""],
  ["auth: x,", " ", "Z"],
  ["auth: ", "1", "Z"],
  ["auth: \"x\n", "\\", ""],
  ["", "auth: x, ", ""],
  ["", "auth: \"x\" ", ""],
  ["", "auth: \"x\"\r\n", ""],
  ["auth: \"", "\\\"", ""],
  ["{", "\"auth\": \"\\\\\", ", "}"]]
for (const [head, unit, tail] of VALUE_SHAPES)
  test(`timing-1m: value span linear: ${JSON.stringify(head)} + ${JSON.stringify(unit)}...`, { timeoutMs: 600_000 }, () => {
    const text = (n: number) => head + unit.repeat(Math.max(1, Math.floor((n - head.length - tail.length) / unit.length))) + tail
    expectGrowth(f => text(1_000_000 * f), redact, head + unit)
  })
