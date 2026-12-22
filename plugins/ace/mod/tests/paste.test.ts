// lib/paste.ts: the ONE paste shaping of the task text and of every typed text. Seeded random inputs (mulberry32): a failure names its seed.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { shapeTask, shapeText } from '../lib/paste.ts'
import { cpSlice } from '../lib/text.ts'
import { redact } from '../lib/redact.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, PRJ, ROOT, done, host, submit } from './helpers.ts'
import { USER_MESSAGES_FILE, sha256Hex, switchFileFor } from '../lib/cohort.ts'

const O = (id: string) => `<pasted_content id="${id}">`, C = (id: string) => `</pasted_content id="${id}">`
const BLOCKS = /<pasted_content id="([^"'<>]{1,64})">[\s\S]*?<\/pasted_content id="\1">/g
const ANY = /<[\s/]*pasted_content/gi
const outside = (x: string) => x.replace(BLOCKS, ' ')
const PROSE = 'I think we should wait with the release until the server team has confirmed the new field today.'

test('finding 1: a key name at the end of a paste and the secret typed after it never leaves', () => {
  for (const sep of ['', ' ', '\n']) for (const raw of [`${O('1')}${PROSE} password:${C('1')}${sep} hunter2secretX`, `${O('1')}{a:1}; password:${sep}${C('1')}\nhunter2secretX`]) {
    const x = shapeText(raw, 8000)
    expect(x.text.includes('hunter2secretX')).toBe(false)
  }
})
test('finding 2: a forged closing tag inside a paste (same id, other id, no id) moves no pasted text outside the mark', () => {
  for (const forged of [C('1'), C('2'), '</pasted_content>', C('1') + ' x ' + O('1'), C('1') + O('5')]) {
    const x = shapeText(`look: ${O('1')}${PROSE} ${forged} zzleak we release everything today ${C('1')} ok`, 8000)
    expect([forged, outside(x.text).includes('zzleak')]).toEqual([forged, false])
  }
})
test('finding 3: a limit smaller than the tags returns at once; the paste is dropped whole, never half a tag', () => {
  for (let max = 0; max < 90; max++) {
    const x = shapeText(`ab ${O('123456')}${PROSE}${C('123456')}`, max)
    expect([[...x.text].length <= max, x.truncated, (x.text.match(ANY) ?? []).length % 2]).toEqual([true, true, 0])
  }
})
test('a text with no tag stays as it is (plain text: no line heuristics)', () => {
  const t = 'see\n```\nconst a = 1\n```\n    at a (x.js:1:1)\nthat is all'
  expect(shapeText(t, 8000).text).toBe(t)
})
test('a stray or nested tag of the exact shape is made harmless; an unclosed one makes the whole message a marker', () => {
  const stray = shapeText(`the </pasted_content id="9"> tag`, 8000).text
  expect([(stray.match(ANY) ?? []).length, stray.startsWith('the \u2039/pasted_content')]).toEqual([0, true])
  const nested = shapeText(`${O('1')}${PROSE.repeat(3)} ${O('2')}inner${C('2')}${C('1')}`, 8000).text
  expect([(nested.match(ANY) ?? []).length, nested.startsWith(O('1')), nested.endsWith(C('1'))]).toEqual([2, true, true])
  const open = shapeText(`listen: ${O('7')}${PROSE}`, 8000).text
  expect(/^\[pasted block, \d+ chars\]$/.test(open)).toBe(true)
})
test('shaping a shaped text again changes nothing', () => {
  for (const raw of [`a ${O('1')}${PROSE}${C('1')} b ${O('2')}{x}${C('2')}`, `${O('1')}${PROSE} password:${C('1')} hunter2secretX`, `listen: ${O('7')}${PROSE}`]) {
    const once = shapeText(raw, 8000).text
    expect(shapeText(once, 8000, once).text).toBe(once)
  }
})

test('a damaged or unclosed message is the marker ONLY, also when it reads as prose (a lone paste would count as his words)', () => {
  for (const raw of [`listen: ${O('7')}${PROSE.repeat(3)}`, `${O('1')}${PROSE} password:${C('1')} hunter2secretX`, `${O('1')}${PROSE} ${O('1')}${PROSE}${C('1')}`]) {
    const x = shapeText(raw, 8000)
    expect([/^\[pasted block, \d+ chars\]$/.test(x.text), x.own, x.prose, x.pasted > 0]).toEqual([true, false, 0, true])
  }
})

// ---------- the task text of the trace, gates closed (no consent file, no announcement) ----------
const taskOf = async ($: any, h: any, text: string) => {
  await submit($, text)
  await $.turn.start({ text, turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await done($)
  return h.trace(h.learns()[0]!).task
}
test('task text without a pasted_content tag is byte-identical to before (redacted only: fences and stack lines stay)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const text = 'please fix this, password: hunter2secretX\n```\nconst a = 1\n```\n    at a (x.js:1:1)\n<pasted> [x] 🙂 ' + 'y'.repeat(9000)
  expect(await taskOf($, h, text)).toBe('User request: ' + redact(text))
})
test('task text with tagged pastes: prose stays marked, code becomes the marker', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const code = 'const a = { b: [1, 2] };'
  expect(await taskOf($, h, `please look at ${O('1')}${PROSE}${C('1')} and ${O('2')}${code}${C('2')} now`))
    .toBe(`User request: please look at ${O('1')}${PROSE}${C('1')} and [pasted block, ${code.length} chars] now`)
})
// 8.4.20's path: the state stored redact(cpSlice(text, 200000)), the trace redacted that again and capped it (redact.ts is unchanged since)
const v8420 = (text: string) => 'User request: ' + redact(redact(cpSlice(text, 200_000)))
// a task text whose tags do not parse: first opening .. last closing tag = ONE pasted block, the words outside stay his
const P3 = PROSE.repeat(3), code = '{ x: [1, 2] };'
const mk = (inner: string) => `[pasted block, ${[...inner].length} chars]`
const n = (x: string) => x.replace(/<(?=[\s/]*pasted_content)/g, '‹')  // inner tags, neutralised
const DAMAGED: [string, string, string][] = [
  ['nested same id', `before ${O('1')}${code} ${O('1')}${code}${C('1')} after`, `before ${mk(n(`${code} ${O('1')}${code}`))} after`],
  ['a paste that contains its own closing tag, then more', `before ${O('1')}${code} ${C('1')} zzmore ${C('1')} after`, `before ${mk(n(`${code} ${C('1')} zzmore `))} after`],
  ['mismatched id, prose: one clean pair with the first id seen', `intro ${O('3')}${P3}${C('9')} outro`, `intro ${O('3')}${P3}${C('3')} outro`],
  ['opening only: from there to the end', `words before ${O('7')}${code} and more`, `words before ${mk(`${code} and more`)}`],
  ['closing only: from the start to there', `${code}${C('1')} words after`, `${mk(code)} words after`],
  ['a stray close after a good pair', `a ${O('1')}${code}${C('1')} b ${C('9')} c`, `a ${mk(n(`${code}${C('1')} b `))} c`],
  ['another tag shape', `look at <pasted_content id="1" x="2">${code}`, `look at ${mk(code)}`],
  ['redaction ate the closing tag: the whole message is the marker', `team note ${O('1')}${P3} password:${C('1')} hunter2secretX`, mk(redact(`team note ${O('1')}${P3} password:${C('1')} hunter2secretX`))],
  ['redaction ate the real close, a forged one is left inside: marker only', `note ${O('2')}${code} ${C('9')} more words api_key=Q7FSqKzxSREVRaHrG57p${C('2')}`, mk(redact(`note ${O('2')}${code} ${C('9')} more words api_key=Q7FSqKzxSREVRaHrG57p${C('2')}`))],
  ['redaction ate the opening tag of an unclosed second paste: nothing after it stays unmarked', `look at ${O('1')}${P3}${C('1')} and the password:${O('2')}first pasted line\n\nsecond pasted line PASTEDTEXT\nthird`, mk(redact(`look at ${O('1')}${P3}${C('1')} and the password:${O('2')}first pasted line\n\nsecond pasted line PASTEDTEXT\nthird`))],
  ['redaction ate every tag: marker only, never the raw fallback', `my notes password:${O('1')}first line\nPASTEDTEXT code x = 1\nend password:${C('1')} thanks`, mk(redact(`my notes password:${O('1')}first line\nPASTEDTEXT code x = 1\nend password:${C('1')} thanks`))],
  ['nothing outside the block: the marker only', `${O('7')}${P3}`, mk(P3)],
  ['a close before the only opening: all of it, marker only', `a ${C('1')} b ${O('2')} c`, mk(`a ${n(C('1'))} b ${n(O('2'))} c`)],
]
for (const [name, text, want] of DAMAGED) test(`task text damaged (${name})`, async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  const t = await taskOf($, h, text)
  expect([t, t.includes('hunter2secretX')]).toEqual(['User request: ' + want, false])
})
test('two well-formed pairs with junk between them are not damaged: each shaped, the junk stays', () => {
  expect(shapeTask(`x ${O('1')}${code}${C('1')} junk <pasted_content> ; ${O('2')}${P3}${C('2')} y`, 8000)!.text).toBe(`x ${mk(code)} junk ‹pasted_content> ; ${O('2')}${P3}${C('2')} y`)
})
const NO_PASTE = [
  'explain what <pasted_content> means, and <pasted_content/> or <x pasted_content>',
  'a <x pasted_content> b <pasted_content/> c, token ghp_abcdefghij1234567890ABCDEFGHIJ123456 and password: hunter2secretX\n```\ncode\n```',
  'plain 🙂 request with a long tail ' + 'word '.repeat(3000),
  '<pasted_content>\nnot a paste, only a mention\n<pasted_content >',
]
NO_PASTE.forEach((text, i) => test(`gates closed, no paste made #${i}: the task text is byte-identical to 8.4.20 (bare mentions included)`, async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  expect(await taskOf($, h, text)).toBe(v8420(text))
}))

// ---------- fail closed on any tag shape but the known one ----------
const UNKNOWN = ['</pasted_content>', '<PASTED_CONTENT id="1">', '<pasted_content id="1" x="2">', '< /pasted_content id="1">', '<pasted_content id="1"', '<pasted_content id="">', '<pasted_content foo>']
const BARE = ['<pasted_content>', '<pasted_content >', '<pasted_content/>', '<x pasted_content>', 'the pasted_content tag', '<pasted_content>.']
test('typed text: a real-looking tag of another shape makes the whole message a marker', () => {
  for (const u of UNKNOWN) {
    const x = shapeText(`${PROSE} ${u} ${O('1')}${PROSE}${C('1')}`, 8000)
    expect([u, /^\[pasted block, \d+ chars\]$/.test(x.text), x.own]).toEqual([u, true, false])
  }
  const known = `a < b ${C('9')} > c, and pasted_content as a word`
  const once = shapeText(known, 8000).text
  expect([once.startsWith('a < b \u2039/'), shapeText(once, 8000, once).text]).toEqual([true, once])
})
test('typed text: a BARE mention is plain text (neutralised), his words stay', () => {
  for (const u of BARE) {
    const x = shapeText(`why does ${u} show up in my prompt ${O('1')}${PROSE}${C('1')}`, 8000)
    expect([u, x.own, x.text.startsWith('why does '), x.text.includes(O('1') + PROSE + C('1')), (x.text.match(ANY) ?? []).length]).toEqual([u, true, true, true, 2])
  }
})
test('a bare mention is not counted as an unknown shape', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($, 'what does <pasted_content> mean for the release here?')
  expect(h.rows().filter((r: any) => r.paste_unknown_shape).length).toBe(0)
})
test('an unknown tag shape is counted in a log row, counts only', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await submit($, `what does <pasted_content id="1" x="2"> mean for the hunter2word release here?`)
  const rows = h.rows().filter((r: any) => r.paste_unknown_shape)
  expect([rows.length, rows[0]?.paste_unknown_shape, JSON.stringify(rows).includes('hunter2word')]).toEqual([1, 1, false])
})

// ---------- full steps off: nothing longer than 2,000 code points is parked or stored (the Python replay cuts at 2,000) ----------
const LONG = 'we wait for the server team before the release. '.repeat(120)
const paired = (x: string) => (x.match(/<pasted_content id=/g) ?? []).length === (x.match(/<\/pasted_content id=/g) ?? []).length && !/<[^>]*$/.test(x)
test('full steps off + a long pasted task text: the PARKED trace task is at most 2,000, no half tag', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), env: { ACE_TRACE_FULL_STEPS: '0' }, files: { '/home/u/.config/ace/config.json': '{}' } })
  await submit($, `please check ${O('1')}${LONG}${C('1')} now`)
  await $.turn.start({ text: 'x', turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  h.put(`${ROOT}/auth-rejected`, sha256Hex('{}'))  // a held token: the trace is parked for the Python replay
  await done($)
  const task = JSON.parse(h.enqueued[0]!.body!).task.slice('User request: '.length)
  expect([[...task].length <= 2000, [...task].length > 1900, paired(task)]).toEqual([true, true, true])
})
test('full steps off: a typed text is stored and sent with at most 2,000, no half tag', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }), env: { ACE_TRACE_FULL_STEPS: '0' }, files: {
    [`${ROOT}/${switchFileFor(USER_MESSAGES_FILE, 'org_t', PRJ)}`]: JSON.stringify({ on: true, at: 1_800_000_000, org: 'org_t', project: PRJ }),
    '/home/u/.config/ace/config.json': JSON.stringify({ userMessages: true }) } })
  await submit($)
  await $.turn.start({ text: 'x', turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/proj/x.py', old_string: 'a', new_string: 'b' } as any)
  await $.prompt.submit({ text: `look ${O('1')}${LONG}${C('1')}`, wait: false, origin: { kind: 'composer' }, turnId: 't1' } as any)
  h.advance(5)
  await $.tool.call({ tool: 'Bash', command: 'cat x' } as any)
  await done($)
  const m = h.trace(h.learns()[0]!).user_messages[0]
  expect([[...m.text].length <= 2000, [...m.text].length > 1900, paired(m.text), m.truncated]).toEqual([true, true, true, true])
})

// ---------- real run 2026-12-21: Claude Code gave TWO pastes of one message the SAME id ----------
const CODE = 'const a = { b: [1, 2] };\nif (a.b) { go(); }'
const REAL = `please compare what I have here with it\n${O('7ef2')}\n${CODE}\n${C('7ef2')}\nand then this one too\n${O('7ef2')}\n${PROSE}\n${C('7ef2')}`
const REAL_SHAPED = `please compare what I have here with it\n[pasted block, ${CODE.length + 2} chars]\nand then this one too\n${O('7ef2')}\n${PROSE}\n${C('7ef2')}`
test('two pastes with the same id are two pastes: typed text keeps his words, code marked, prose kept', () => {
  const x = shapeText(REAL, 8000)
  expect([x.text, x.own, x.pasted, x.prose]).toEqual([REAL_SHAPED, true, CODE.length + 2, PROSE.length + 2])
  expect(shapeText(`a ${O('1')}${PROSE}${C('1')}b ${O('1')}${PROSE}${C('1')}c ${O('1')}${PROSE}${C('1')}`, 8000).text).toBe(`a ${O('1')}${PROSE}${C('1')}b ${O('1')}${PROSE}${C('1')}c ${O('1')}${PROSE}${C('1')}`)
})
test('two pastes with the same id: the task text', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  expect(await taskOf($, h, REAL)).toBe('User request: ' + REAL_SHAPED)
})
test('same id: nested open, close before open, or a literal own closing tag inside a paste stay damaged', () => {
  for (const raw of [`w ${O('1')}${PROSE} ${O('1')}x${C('1')}`, `w ${C('1')} ${O('1')}${PROSE}${C('1')}`, `w ${O('1')}${PROSE} ${C('1')} zzmore ${C('1')}`, `w ${O('1')}a${C('1')} ${O('1')}${PROSE} ${C('1')} zzmore ${C('1')}`]) {
    const x = shapeText(raw, 8000)
    expect([/^\[pasted block, \d+ chars\]$/.test(x.text), x.own]).toEqual([true, false])
  }
})

test('crossing pairs (a literal close of an earlier id inside a later paste) are damaged: nothing of the later paste is left unmarked', () => {
  const raw = `w ${O('1')}${PROSE} ${O('2')}x ${C('1')} zzleak ${PROSE} ${C('2')}`
  expect(/^\[pasted block, \d+ chars\]$/.test(shapeText(raw, 8000).text)).toBe(true)
  expect(outside(shapeTask(raw, 8000)!.text).includes('zzleak')).toBe(false)
})

test('wrong id guesses inside one real paste (C(id1) text O(id1) C(id2) text O(id2) ...) are damaged: nothing of it is left unmarked', () => {
  const guesses = (ids: string[]) => ids.map(k => `${C(k)} zzleak ${PROSE} ${O(k)}`).join(' ')
  for (const ids of [['1'], ['1', '2'], ['1', '2', '3'], ['1', '5', '2'], ['5', '1', '2']]) {
    const raw = `w ${O('5')}${PROSE} ${guesses(ids)} ${PROSE}${C('5')} ok`
    const x = shapeText(raw, 8000)
    expect([ids, /^\[pasted block, \d+ chars\]$/.test(x.text), x.own]).toEqual([ids, true, false])
    expect([ids, outside(shapeTask(raw, 8000)!.text).includes('zzleak')]).toEqual([ids, false])
  }
  for (const half of [C('1'), O('1')]) expect(shapeText(`w ${O('5')}${PROSE} ${half} ${PROSE}${C('5')}`, 8000).own).toBe(false)
})

// ---------- properties ----------
const rng = (seed: number) => () => { let t = seed += 0x6D2B79F5; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296 }
function gen(seed: number) {
  const r = rng(seed), int = (n: number) => Math.floor(r() * n), pick = <T>(a: T[]) => a[int(a.length)]!
  const AL = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const rand = (n: number) => Array.from({ length: n }, () => AL[int(AL.length)]).join('')
  const secrets: string[] = [], inner: string[] = []
  const secret = (): string => {  // the space: redact() does not see a key glued to the word before it (its own limit, not the shaping's)
    const v = 'Q7' + rand(34)
    secrets.push(v)
    return ' ' + pick([`ghp_${v}`, `sk-ant-api03-${v}`, `password: ${v}`, `api_key=${v}`,
      `-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n\n${v}\n\n${rand(20)}\n-----END RSA PRIVATE KEY-----`])
  }
  const words = () => Array.from({ length: 1 + int(9) }, () => pick(['we', 'wait', 'the', 'release', 'today', 'é', '🙂', 'field', 'server', '{', '};', '=', 'at'])).join(' ')
  const id = () => String(1 + int(4))
  const forged = () => pick([O(id()), C(id()), C('99'), '</pasted_content>', '<pasted_content>', '<pasted_content id="', `<pasted_content id="${O('1')}">`, `< /pasted_content id="1">`, `<PASTED_CONTENT id="1">`, '">', '<', '['])
  let used = 0, residual = false
  // the ONE documented residual: the guess of the paste's own id (C(n) text O(n)) with every resulting block balanced
  const balanced = (x: string) => {
    const open: Record<string, number> = {}
    for (const [, slash, k] of x.matchAll(/<(\/?)pasted_content id="([^"'<>]{1,64})">/g)) if ((open[k!] = (open[k!] ?? 0) + (slash ? -1 : 1)) < 0) return false
    return Object.values(open).every(v => v === 0)
  }
  const own = (body: string, n: string) => {
    const [first, ...rest] = body.split(C(n))
    if (rest.length && [first!, ...rest.map(x => x.includes(O(n)) ? x.slice(x.indexOf(O(n)) + O(n).length) : C(n))].every(balanced)) residual = true
  }
  const guesses = (t: string) => Array.from({ length: 2 + int(4) }, () => { const k = id(); return `${C(k)} ${t} ${O(k)}` }).join(' ')
  const paste = () => {
    const n = used && r() < 0.4 ? String(used) : String(++used)
    const body = Array.from({ length: 1 + int(5) }, () => { const t = `zzin${rand(8)}`; inner.push(t); return pick([`${words()} ${t}`, `${t} ${forged()} ${t}`, `${words()}\n\n${t}`, `${t} ${secret()}`, `${t} ${guesses(t)}`]) }).join(' ')
    // a key name at the end of the paste, the secret typed after it
    if (r() < 0.2) { const v = 'Q7' + rand(34); secrets.push(v); return `${O(n)}${body} password:${pick(['', '\n'])}${(own(body, n), C(n))}${pick(['', ' ', '\n'])}${v}` }
    own(body, n)
    return O(n) + body + C(n)
  }
  // a key word directly before a tag makes redaction take the tag; an unclosed paste (a close of its own inside it would be a pair: recorded as residual)
  const keyed = () => pick(['password:', 'token=', 'and the password:', 'api_key=']) + pick(['', ' ', '\n']) + paste()
  const unclosed = () => {
    const n = String(++used), t = `zzin${rand(8)}`, body = `first line ${words()}\n\n${t} ${words()}`
    inner.push(t)
    return pick(['', 'password:', 'token=']) + O(n) + body
  }
  const raw = Array.from({ length: 1 + int(7) }, () => pick([words, words, paste, paste, keyed, unclosed, forged, secret])()).join(pick([' ', '\n', '']))
  return { raw, secrets, inner, residual, max: pick([0, 1, int(60), int(400), 8000]) }
}
test('properties over 8,000 random texts: no raw secret leaves, never over the limit, always returns, pasted text stays marked', () => {
  const bad: string[] = []
  for (let seed = 1; seed <= 8000 && bad.length < 5; seed++) {
    const g = gen(seed)
    for (const max of [g.max, 8000]) {
      const out = shapeText(g.raw, max).text
      if (max === 8000 && shapeText(out, max, out).text !== out) bad.push(`seed ${seed}: the trace step changes the stored text ${JSON.stringify(out)}`)
      const leak = g.secrets.find(s => out.includes(s))
      for (const m of [max, 200_000]) {
        const task = shapeTask(g.raw, m)?.text
        if (task === undefined) { if (g.secrets.some(x => redact(g.raw).includes(x))) bad.push(`seed ${seed}: task secret from ${JSON.stringify(g.raw)}`); continue }
        const o = outside(task)
        if (g.secrets.some(x => task.includes(x))) bad.push(`seed ${seed}: task secret from ${JSON.stringify(g.raw)}`)
        if ([...task].length > m) bad.push(`seed ${seed}: task over ${m}`)
        if (!g.residual && g.inner.some(t => o.includes(t))) bad.push(`seed ${seed}: task paste unmarked ${JSON.stringify(task)} from ${JSON.stringify(g.raw)}`)
        if (/<pasted_content\s+[^\s>/]|<\s*\/\s*pasted_content/i.test(o)) bad.push(`seed ${seed}: raw tag in the task ${JSON.stringify(task)}`)
        if (m === 200_000 && (shapeTask(task, m, task)?.text ?? task) !== task) bad.push(`seed ${seed}: the trace step changes the task ${JSON.stringify(task)}`)
      }
      if (leak) bad.push(`seed ${seed} max ${max}: secret ${leak} in ${JSON.stringify(out)} from ${JSON.stringify(g.raw)}`)
      if ([...out].length > max) bad.push(`seed ${seed} max ${max}: ${[...out].length} code points`)
      const out_ = outside(out), loose = g.inner.find(t => out_.includes(t))
      if (loose && !g.residual) bad.push(`seed ${seed} max ${max}: pasted ${loose} unmarked in ${JSON.stringify(out)} from ${JSON.stringify(g.raw)}`)
      if ((out_.match(ANY) ?? []).length) bad.push(`seed ${seed} max ${max}: stray tag in ${JSON.stringify(out)}`)
    }
  }
  expect(bad).toEqual([])
  // the generator really produced what this is about
  const all = Array.from({ length: 4000 }, (_, i) => gen(i + 1))
  const twice = all.filter(g => /<pasted_content id="(\d+)">[^]*<\/pasted_content id="\1">[^]*<pasted_content id="\1">/.test(g.raw)).length
  expect([twice > 100, all.filter(g => g.residual).length < 400]).toEqual([true, true])
})
