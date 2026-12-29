// The prose test of a paste (lib/paste.ts isProse) for scripts written without blanks (Han, Hiragana, Katakana, Hangul, Thai, Lao, Khmer, Myanmar: the
// scripts of the prompt-length rule in lib/text.ts): their letters count one by one, since a paragraph of them holds few letter runs. Text of other
// scripts counts letter runs exactly as before.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { PROSE_MAX_SYMBOL_SHARE, PROSE_MIN_WORDS, isProse, shapeText } from '../lib/paste.ts'

const O = (id: string) => `<pasted_content id="${id}">`, C = (id: string) => `</pasted_content id="${id}">`
const ZH = '我觉得我们应该等服务器团队确认新字段之后再发布'
const JA = 'サーバーチームが新しいフィールドを確認するまで、リリースを待つべきだと思います。'
const KO = '서버팀이새필드를확인할때까지기다려야합니다'
const TH = 'ฉันคิดว่าเราควรรอจนกว่าทีมเซิร์ฟเวอร์จะยืนยัน'

test('a Chinese, Japanese, Korean or Thai paragraph is prose: kept inside its paste tags', () => {
  for (const p of [ZH, JA, KO, TH]) {
    expect([p, isProse(p)]).toEqual([p, true])
    expect(shapeText(`看这个 ${O('1')}${p}${C('1')}`, 8000).text).toBe(`看这个 ${O('1')}${p}${C('1')}`)
  }
})
test('still not prose: code with dense-script names, a ``` block, fewer than 5 letters', () => {
  for (const p of ['const 名前 = foo(1); // コメント {x}', '```\n我觉得我们应该等服务器团队确认\n```', '好的', 'はい。', 'ok 好'])
    expect([p, isProse(p)]).toEqual([p, false])
  expect(shapeText(`看 ${O('1')}好的${C('1')}`, 8000).text).toBe('看 [pasted block, 2 chars]')
})

test('the dense count applies only when dense letters make up at least 30 % of the letters; otherwise the run rule decides', () => {
  for (const p of ['x'.repeat(1000) + '漢字漢字漢', 'abcdefghij'.repeat(30) + ' 設定です', 'Thequickbrownfoxjumpsoverthelazydog' + 'ไม่ใช่'])
    expect([p.slice(-8), isProse(p), isProse(p)]).toEqual([p.slice(-8), false, oldProse(p)])
  for (const p of ['このAPIはserverのconfigを読みます', '这个API会读取server的config文件'])
    expect([p, isProse(p)]).toEqual([p, true])
})
// ---------- parity: the rule before this change, frozen here ----------
const oldProse = (block: string) => {
  if (block.includes('```')) return false
  const n = [...block].length, words = (block.match(/\p{L}+/gu) ?? []).length
  const sym = (block.match(/[\d{}[\]()<>=;/\\|_*#$@~^&%+`"']/g) ?? []).length
  return words >= PROSE_MIN_WORDS && n > 0 && sym / n < PROSE_MAX_SYMBOL_SHARE
}
const PARTS = ['I', 'think', 'we', 'should', 'wait', 'with', 'the', 'release', 'x = 1;', '{a: [1, 2]}', 'src/a/b.ts', '42', 'Größe', 'Проверьте', 'файл', 'سجل',
  'فضلك', 'फ़ाइल', 'नहीं', 'naïve', '😀', '```', '"q"', '\n', '.', ',']
function gen(seed: number): string {
  let x = seed * 2654435761 >>> 0
  const r = (k: number) => { x = (x * 1103515245 + 12345) >>> 0; return x % k }
  return Array.from({ length: r(40) }, () => PARTS[r(PARTS.length)]).join(' ')
}
test('parity: English, German, Cyrillic, Arabic and Hindi pastes (600 generated) get the verdict of the rule before this change', () => {
  for (const b of ['', 'I think we should wait with the release until the server team has confirmed the new field today.', ...Array.from({ length: 600 }, (_, i) => gen(i + 1))])
    expect([b, isProse(b)]).toEqual([b, oldProse(b)])
})
