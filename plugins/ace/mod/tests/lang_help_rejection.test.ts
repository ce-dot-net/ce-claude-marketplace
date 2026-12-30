// The rejection judge's input limit (lib/rejection.ts REJECTION_PROMPT_MAX, handlers/prompt.ts too_long_for_judge) pinned for scripts written densely:
// the limit counts code points, so a Japanese, Chinese or Thai text of exactly 300 code points (combining marks counted) is judged and one of 301 is not.
// Documentation of today's behaviour only: the limit is not changed here.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { done, host, mainTask, st8a, submit } from './helpers.ts'
import { ans } from './vote_scenarios.ts'
import { flushRejections } from '../handlers/prompt.ts'
import { REJECTION_PROMPT_MAX, REJECTION_SYSTEM } from '../lib/rejection.ts'

const settle = async (h: any) => { await h.clock.advance(1); await flushRejections(); for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 1)) }
const base = () => ({ defaultArm: true, noDedupe: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1' }, model: ans('neutral', 0.9) })
const checks = (h: any, text: string) => h.rows().filter((x: any) => x.event === 'rejection_check' && x.chars === [...text].length).map((x: any) => x.failed)
const judgedWith = (h: any, text: string) => h.modelCalls.filter((c: any) => c.system === REJECTION_SYSTEM && String(c.prompt).includes('<user_message>\n' + text + '\n</user_message>')).length
const cut = (s: string, k: number) => Array.from(s).slice(0, k).join('')

const TEXTS: Record<string, string> = {
  ja: 'その変更は私が頼んだものと違います。二番目のファイルはそのままにして、設定の読み込みだけを直してください。',
  zh: '这个修改和我要求的不一样。第二个文件请保持原样，只修改读取配置的那一部分就可以了。',
  th: 'การแก้ไขนี้ไม่ใช่สิ่งที่ฉันขอ กรุณาปล่อยไฟล์ที่สองไว้เหมือนเดิม และแก้เฉพาะส่วนที่อ่านการตั้งค่าเท่านั้น ',
}
for (const [lang, unit] of Object.entries(TEXTS)) {
  const first = cut(unit, 1), at = cut(unit.repeat(Math.ceil(400 / unit.length)), REJECTION_PROMPT_MAX).trim().padEnd(REJECTION_PROMPT_MAX, first), over = at + first
  for (const [text, judged, failed] of [[at, 1, 'model_no'], [over, 0, 'too_long_for_judge']] as const)
  test(`${lang}: a typed text of ${[...text].length} code points (limit ${REJECTION_PROMPT_MAX}): ${judged ? 'judged' : 'not judged, too_long_for_judge'}`, async ($, on) => {
    expect([[...at].length, [...over].length]).toEqual([REJECTION_PROMPT_MAX, REJECTION_PROMPT_MAX + 1])
    const h = host(on, base())
    await mainTask($, h); await done($, 'applied ' + st8a().a)
    await submit($, text); await settle(h)
    expect([judgedWith(h, text), checks(h, text)]).toEqual([judged, [failed]])
  })
}
