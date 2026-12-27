// Prompt and path text helpers: machine-prompt / skip rules, abbreviations, domain-to-path match, subagent query,
// code-point slicing. Pure: no `$`, no I/O.

import { redact } from './redact'
export const cps = (s: string) => Array.from(s)
export const cpLen = (s: string) => { let n = 0; for (const _ of s) n++; return n }
export const cpSlice = (s: string, n: number) => cps(s).slice(0, n).join('')
export const normWs = (t: unknown) => String(t ?? '').split(/\s+/).filter(Boolean).join(' ')
// a text a SEARCH sends (the sub-agent's brief and description, the error search's command and error lines), before it is redacted. A control
// character or an escape sequence can be read two ways: as nothing (its neighbours one token: a secret split by it) or as a separator (what follows
// its own token: a path or a cue). So, on the WHOLE text (redaction has multi-line rules: a cue above its value, PEM blocks, here-docs):
//  1. CRLF becomes newline (a lone CR stays a control);
//  2. no control and no escape sequence: the text as it is (the normal path);
//  3. else both readings, G = every control and sequence deleted, S = each replaced by one space: redaction changes neither -> S (the normal path);
//  4. redaction changes either -> blocked: the text is not sent at all (the caller decides what else, if anything, may be searched).
// Sequences: CSI (ESC [ or 0x9b ... final byte), the string sequences OSC / DCS / SOS / PM / APC (7-bit ESC ] P X ^ _ or 8-bit 0x9d 0x90 0x98 0x9e 0x9f)
// up to BEL or ST (ESC \ or 0x9c), bounded to the line, and the short escapes (ESC, intermediates, final byte). Controls: every C0 / C1 character but
// newline and tab (NUL, CR, VT, FF, NEL included). For search text only (a search can be lost); the trace is a different job.
const ESC_SEQ = /(?:\x1b\[|\x9b)[0-?]*[ -\/]*[@-~]|(?:\x1b[\]PX^_]|[\x90\x98\x9d\x9e\x9f])[^\x07\x1b\x9c\n]*(?:\x07|\x1b\\|\x9c)?|\x1b[ -\/]*[0-~]/
const CONTROL = new RegExp(ESC_SEQ.source + '|[\\x00-\\x08\\x0b-\\x1f\\x80-\\x9f]', 'g')
const HAS_CONTROL = new RegExp(CONTROL.source)
export function controlReadings(t: unknown): { text: string; blocked: boolean; controls: boolean } {
  const n = String(t ?? '').replace(/\r\n/g, '\n')
  if (!HAS_CONTROL.test(n)) return { text: n, blocked: false, controls: false }
  const G = n.replace(CONTROL, ''), S = n.replace(CONTROL, ' ')
  return redact(G) !== G || redact(S) !== S ? { text: '', blocked: true, controls: true } : { text: S, blocked: false, controls: true }
}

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
export const stripMachineWrapper = (t: string) => String(t ?? '')
  .replace(/<\/?(?:cross-session-message|agent-message|task-notification)\b[^>]*>/gi, ' ')
  .replace(/^\s*\[system notification[^\]]*\]/i, ' ').trim()
// the raw text's leading wrapper, a closed word for log rows (never text)
export const wrapperOf = (t: string): 'agent_message' | 'cross_session' | 'notification' | 'none' => {
  const l = String(t ?? '').trimStart().toLowerCase()
  return l.startsWith('<agent-message') ? 'agent_message' : l.startsWith('<cross-session-message') ? 'cross_session'
    : l.startsWith('<task-notification') || l.startsWith('[system notification') ? 'notification' : 'none'
}
export const isMachinePrompt = (t: string, extra: string[] = []) =>
  [...MACHINE_PROMPT_PREFIXES, ...extra].some(p => (t || '').toLowerCase().trimStart().startsWith(p))

// Python str.strip() strips Unicode whitespace; JS trim() is close enough (both cover \s + NBSP etc.).
export function skipReason(prompt: string, minChars = 12, extra: string[] = []): string | null {
  const raw = prompt.trim()
  const stripped = raw.replace(LEADING_REMINDER, '').trim()
  if (!stripped && raw) return 'machine_prompt'
  if (isMachinePrompt(stripped, extra)) return 'machine_prompt'
  if ([...stripped].length < minChars) return 'prompt_too_short'
  const low = stripped.toLowerCase()
  if (low.startsWith('/ace-') || low.startsWith('/ace:')) return 'ace_command'
  return null
}

// a relay message: the text (trimmed, after the leading reminders skipReason strips, case ignored) opens with an opener the project DECLARED
// (ACE_MACHINE_PROMPT_PREFIXES, Sess.extraPrefixes). Automation typing into a terminal arrives as origin composer and isMeta false, so only the
// declared opener tells it apart from a person. The built-in MACHINE_PROMPT_PREFIXES are not part of this test (they keep their own rules).
// Word boundary: an opener that ends in a letter or digit counts only before the end of the text or a character that is neither ("relay" is no "relayout").
export function isDeclaredRelay(prompt: unknown, declared: string[]): boolean {
  const t = String(prompt ?? '').trim().replace(LEADING_REMINDER, '').trim().toLowerCase()
  return declared.some(p => {
    const o = p.toLowerCase()
    return !!o && t.startsWith(o) && (!/[\p{L}\p{N}]$/u.test(o) || !/^[\p{L}\p{N}]/u.test(t.slice(o.length)))
  })
}
// the origins whose prompt a declared opener may reclassify: those the host treats as typed by the person (no origin object, composer, bridge).
// Every other kind keeps its own handling (sdk, channel, slack-ping: a declared opener skips them as machine_prompt; a machine origin stays authoritative).
export const relayEligible = (origin: { kind?: string } | undefined | null) => !origin || origin.kind === 'composer' || origin.kind === 'bridge'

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

// ---------- ace_domain_shift.match_domain_to_path ----------
export function matchDomainToPath(domain: string, path: string): boolean {
  const words = domain.toLowerCase().split(/[-\s]+/).filter(w => w.length >= 3)
  for (const seg of path.toLowerCase().split(/[/._\-\s]+/)) {
    if (seg.length < 3) continue
    for (const w of words) {
      let n = 0; while (n < w.length && n < seg.length && w[n] === seg[n]) n++
      if (seg === w || n >= 4) return true
    }
  }
  return false
}
export const domainNames = (domains: Record<string, unknown>) =>
  [...new Set(Object.keys(domains).map(k => k.split(':')[0]!.toLowerCase()))].sort()
export const basenameQuery = (p: string) => (p.replace(/\/+$/, '').split('/').pop() || '').replace(/\.[^.]*$/, '')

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
