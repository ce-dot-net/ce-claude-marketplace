'use strict';
// The fields of a search body the plugin adds beyond the core's own (engine/search.js). Pure: tested by mod/tests/ace_test_origin.test.ts.
// origin: exactly the strings 'action' (trigger at action) and 'test' (/ace-test: the server counts it as no exposure); anything else is dropped. arm: only with 'action'.
// root_session_id is never let through: the server has no reader for it, so the session id does not leave the machine.
function originFields(input) {
  const o = {};
  if (typeof input.interactive === 'boolean') o.interactive = input.interactive;
  if (Number.isSafeInteger(input.human_prompt_count) && input.human_prompt_count >= 0) o.human_prompt_count = input.human_prompt_count;
  if (input.origin === 'action' || input.origin === 'test') o.origin = input.origin;
  if (o.origin === 'action' && (input.arm === 'control' || input.arm === 'treatment')) o.arm = input.arm;
  return o;
}
// The top-level names captured from the raw /patterns/search body (a core before 3.4.0 rebuilds the result from a fixed field list and drops them).
// A name the answer lacks is DELETED from `into`: a later answer never keeps an earlier one's value.
const TOP = ['render_full_pct', 'feedback_downvote', 'feedback_upvote', 'client_policy', 'full_steps', 'followup_judging', 'feedback_unresolved', 'supports', 'server_ms', 'degraded'];
function captureTop(raw, into) {
  for (const k of TOP) { if (k in raw) into[k] = raw[k]; else delete into[k]; }
  return into;
}
// The body of a /patterns/search request as sent: a plain-object body gets the origin fields merged and NO threshold (the server applies its own;
// an older core may default one); any other shape is returned untouched.
function searchBody(body, origin) {
  if (!body || Object.getPrototypeOf(body) !== Object.prototype) return body;
  const { threshold, ...rest } = body;  // eslint-disable-line no-unused-vars
  return { ...rest, ...origin };
}
module.exports = { originFields, captureTop, searchBody };
