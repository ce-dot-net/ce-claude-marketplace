// The person's own words of a follow-up (lib/humanpart.ts) in scripts without Latin sentence habits: a sentence of a script written without blanks is
// one blank-free run, so the long-token rule (40 code points: hashes, base64, long paths) must not take it; inside it only a long run of other
// characters goes. A word of such a script counts by its letters after a log prefix; combining marks (Hindi, Thai) count as letters. English and
// German text is kept or dropped exactly as before.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { extractHuman, humanPart } from '../lib/humanpart.ts'
import { redactSafe } from '../lib/redact.ts'
import { cpSlice, cps } from '../lib/text.ts'
import { USER_PROMPT_MAX } from '../lib/state.ts'

const JA = 'それは私が望んでいたものではありません。二番目のステップをもう一度やり直してください、出力が間違っています。'
const ZH = '这不是我想要的结果，请把第二步重新做一遍，因为输出的文件名完全不对，而且测试也没有通过。'
const TH = 'นี่ไม่ใช่สิ่งที่ฉันต้องการเลย กรุณาทำขั้นตอนที่สองใหม่อีกครั้งเพราะผลลัพธ์ไม่ถูกต้อง'

test('a Japanese, Chinese or Thai sentence longer than 40 code points is the person\'s words: kept whole', () => {
  for (const t of [JA, ZH, TH]) {
    expect(cps(t.split(' ').sort((a, b) => b.length - a.length)[0]!).length).toBeGreaterThanOrEqual(40)
    expect(humanPart(t)).toBe(t)
  }
  expect(humanPart('ok\n' + JA + '\n' + ZH)).toBe('ok\n' + JA + '\n' + ZH)
})
test('inside such a sentence a hash or base64 run of 40+ code points still goes, the words around it stay', () => {
  const hash = 'a3f9c2d84b7e1f0a6c5d4e3b2a1f0e9d8c7b6a5f'
  expect(humanPart(`コミット${hash}が壊れています、元に戻してください。`)).toBe('コミットが壊れています、元に戻してください。')
  expect(humanPart(`提交${hash}坏了`)).toBe('提交坏了')
  expect(humanPart('x'.repeat(45) + 'です')).toBe('です')
})
test('after a log or error prefix: words of a dense script count by letters, Hindi words with marks count as words', () => {
  for (const l of ['Error: これはまだ動きません、もう一度確認してください', 'ERROR: 这个还是不行请再检查一下', 'ERROR: ไม่ทำงาน กรุณาตรวจสอบอีกครั้ง', 'ERROR: फ़ाइल नहीं मिली, दोबारा देखो'])
    expect(humanPart('hallo\n' + l)).toBe('hallo\n' + l)
  for (const l of ['Error: ダメ', 'INFO 起動', 'ValueError: फ़ाइल'])
    expect(humanPart('hallo\n' + l)).toBe('hallo')
})
test('combining marks count as letters in the letter share of a line (decomposed text, Hindi, Thai)', () => {
  const nfd = 'die Größe der Datei stimmt nicht, bitte prüfe das'.normalize('NFD')
  expect(humanPart(nfd)).toBe(nfd)
  const hi = 'कि ने दी ' + 'फ़ि '.repeat(8)
  expect(humanPart(hi)).toBe(hi.trim())
})
test('Arabic and Cyrillic (blanks between words) are kept as before', () => {
  for (const t of ['هذا ليس ما أردته، من فضلك أعد الخطوة الثانية مرة أخرى', 'Это не то, что я хотел, пожалуйста, переделайте второй шаг']) expect(humanPart(t)).toBe(t)
})

// ---------- parity: the rule before this change, frozen here ----------
const MACHINE = [/^at [^\s(]+ ?\(/, /^at \S*:\d/, /^File "[^"]*", line \d/, /^Traceback \(most recent call last\)/, /^[[\]{}],?$/, /^"[^"]*"\s*:/, /^[[{].*[\]},]$/, /^(---|\+\+\+) \S/, /^@@ /]
const PREFIX = /^(?:\[?\d{4}-\d{2}-\d{2}[T ][\d:.,]{5,15}Z?\]?\s*|\[?\d{2}:\d{2}:\d{2}\]?\s*|\[?(?:TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL|CRITICAL)\]?[\s:|\]-]*|[\w.$]{0,60}(?:Error|Exception|Warning):\s*|\$ ){1,4}/
const LETTER_WORD = /^\(?\p{L}{2,}[\p{L}\p{M}'’-]*[.,!?;:)]*$/u
const proseWords = (t: string) => { let k = 0; for (const w of t.split(/\s+/)) if (LETTER_WORD.test(w) && ++k >= 3) break; return k }
function keepLine(orig: string, t: string): boolean {
  if (MACHINE.some(r => r.test(orig.slice(0, 300)))) return false
  const p = PREFIX.exec(t.slice(0, 300))
  if (p && p[0].length && proseWords(t.slice(p[0].length)) < 3) return false
  const toks = t.split(/\s+/)
  if (toks.length >= 2 && toks.every(x => x.includes('/') || x.includes('\\'))) return false
  if (t.length < 20) return true
  return t.replace(/\P{L}+/gu, '').length >= 0.4 * t.replace(/\s+/g, '').length
}
function oldExtract(text: string): string {
  const out: string[] = []
  let fence = false
  const capped = cpSlice(text.slice(0, 2 * USER_PROMPT_MAX), USER_PROMPT_MAX)
  for (const raw of redactSafe(capped.length < text.length ? capped.replace(/\S+$/, '') : capped).split('\n')) {
    const t = raw.trim()
    if (t.startsWith('```') || t.startsWith('~~~')) { fence = !fence; continue }
    if (fence) continue
    const kept = t.split(/\s+/).filter(x => x && (x.length < 40 || cps(x).length < 40)).join(' ')
    if (kept && !keepLine(t, kept)) continue
    if (!kept && out.length && out[out.length - 1] === '') continue
    if (!kept && t) continue
    out.push(kept)
  }
  return out.join('\n').trim()
}
const LINES = ['geht immer noch nicht, schau mal:', 'Traceback (most recent call last):', '  File "/x/y.py", line 12, in main', 'ValueError: bad value',
  '    at run (node:internal/main:1:2)', '2026-11-26T10:00:01Z INFO server started', 'Error: das ist falsch, mach das anders', '$ npm test schlägt fehl seit gestern',
  '{"label": "x", "a": 1}', '--- a/x.ts', '@@ -1,2 +1,2 @@', 'src/a/b.ts src/c/d.ts lib/e/f.ts', '0x1f 0x2a 0x3b 99 100 101 102 103 104', '```ts', 'const x = 1', '```',
  'fix 0123456789012345678901234567890123456789abc now', 'bitte ' + 'ä'.repeat(45) + ' nochmal machen', 'Super 👍 danke, aber die Größe stimmt nicht 😅',
  'please redo the second step, the output is wrong', 'INFO x', 'WARN it is not what I asked for', '', '', 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo0123456789abc=', 'ok?']
function gen(seed: number): string {
  let x = seed * 2654435761 >>> 0
  const r = (k: number) => { x = (x * 1103515245 + 12345) >>> 0; return x % k }
  return Array.from({ length: 1 + r(12) }, () => LINES[r(LINES.length)]).join('\n')
}
test('parity: English and German follow-ups (the existing inputs and 400 generated mixes) give exactly the text of the rule before this change', () => {
  for (const t of [...LINES, LINES.join('\n'), ...Array.from({ length: 400 }, (_, i) => gen(i + 1))]) expect(extractHuman(t)).toBe(oldExtract(t))
})
