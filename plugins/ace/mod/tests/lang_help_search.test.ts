// The sub-agent search text (lib/search_text.ts denseParts) for briefs in scripts without Latin sentence habits: sentences end at the full-width and
// Indic sentence marks without a blank after them; a sentence-less run of a script written without blanks (Thai, a Chinese text without marks) is cut
// by length, at a blank where there is one, else at a code-point boundary. English and other Latin-habit text is sent exactly as before.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import P from './fixtures/brief_parity.ts'
import { SEARCH_TEXT_MAX, denseParts, subagentSearch } from '../lib/search_text.ts'
import { cps, cpSlice, normWs, subagentBrief } from '../lib/text.ts'
import { evidenceTokens } from '../lib/evidence.ts'
import { skipReason } from '../lib/text.ts'
import { denseCount } from '../lib/script.ts'
import { redact } from '../lib/redact.ts'

const n = (s: string) => [...s].length
const count = (s: string, part: string) => s.split(part).length - 1

// Japanese: one paragraph, sentences end at 。 with no blank, longer than the 2,000 the text may hold
const JA = ['あなたは慎重なレビュー担当者です。', 'アップロードクライアントの再試行ループを直して、503が一度だけ再試行されるようにしてください。',
  ...Array(120).fill('変更の次の部分を分かりやすい言葉で説明します。'),
  'まず`src/net/upload_client.ts`を開いて、関数retryOnceを読んでください。', 'そのあと`rstest tests/upload.test.ts`を実行して、TypeErrorが出ないか確認してください。',
  '最後に隔離ディレクトリについて触れてください。'].join('')
// Thai: phrases separated by blanks, no sentence mark at all
const TH = ['คุณเป็นผู้ตรวจสอบที่รอบคอบ', 'แก้ไขลูปการลองใหม่ในไคลเอนต์อัปโหลดให้ลองใหม่เพียงครั้งเดียวเมื่อได้รับ 503',
  ...Array(60).fill('ส่วนถัดไปของการเปลี่ยนแปลงอธิบายด้วยคำง่ายๆ'),
  'เปิดไฟล์ `src/net/upload_client.ts` และอ่านฟังก์ชัน retryOnce', 'จากนั้นรัน `rstest tests/upload.test.ts` และดูว่ามี TypeError หรือไม่'].join(' ')
const FILL_ZH = '这一部分用简单的话说明接下来的修改内容'

test('Japanese brief: sentences end at 。; the two sentences with paths are picked, the repeated filler is not', () => {
  expect(n(JA)).toBeGreaterThan(SEARCH_TEXT_MAX)
  const r = subagentSearch(JA, 'アップロード再試行を直す')
  expect(r.form).toBe('dense')
  expect([r.text.includes('src/net/upload_client.ts'), r.text.includes('tests/upload.test.ts')]).toEqual([true, true])
  expect(count(r.text, '変更の次の部分')).toBe(0)
  expect(n(r.text)).toBeLessThan(400)
})
test('Thai brief without any sentence mark: cut by length at blanks; the path phrases are picked', () => {
  const r = subagentSearch(TH, 'แก้การลองใหม่')
  expect(r.form).toBe('dense')
  expect([r.text.includes('src/net/upload_client.ts'), r.text.includes('tests/upload.test.ts')]).toEqual([true, true])
  expect(count(r.text, 'ส่วนถัดไป')).toBeLessThan(3)
  expect(n(r.text)).toBeLessThanOrEqual(SEARCH_TEXT_MAX)
})
test('Chinese ！？；, Hindi danda and Arabic question mark end a sentence without a blank', () => {
  const zh = '先打开`src/a_mod/b.ts`！' + (FILL_ZH + '；').repeat(150) + '然后运行`tests/c_mod.test.ts`吗？'
  const hi = 'पहले `src/a_mod/b.ts` खोलें।' + 'यह भाग सरल शब्दों में अगला बदलाव समझाता है।'.repeat(60) + 'फिर `tests/c_mod.test.ts` चलाएँ।'
  const ar = 'هل فتحت `src/a_mod/b.ts`؟' + 'هذا الجزء يشرح التغيير التالي بكلمات بسيطة؟'.repeat(60) + 'شغّل `tests/c_mod.test.ts`؟'
  for (const [k, b] of [['zh', zh], ['hi', hi], ['ar', ar]]) {
    const d = denseParts(b, undefined)
    expect([k, d.taken, d.text.includes('src/a_mod/b.ts'), d.text.includes('tests/c_mod.test.ts')]).toEqual([k, 2, true, true])
  }
})
test('a dense-script run with no mark and no blank is cut at code-point boundaries into pieces the text can hold', () => {
  const b = FILL_ZH.repeat(40) + '`src/late_mod/x.ts`' + FILL_ZH.repeat(40)
  const d = denseParts(b, undefined)
  expect([d.taken > 0, d.text.includes('src/late_mod/x.ts'), n(d.text) <= 400]).toEqual([true, true, true])
  const astral = '𠮷'.repeat(3000) + '`src/late_mod/x.ts`'  // code points, never half a surrogate pair
  expect(/[\ud800-\udbff](?![\udc00-\udfff])/.test(denseParts(astral, undefined).text)).toBe(false)
})

test('short Chinese sentences count by the prompt-length weight (a dense letter two) for the 12-unit minimum: they are taken', () => {
  const b = Array.from({ length: 10 }, (_, i) => `请改m_${i}x文件。`).join('')  // 9 UTF-16 units each, weight 13
  expect(b.split('。')[0]!.length + 1).toBe(9)
  const r = subagentSearch(b, undefined)
  expect([r.form, denseParts(b, undefined).taken]).toEqual(['dense', 10])
  expect(denseParts('Fix a_b.ts now.\nDo c_d.ts.', undefined).text).toBe('Fix a_b.ts now.')  // Latin: under 12 UTF-16 units is dropped, as before
})
test('Arabic and Urdu split at ؟ and ۔ with no blank after them (a change for scripts that are not dense, on purpose); with a blank, as before', () => {
  const ar = 'افتح `src/a_mod/b.ts` الآن؟' + 'هذا الجزء يشرح التغيير التالي بكلمات بسيطة جدا. '.repeat(50) + 'ثم شغّل `tests/c_mod.test.ts` من فضلك؟'
  const ur = 'پہلے `src/a_mod/b.ts` کھولیں۔' + 'یہ حصہ اگلی تبدیلی کو آسان الفاظ میں سمجھاتا ہے۔'.repeat(50) + 'پھر `tests/c_mod.test.ts` چلائیں۔'
  for (const [k, b] of [['ar', ar], ['ur', ur]]) {
    const d = denseParts(b, undefined)
    expect([k, d.taken, d.text.includes('src/a_mod/b.ts'), d.text.includes('tests/c_mod.test.ts'), d.text.includes('هذا الجزء') || d.text.includes('یہ حصہ')]).toEqual([k, 2, true, true, false])
  }
})
// the script list in lib/script.ts is restated from the prompt-length rule in lib/text.ts (not exported there): compared over every code point through
// skipReason, which weighs a letter of those scripts two (one such character reaches a minimum of 2, any other does not)
test('drift: lib/script.ts and the prompt-length rule of lib/text.ts name the same dense letters, for every code point of planes 0-3', () => {
  const bad: number[] = []
  // planes 0-3 (BMP, SMP, SIP, TIP) hold every assigned letter; left out: planes 4-13 (unassigned), 14 (tags and variation selectors, no letters),
  // 15-16 (private use)
  for (let c = 0x21; c <= 0x3ffff; c++) {
    if (c >= 0xd800 && c <= 0xdfff) continue
    const ch = String.fromCodePoint(c)
    if ((skipReason(ch, 2) === null) !== (denseCount(ch) === 1)) bad.push(c)
  }
  expect(bad.slice(0, 10)).toEqual([])
})
// ---------- parity: the rule before this change, frozen here, on English, Cyrillic and generated Latin text ----------
function oldDense(brief: string, description: string | undefined, max = SEARCH_TEXT_MAX): { text: string; taken: number } {
  const b = cpSlice(subagentBrief(brief), 50000)
  const a = cps(subagentBrief(b)), strong0: string[] = [], weak: string[] = [], seen = new Set<string>()
  for (let i = 0; i < a.length; i += 600) for (const [t, s] of evidenceTokens(a.slice(i, i + 600).join(''))) { if (seen.has(t)) continue; seen.add(t); (s ? strong0 : weak).push(t) }
  const toks = [...strong0, ...weak], strong = new Set(toks.slice(0, Math.max(1, Math.ceil(toks.length / 2))))
  const sents = b.split(/(?<=[.!?:;])\s+|\n+/).map(x => normWs(x)).filter(x => x.length >= 12)
  const score = (x: string) => { const l = x.toLowerCase(); let k = 0; for (const t of toks) if (l.includes(t)) k += strong.has(t) ? 2 : 1; return k / Math.sqrt(Math.max(40, x.length)) }
  const head = cpSlice(redact(normWs(description ?? '')), 200)
  const order = sents.map((x, i) => ({ i, x, s: score(x) })).filter(o => o.s > 0).sort((p, q) => q.s - p.s || p.i - q.i)
  const take = new Set<number>(); let k = cps(head).length
  for (const o of order) { const len = cps(o.x).length + 1; if (k + len > max) continue; take.add(o.i); k += len }
  const body = sents.filter((_, i) => take.has(i)).map(x => redact(x)).join(' ')
  return { text: cpSlice([head, body].filter(Boolean).join('. ').replace(/\.\. /g, '. '), max), taken: take.size }
}
const WORDS = ['fix', 'the', 'retry', 'loop', 'src/net/upload_client.ts', 'retryOnce', '`rstest tests/a.test.ts`', 'TypeError', 'please', 'check', 'lib/x_y.py',
  '--strict', 'and', 'then', 'run', 'it', 'again', 'Проверьте', 'файл', 'исправьте', 'ошибку', 'naïve', 'café']
const SEPS = [' ', ' ', ' ', '. ', '! ', '? ', ': ', '; ', '\n', '\n\n', '.', ',']
function gen(seed: number): string {
  let x = seed * 2654435761 >>> 0
  const r = (k: number) => { x = (x * 1103515245 + 12345) >>> 0; return x % k }
  let s = ''
  for (let i = 0, len = 20 + r(800); i < len; i++) s += WORDS[r(WORDS.length)] + SEPS[r(SEPS.length)]
  return s
}
const LONG = ['You are a careful senior reviewer.', 'Fix the retry loop in the upload client so a 503 is retried once.', 'Paragraph one explains the change. '.repeat(40),
  'Then edit `src/net/upload_client.ts` and the function retryOnce; run `rstest tests/upload.test.ts` and watch for TypeError.', 'Finally mention the quarantine directory.'].join('\n\n')
const RU = 'Вы внимательный рецензент. Исправьте цикл повтора в `src/net/upload_client.ts`. ' + 'Этот абзац объясняет изменение простыми словами. '.repeat(80) + 'Затем запустите `rstest tests/upload.test.ts`.'
test('parity: English, Cyrillic and 300 generated Latin briefs give exactly the text and count of the rule before this change', () => {
  const briefs = [LONG, RU, P.brief_clean, 'please fix the flaky retry now', 'x'.repeat(5000), ...Array.from({ length: 300 }, (_, i) => gen(i + 1))]
  for (const b of briefs) for (const desc of [undefined, 'Fix upload retry']) expect(denseParts(b, desc)).toEqual(oldDense(b, desc))
})
