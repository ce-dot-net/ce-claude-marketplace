// The ONE adapter of the show receipt send (server contract rc187): POST /retrieval/{retrieval_id}/shown, body exactly {"shown_log_ids":[int,...]}, the headers of /traces.
// The request itself is made by engine/show_receipt.js (the core's AceClient: same auth/org/project/client headers as /traces; no ace-cli change); this file only runs it.
// exit 0 = 200 (done); exit 4 = permanent (404 / 422: never retried; the status is on stderr as `ace_receipt_response {"status":N}`); anything else (503, network, gate 3, timeout) = retry.
import { run } from './fs'
import { aceEnv } from './spawn'
import type { Sess } from './state'

export type SendResult = 'ok' | 'retry' | { unavailable: 'no_request' | 'no_engine' } | { permanent: 'not_found' | 'bad_shape' | 'rejected' }
export type ReceiptSend = { retrieval_id: string; shown_log_ids: number[]; org?: string; project: string }
export async function sendReceipt($: any, s: Sess, p: ReceiptSend): Promise<SendResult> {
  const env = aceEnv({ ...s, org: p.org, project: p.project })
  const r = await run($, ['node', `${$.plugin.root}/engine/show_receipt.js`], { stdin: JSON.stringify({ retrieval_id: p.retrieval_id, shown_log_ids: p.shown_log_ids, org: p.org, project: p.project }), env, timeoutMs: 15_000 })
  if (!r) return 'retry'  // a killed / failed spawn
  if (r.exitCode === 0) return 'ok'
  if (r.exitCode === 4) {
    const st = Number(/ace_receipt_response \{"status":(\d+)/.exec(String(r.stderr ?? ''))?.[1])
    return { permanent: st === 404 ? 'not_found' : st === 422 ? 'bad_shape' : 'rejected' }
  }
  if (r.exitCode === 3) return { unavailable: /no client\.request/.test(String(r.stderr ?? '')) ? 'no_request' : 'no_engine' }  // the engine gate: nothing was sent
  return 'retry'
}
