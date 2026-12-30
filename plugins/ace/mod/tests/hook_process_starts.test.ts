// The prompt hook's process starts, COUNTED on the test host (never timed): every $.process.run between the start of the prompt hook and its
// return. A switch file (lib/cohort.ts) is written only when its value changed, its stored time is a day old or it is missing / broken
// (io/state.ts writeSwitch); the show receipt is noted in memory and written / drained after the hook returned (handlers/show_receipt.ts).
// Production shape: the engine answers (engine/search.js) and announces its capability words, show_receipt among them.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import S8 from './fixtures/search_8.ts'
import { CAPABILITY_CONTRACTS, switchFileFor } from '../lib/cohort.ts'
import { PRIVATE_WRITE_SH } from '../lib/sh.ts'
import { CWD, HUMAN, PRJ, PROOT, ROOT, host, submit } from './helpers.ts'

const WORDS = Object.keys(CAPABILITY_CONTRACTS)
const uuid = (n: number) => `0000000${n % 10}-0000-4000-8000-${String(n).padStart(12, '0')}`
// each answer its own retrieval id (a new receipt per prompt), the same announced words every time (unchanged switches)
const answer = (n: number) => { const o = JSON.parse(S8 as string); o.retrieval_id = uuid(n); o.supports = WORDS; return JSON.stringify(o) }
const SWITCHES = [...WORDS.map(w => (CAPABILITY_CONTRACTS as any)[w].file), 'followup-judging.json', 'feedback-unresolved.json'].map(f => `${ROOT}/${switchFileFor(f, 'org_t', PRJ)}`)
const isSwitchWrite = (r: any) => r.argv[0] === '/bin/sh' && r.argv[2] === PRIVATE_WRITE_SH && SWITCHES.includes(r.argv[4])
const isReceipt = (r: any) => r.argv.some((a: string) => /show-receipts|show_receipt\.js/.test(a)) || /"event": ?"show_receipt"/.test(String(r.stdin ?? ''))
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: true } as any)
const mk = (on: any, files: Record<string, string> = {}, n = 0) => {  // n: the retrieval ids start after it (a later load searches anew)
  return host(on, { engine: () => ({ stdout: answer(++n) }), files: { [`${PROOT}/engine/search.js`]: '', ...files } }) }
// the runs a prompt hook started before it returned
async function during(h: any, $: any, text: string) { const r0 = h.runs.length; await submit($, text); return h.runs.slice(r0) }
const summary = (runs: any[]) => ({ all: runs.length, switches: runs.filter(isSwitchWrite).length, receipt: runs.filter(isReceipt).length })

// the data folder a first load leaves behind (switch files, project and session folders): the second load starts on it
let firstLoad: Record<string, string> | undefined
test('first prompt of a load, empty data folder: every switch written once', async ($, on) => {
  const h = mk(on); await start($)
  const s = summary(await during(h, $, HUMAN))
  console.log('first prompt, empty data folder:', JSON.stringify(s))
  firstLoad = Object.fromEntries([...h.files.entries()].filter(([k]) => k.startsWith(ROOT + '/')))
  expect(s.switches).toBe(SWITCHES.length)  // nothing stored yet: every switch is written
})
test('first prompt of a second load of the same binding, switches unchanged: no switch write', async ($, on) => {
  expect(firstLoad).toBeDefined()
  const h = mk(on, firstLoad, 100); await start($)
  const runs = await during(h, $, HUMAN + ' second load')
  const s = summary(runs)
  console.log('first prompt, second load:', JSON.stringify(s))
  expect(s.switches).toBe(0)
  expect(s.all).toBeLessThanOrEqual(24 - 10)  // the end fixed beforehand: at least ten fewer than the 24 of 8.4.34 on this host
})
test('31st prompt of a session: no switch write', async ($, on) => {
  const h = mk(on); await start($)
  for (let i = 0; i < 30; i++) await submit($, `${HUMAN} prior ${i}`)
  const s = summary(await during(h, $, HUMAN + ' measured'))
  console.log('31st prompt:', JSON.stringify(s))
  expect(s.switches).toBe(0)
})
