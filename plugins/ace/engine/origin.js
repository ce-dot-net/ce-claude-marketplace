'use strict';
// The fields of a search body the plugin adds beyond the core's own (engine/search.js). Pure: tested by mod/tests/ace_test_origin.test.ts.
// origin: exactly the strings 'action' (trigger at action) and 'test' (/ace-test: the server counts it as no exposure); anything else is dropped. arm: only with 'action'.
// root_session_id: the Claude Code session id (a string of 1 to 64 characters; anything else is dropped).
function originFields(input) {
  const o = {};
  if (typeof input.interactive === 'boolean') o.interactive = input.interactive;
  if (Number.isSafeInteger(input.human_prompt_count) && input.human_prompt_count >= 0) o.human_prompt_count = input.human_prompt_count;
  if (input.origin === 'action' || input.origin === 'test') o.origin = input.origin;
  if (o.origin === 'action' && (input.arm === 'control' || input.arm === 'treatment')) o.arm = input.arm;
  if (typeof input.root_session_id === 'string' && input.root_session_id.length >= 1 && input.root_session_id.length <= 64) o.root_session_id = input.root_session_id;
  return o;
}
module.exports = { originFields };
