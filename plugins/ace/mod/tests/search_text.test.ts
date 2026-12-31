// ACE mod suite (trial result): the sub-agent's SEARCH TEXT, built apart from the 500 code points the skip rules and the trivial gate keep reading.
// lib/search_text.ts subagentSearchText: form dense (the measured winner, a faithful port of queryDense from the offline study) by default,
// head500 kept as the control. handlers/agent.ts beforeSpawn + anchorRun / handlers/tool.ts lateInject: ONE search with the text, the reuse key =
// the text sent, the row fields query_form / query_len, the parent's description as dense's head. Written red first.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { PRJ, ROOT, done, host, spawn } from './helpers.ts'
import { controlReadings, subagentQuery } from '../lib/text.ts'
import { SEARCH_TEXT, SEARCH_TEXT_MAX, queryDense, subagentSearch, subagentSearchText, tokensOf, type QueryForm, DENSE_SCAN_MAX, denseParts } from '../lib/search_text.ts'
import { redact } from '../lib/redact.ts'
import { reuseKey } from '../lib/state.ts'

const MARKER = 'The computed task text follows:'
const n = (s: string) => [...s].length  // code points
const FORMS: QueryForm[] = ['head500', 'dense']
const para = (i: number, len = 400) => (`Paragraph ${i} explains the next part of the change in plain words. `.repeat(20)).slice(0, len)
const LONG = ['You are a careful senior reviewer.', 'Fix the retry loop in the upload client so a 503 is retried once.', para(1, 900), para(2, 900),
  'Then edit `src/net/upload_client.ts` and the function retryOnce; run `rstest tests/upload.test.ts` and watch for TypeError.', 'Finally mention the quarantine directory.'].join('\n\n')

// ---------- pure ----------
test('head500: the first 500 code points (code points, not UTF-16 units), the same text as subagentQuery; the workflow marker is stripped', () => {
  const astral = '😀'.repeat(3000)
  expect(n(subagentSearchText(astral, undefined, 'head500'))).toBe(500)
  expect(subagentSearchText(LONG, 'desc', 'head500')).toBe(subagentQuery(LONG))
  expect(subagentSearchText('Workflow preamble.\n' + MARKER + '\n  ' + LONG, undefined, 'head500')).toBe(subagentQuery(LONG))
})
test('the form for sub-agents is dense', () => {
  expect(SEARCH_TEXT.form).toBe('dense')
  expect(subagentSearch(LONG, 'Fix upload retry')).toEqual({ text: queryDense(LONG, 'Fix upload retry'), form: 'dense' })
})
test('fallback: a brief from which the dense rule takes no sentence (no distinctive tokens) gives its first 500, form head500_fallback', () => {
  const plain = 'please look over the retry handling again and tell me what you think about it. '.repeat(10)
  expect(subagentSearch(plain, 'Review retry')).toEqual({ text: subagentQuery(plain), form: 'head500_fallback' })
  expect(subagentSearch(LONG, 'Review retry').form).toBe('dense')  // one sentence with tokens is enough
})
test('dense (the study\'s own self-check): the description leads, the late path is kept, a repeated rule is not, <= 2,000', () => {
  const brief = 'You are a careful reviewer. ' + 'Follow the rules. '.repeat(40) + 'Review `plugins/ace/mod/io/reaction.ts` and the function castReaction; run `claude plugin validate plugins/ace --strict`.'
  const dn = queryDense(brief, 'Review reaction module')
  expect(dn.startsWith('Review reaction module')).toBe(true)
  expect(dn).toContain('plugins/ace/mod/io/reaction.ts')
  expect(dn).not.toContain('Follow the rules. Follow the rules.')
  expect(n(dn)).toBeLessThanOrEqual(SEARCH_TEXT_MAX)
})
test('dense: no description = an empty head (the text starts with a picked sentence, not with ". ")', () => {
  const dn = queryDense(LONG, undefined)
  expect(dn.startsWith('. ')).toBe(false)
  expect(dn.startsWith('Then edit `src/net/upload_client.ts`')).toBe(true)  // the only sentence with tokens: the role and task sentences score 0
  expect(queryDense(LONG, '   ')).toBe(dn)
})
test('dense: sentences are picked by score but emitted in brief order', () => {
  const b = 'Look at `alpha_mod/one.ts` first.\n' + 'Plain words only in this long sentence here.\n' + 'Now `beta_mod/two.ts` and `gamma_mod/three.ts` and `delta_mod/four.ts` matter most.'
  const dn = queryDense(b, 'd')
  expect(dn.indexOf('alpha_mod/one.ts') < dn.indexOf('beta_mod/two.ts')).toBe(true)
  expect(dn).not.toContain('Plain words only')
  expect(tokensOf(b).length).toBeGreaterThan(0)
})
test('dense: the cap is on code points; the workflow marker is stripped; an empty brief without description gives ""', () => {
  const b = 'Task.\n' + Array.from({ length: 900 }, (_, i) => `Edit \`src/m${i}/f😀${i}.ts\` now.`).join('\n')
  const dn = queryDense(b, 'desc')
  expect(n(dn)).toBeLessThanOrEqual(SEARCH_TEXT_MAX)
  expect(dn.length).toBeGreaterThan(n(dn))
  expect(queryDense('Preamble `x_y.ts` here.\n' + MARKER + '\n' + 'Edit `src/a_b.ts` now please.', undefined)).not.toContain('x_y.ts')
  expect(subagentSearchText('', undefined)).toBe('')
})

// ---------- handler ----------
// The mod runs in its own module graph: a test cannot switch SEARCH_TEXT.form for the handlers (no env flag by rule), so the handler tests check the
// form the plugin ships (dense); head500 is checked as a pure function above.
const withForm = async (_f: QueryForm, body: () => Promise<void>) => { await body() }
const subRow = (h: any) => h.rows().find((x: any) => x.event === 'search' && x.hook === 'SubagentStart')
const DESC = 'Fix upload retry'
for (const f of ['dense'] as QueryForm[])
test(`spawn (${f}): ONE search with the built text (the parent's description as dense's head); reuse key = the text sent; row query_form / query_len`, async ($, on) => {
  await withForm(f, async () => {
    const h = host(on, { search: () => ({ stdout: S8 }) })
    await spawn($, LONG, { description: DESC })
    const want = redact(subagentSearchText(LONG, DESC, f))
    expect(h.searches().map((r: any) => r.stdin)).toEqual([want])
    expect(h.state('agent-1')!.user_prompt).toBe(LONG)  // the stored task is the whole brief, as before
    const r = subRow(h)
    expect([r.query_form, r.query_len]).toEqual([f, n(want)])
    expect(h.files.has(`${ROOT}/cache/search/${reuseKey('org_t', PRJ, 'subagent', want)}.json`)).toBe(true)
    if (f === 'dense') expect(h.files.has(`${ROOT}/cache/search/${reuseKey('org_t', PRJ, 'subagent', redact(subagentQuery(LONG)))}.json`)).toBe(false)
  })
})
test('spawn (dense): nothing to search for in the dense form (no description, no token sentence): the head500 text is sent', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, 'please fix the flaky retry now', { description: '' })
  expect(h.searches().map((r: any) => r.stdin)).toEqual(['please fix the flaky retry now'])
  expect(subRow(h).query_form).toBe('head500_fallback')
})
test('spawn: two different token-free briefs with the same description search their own first 500 each (no reuse hit), row head500_fallback; a normal brief stays dense', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const a = 'please review the retry handling and say what is wrong with it', b = 'please review the upload handling and say what is missing in it'
  await spawn($, a, { description: 'Review handling' })
  await spawn($, b, { description: 'Review handling' })
  expect(h.searches().map((r: any) => r.stdin)).toEqual([redact(subagentQuery(a)), redact(subagentQuery(b))])
  const rows = h.rows().filter((x: any) => x.event === 'search' && x.hook === 'SubagentStart')
  expect(rows.map((x: any) => [x.query_form, x.cache_hit])).toEqual([['head500_fallback', false], ['head500_fallback', false]])
  await spawn($, LONG, { description: 'Review handling' })
  expect(h.rows().filter((x: any) => x.event === 'search' && x.hook === 'SubagentStart')[2].query_form).toBe('dense')
})
test('late inject: a token-free resumed brief searches its first 500, row head500_fallback', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const a = 'please review the retry handling and say what is wrong with it'
  await spawn($, a, { resume: { agentId: 'agent-9' }, description: 'Review handling' })
  await $.tool.call({ tool: 'Write', file_path: '/proj/z.py', content: 'z', agentId: 'agent-9' } as any)
  expect(h.searches().map((r: any) => r.stdin)).toEqual([redact(subagentQuery(a))])
  expect(subRow(h).query_form).toBe('head500_fallback')
})
for (const f of ['dense'] as QueryForm[])
test(`spawn (${f}): the skip rules read the first 500 code points (an /ace- command brief is skipped whatever follows)`, async ($, on) => {
  await withForm(f, async () => {
    const h = host(on, { search: () => ({ stdout: S8 }) })
    await spawn($, '/ace-status please\n\n' + LONG)
    expect(h.searches().length).toBe(0)
    expect(h.rows().some((x: any) => x.event === 'search_skipped' && x.reason === 'ace_command')).toBe(true)
  })
})
for (const f of ['dense'] as QueryForm[])
test(`spawn (${f}): the learn's trivial gate reads the first 500 code points (a trivial word past them does not make the task trivial)`, async ($, on) => {
  await withForm(f, async () => {
    const h = host(on, { search: () => ({ stdout: S8 }) })
    await spawn($, para(0, 600) + '\n\nshow the ace-patterns block')  // /ace-patterns/ is a trivial rule (lib/trace.ts TRIVIAL); here it lies past the 500
    await $.tool.call({ tool: 'Write', file_path: '/proj/y.py', content: 'z', agentId: 'agent-1' } as any)
    await done($, 'report', 'agent-1')
    expect(h.learns().length).toBe(1)
  })
})
for (const f of ['dense'] as QueryForm[])
test(`late inject (${f}): a resumed run searches its built text (with the spawn's description) at its first tool call`, async ($, on) => {
  await withForm(f, async () => {
    const h = host(on, { search: () => ({ stdout: S8 }) })
    await spawn($, LONG, { resume: { agentId: 'agent-9' }, description: DESC })
    expect(h.searches().length).toBe(0)
    await $.tool.call({ tool: 'Write', file_path: '/proj/z.py', content: 'z', agentId: 'agent-9' } as any)
    expect(h.searches().map((r: any) => r.stdin)).toEqual([redact(subagentSearchText(LONG, DESC, f))])
    expect(subRow(h).query_form).toBe(f)
  })
})
test('redaction: a secret in the brief or the description never reaches the text sent, in either form', () => {
  const SECRET = 'sk-ant-api03-' + 'Q'.repeat(40)
  for (const f of FORMS) expect([f, redact(subagentSearchText(`Fix login in \`src/auth_x.ts\`.\n\nThe token ${SECRET} fails in src/auth_x.ts.`, `desc ${SECRET}`, f)).includes(SECRET)]).toEqual([f, false])
})

// ---------- security review: the text SENT is redacted before it is cut (a secret straddling code point 500 is never cut in half) ----------
const FILL = 'please look over the retry handling again and say what you think about it '.repeat(10)
const straddle = (sec: string) => FILL.slice(0, 500 - Math.floor(sec.length / 2)) + sec + ' and then report back about it please'
for (const [name, sec] of [['a URL credential', 'https://admin:S3cr3tPassw0rdQzX@db.example.invalid/x'], ['a high-entropy key', 'Kx9QmZ2vLp8RtY4wNb7HcF3jDs6Ga1UeT5yR']] as const)
test(`straddling code point 500 (${name}): neither half of the secret is in the search stdin`, async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const b = straddle(sec)
  expect([...b].indexOf(sec[0]!) < 500 && [...b].length > 500).toBe(true)
  await spawn($, b, { description: 'Review retry' })
  const q = String(h.searches()[0]!.stdin)
  const half = Math.floor(sec.length / 2), h1 = sec.slice(0, half), h2 = sec.slice(half)
  for (const piece of [h1.slice(-10), h2.slice(0, 10), h1, h2]) expect([name, piece, q.includes(piece)]).toEqual([name, piece, false])
})
test('straddling code point 500, a token-free brief: the fallback text is the first 500 of the REDACTED brief', () => {
  const b = straddle('Kx9QmZ2vLp8RtY4wNb7HcF3jDs6Ga1UeT5yR')
  expect(subagentSearch(b, 'Review retry')).toEqual({ text: [...redact(b)].slice(0, 500).join(''), form: 'head500_fallback' })
})

// ---------- review: control characters and escape sequences go before redaction (they could split a secret or its cue) ----------
// controlReadings (lib/text.ts) on the WHOLE text: CRLF -> newline; no control: unchanged; else both readings (glued G, separated S): redaction changes
// neither -> S; either -> blocked (subagentSearch: the description alone, form description_only, or no search with the skip row control_secret)
const KEY = 'sk-ant-api03-' + 'Q'.repeat(40), PW = 'hunter2hunter2X', ENVV = 'Zq8vN3mT6pR1sW4xY7bC0dF2gH5jK9L'
const PEM = '-----BEGIN RSA PRIVATE KEY-----\r\nMIIEowIBAAKCAQEAxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdef\r\n-----END RSA PRIVATE KEY-----'
test('controlReadings: CRLF is a newline, a text without controls is unchanged, a harmless coloured text loses its colour codes (8.4.38)', () => {
  expect(controlReadings('a\r\nb\tc')).toEqual({ text: 'a\nb\tc', blocked: false, controls: false })
  expect(controlReadings(`the key ${KEY} fails`)).toEqual({ text: `the key ${KEY} fails`, blocked: false, controls: false })  // no control: the normal path (the caller redacts)
  expect(controlReadings('\x1b[32mPASS\x1b[0m 12 tests\nx\x9b31my\x1bPdcs\x1b\\z')).toEqual({ text: 'PASS 12 tests\nx y z', blocked: false, controls: true })
})
for (const [name, t] of [['a key split by SGR', `token ${KEY.slice(0, 20)}\x1b[0m${KEY.slice(20)} done`],
  ['ESC ( B between a password cue and its colon', `password\x1b(B: ${PW}`], ['ESC[2K ESC[1G before a key', `progress\x1b[2K\x1b[1G${KEY}`]] as const)
  test(`controlReadings: ${name} is blocked (either reading hides a secret)`, () => {
    expect(controlReadings(t)).toEqual({ text: '', blocked: true, controls: true })
  })
// 8.4.38: a colour code both readings agree on (removed, or read as a blank) is removed and the normal rules redact the rest; a code that joins or
// splits a secret is still blocked (the key split by SGR above)
for (const [name, t, secret] of [['a coloured password label above its value', `\x1b[1mpassword:\x1b[0m\n${PW}`, PW], ['a coloured here-doc line', `cat <<EOF > .env\n\x1b[33mAPI_KEY=${ENVV}\x1b[0m\nEOF`, ENVV]] as const)
  test(`controlReadings: ${name} loses its colour codes and the normal rules hide the value`, () => {
    const c = controlReadings(t)
    expect([c.blocked, c.controls, c.text.includes('\x1b'), redact(c.text).includes(secret)]).toEqual([false, false, false, false])
  })
// a lone CR is a line break (lib/redact.ts controlReadings, step 1): a key after it starts a line and the normal rules redact it (was: blocked)
test('controlReadings: a key after a lone CR is no control case; the normal rules redact it', () => {
  expect(controlReadings(`progress\r${KEY}`)).toEqual({ text: `progress\n${KEY}`, blocked: false, controls: false })
  expect(redact(`progress\n${KEY}`).includes(KEY)).toBe(false)
})
const fill = (x: string) => `please check why the deploy fails again\n${x}\nand tell me`
for (const [name, brief, secret] of [
  ['Password: CRLF, the value on the next line', fill(`the config says\r\nPassword:\r\n${PW}\r\nthanks`), PW],
  ['a coloured password label above its value', fill(`\x1b[1mpassword:\x1b[0m\n${PW}`), PW],
  ['a CRLF PEM block', fill(PEM), 'MIIEowIBAAKCAQEA'],
  ['a coloured here-doc line', fill(`cat <<EOF > .env\n\x1b[33mAPI_KEY=${ENVV}\x1b[0m\nEOF`), ENVV],
  ['a key split by SGR', fill(`the key ${KEY.slice(0, 20)}\x1b[0m${KEY.slice(20)} fails`), KEY.slice(20)],
  ['a key after a lone CR', fill(`the key fails\r${KEY} again`), KEY.slice(20)],
] as const) {
  test(`spawn, ${name}: the secret is in no search stdin; with controls the brief is not searched at all (description only)`, async ($, on) => {
    const h = host(on, { search: () => ({ stdout: S8 }) })
    await spawn($, brief, { description: 'Fix the deploy' })
    const q = h.searches().map((r: any) => String(r.stdin))
    for (const x of q) expect([name, x.includes(secret)]).toEqual([name, false])
    const blocked = controlReadings(brief).blocked
    expect([name, blocked ? q : 'normal', subRow(h)?.query_form === 'description_only']).toEqual([name, blocked ? ['Fix the deploy'] : 'normal', blocked])
  })
  test(`spawn without a description, ${name}: with controls no search, one skip row control_secret`, async ($, on) => {
    const h = host(on, { search: () => ({ stdout: S8 }) })
    await spawn($, brief, { description: '' })
    const blocked = controlReadings(brief).blocked
    for (const x of h.searches().map((r: any) => String(r.stdin))) expect([name, x.includes(secret)]).toEqual([name, false])
    expect([name, blocked ? h.searches().length : 'normal', blocked ? h.rows().filter((x: any) => x.event === 'search_skipped' && x.reason === 'control_secret').length : 'normal'])
      .toEqual([name, blocked ? 0 : 'normal', blocked ? 1 : 'normal'])
  })
}
test('the blocked cases above really are blocked (with controls) and the CRLF-only ones are not', () => {
  expect([fill(`the key ${KEY.slice(0, 20)}\x1b[0m${KEY.slice(20)} fails`)].map(b => controlReadings(b).blocked)).toEqual([true])
  // CRLF-only and lone-CR texts take the normal path (a lone CR is a line break; was blocked)
  expect([fill(`the config says\r\nPassword:\r\n${PW}\r\nthanks`), fill(PEM), fill(`the key fails\r${KEY} again`)].map(b => controlReadings(b).blocked)).toEqual([false, false, false])
})
test('spawn: a harmless coloured brief is searched, readable, without its colour codes (8.4.38)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const b = 'please check why \x1b[32mPASS\x1b[0m 12 tests is printed twice'
  await spawn($, b, { description: 'Check output' })
  expect(h.searches().map((r: any) => r.stdin)).toEqual([redact(subagentSearchText('please check why PASS 12 tests is printed twice', 'Check output'))])
  expect(String(h.searches()[0]!.stdin)).not.toContain('\x1b')
})
test('spawn: a plain CRLF brief without secrets is searched as if it had newlines', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const b = 'please check why the retry\r\nloop runs twice\r\nin the upload client'
  await spawn($, b, { description: 'Check retry' })
  expect(h.searches().map((r: any) => r.stdin)).toEqual([redact(subagentSearchText(b.replace(/\r\n/g, '\n'), 'Check retry'))])
})
test('spawn: a CRLF brief WITH a secret but no other control takes the normal path (the normal rules redact it)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const b = `please check why the key\r\n${KEY}\r\nfails at login again`
  await spawn($, b, { description: 'Check key' })
  const q = String(h.searches()[0]!.stdin)
  expect(q).not.toContain(KEY.slice(20))
  expect(q).toContain('please check why the key')  // the brief itself was searched (not the description alone)
  expect(subRow(h).query_form).not.toBe('description_only')
})
for (const [name, brief] of [
  ['a key split by a colour code (dense)', `Fix \`src/deploy_x.ts\` where the key sk-ant-api03-${'Q'.repeat(10)}\x1b[0m${'Q'.repeat(30)} fails at start.`],
  ['a password cue split by an escape (token-free: the fallback 500)', `please check why pass\x1b[1mword\x1b[0m: hunter2hunter2X fails at login again today`],
  ['ESC ( B inside a key (dense)', `Fix \`src/deploy_x.ts\` where the key sk-ant-api03-${'Q'.repeat(10)}\x1b(B${'Q'.repeat(30)} fails at start.`],
  ['ESC M and 8-bit CSI between a password cue and its colon (fallback)', `please check why password\x1bM\x9b31m: hunter2hunter2X fails at login again today`],
  ['a CR directly before a token-shaped secret (fallback)', `please check why the deploy key fails today\rsk-ant-api03-${'Q'.repeat(40)} again`],
] as const)
test(`spawn: ${name}: neither part reaches the search stdin, and no control character is sent`, async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await spawn($, brief, { description: 'Fix it' })
  const q = String(h.searches()[0]!.stdin)
  for (const piece of ['Q'.repeat(30), 'hunter2hunter2X']) expect([name, piece, q.includes(piece)]).toEqual([name, piece, false])
  expect(/[\x00-\x08\x0b-\x1f\x80-\x9f]/.test(q)).toBe(false)
})

// ---------- review: an escape sequence's own printable characters are read too (four readings: n, RAW, G, S) ----------
for (const [name, t] of [
  ['ESC [ directly followed by password: <value>', `see \x1b[password: ${PW}`],
  ['an OSC title holding password: with the value after the BEL', `\x1b]0;password: \x07${PW}`],
  ['an unterminated OSC, the value on the next line', `\x1b]0;password:\n${PW}`],
] as const)
  test(`controlReadings: ${name} is blocked`, () => {
    expect(controlReadings(t).blocked).toBe(true)
  })
test('controlReadings: a harmless coloured text still passes, without its colour codes (8.4.38)', () => {
  expect(controlReadings('\x1b[1mbuild\x1b[0m ok in 3 s')).toEqual({ text: 'build ok in 3 s', blocked: false, controls: false })
})

// ---------- review: the head is cut by code points, the description-only text is capped; the dense scoring is bounded ----------
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
test('the description head is cut at 200 code points: an astral character across unit 199/200 stays whole, no lone surrogate', () => {
  const desc = 'a'.repeat(199) + '😀' + ' tail words'
  const q = subagentSearch(LONG, desc).text
  expect(LONE.test(q)).toBe(false)
  expect(q.startsWith('a'.repeat(199) + '😀')).toBe(true)
  expect(q).not.toContain('tail words')
})
test('description_only: the description is capped at the same 200 code points', () => {
  const r = subagentSearch(`token sk-ant-api03-${'Q'.repeat(10)}\x1b[0m${'Q'.repeat(30)} fails`, 'x'.repeat(5000))
  expect([r.form, [...r.text].length]).toEqual(['description_only', 200])
})
test('the dense scoring reads at most DENSE_SCAN_MAX code points of the brief (>= the largest measured brief): a 200,000-character identifier-dense brief builds the same text as its first DENSE_SCAN_MAX', () => {
  expect(DENSE_SCAN_MAX).toBeGreaterThanOrEqual(12683)
  let big = '', i = 0
  while (big.length < 200000) { big += `Edit \`src/mod_${i}/file_${i}.ts\` and call fooBar${i}() with --flag-${i}; run make_target_${i}.\n`; i++ }
  expect(denseParts(big, 'Port the modules')).toEqual(denseParts([...big].slice(0, DENSE_SCAN_MAX).join(''), 'Port the modules'))
})
