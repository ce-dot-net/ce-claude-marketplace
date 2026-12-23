#!/usr/bin/env node
'use strict';
// The show receipt send (server contract rc187): stdin JSON {retrieval_id, shown_log_ids, org, project} -> POST /retrieval/{retrieval_id}/shown with the body EXACTLY
// {"shown_log_ids":[int,...]} ([] = nothing shown) and the headers of /traces (the core's AceClient: Authorization, X-ACE-Org, X-ACE-Project, X-ACE-Client). org / project come only
// from the token side: they are never in the body.
// Exit 0 = 200. Exit 4 = permanent, never retried: 404 (search or ids not in the project), 422 (wrong shape: a bug) or an input that is no UUID / integer list (nothing is sent);
// stderr carries `ace_receipt_response {"status":N}`. Exit 3 = gate failed (nothing sent). Exit 1 = 503 / network / anything else: the caller retries with a wait (the server unions ids).
const fs = require('fs');
const { loadCoreOrExit, clientHeaders, errText } = require('./resolve.js');

const { AceClient, createContext } = loadCoreOrExit();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const say = (status) => process.stderr.write('ace_receipt_response ' + JSON.stringify({ status }) + '\n');
const toErr = (m) => process.stderr.write(String(m) + '\n');
const logger = { warn: toErr, error: () => {}, info: () => {}, success: () => {}, debug: () => {}, trace: () => {}, isTrace: () => false };

let last = null;  // the answer of the POST (the core throws on a non-2xx: the status is read here)
async function observe(url, init) {
  const r = await globalThis.fetch(url, init);
  let path = '';
  try { path = new URL(String(url)).pathname; } catch (_) { /* not a URL */ }
  if (/\/retrieval\/[^/]+\/shown$/.test(path) && (init?.method || 'GET') === 'POST') last = r.status;
  return r;
}

(async () => {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const ids = input.shown_log_ids;
  if (!UUID.test(String(input.retrieval_id)) || !Array.isArray(ids) || !ids.every(Number.isSafeInteger)) { say(0); process.exit(4); }
  const ctx = await createContext({ org: input.org, project: input.project });
  const client = new AceClient(ctx, { customHeaders: clientHeaders(), logger, fetchFn: observe });
  if (typeof client.request !== 'function') { process.stderr.write('gate: no client.request\n'); process.exit(3); }
  await client.request('/retrieval/' + input.retrieval_id + '/shown', 'POST', { shown_log_ids: ids });
  process.exit(0);
})().catch((e) => {
  if (last !== null && last >= 200 && last < 300) process.exit(0);  // the POST was answered 2xx; the SDK only failed to read the body
  const st = last ?? (typeof e?.status === 'number' ? e.status : typeof e?.statusCode === 'number' ? e.statusCode : null);
  if (st !== null) say(st);
  process.stderr.write(errText(e) + '\n');
  process.exit(st === 404 || st === 422 ? 4 : 1);
});
