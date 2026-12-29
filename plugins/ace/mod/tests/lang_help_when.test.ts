// The `when` text of a lesson (lib/render.ts whenOf, shown through compactLesson) in scripts written without blanks: over WHEN_CAP code points it is cut,
// not dropped. A cut inside a blank-free run keeps the run up to its last character of such a script (a code-point boundary); a Latin token cut in
// half still goes whole (no half of a token is shown). Latin-habit text is cut exactly as before.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { WHEN_CAP, compactLesson } from '../lib/render.ts'
import { redact } from '../lib/redact.ts'

const when = (w: unknown) => /when: (.*?) \| /.exec(compactLesson({ id: 'p-1', section: 's', content: 'c', when: w }))?.[1]
const n = (s: string) => [...s].length

const JA = 'プラグインのフックファイルを編集するとき、またはキャッシュに入っているバージョンとリポジトリのバージョンが違うときに、必ず先にテストを実行して結果を確認すること。'
const ZH = '当你修改插件的钩子文件，或者缓存中的版本和仓库中的版本不一致的时候，一定要先运行测试并确认结果，然后再提交修改。'
const TH = 'เมื่อแก้ไขไฟล์ฮุกของปลั๊กอินหรือเมื่อเวอร์ชันในแคชไม่ตรงกับเวอร์ชันในที่เก็บให้รันการทดสอบก่อนเสมอและตรวจสอบผลลัพธ์'

test('a Japanese, Chinese or Thai when text over the cap is cut at a code-point boundary with an ellipsis, not dropped', () => {
  for (const t of [JA.repeat(2), ZH.repeat(3), TH.repeat(2)]) {
    expect(n(t)).toBeGreaterThan(WHEN_CAP)
    const w = when(t)!
    expect([n(w), w.endsWith('…'), t.startsWith(w.slice(0, -1))]).toEqual([WHEN_CAP, true, true])
  }
  const astral = '𠮷'.repeat(300)  // a Han character outside the BMP: whole code points only
  expect(when(astral)).toBe('𠮷'.repeat(WHEN_CAP - 1) + '…')
})
test('a Latin token cut in half inside a Japanese run still goes whole; a hex key after the text never shows', () => {
  const hex = 'a3f9c2d84b7e1f0a6c5d4e3b2a1f0e9d8c7b6a5f4e3d2c1b0a9f8e7d6c5b4a3f'
  const w = when('設定'.repeat(70) + hex + 'のとき')!
  expect([w, w.includes('a3f9')]).toEqual(['設定'.repeat(70) + '…', false])
  expect(when('設'.repeat(150) + 'abcdefghijklmnopqrstuvwxyz')).toBe('設'.repeat(150) + '…')
})
test('a Latin token cut at the cap that holds a middle dot or decomposed marks goes whole, as before (no half shown)', () => {
  const pre = 'word '.repeat(31)  // 155 code points: the cut falls inside the next token
  for (const tok of ['col·legiats', 'ệệệệệệ'.normalize('NFD'), 'ẹ́ẹ́ẹ́ẹ́'.normalize('NFD'), 'sk·AbCdEfGhIjKlMnOpQrStUvWx', 'aʼbʼcʼdʼeʼf']) {
    const w = when(pre + tok + ' tail words')!
    expect([tok, w]).toEqual([tok, pre.trimEnd() + '…'])
  }
})
test('a cut token with dense-script punctuation but no dense letter goes whole, as in 8.4.33', () => {
  const pre = 'word '.repeat(31)
  for (const tok of ['foo（bar）baz', 'abc、defghij', 'x「y」zzzzzz', 'ab・cdefgh']) expect([tok, when(pre + tok + ' tail')]).toEqual([tok, pre.trimEnd() + '…'])
  expect(when(pre + 'fo設（bar')).toBe(pre + 'fo設（…')  // one dense letter: kept up to its last dense-script character
})
test('at most the cap: a dense text of exactly WHEN_CAP code points is shown whole', () => {
  const t = ZH.repeat(4).slice(0, WHEN_CAP)
  expect(when(t)).toBe(t)
})

// ---------- parity: the cut before this change, frozen here ----------
const CTRL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g
function oldWhen(v: string): string {
  let s = v
  if (s.length > 20000) { s = s.slice(0, 20000); const i = s.search(/\s\S*$/); if (i > 0) s = s.slice(0, i) }
  const r = redact(s.replace(CTRL, ' ').replace(/<(?=\/|ace-patterns)/gi, '&lt;').trim()).trim()
  const cp = Array.from(r)
  if (cp.length <= 160) return r
  let head = cp.slice(0, 159).join('')
  if (/\S/.test(cp[159]!)) head = head.replace(/\S+$/, '')
  head = head.trimEnd()
  return head ? head + '…' : ''
}
const WORDS = ['editing', 'the', 'hook', 'files', 'plugins/ace/mod/io/reaction.ts', 'castReaction', 'when', 'a', 'cache', 'differs', 'Проверьте', 'файл',
  'naïve', '😀', 'abcdefghijklmnopqrstuvwxyz0123456789abcdef', 'x'.repeat(200), 'سجل', 'तब']
function gen(seed: number): string {
  let x = seed * 2654435761 >>> 0
  const r = (k: number) => { x = (x * 1103515245 + 12345) >>> 0; return x % k }
  return Array.from({ length: 1 + r(60) }, () => WORDS[r(WORDS.length)]).join(r(4) ? ' ' : '  ')
}
test('parity: Latin, Cyrillic, Arabic, Hindi and emoji when texts (500 generated, the existing shapes) are cut exactly as before', () => {
  const cases = ['word '.repeat(20000), 'w'.repeat(160), 'w'.repeat(100000), '😀'.repeat(300), '😀 '.repeat(300), 'abcdefghi '.repeat(40), 'editing the hook files',
    'word '.repeat(31) + 'foo（bar）baz', 'word '.repeat(31) + 'abc、defghij', 'word '.repeat(31) + 'col·legiats i més', 'word '.repeat(31) + 'ệệệệệệ tail'.normalize('NFD'), 'word '.repeat(31) + 'sk·AbCdEfGhIjKl', 'word '.repeat(30) + 'ab\ufe0f\u20e3cdefghij',
    ...Array.from({ length: 500 }, (_, i) => gen(i + 1))]
  for (const c of cases) expect(when(c) ?? '').toBe(oldWhen(c))
})
