// Every test of the typed-texts candidate runs twice: with the suite's self-eval OFF, and in the DEFAULT user configuration (self-eval ON, the model answering
// late). Not a *.test.ts file. The model answer is HELD (helpers.ts defaults.held) until the NEXT event has arrived, so that event runs inside the self-eval window.
// A test that reads the learn right after its last turn.complete, with no further event, calls `await answerNow()` first (a no-op in the plain variant).
import { test } from './t.ts'
import { defaults } from './helpers.ts'

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
export async function answerNow() {
  if (!defaults.held.length) return
  for (const release of defaults.held.splice(0)) release()
  await sleep(60)  // the released learn goes out
}
const late = ($: any) => new Proxy({}, { get: (_: any, ns: any) => new Proxy({}, { get: (_2: any, k: any) => async (...a: any[]) => {  // empty targets: `$` itself is frozen
  const waiting = defaults.held.splice(0)  // only answers asked BEFORE this event
  const p = $[ns][k](...a)
  await sleep(15)  // the event is under way; now the model answers
  for (const release of waiting) release()
  const r = await p
  if (waiting.length) await sleep(60)
  return r
} }) })
export function both(name: string, fn: ($: any, on: any) => any) {
  test(name, fn as any)
  test(name + ' [default: self-eval on]', (async ($: any, on: any) => {
    defaults.selfEval = true; defaults.held.length = 0
    try { await fn(late($), on); await answerNow() } finally { defaults.selfEval = false; defaults.held.length = 0 }
  }) as any)
}
