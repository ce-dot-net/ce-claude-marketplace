// ACE mod suite: the "Patterns used:" declaration (lib/declare.ts) and the self-evaluation reply (lib/evidence.ts) as a model types them
// next to Japanese, Chinese, Arabic, Hebrew, Hindi, Thai and Cyrillic text: full-width colon and letters, CJK / Arabic separators,
// right-to-left and zero-width marks. Each must read as its ASCII form; prose and non-ids stay unread. Synthetic strings only.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { classifyDeclaration, parseDeclaration, weakRejectable } from '../lib/declare.ts'
import { parseAceReview, parseUsedIds } from '../lib/evidence.ts'
import { expectLinear } from './timing.ts'

const A = 'ctx-alpha', B = 'ctx-beta', U = '991ab739-8c9e-59fb-898d-c8da48c89c90', SHOWN = [A, B, U]
const P = (msg: string) => parseDeclaration(msg, SHOWN)
const ids = (msg: string) => P(msg).items.map(x => x.id)
const fw = (s: string) => s.replace(/[!-~]/g, c => String.fromCharCode(c.charCodeAt(0) + 0xfee0))  // full-width ASCII
const BODY: Record<string, string> = {
  ja: '修正しました。テストはすべて通ります。', zh: '已修复，所有测试都通过了。', ar: 'تم الإصلاح، وجميع الاختبارات ناجحة.',
  he: 'התיקון בוצע, כל הבדיקות עוברות.', hi: 'सुधार हो गया, सभी परीक्षण पास हैं।', th: 'แก้ไขแล้ว การทดสอบผ่านทั้งหมด', ru: 'Исправлено, все тесты проходят.',
}

// ---- D1: the English header with other colons, full-width letters, ideographic space
test('D1: the header with a full-width or other colon-like sign reads as the ASCII header, after text in seven scripts', () => {
  for (const [lang, body] of Object.entries(BODY)) {
    const ascii = P(`${body}\nPatterns used: ${A}, ${B}`)
    expect([lang, ascii.items.map(x => x.id)]).toEqual([lang, [A, B]])
    for (const colon of ['：', '﹕', '︓', '∶', '׃', '꞉']) expect([lang, colon, P(`${body}\nPatterns used${colon} ${A}, ${B}`)]).toEqual([lang, colon, ascii])
  }
})
test('D1: full-width letters, an ideographic space, full-width bold / bullet marks', () => {
  expect(ids(`${BODY.ja}\n${fw('Patterns used:')} ${A}`)).toEqual([A])
  expect(ids(`${BODY.zh}\n${fw('PATTERNS')}\u3000${fw('used')}：${A}`)).toEqual([A])
  expect(ids(`${BODY.ja}\n＊＊Patterns used＊＊： ${A}`)).toEqual([A])
  expect(ids(`${BODY.ja}\n－ Patterns used： ${A}`)).toEqual([A])
  expect(ids(`${BODY.zh}\nPatterns used：${A}`)).toEqual([A])  // no blank after the colon
})

// ---- D4: invisible marks before, inside and around the header and ids
test('D4: RLM, LRM, ALM, ZWSP, ZWJ, BOM, bidi isolates and embeddings before or inside the header and around ids are ignored', () => {
  for (const mark of ['\u200f', '\u200e', '\u061c', '\u200b', '\u200c', '\u200d', '\ufeff', '\u2067', '\u2066', '\u2068', '\u202b', '\u202a']) {
    expect([mark.codePointAt(0), ids(`${BODY.ar}\n${mark}Patterns used: ${A}`)]).toEqual([mark.codePointAt(0), [A]])
    expect([mark.codePointAt(0), ids(`${BODY.he}\nPatterns${mark} used${mark}: ${mark}${A}${mark}, ${B}${mark}`)]).toEqual([mark.codePointAt(0), [A, B]])
  }
  expect(ids(`${BODY.he}\n\u2067Patterns used: ${A}\u2069`)).toEqual([A])
  expect(ids(`${BODY.ar}\n\u202bPatterns used:\u202c\n\u200f- ${A}\u200f: \u200fاستخدمت قاعدة إعادة المحاولة\n\u200f- ${B}`)).toEqual([A, B])
})

// ---- D2: separators and id forms
test('D2: 、 ， ； ، ؛ between ids and ： between id and words work as their ASCII forms', () => {
  expect(ids(`${BODY.ja}\nPatterns used： ${A}、${B}`)).toEqual([A, B])
  expect(ids(`${BODY.zh}\nPatterns used：${A}，${B}`)).toEqual([A, B])
  expect(ids(`${BODY.zh}\nPatterns used：${A}；${B}。`)).toEqual([A, B])
  expect(ids(`${BODY.ar}\nPatterns used: ${A}، ${B}`)).toEqual([A, B])
  expect(ids(`${BODY.ar}\nPatterns used: ${A}؛ ${B}`)).toEqual([A, B])
  const ascii = P(`${BODY.ja}\nPatterns used:\n- ${A}: リトライの規則\n- ${B}: ロックの順序`)
  const wide = P(`${BODY.ja}\nPatterns used：\n- ${A}：リトライの規則\n－ ${B}： ロックの順序`)
  expect(wide).toEqual(ascii)
  expect(Object.fromEntries(wide.items.map(x => [x.id, x.words]))).toEqual({ [A]: 'リトライの規則', [B]: 'ロックの順序' })
  expect(P(`${BODY.zh}\nPatterns used： ${A}：重试规则，${B}：锁顺序`).items).toEqual([{ id: A, words: '重试规则' }, { id: B, words: '锁顺序' }])
})
test('D2: an id in full-width letters / hex or with a full-width or Unicode hyphen is read as the id', () => {
  expect(ids(`${BODY.ja}\nPatterns used： ${fw(A)}、${fw(U)}`)).toEqual([A, U])
  expect(ids(`${BODY.zh}\nPatterns used： ctx－alpha，ctx‐beta`)).toEqual([A, B])
  expect(ids(`${BODY.ja}\nPatterns used：\n${fw(U)}：キャッシュ`)).toEqual([U])
})

// ---- negatives: still strict about the header position and about ids
test('negative: a sentence that merely contains the words, in any script, is no declaration', () => {
  expect(P(`この回答では patterns used： ${A} を挙げました`).found).toBe(false)
  expect(P(`我列出了 patterns used：${A}`).found).toBe(false)
  expect(P(`I listed the patterns used： ${A}`).found).toBe(false)
  expect(P(`${BODY.ru} Patterns used: ${A}`).found).toBe(false)  // the header must start its line (marks aside)
  expect(P(`\u200fהנה patterns used: ${A}`).found).toBe(false)
  expect(P(`Patterns used ${A}`).found).toBe(false)  // no colon of any kind
  expect(P(`Patterns used。 ${A}`).found).toBe(false)  // a full stop is no colon
})
test('negative: words that are not ids stay unread; an id glued to text is no id', () => {
  expect(P(`Patterns used： 重试规则、锁顺序`)).toEqual({ found: true, form: 'single_line', items: [], not_shown: 0, none: false, items_truncated: false })
  expect(ids(`Patterns used： ${A}を使いました`)).toEqual([])
  expect(ids(`Patterns used： ${fw('ctx-ZZZ')}、${fw('notanid')}`)).toEqual([])
  expect(P(`Patterns used： ${fw('ctx-gamma')}`).not_shown).toBe(1)  // id-shaped, not shown: counted, not declared
  expect(P(`Patterns used：\n${A} はリトライの規則を使った`).items).toEqual([])  // an id followed by a sentence is no list item
  expect(P(`Patterns used： ｎｏｎｅ`).none).toBe(true)
})
test('linear: a long full-width / mark-heavy message', () => {
  expectLinear((f: number) => (`${fw(A)}、\u200f${'（'.repeat(40)} 规则 ${B}， `).repeat(Math.round(1000 * f)) + `\nPatterns used：\n` + (`－ ${fw(A)}：${'＊'.repeat(500)}\u200b${'（'.repeat(500)}\n`).repeat(60),
    (msg: string) => parseDeclaration(msg, SHOWN), 'parseDeclaration wide')
})

// ---- R6: the weak downvote list
test('R6: a declaration in these forms yields the same weak-downvote list as its ASCII form', () => {
  const weak = (final_message: string) => classifyDeclaration({ task_text: 'fix it', steps: [], final_message, shown: SHOWN.map(id => ({ id, content: 'x' })) })
    .ids.filter(v => weakRejectable(v.class)).map(v => v.id)
  const ascii = weak(`done\nPatterns used:\n- ${A}: retry\n- ${B}`)
  expect(ascii).toEqual([A, B])
  expect(weak(`${BODY.ja}\n\u200fPatterns used：\n－ ${fw(A)}：リトライ\n－ ${B}`)).toEqual(ascii)
  expect(weak(`${BODY.ar}\n\u200fPatterns used: ${A}، ${B}`)).toEqual(ascii)
  expect(weak(`${BODY.zh}\n${fw('Patterns used:')}${A}、${B}`)).toEqual(ascii)
})

// ---- D5: the self-evaluation reply
test('D5: ACE_USED / ACE_REVIEW with a full-width colon, full-width letters / digits, CJK separators and marks', () => {
  const inj = [A, B, U]
  expect(parseUsedIds(`ACE_REVIEW: 80% | 2m saved | ok\nACE_USED: ${A}, ${B}`, inj)).toEqual([A, B])
  expect(parseUsedIds(`ACE_REVIEW：80％ | 2m saved | 重试\nACE_USED：${A}、${B}`, inj)).toEqual([A, B])
  expect(parseUsedIds(`${fw('ACE_USED:')} ${fw(U)}；${A}`, inj)).toEqual([A, U])
  expect(parseUsedIds(`\u200fACE_USED:\u200f ${A}، ${B}`, inj)).toEqual([A, B])
  expect(parseAceReview(`ACE_REVIEW：８０％ ｜ ２m saved ｜ 理由`)).toEqual(parseAceReview('ACE_REVIEW: 80% | 2m saved | reason'))
  expect(parseUsedIds(`ACE_USED： 重试规则、锁顺序`, inj)).toEqual([])  // not ids
  expect(parseUsedIds(`ACE_USED： none`, inj)).toEqual([])
})

// ---- review: the reading does only what lib/marks.ts says (no escape decoding, no look-alike letters)
test('reading: a literal \\uXXXX in the header, an id or a note stays an escape (ASCII parity with the parser before)', () => {
  expect(P('Patterns used\\u003a ctx-alpha').found).toBe(false)
  expect(P('Patterns used: ctx-\\u0061lpha')).toEqual({ found: true, form: 'single_line', items: [], not_shown: 0, none: false, items_truncated: false })
  expect(P('Patterns used: ctx-\\\\u0061lpha').items).toEqual([])
  expect(P(`Patterns used:\n- ${A}: \\u200b`).items).toEqual([{ id: A, words: '\\u200b' }])
  expect(parseUsedIds('ACE_USED\\u003a ctx-alpha', SHOWN)).toEqual([])
  expect(parseUsedIds('ACE_USED: ctx-\\u0061lpha', SHOWN)).toEqual([])
})
test('reading: ſ, ı and the Kelvin sign are not read as Latin s, i, K', () => {
  const shown = ['ctx-sample', 'ctx-id', 'Kit']
  expect(parseDeclaration('Patterns used: ctx-ſample, ctx-ıd, Kit', shown).items).toEqual([])
  expect(parseDeclaration('Patterns uſed: ctx-sample', shown).found).toBe(false)
  expect(parseUsedIds('ACE_USED: ctx-ſample, Kit', shown)).toEqual([])
})

// ---- review: a header line that opens with prose declares nothing; ids mentioned in it do not count
test('head line: "none" or prose first, an id mentioned later is no declaration (English, Japanese, Chinese, Arabic)', () => {
  const none = (m: string) => [m, P(m).items]
  for (const m of [`Patterns used: None. ${A} wasn't relevant`, `Patterns used: n/a, ${A} did not apply`, `Patterns used: I did not need ${A} here`,
    `Patterns used：なし。${A} は使わなかった`, `Patterns used：无。${A} 没有用到`,
    `Patterns used: لا شيء، ${A} لم يكن مناسبا`]) expect(none(m)).toEqual([m, []])
  expect(P(`Patterns used: None. ${A} wasn't relevant`).none).toBe(true)
  const weak = (final_message: string) => classifyDeclaration({ task_text: 't', steps: [], final_message, shown: SHOWN.map(id => ({ id, content: 'x' })) }).ids.filter(v => weakRejectable(v.class))
  expect(weak(`Patterns used：なし。${A} は使わなかった`)).toEqual([])
})
test('head line: an id first or a pure id list still declares; list lines after a prose header are read as before', () => {
  expect(ids(`Patterns used: ${A}, ${B}`)).toEqual([A, B])
  expect(P(`Patterns used: ${A}: the retry rule`).items).toEqual([{ id: A, words: 'the retry rule' }])
  expect(ids(`Patterns used: - ${A}; ${B}`)).toEqual([A, B])
  expect(ids(`Patterns used: **${A}**, \`${B}\``)).toEqual([A, B])
  expect(ids(`Patterns used：${A}、${B}`)).toEqual([A, B])
  expect(ids(`Patterns used: 以下のとおり\n- ${A}: retry\n- ${B}`)).toEqual([A, B])
  expect(ids(`Patterns used: as follows\n${A}: retry`)).toEqual([A])
})
