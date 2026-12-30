// ACE mod suite: the minimum prompt length treats every language alike (the trivial gate: lang_trivial_gate.test.ts).
// G1 (lib/text.ts skipReason, prompt_too_short): one minimum (ACE_MIN_PROMPT_CHARS, default 12); a character of a script written without
//   spaces between words (Han, Hiragana, Katakana, Hangul, Thai, Lao, Khmer, Myanmar) weighs two, every other character one.
// Harness: ./helpers.ts.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, host, settle, until } from './helpers.ts'
import { skipReason } from '../lib/text.ts'

const LANGS = ['en', 'ru', 'ja', 'zh', 'ar', 'he', 'hi', 'th', 'pt', 'ko'] as const
type Lang = typeof LANGS[number]

// ---------- G1: the minimum length ----------
// a short but complete task: "fix the login bug"
const SHORT_TASK: Record<Lang, string> = {
  en: 'fix login bug', ru: 'исправь логин', ja: 'ログインを修正', zh: '修复登录错误', ar: 'أصلح خطأ الدخول',
  he: 'תקן באג התחברות', hi: 'लॉगिन बग ठीक करो', th: 'แก้ไขบั๊ก', pt: 'corrige o login', ko: '로그인 버그 수정',
}
// greetings and acks: skipped in every language
const ACKS: [Lang, string][] = [
  ['en', 'thanks'], ['en', 'ok'], ['en', 'hi there'], ['ru', 'спасибо'], ['ru', 'привет'], ['ja', 'はい'], ['ja', 'ありがとう'],
  ['zh', '你好'], ['zh', '好的'], ['zh', '谢谢'], ['ar', 'شكرا'], ['he', 'תודה'], ['hi', 'धन्यवाद'], ['th', 'ขอบคุณ'],
  ['pt', 'obrigado'], ['ko', '감사합니다'], ['ko', '네'],
]

test('G1: a short complete task passes the minimum in every language', () => {
  const got = LANGS.map(l => [l, skipReason(SHORT_TASK[l], 12)])
  expect(got).toEqual(LANGS.map(l => [l, null]))
})
test('G1: greetings and acks stay below the minimum in every language', () => {
  expect(ACKS.map(([l, t]) => [l, t, skipReason(t, 12)])).toEqual(ACKS.map(([l, t]) => [l, t, 'prompt_too_short']))
})
test('G1: six Han characters pass, two do not; alphabetic scripts keep weight one', () => {
  expect(skipReason('修复登录错误', 12)).toBe(null)        // 6 x 2 = 12
  expect(skipReason('修复登录错', 12)).toBe('prompt_too_short')  // 5 x 2 = 10
  expect(skipReason('你好', 12)).toBe('prompt_too_short')
  expect(skipReason('ログイン修正', 12)).toBe(null)          // Katakana + Han, 6 x 2
  expect(skipReason('はいはいはい', 12)).toBe(null)          // Hiragana weighs two (a repeated ack of 12 weight is not a word list's job)
  // weight one: Latin, Cyrillic, Arabic, Hebrew, Devanagari, Greek: 11 characters skip, 12 pass
  for (const c of ['a', 'д', 'ب', 'ש', 'क', 'λ']) {
    expect([c, skipReason(c.repeat(11), 12)]).toEqual([c, 'prompt_too_short'])
    expect([c, skipReason(c.repeat(12), 12)]).toEqual([c, null])
  }
  expect(skipReason('fix it', 12)).toBe('prompt_too_short')
  // a Thai combining mark (Mn) weighs one: ขอบคุณ = 5 letters x 2 + 1 mark = 11
  expect(skipReason('ขอบคุณ', 12)).toBe('prompt_too_short')
  // the one setting still decides: a lowered or raised minimum applies to the weighted length
  expect(skipReason('你好', 4)).toBe(null)
  expect(skipReason('修复登录错误', 13)).toBe('prompt_too_short')
})
test('G1: a short Chinese task typed by the person is searched (the prompt path reads the same rule)', async ($, on) => {
  const h = host(on, { search: () => ({ stdout: S8 }) })
  await $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
  await $.prompt.submit({ text: '修复登录错误', wait: false, origin: { kind: 'composer' } } as any)
  await until('1 search', () => h.searches().length >= 1)
  expect(h.rows().filter((r: any) => r.event === 'search_skipped').map((r: any) => r.reason)).toEqual([])
  expect(h.searches().length).toBe(1)
})

