// Every test of the typed-texts candidate runs twice: with the suite's self-eval OFF, and in the DEFAULT user configuration (self-eval ON, the model answering
// late, so the learn goes out AFTER turn.complete returned). Not a *.test.ts file. The proxy only makes `await $.turn.complete` wait for that late learn.
import { test } from './t.ts'
import { defaults } from './helpers.ts'

const quiet = () => new Promise(r => setTimeout(r, 60))
const late = ($: any) => new Proxy({}, { get: (_: any, k: any) => k === 'turn'  // an empty target: `$` itself is frozen
  ? { start: (e: any) => $.turn.start(e), complete: async (e: any) => { const r = await $.turn.complete(e); await quiet(); return r } } : $[k] })
export function both(name: string, fn: ($: any, on: any) => any) {
  test(name, fn as any)
  test(name + ' [default: self-eval on]', (async ($: any, on: any) => {
    defaults.selfEval = true
    try { await fn(late($), on) } finally { defaults.selfEval = false }
  }) as any)
}
