// 8.4.5 message head: the phrase probes look at the HEAD of a message (its first line, cut at the first sentence end), not at a fixed number of
// characters; a vote phrase in the head of a long message counts, a long message that only holds a phrase later does not. No length constant.
// The model judge may also answer `approve` (an upvote with detect_source model and its model_conf), through the same call and guards as `reject`.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CWD, SDIR, done, host, mainTask, st8a, submit } from './helpers.ts'
import { NEUTRAL, ans } from './vote_scenarios.ts'
import { flushRejections } from '../handlers/prompt.ts'
import { messageHead, rejectionProbe, upvoteProbe } from '../lib/evidence.ts'

const LONG = 'Und dann noch etwas ganz anderes zur Datei, die wir gestern besprochen haben. '.repeat(12)
const settle = async (h: any) => { await h.clock.advance(1); await flushRejections(); for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 1)) }
const base = (o: any = {}) => ({ defaultArm: true, noDedupe: true, mockClock: true, search: () => ({ stdout: S8 }), env: { ACE_FEEDBACK_DOWNVOTE: '1', ...(o.env ?? {}) }, ...(o.model ? { model: o.model } : {}) })
async function flow($: any, h: any, reply: string) {
  await mainTask($, h); await done($, 'applied ' + st8a().a)
  await submit($, reply); await settle(h)
  await mainTask($, h); await done($, 'did something else'); await settle(h)
  return h.trace(h.learns()[1]!)
}

test('messageHead: first line, cut at the first sentence end; decimals and a bare text are not cut', () => {
  expect(messageHead('nein, das ist falsch. Und weiter\nzweite Zeile')).toBe('nein, das ist falsch.')
  expect(messageHead('  Perfekt, danke!\nmehr  ')).toBe('Perfekt, danke!')
  expect(messageHead('version 3.5 geht nicht')).toBe('version 3.5 geht nicht')
  expect(messageHead('das ist falsch')).toBe('das ist falsch')
  expect(messageHead('')).toBe('')
})
test('rejectionProbe: a phrase in the head of a long message counts; a phrase only later does not (too_long)', () => {
  expect(rejectionProbe('nein, das ist falsch. ' + LONG)).toEqual({ matched: 'das ist falsch', blocked: null, tooLong: false })
  expect(rejectionProbe('nein, das ist falsch\n' + LONG).matched).toBe('das ist falsch')
  expect(rejectionProbe(LONG + 'das ist falsch')).toEqual({ matched: null, blocked: null, tooLong: true })
  expect(rejectionProbe('Bitte schau dir das an.\n' + LONG + ' falsch')).toEqual({ matched: null, blocked: null, tooLong: true })
  expect(rejectionProbe('das ist falsch').matched).toBe('das ist falsch')     // short messages: as before
  expect(rejectionProbe('nicht falsch. ' + LONG).blocked).toBe('falsch')      // the guards run on the head
})
test('upvoteProbe: the same head rule; an approval head of a long message counts, a later one does not', () => {
  expect(upvoteProbe('Perfekt, danke!\n' + LONG).matched).toBe('perfekt')
  expect(upvoteProbe(LONG + 'perfekt')).toEqual({ matched: null, blocked: null, tooLong: true, bareAck: false })
})

test('flow: "nein, das ist falsch." + a long text -> phrase downvote (was too_long)', async ($, on) => {
  const h = host(on, base())
  const t = await flow($, h, 'nein, das ist falsch. ' + LONG)
  expect(t.feedback).toEqual({ kind: 'downvote', applied_log_ids: [st8a().log], detect_source: 'phrase' })
})
test('flow: a long message whose phrase comes later -> no vote, too_long, no model call', async ($, on) => {
  const h = host(on, base({ model: ans('reject', 1) }))
  await mainTask($, h); await done($, 'applied ' + st8a().a)
  const reply = LONG + 'das ist falsch'
  await submit($, reply); await settle(h)
  expect([h.rows().filter((x: any) => x.event === 'rejection_check' && x.chars === [...reply].length).map((x: any) => x.failed), h.modelCalls.length, h.files.has(`${SDIR}/pending-downvote.json`)]).toEqual([['too_long'], 0, false])
})

test('model approve (>= threshold): an upvote with detect_source model and its model_conf; one call', async ($, on) => {
  const h = host(on, base({ model: ans('approve', 0.93) }))
  const t = await flow($, h, 'the second file looks like what i had in mind')
  expect(t.feedback).toEqual({ kind: 'upvote', applied_log_ids: [st8a().log], detect_source: 'model', model_conf: 0.93 })
  const r = h.rows().filter((x: any) => x.event === 'upvote_check' && x.failed === null).pop()
  expect([r.detect_source, r.model_conf, r.model_label]).toEqual(['model', 0.93, 'approve'])
})
test('model approve below the threshold: no upvote', async ($, on) => {
  const h = host(on, base({ model: ans('approve', 0.5) }))
  expect((await flow($, h, 'the second file looks like what i had in mind')).feedback).toBeUndefined()
})
test('a bare acknowledgement never upvotes, whatever the model says', async ($, on) => {
  const h = host(on, base({ model: ans('approve', 1) }))
  expect((await flow($, h, 'ok')).feedback).toBeUndefined()
})
test('the approve verdict honours the model guards: ACE_REJECTION_MODEL=0 and headless call nothing', async ($, on) => {
  const h = host(on, base({ model: ans('approve', 1), env: { ACE_REJECTION_MODEL: '0' } }))
  expect([(await flow($, h, 'the second file looks like what i had in mind')).feedback, h.modelCalls.length]).toEqual([undefined, 0])
})
test('a reject verdict is unchanged (still a model downvote)', async ($, on) => {
  const h = host(on, base({ model: ans('reject', 0.9) }))
  expect((await flow($, h, NEUTRAL)).feedback).toEqual({ kind: 'downvote', applied_log_ids: [st8a().log], detect_source: 'model', model_conf: 0.9 })
})

test('vote_cast: an automatic phrase vote is logged with its detect_source and scope', async ($, on) => {
  const a = host(on, base())
  await flow($, a, 'das ist falsch')
  expect(a.rows().filter((x: any) => x.event === 'vote_cast').map((x: any) => [x.kind, x.detect_source, x.scope])).toEqual([['downvote', 'phrase', 'evidenced']])
})
