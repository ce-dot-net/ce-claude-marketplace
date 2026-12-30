// Prompt text helpers: machine-prompt / skip rules, abbreviations, subagent query,
// code-point slicing. Pure: no `$`, no I/O.

export const cps = (s: string) => Array.from(s)
export const cpLen = (s: string) => { let n = 0; for (const _ of s) n++; return n }
export const cpSlice = (s: string, n: number) => cps(s).slice(0, n).join('')
export const normWs = (t: unknown) => String(t ?? '').split(/\s+/).filter(Boolean).join(' ')
// a text a SEARCH sends (the sub-agent's brief and description), before it is redacted: the ONE control-character reading is lib/redact.ts
// controlReadings (four readings of the whole text; blocked = a reading hides a secret, nothing of it may be sent).
export { controlReadings } from './redact'

// ---------- utils/machine_prompts + ace_before_task._skip_reason ----------
export const MACHINE_PROMPT_PREFIXES = ['<task-notification', '<agent-message', '<cross-session-message',
  '[system notification', '<local-command', '<command-name>', '<bash-input>', '<bash-stdout>', '<bash-stderr>',
  '<system-reminder>']
export const LEADING_REMINDER = /^(?:\s*<system-reminder>[\s\S]*?<\/system-reminder>)+\s*/i
// 8.4.7: machine origins whose turns with real work ARE searched and learned (marked non-human: task_origin). task-notification
// continues its own task already; unclassified waits for measurements.
// A fixed list (no setting, no env switch): projects-relay, observer and observer-activity can originate outside the user's own sessions and stay skipped.
export const LEARNED_MACHINE_ORIGINS = new Set(['scheduled-trigger', 'coordinator', 'peer', 'peer-send-message'])
// the inner text of a machine message: the wrapper tags and a leading [SYSTEM NOTIFICATION ...] marker never reach the query, state or trace
// Each wrapper tag (opening or closing, its attributes up to the first '>') becomes one space. A tag search with a class up to '>' scanned
// to the end from every opener that has no '>' after it (1 s at 100k); one indexOf per tag gives the same text: a head with no '>' after it
// means no later head has one either.
const WRAPPER_HEAD = /<\/?(?:cross-session-message|agent-message|task-notification)\b/gi
function dropWrapperTags(t: string): string {
  let out = '', at = 0
  WRAPPER_HEAD.lastIndex = 0
  for (let m: RegExpExecArray | null; (m = WRAPPER_HEAD.exec(t)); ) {
    const end = t.indexOf('>', WRAPPER_HEAD.lastIndex)
    if (end < 0) break
    out += t.slice(at, m.index) + ' '
    at = WRAPPER_HEAD.lastIndex = end + 1
  }
  return out + t.slice(at)
}
export const stripMachineWrapper = (t: string) => dropWrapperTags(String(t ?? ''))
  .replace(/^\s*\[system notification[^\]]*\]/i, ' ').trim()
// the raw text's leading wrapper, a closed word for log rows (never text)
export const wrapperOf = (t: string): 'agent_message' | 'cross_session' | 'notification' | 'none' => {
  const l = String(t ?? '').trimStart().toLowerCase()
  return l.startsWith('<agent-message') ? 'agent_message' : l.startsWith('<cross-session-message') ? 'cross_session'
    : l.startsWith('<task-notification') || l.startsWith('[system notification') ? 'notification' : 'none'
}
export const isMachinePrompt = (t: string, extra: string[] = []) =>
  [...MACHINE_PROMPT_PREFIXES, ...extra].some(p => (t || '').toLowerCase().trimStart().startsWith(p))

// the length the minimum (ACE_MIN_PROMPT_CHARS) is compared with: a letter of a script written without spaces between words weighs two
// (one such character carries about a short word), every other code point one (Latin, Cyrillic, Arabic, Hebrew, Devanagari, Greek, marks, digits)
const DENSE = /^(?=\p{L})[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]$/u
// stops at the limit: a pasted megabyte is not walked to its end for a comparison with 12
const promptWeight = (s: string, limit: number) => { let n = 0; for (const c of s) { n += DENSE.test(c) ? 2 : 1; if (n >= limit) break } return n }
// Python str.strip() strips Unicode whitespace; JS trim() is close enough (both cover \s + NBSP etc.).
export function skipReason(prompt: string, minChars = 12, extra: string[] = []): string | null {
  const raw = prompt.trim()
  const stripped = raw.replace(LEADING_REMINDER, '').trim()
  if (!stripped && raw) return 'machine_prompt'
  if (isMachinePrompt(stripped, extra)) return 'machine_prompt'
  if (promptWeight(stripped, minChars) < minChars) return 'prompt_too_short'
  const low = stripped.toLowerCase()
  if (low.startsWith('/ace-') || low.startsWith('/ace:')) return 'ace_command'
  return null
}

// the closed set of PromptOrigin kinds (host types: PromptOrigin, on prompt.submit and command.run)
export const PROMPT_ORIGIN_KINDS = new Set(['composer', 'bridge', 'sdk', 'task-notification', 'scheduled-trigger', 'peer', 'peer-send-message',
  'projects-relay', 'channel', 'coordinator', 'observer', 'observer-activity', 'auto-continuation', 'unclassified', 'slack-ping', 'plugin'])
// THE voter rule, the one allow list of every reaction path (typed words, /ace-up /ace-down): only the person's own words vote, origin composer or bridge.
// No origin object at all (undefined) is a host that stamps none: allowed as before. A host that stamps origins always sends one (`origin` is required on
// prompt.submit and command.run; an unstamped entry arrives as `unclassified`), so undefined cannot be told from "missing" here and stays allowed.
// Every other kind, an object without a kind, an unknown word, any junk: not the person.
export const voterOrigin = (origin: unknown): boolean => origin === undefined
  || (typeof origin === 'object' && origin !== null && ['composer', 'bridge'].includes((origin as { kind?: unknown }).kind as string))
// an origin's kind for a log row: a word of the closed set, else 'other' (never free text)
export const originKindWord = (origin: unknown): string => {
  const k = typeof origin === 'object' && origin !== null ? (origin as { kind?: unknown }).kind : undefined
  return typeof k === 'string' && PROMPT_ORIGIN_KINDS.has(k) ? k : 'other'
}

// mod-only: slash commands that carry no task of their own (ACE's, and session built-ins whose arguments are not work).
const NO_TASK_COMMANDS = new Set(['compact', 'clear', 'model', 'config', 'help', 'status', 'memory', 'resume', 'mcp', 'hooks',
  'cost', 'context', 'login', 'logout', 'exit', 'quit', 'plugin', 'reload-plugins', 'effort', 'permissions', 'agents', 'rename'])
export const isNoTaskCommand = (name: string) => /^ace([:-]|$)/i.test(name) || NO_TASK_COMMANDS.has(name)

// mod-only: origins the mod does not search for (PromptOrigin kinds), checked before the text. The rest (composer, bridge,
// slack-ping, sdk, channel) is searched; sdk is host-authored, not necessarily typed.
export const MACHINE_ORIGINS = new Set(['task-notification', 'scheduled-trigger', 'peer', 'peer-send-message',
  'observer', 'observer-activity', 'projects-relay', 'coordinator',
  'plugin', 'auto-continuation', 'unclassified'])  // 8.4.5: a plugin's $.prompt.submit (also asUser), a programmatic follow-up, an unstamped (isMeta) entry

// ace_before_task.expand_abbreviations
export function expandAbbreviations(prompt: string): string {
  const rep: [string, string][] = [[' JWT ', ' JSON Web Token '], [' API ', ' REST API '], [' DB ', ' database '],
    [' env ', ' environment '], [' auth ', ' authentication '], [' config ', ' configuration '],
    [' deps ', ' dependencies '], [' repo ', ' repository ']]
  let r = ` ${prompt} `
  for (const [a, b] of rep) r = r.split(a).join(b)
  return r.trim()
}

// ---------- ace_subagent_start ----------
// Workflow agents get a fixed harness preamble ending in this marker; it would make every query identical.
const WORKFLOW_MARKER = 'The computed task text follows:'
// The brief: the text after the marker (if any), trimmed, whole. It is the sub-agent's task (stored, sent redacted, text cap 200,000).
export function subagentBrief(prompt: string): string {
  const i = prompt.indexOf(WORKFLOW_MARKER)
  return (i >= 0 ? prompt.slice(i + WORKFLOW_MARKER.length) : prompt).trim()
}
// Its first 500 code points: the skip rules and the learn's trivial gate (always), and the search text of the form head500 (lib/search_text.ts).
export const SUBAGENT_QUERY_MAX = 500
export const subagentQuery = (prompt: string): string => cpSlice(subagentBrief(prompt), SUBAGENT_QUERY_MAX)

// the text without its trailing run of '/' (an index scan: a trailing-slash pattern retried from every '/' of a run that a character ends; quadratic on a
// path the model or an env value names)
export function dropTrailingSlashes(s: string): string {
  let e = s.length
  while (e > 0 && s[e - 1] === '/') e--
  return s.slice(0, e)
}
