// Learn side (ace_after_task + trace_truncate): tool records, trivial/substantial gates, trace build + truncate,
// learn argv and the detached learn launcher. Pure: no `$`, no I/O.
import { pyDumps } from './pyjson'
import { cpSlice, dropTrailingSlashes, isMachinePrompt } from './text'
import { APPLIED_LOG_IDS_CAP, coveredBy, shownByRetrieval, shownUnion, toolHaystack, type ToolRec } from './evidence'
import { APPEND_SH } from './sh'
import { sha256Hex } from './cohort'
import { switchOff } from './switches'
import { shapeTask } from './paste'
import { deepRedact, redact, redactSafe } from './redact'
import { cleanName } from './clean'  // secret redaction (redactSafe: also through control characters): lib/redact.ts (rules: lib/redact_rules.ts)

// ---------- ace_after_task ----------
// no words of one language: a question or a list/show request is judged by its work (hasSubstantialWork), in every language alike;
// what stays is machine text and shell commands (the same in every language)
const TRIVIAL = [/<command-message>ace[:\-]/i,
  /git\s+(status|log|diff|branch|show)\s*$/i, /^ls\s/i, /^cat\s/i, /^head\s/i, /^tail\s/i,
  /^plugin\s*$/i]
// 'caveat:' and, later on the same line, 'messages below were generated' (case ignored; a line ends at \n \r U+2028 U+2029). One indexOf per
// line instead of a pattern that ran to the line's end and back from every 'caveat:' on it (2.2 s at 100k). Only the first 'caveat:' of a line
// counts: a later one leaves less room after it.
export const caveatLine = (t: string) => t.toLowerCase().split(/[\n\r\u2028\u2029]/).some(l => {
  const i = l.indexOf('caveat:')
  return i >= 0 && l.includes('messages below were generated', i + 7)
})
// an ace command (the names isNoTaskCommand calls ace: ace, ace-x, ace:x) or /plugin is trivial only as the WHOLE trimmed text: one line, the slash
// command first, at most its own arguments; a bare name (ace-status) only alone. A mention in a sentence or a command plus more lines is real work.
const COMMAND_ONLY = /^(?:\/(?:ace(?:[:-][\w:-]*)?|plugin)(?:[ \t][^\n]*)?|ace[:-][\w:-]+)$/
// Python re.search without MULTILINE/DOTALL: '.' stops at newlines, '^'/'$' anchor the whole string.
export const isTrivialTask = (t: string, extra: string[] = []) =>
  isMachinePrompt(t.toLowerCase(), extra) || TRIVIAL.some(r => r.test(t.toLowerCase())) || caveatLine(t.toLowerCase()) || COMMAND_ONLY.test(t.toLowerCase().trim())

const STATE_CHANGING = ['Edit', 'Write', 'Bash', 'mcp__', 'NotebookEdit']
// v8: a state-changing tool, or a research task of >= MIN_RESEARCH_CALLS calls of any kind (Read/Grep/WebFetch/Agent...)
export const MIN_RESEARCH_CALLS = 3
// fix 3: an orchestrating task (delegates with 1-2 own calls) counts too; exact names (TaskList is not a delegation)
const DELEGATING = new Set(['Agent', 'Workflow', 'Task', 'Skill'])
// a machine stretch (a woken agent's continuation): at least MIN_RESEARCH_CALLS calls AND one state-changing call
// exact names (a BashOutput / TaskOutput only reads), plus the mcp__ prefix; hasSubstantialWork keeps its substring rule
const STRETCH_CHANGING = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash'])
export const hasStretchWork = (tools: ToolRec[]) => tools.length >= MIN_RESEARCH_CALLS && tools.some(t => STRETCH_CHANGING.has(t.tool) || t.tool.startsWith('mcp__'))
export const hasSubstantialWork = (tools: ToolRec[]) =>
  tools.length >= MIN_RESEARCH_CALLS || tools.some(t => DELEGATING.has(t.tool) || STATE_CHANGING.some(s => t.tool.includes(s)))

// One trajectory step, summarized when the call settles (results can be huge; Python keeps them in sqlite).
const base = (p: any) => cleanName(dropTrailingSlashes(String(p ?? 'unknown file'))).split('/').pop() ?? ''  // C744: the base of THE cleaned path (lib/clean.ts)
// cuts by code point (never a lone surrogate at the cut); n code points fit in 2n units, so only those are read
const cpHead = (s: string, n: number) => s.length > n ? cpSlice(s.slice(0, 2 * n), n) : s
const cut = (s: string, n: number) => { const h = cpHead(s, n); return h.length < s.length ? h + '...' : s }

export function summarizeAction(tool: string, i: any): string {
  i = i || {}
  if (tool === 'Edit') return `Edited ${base(i.file_path)}`
  if (tool === 'Write') return `Wrote ${base(i.file_path)}`
  if (tool === 'Read') return `Read ${base(i.file_path)}`
  if (tool === 'Bash') return bashAction(i.command)  // 8.1.3: '<family> :: <redacted command <= 200>'
  // Round 10 / M1: the pattern / description through redact() before the label is built and cut (ace_after_task.summarize_tool_action)
  if (tool === 'Grep') return `Searched for: ${cut(redactSafe(String(i.pattern ?? '')), 100)}`
  if (tool === 'Glob') return `Found files matching: ${cut(redactSafe(String(i.pattern ?? '')), 100)}`
  if (tool === 'Task' || tool === 'Agent') return `Spawned task: ${cut(redactSafe(String(i.description ?? i.prompt ?? '')), 60)}` // Python names only 'Task'
  if (tool === 'TodoWrite') return 'Updated todo list'
  if (tool.startsWith('mcp__')) return `Called MCP: ${tool}`
  return tool
}

// Mirrors summarize_tool_response on the PostToolUse tool_response shape; the mod sees the tool's
// structured result plus isError/deny, so failed and denied calls (which Python only sees via
// PostToolUseFailure / not at all) are recorded too.
// A table looked up by a tool / level name: its OWN keys only (a name like constructor or __proto__ is no entry).
function ownGet<T>(t: Readonly<Record<string, T>>, k: string): T | undefined { return Object.prototype.hasOwnProperty.call(t, k) ? t[k] : undefined }

// fallback: what the written-out-object branches give instead of the object (toolRec: the redacted text of an ok step); absent = the object as released
export function summarizeResult(tool: string, res: any, isError = false, denied?: string, text?: string, fallback?: string): string {
  if (denied) return 'Error: denied'  // round 6: a tool.call deny (another plugin's function hook) never sends its reason (it can echo the command); a refusal CC reports as a tool error (PreToolUse command hook, settings deny rule, auto-mode check) is isError and keeps its redacted text below
  // 8.1.3: secrets out before any cut
  if (typeof res === 'string') res = redactSafe(res)
  // Round 10 / M2: recursive (nested error / stderr / data objects), before anything is stringified (was: top-level strings only)
  else if (res && typeof res === 'object' && !Array.isArray(res)) res = deepRedact(res)
  else if (Array.isArray(res)) res = redactSafe(JSON.stringify(deepRedact(res)))  // elements first (a control character JSON-encoded is no longer seen), then the whole text
  if (isError) return `Error: ${cpHead(String(typeof text === 'string' ? redactSafe(text) : typeof res === 'string' ? res : JSON.stringify(res)), 100)}`
  if (res === null || res === undefined || typeof res !== 'object' || Array.isArray(res))
    return cut(typeof res === 'string' ? res : JSON.stringify(res ?? ''), 100)
  if (res.error) return `Error: ${cpHead(String(res.error), 100)}`
  if (res.stderr) return `Stderr: ${cpHead(String(res.stderr), 100)}`
  if (tool === 'Edit' || tool === 'Write') return 'Success'
  if (tool === 'Read') { const c = res.file?.content ?? res.content ?? ''; return `Read ${c ? c.split('\n').length : 0} lines` }
  if (tool === 'Bash' && exitCode(res)) return `Exit code ${exitCode(res)}`
  if (tool === 'Bash') { const first = String(res.stdout || '').split('\n')[0]!; return res.stdout ? (cut(first, 60) || 'Success') : 'Success' }
  if (tool === 'Grep' || tool === 'Glob') { const f = res.filenames ?? res.files; return Array.isArray(f) ? `Found ${f.length} files` : cut(fallback ?? JSON.stringify(res), 100) }
  if (tool === 'Task' || tool === 'Agent') return 'Task completed'
  return cut(fallback ?? JSON.stringify(res), 100)
}

// ---------- 8.1.3 task outcome (docs/technical/ARCHITECTURE.md "Task outcome"; parity: ace_after_task.py, fixture tests-fixtures/task-outcome) ----------
// result.success = the END outcome of the task (absent when there is no tool data: unknown); result.failed_steps = how many steps failed (informational).
// Exit 1 of these families means "no match / differs / false", never a failure (not even a failed step); exit >= 2 is.
// 8.1.4: result.outcome_rule is one value of this fixed list (ace_trace_meta.OUTCOME_RULES, parity test): end-outcome-1 =
// the 8.1.3 end-outcome rule (Stop, SubagentStop, turn.complete), permission-gate-1 = a PermissionDenied trace (Python).
// 8.4.5 end-outcome-2 = end-outcome-1, except that a step that was only DENIED (the tool.call `deny`; measured on 8.4.30: another plugin's
// function hook. A PreToolUse command hook, a settings deny rule and the auto-mode check arrive as isError instead: failed steps) is no failure: it neither fails the task nor counts in failed_steps. A real tool error
// still does. The Python Stop/SubagentStop stamp it too (8.4.6, one shared fixture).
// A future rule change bumps the number and adds a value in both lists. The execution row names the same value.
export const OUTCOME_RULES = ['end-outcome-1', 'end-outcome-2', 'permission-gate-1'] as const
export const OUTCOME_RULE: typeof OUTCOME_RULES[number] = 'end-outcome-2'
export const BENIGN_EXIT1 = ['grep', 'egrep', 'fgrep', 'rg', 'diff', 'cmp', 'test', '[', '[[', 'git diff', 'git grep', 'command -v', 'which', 'type', 'pgrep', 'pidof', 'jq']
// ponytail: a fixed read-only family list (a failed read-only step never fails the task); grow it from probe data.
// Membership is by prefix: 'git diff HEAD~1' is in 'git diff'.
export const READ_ONLY_BASH = ['ls', 'cat', 'head', 'tail', 'wc', 'find', 'grep', 'egrep', 'fgrep', 'rg', 'pwd', 'echo', 'printf', 'which', 'type', 'command -v', 'file', 'stat', 'du', 'df', 'tree', 'jq', 'sort', 'uniq', 'cut', 'tr', 'diff', 'cmp', 'test', '[', '[[', 'date', 'printenv', 'ps', 'pgrep', 'pidof', 'git status', 'git log', 'git show', 'git diff', 'git grep', 'git rev-parse', 'git ls-files', 'git blame', 'cd', 'pushd', 'popd', 'true', 'sleep', 'export', 'set', 'sed', 'awk', 'read']
// State-changing or verifying tools besides non-read-only Bash and state-changing MCP tools (MCP_WRITE_VERBS).
export const DECISIVE_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Agent', 'Task', 'Workflow']
// Interpreters / multi-tool CLIs: the family adds this many non-flag tokens (subcommand, script basename, -c/-e).
export const SUBCOMMAND_TOOLS: Record<string, number> = {'python': 1, 'python3': 1, 'bash': 1, 'sh': 1, 'node': 1, 'bun': 1, 'deno': 1, 'ruby': 1, 'perl': 1, 'npm': 1, 'npx': 1, 'pnpm': 1, 'yarn': 1, 'cargo': 1, 'go': 1, 'make': 1, 'terraform': 1, 'uv': 1, 'pip': 1, 'pip3': 1, 'gh': 2, 'git': 2, 'docker': 2, 'kubectl': 2, 'aws': 2, 'gcloud': 2, 'claude': 2}
// An MCP tool whose action name (after the last '__') has one of these words is state-changing (decisive).
// ponytail: a verb heuristic on the tool name; a per-server table is the upgrade path.
export const MCP_WRITE_VERBS = ['save', 'create', 'update', 'delete', 'remove', 'send', 'post', 'publish', 'merge', 'push', 'comment', 'reply', 'upload', 'write', 'set', 'add', 'assign', 'close', 'transfer']
const FILE_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']
const WRAPPERS = ['sudo', 'time', 'env', 'nice', 'nohup', 'exec', 'bunx']
const KW_SKIP = ['do', 'then', 'else', 'elif', 'if', 'while', 'until']  // shell keywords before a command
const KW_NONE = ['done', 'fi', 'esac', 'for', 'case', 'select', 'in', 'function']  // structure, no command
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/
const REDIR = /^(\d*|&)(<<<|<<-?|<>|<&|<|>>|>&|>\||>)([\s\S]*)/
const SHORT_I = /^-[A-Za-z]*i/  // sed -i, -Ei, -i.bak
const PERL_I = /^-[A-Za-z0-9]*i/  // perl -i, -pi, -0pi, -i.bak
const AWK_INPLACE = / (?:-i ?|--include[= ])inplace /
const LONG_RUN = /^(?:[A-Fa-f0-9]{24,}|(?=[^a-z]*[a-z])(?=[^A-Z]*[A-Z])(?=[^0-9]*[0-9])[A-Za-z0-9+\/_-]{24,}={0,2})$/
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//
const HASH_INTERP = ['python', 'python3', 'bash', 'sh', 'node', 'ruby', 'perl']  // -c/-e/heredoc script hashed into the key
const CHAIN = ['&&', '||', ';', '\n']

// Split s at seps outside quotes, backticks, $(...)/(...) and heredoc bodies (backslash escapes outside single quotes).
// Same scan as ace_after_task._split_top.
function splitTop(s: string, seps: string[]): string[] {
  const out: string[] = [], pend: string[] = [], n = s.length
  let cur = '', q = '', bt = false, depth = 0, i = 0
  while (i < n) {
    const ch = s[i]
    if (q) {
      if (ch === '\\' && q === '"' && i + 1 < n) { cur += s.slice(i, i + 2); i += 2; continue }
      if (ch === q) q = ''
      cur += ch; i++; continue
    }
    if (ch === '\\' && i + 1 < n) { cur += s.slice(i, i + 2); i += 2; continue }
    if (ch === '`') { bt = !bt; cur += ch; i++; continue }
    if (bt) { cur += ch; i++; continue }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; i++; continue }
    if (s.startsWith('<<', i) && !s.startsWith('<<<', i)) {  // heredoc: remember the delimiter
      let j = i + 2
      if (j < n && s[j] === '-') j++
      while (j < n && ' \t'.includes(s[j]!)) j++
      let k = j
      while (k < n && !' \t\n;|&<>()'.includes(s[k]!)) k++
      const d = s.slice(j, k).replace(/['"\\]/g, '')
      if (d) pend.push(d)
      cur += s.slice(i, k); i = k; continue
    }
    if (ch === '\n' && pend.length) {  // the body runs to the delimiter line; nothing in it splits
      let j = i + 1, e = n
      while (pend.length && j <= n) {
        e = s.indexOf('\n', j)
        if (e < 0) e = n
        if (pyStrip(s.slice(j, e), WS) === pend[0]) pend.shift()
        j = e + 1
      }
      pend.length = 0
      cur += s.slice(i, e); i = e; continue
    }
    if (ch === '(') depth++
    else if (ch === ')') depth = Math.max(0, depth - 1)
    const sep = depth === 0 ? seps.find(x => s.startsWith(x, i)) : undefined
    if (sep) { out.push(cur); cur = ''; i += sep.length; continue }
    cur += ch; i++
  }
  out.push(cur)
  return out
}

// fam is in table, by family prefix ('git diff HEAD' is in 'git diff').
const inTable = (fam: string, table: string[]) => table.some(e => fam === e || fam.startsWith(e + ' '))
const pyStrip = (x: string, chars: string) => { let a = 0, b = x.length; while (a < b && chars.includes(x[a]!)) a++; while (b > a && chars.includes(x[b - 1]!)) b--; return x.slice(a, b) }
const WS = ' \t\n\r\x0b\x0c'  // Python str.strip()/split() whitespace (ASCII)

// 8 hex chars of sha256 over the whitespace-collapsed text (ace_after_task._norm_hash).
const normHash = (text: string) => sha256Hex(text.split(/[ \t\n\r\x0b\x0c]+/).filter(Boolean).join(' ')).slice(0, 8)
// A token that must never be in a family: a URL, anything with '@', a long hex/base64 run, a secret.
const suspicious = (tok: string) => tok.includes('://') || tok.includes('@') || LONG_RUN.test(tok) || redact(tok) !== tok
const count = (x: string, c: string) => x.split(c).length - 1
// A word without quotes, braces and unbalanced outer parentheses ('make)' -> 'make', 'f()' stays).
// Counted once, then trimmed by index: a recount per removed bracket made a word of closing brackets quadratic (2.6 s at 20k).
export function clean(x: string): string {
  x = pyStrip(x.replace(/["']/g, ''), '{}')
  let open = count(x, '('), close = count(x, ')'), a = 0, b = x.length
  while (b > a && x[b - 1] === ')' && close > open) { b--; close-- }
  while (a < b && x[a] === '(' && open > close) { a++; open-- }
  return x.slice(a, b)
}
const writesTo = (t: string) => !!t && t !== '/dev/null' && !t.startsWith('&')

// curl/wget recovery key: method + host (no userinfo, path or query).
function httpKey(first: string, w: string[]): string {
  let method: string | null = null, host = ''
  for (let i = 1; i < w.length; i++) {
    const x = w[i]!
    if ((x === '-X' || x === '--request' || x === '--method') && i + 1 < w.length) { method = method || w[i + 1]!.toUpperCase(); i++ }
    else if (x.startsWith('--request=') || x.startsWith('--method=')) method = method || x.slice(x.indexOf('=') + 1).toUpperCase()
    else if (x.startsWith('-X') && x.length > 2 && !x.startsWith('--')) method = method || x.slice(2).toUpperCase()
    else if (['-d', '-F', '--form', '--json'].includes(x) || x.startsWith('--data') || x.startsWith('--post-')) method = method || 'POST'
    else if (!host && SCHEME.test(x)) {
      let h = x.slice(x.indexOf('://') + 3)
      for (const c of '/?#') h = h.split(c)[0]!
      host = h.split('@').pop()!.toLowerCase()
    }
  }
  return `${first}#${method || 'GET'}${host ? ' ' + host : ''}`
}

// [family, readOnly, key] of one pipeline stage. key = the recovery key: the family, plus a script hash for an
// interpreter's -c/-e/heredoc script, or method+host for curl/wget.
function stageFamily(text: string, depth = 0): [string, boolean, string] {
  let body = ''
  if (text.includes('<<')) {  // the heredoc body is data (hashed into the key)
    const k = text.indexOf('\n')
    if (k >= 0) { body = text.slice(k + 1); text = text.slice(0, k) }
  }
  const raw = splitTop(pyStrip(text, WS), [' ', '\t', '\n']).filter(x => x && x !== '!')
  if (raw.length && raw[0]!.startsWith('(')) {  // subshell: its own chain decides
    if (depth >= 20) throw new Error('subshells nested too deep')  // linear time: bashStep's first-word fallback answers
    const inner = raw[0]!.slice(1)
    const [fam, dec, key] = analyze(inner.endsWith(')') ? inner.slice(0, -1) : inner, depth + 1)
    return [fam, !dec, key]
  }
  let w: string[] = [], skip = false, writes = false, outRedir = false
  for (let x of raw) {
    x = clean(x)
    if (skip) { skip = false; writes = writes || (outRedir && writesTo(x)); continue }  // the target of a bare operator
    if (!x) continue
    const m = REDIR.exec(x)
    if (m) {  // a redirection: '>'/'>>'/'1>'/'&>' to a file writes (not '2>&1', not '> /dev/null')
      outRedir = ['>', '>>', '>|'].includes(m[2]!) && ['', '1', '&'].includes(m[1]!)
      if (m[3]) writes = writes || (outRedir && writesTo(m[3]))
      else skip = true
      continue
    }
    w.push(x)
  }
  while (w.length && (WRAPPERS.includes(w[0]!) || KW_SKIP.includes(w[0]!) || ASSIGN.test(w[0]!) || w[0] === 'timeout' || ((w[0] === 'uv' || w[0] === 'poetry') && w[1] === 'run'))) {
    if (w[0] === 'timeout') {
      w = w.slice(1)
      while (w.length && w[0]!.startsWith('-')) w = w.slice(1)
      w = w.slice(1)
    } else if ((w[0] === 'uv' || w[0] === 'poetry') && w[1] === 'run') w = w.slice(2)
    else w = w.slice(1)
  }
  if (!w.length || KW_NONE.includes(w[0]!)) return ['', true, '']
  const first = w[0]!.split('/').pop()!
  let fam = first, script: string | null = null
  if (first === 'sed' && w.slice(1).some(x => SHORT_I.test(x) || x === '--in-place' || x.startsWith('--in-place='))) fam = 'sed-i'  // edits in place: not read-only
  else if ((first === 'awk' || first === 'gawk') && AWK_INPLACE.test(' ' + w.slice(1).join(' ') + ' ')) fam = 'awk-i'
  else if (first === 'perl' && w.slice(1).some(x => PERL_I.test(x))) fam = 'perl-pi'
  else if (first === 'curl' || first === 'wget') return [first, !writes && inTable(first, READ_ONLY_BASH), httpKey(first, w)]
  else if ((first === 'python' || first === 'python3') && w.length > 2 && w[1] === '-m') fam = w[2]!
  else if (first === 'command' && (w[1] === '-v' || w[1] === '-V')) fam = 'command -v'
  else if (Object.prototype.hasOwnProperty.call(SUBCOMMAND_TOOLS, first)) {
    const rest = w.slice(1)
    let tok: string | null = null, sus = false
    while (rest.length) {
      const x = rest.shift()!
      if (SUBCOMMAND_TOOLS[first] === 1 && (x === '-c' || x === '-e')) { tok = x; script = rest.length ? rest[0]! : ''; break }
      if (x.startsWith('-')) { if (first === 'git' && (x === '-C' || x === '-c') && rest.length) rest.shift(); continue }
      if (/[ \t\n]/.test(x)) continue  // a quoted string is no subcommand or script
      sus = suspicious(x)
      tok = dropTrailingSlashes(x).split('/').pop() || x
      break
    }
    if (tok && !sus) {
      fam = `${first} ${tok}`
      // ponytail: the second token is taken only right after the first (no flag-value parsing)
      if (SUBCOMMAND_TOOLS[first] === 2 && rest.length && !rest[0]!.startsWith('-')) {
        if (suspicious(rest[0]!)) fam = first  // never a URL, userinfo or token in a family: the first word only
        else fam += ` ${rest[0]}`
      }
    }
  }
  let key = fam
  if (HASH_INTERP.includes(first) && (script !== null || body)) key = `${fam}#${normHash(script !== null ? script : body)}`
  return [fam, !writes && inTable(fam, READ_ONLY_BASH), key]
}

// [family, decisive, key] of a Bash command. Pipeline: the LAST stage (its exit code is the one the shell reports).
// &&, ||, ;, newline chain: the LAST NON-READ-ONLY item (a trailing read-only item never decides), else the last item;
// decisive if any item is not read-only.
function analyze(cmd: string, depth = 0): [string, boolean, string] {
  const items: [string, boolean, string][] = []
  for (const it of splitTop(cmd, CHAIN)) {
    const stages = splitTop(it, ['|']).filter(x => pyStrip(x, WS))
    if (stages.length) {
      const r = stageFamily(pyStrip(pyStrip(stages[stages.length - 1]!, WS), '&'), depth)
      if (r[0]) items.push(r)
    }
  }
  if (!items.length) return ['', true, '']
  const nonro = items.filter(x => !x[1])
  const pick = (nonro.length ? nonro[nonro.length - 1] : items[items.length - 1])!
  return [pick[0], nonro.length > 0, pick[2]]
}

// [family, decisive, key] of a Bash command (ace_after_task.bash_step); never throws.
export function bashStep(cmd: unknown): [string, boolean, string] {
  const c = typeof cmd === 'string' ? cmd : cmd === null || cmd === undefined ? '' : String(cmd)  // the RAW command: it never leaves the plugin
  try { return analyze(c) } catch {  // ponytail: unparsable input falls back to the first word
    const w = c.split(/[ \t\n\r\x0b\x0c]+/).filter(Boolean)
    let fam = w.length ? w[0]!.split('/').pop()! : ''
    if (suspicious(fam)) fam = ''
    return [fam, !inTable(fam, READ_ONLY_BASH), fam]
  }
}

// Bash command -> its family (ace_after_task.command_family). ponytail: a heuristic tokenizer, not a shell parser.
export const commandFamily = (cmd: unknown) => bashStep(cmd)[0]

// An MCP tool whose action name (after the last '__') has a MCP_WRITE_VERBS word (snake, kebab or camelCase).
export function mcpWrites(tool: string): boolean {
  if (!String(tool).startsWith('mcp__')) return false
  const act = String(tool).split('__').pop()!.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase()
  return act.split(/[^a-z0-9]+/).some(x => MCP_WRITE_VERBS.includes(x))
}

// The family to SEND (ace_after_task.visible_family): from the raw command, kept only if every word is still in the
// redacted command and holds no secret; else its first word under the same test; else 'unknown'.
export function visibleFamily(c: string): string {
  const fam = commandFamily(c), red = redactSafe(c)
  const ok = (w: string) => red.includes(w) && redact(w) === w && !suspicious(w)
  if (fam && fam.split(' ').every(ok)) return fam
  const first = fam ? fam.split(' ')[0] : ''
  return first && ok(first) ? first : 'unknown'
}

export const ACTION_MAX = 200, FAMILY_MAX = 60
// The Bash trajectory action (ace_after_task.bash_action): '<family> :: <command>', the family first (cut to FAMILY_MAX),
// the redacted command with whitespace collapsed after it, the whole cut to ACTION_MAX chars; 'unknown' when there is none.
export function bashAction(cmd: unknown): string {
  const c = typeof cmd === 'string' ? cmd : cmd === null || cmd === undefined ? '' : String(cmd)
  let body = redactSafe(c).split(/[ \t\n\r\x0b\x0c]+/).filter(Boolean).join(' ')
  if (!body) return 'unknown'
  let fam = visibleFamily(c)
  if ([...fam].length > FAMILY_MAX) fam = cpSlice(fam, FAMILY_MAX - 3) + '...'
  const room = ACTION_MAX - [...fam].length - 4
  if ([...body].length > room) body = cpSlice(body, room - 3) + '...'
  return `${fam} :: ${body}`
}

const EXIT_TEXT = /^Exit code (\d+)/
// The known exit code (structured, or the "Exit code N" text), else null. A code the tool interpreted itself
// (returnCodeInterpretation, e.g. grep's no-matches) counts as 0.
function exitCode(res: any, text?: string): number | null {
  if (typeof text === 'string') { const m = EXIT_TEXT.exec(text); if (m) return Number(m[1]) }  // tool.call: "Exit code N" lives in text
  if (typeof res === 'string') { const m = EXIT_TEXT.exec(res); return m ? Number(m[1]) : null }
  if (!res || typeof res !== 'object' || Array.isArray(res)) return null
  if (res.returnCodeInterpretation) return 0
  for (const k of ['exit_code', 'exitCode']) if (res[k] !== undefined && res[k] !== null) { const c = Number(res[k]); if (Number.isFinite(c)) return Math.trunc(c) }
  for (const k of ['error', 'content']) if (typeof res[k] === 'string') { const m = EXIT_TEXT.exec(res[k]); if (m) return Number(m[1]) }
  return null
}

// 'ok' | 'failed' | 'interrupted'. stderr alone never fails a step; a known Bash exit code decides (benign exit-1
// families are ok); otherwise isError / error / a denial does.
function stepStatus(tool: string, input: any, res: any, isError: boolean, denied: string | undefined, text?: string): 'ok' | 'failed' | 'interrupted' {
  if (res && typeof res === 'object' && res.interrupted === true) return 'interrupted'
  if (denied) return 'failed'
  if (tool === 'Bash') {
    const c = exitCode(res, isError ? text : undefined)
    if (c !== null) return c === 0 || (c === 1 && inTable(commandFamily(input?.command), BENIGN_EXIT1)) ? 'ok' : 'failed'
  }
  return isError || (res && typeof res === 'object' && !Array.isArray(res) && res.error) ? 'failed' : 'ok'
}

// The step's recovery key and whether an unrecovered failure of it fails the task.
function stepKey(tool: string, input: any): { key: string; dec: boolean } {
  if (tool === 'Bash') { const [, dec, k] = bashStep(input?.command); return { key: `Bash:${k}`, dec } }
  const path = input?.file_path || input?.notebook_path
  return { key: FILE_TOOLS.includes(tool) && path ? `file:${cleanName(String(path))}` : tool, dec: DECISIVE_TOOLS.includes(tool) || mcpWrites(tool) }
}

// success is False only for an unrecovered failed decisive step (a LATER ok step with the same key recovers it) or a
// run whose last step was interrupted. No tool data -> no success key at all (8.4.16: the server stores "unknown"). Records from before 8.1.3 (no key) count by tool name.
// aborted (internal, not in the trace): the run's LAST step was interrupted, so success is false. The mod sees aborts
// through turn.complete (isAborted / reason) and on purpose sends no trace for them (turn.ts); the classic chain sees none.
// 8.4.6 denied_steps: a permission denial is its own count, never a failed step (both rules); for success end-outcome-1 still weighs it as a failure.
// Every trajectory step carries a status: ok | failed | denied | interrupted, or unknown when no result was seen for that call; a missing
// status key means the trace was written by an older plugin. From the flags above only (no text rule); denied before interrupted (same
// order as the Python chain). unknown = `seen` unset (a synthetic step without a result); toolRec runs only after a
// result event, so an empty result is 'ok'.
export const recStatus = (t: ToolRec): 'ok' | 'failed' | 'interrupted' | 'denied' | 'unknown' =>
  !t.seen ? 'unknown' : t.denied ? 'denied' : t.intr ? 'interrupted' : t.failed ? 'failed' : 'ok'

// Full steps OFF: the closed form of one step, from its tool, status and full labels only (the Python replay strip is the twin:
// ace_trace_queue._off_step; shared cases tests/fixtures/off_form_cases.ts). action: 'Ran <program [subcommand]>' or 'Ran a command' (Bash, offCommand), the file label with the
// base name (Read / Edit / Write), a closed word (Grep, Glob, Agent / Task, TodoWrite, MultiEdit, NotebookEdit), 'Denied <tool>',
// else 'Called <tool>'. result: the status word, 'exit <n>' for a Bash exit code, '<n> lines' / '<n> files' where the summary
// counted. No command argument, pattern, brief or output text. Idempotent (an off-form step maps to itself).
const OFF_WORD: Record<string, string> = { Grep: 'Searched', Glob: 'Listed files', Agent: 'Spawned task', Task: 'Spawned task', TodoWrite: 'Updated todo list', MultiEdit: 'MultiEdit', NotebookEdit: 'NotebookEdit' }
// The off form's operation word for a Bash call comes from these CLOSED tables and from nothing else (the full form's family holds flag values,
// branch, file and script names): the first word's base name when it is a known program (exact, lower case), else 'a command'; a subcommand only
// for a program with a table, only the token right after the program (a flag there: no subcommand). Never a third token. A compound command
// (`cd x && git push`) is named by its FIRST word ('Ran cd'), never the later text. The Python replay has the same tables (ace_trace_queue.py
// _OFF_PROGRAMS / _OFF_SUBCOMMANDS; tests/test_off_form_closed.py checks they are equal). One line each: that test reads them as JSON.
export const OFF_PROGRAMS: string[] = ["awk", "aws", "az", "bash", "bun", "cargo", "cat", "cd", "chmod", "claude", "cmp", "cp", "curl", "cut", "date", "deno", "df", "diff", "docker", "du", "echo", "egrep", "export", "fgrep", "file", "find", "gcloud", "gh", "git", "go", "grep", "head", "jq", "kubectl", "ls", "make", "mkdir", "mv", "node", "npm", "npx", "perl", "pgrep", "pidof", "pip", "pip3", "pnpm", "popd", "printenv", "printf", "ps", "psql", "pushd", "pwd", "pytest", "python", "python3", "read", "rg", "rm", "rstest", "ruby", "scp", "sed", "set", "sh", "sleep", "sort", "sqlite3", "ssh", "stat", "tail", "tar", "terraform", "test", "tr", "tree", "true", "type", "uniq", "uv", "wc", "wget", "which", "yarn"]
export const OFF_SUBCOMMANDS: Record<string, string[]> = {"git": ["status", "add", "commit", "push", "pull", "fetch", "checkout", "switch", "merge", "rebase", "log", "diff", "show", "branch", "tag", "stash", "reset", "restore", "clone", "grep", "worktree", "cherry-pick", "revert", "remote"], "npm": ["install", "run", "test", "build", "ci", "publish", "add", "remove", "exec"], "pnpm": ["install", "run", "test", "build", "ci", "publish", "add", "remove", "exec"], "yarn": ["install", "run", "test", "build", "ci", "publish", "add", "remove", "exec"], "bun": ["install", "run", "test", "build", "ci", "publish", "add", "remove", "exec"], "cargo": ["build", "test", "run", "check", "clippy", "fmt"], "go": ["build", "test", "run", "mod", "vet"], "docker": ["build", "run", "compose", "push", "pull", "exec", "ps", "logs"], "kubectl": ["get", "apply", "delete", "describe", "logs", "exec"], "gh": ["pr", "issue", "repo", "run", "api", "release"], "claude": ["plugin"]}
export function offCommand(cmd: unknown): string {
  const w = String(cmd ?? '').trim().split(/\s+/)
  const prog = (w[0] ?? '').split('/').pop() ?? ''
  if (!OFF_PROGRAMS.includes(prog)) return 'a command'
  const sub = w[1]
  return sub && !sub.startsWith('-') && (OFF_SUBCOMMANDS[prog] ?? []).includes(sub) ? `${prog} ${sub}` : prog
}
export function offStep(tool: unknown, status: unknown, action: unknown, result: unknown): [string, string] {
  const t = typeof tool === 'string' && tool ? tool : 'unknown', a = typeof action === 'string' ? action : '', r = typeof result === 'string' ? result : ''
  const st = ['ok', 'failed', 'denied', 'interrupted'].includes(status as string) ? status as string : 'unknown'
  const act = st === 'denied' || a === `Denied ${t}` ? `Denied ${t}`
    : t === 'Bash' ? `Ran ${offCommand(a.includes(' :: ') ? a.slice(a.indexOf(' :: ') + 4) : a.startsWith('Ran ') ? a.slice(4) : '')}`  // the command part of the full label, or an off-form step again
    : t === 'Read' || t === 'Edit' || t === 'Write' ? (/^(Read|Edited|Wrote) /.test(a) ? a : t)
    : ownGet(OFF_WORD, t) ?? `Called ${t}`
  if (st !== 'ok' && st !== 'failed') return [act, st]
  const m = t === 'Bash' ? /^(?:(?:Error: )?Exit code |exit )(\d{1,3})(?!\d)/.exec(r)
    : st === 'ok' && t === 'Read' ? /^(?:Read )?(\d+) lines$/.exec(r) : st === 'ok' && (t === 'Grep' || t === 'Glob') ? /^(?:Found )?(\d+) files$/.exec(r) : null
  return [act, !m ? st : t === 'Bash' ? `exit ${m[1]}` : t === 'Read' ? `${m[1]} lines` : `${m[1]} files`]
}
// env off (toolRec full = false): the record's action / result hold the off form and no input / output is kept; the record still keeps `hay` (the redacted
// command, path and pattern text, local only, for the used check) and `key` (the recovery key), both deleted with the record at reap, never sent
const offRec = (r: ToolRec, full: boolean): ToolRec => { if (!full) [r.action, r.result] = offStep(r.tool, recStatus(r), r.action, r.result); return r }
export function taskOutcome(tools: ToolRec[], rule: typeof OUTCOME_RULES[number] = OUTCOME_RULE): { success?: boolean; failed_steps: number; denied_steps: number; aborted: boolean } {
  const st = tools.map(t => ({ s: t.intr ? 'interrupted' : t.denied ? 'denied' : t.failed ? 'failed' : 'ok', key: t.key ?? t.tool, dec: t.dec ?? DECISIVE_TOOLS.includes(t.tool) }))
  const aborted = st.length > 0 && st[st.length - 1]!.s === 'interrupted'
  let success: boolean | undefined = st.length ? !aborted : undefined
  st.forEach((x, i) => {
    if ((x.s === 'failed' || (x.s === 'denied' && rule === 'end-outcome-1')) && x.dec && !st.slice(i + 1).some(y => y.s === 'ok' && y.key === x.key)) success = false
  })
  return { ...(success === undefined ? {} : { success }), failed_steps: st.filter(x => x.s !== 'ok' && x.s !== 'denied').length, denied_steps: st.filter(x => x.s === 'denied').length, aborted }
}

// Round 5 F13: tool_input is an ALLOWLIST of the tool's own input keys (Claude Code's documented tool inputs); the tool.call
// event's own and request keys (tool, agentId, toolUseId, consent, requestMeta ...) never reach the trace.
const TOOL_INPUT_KEYS: Record<string, string[]> = {
  Bash: ['command', 'description', 'timeout', 'run_in_background'],
  Read: ['file_path', 'offset', 'limit', 'pages'],
  Write: ['file_path', 'content'],
  Edit: ['file_path', 'old_string', 'new_string', 'replace_all'],
  MultiEdit: ['file_path', 'edits'],
  NotebookEdit: ['notebook_path', 'cell_id', 'new_source', 'cell_type', 'edit_mode'],
  Glob: ['pattern', 'path'],
  Grep: ['pattern', 'path', 'glob', 'type', 'output_mode', '-i', '-n', '-A', '-B', '-C', 'context', 'multiline', 'head_limit', 'offset'],
  WebFetch: ['url', 'prompt'],
  WebSearch: ['query', 'allowed_domains', 'blocked_domains'],
  Agent: ['description', 'prompt', 'subagent_type', 'model', 'run_in_background', 'isolation', 'effort'],
  Task: ['description', 'prompt', 'subagent_type', 'model', 'run_in_background'],
  TodoWrite: ['todos'],
  Skill: ['skill', 'args'],
  SubagentHandback: ['message'],
}
// ponytail: MCP and unknown tools have no fixed schema, so their arguments pass minus the known event/request keys (a denylist
// fallback); a new metadata key Claude Code adds to the event would pass for them until it is listed here.
const EVENT_KEYS = new Set(['tool', 'agentId', 'agent_id', 'toolUseId', 'tool_use_id', 'consent', 'requestMeta', 'request_meta',
  'sessionId', 'session_id', 'toolName', 'tool_name', 'hookEventName', 'hook_event_name', 'permissionMode', 'permission_mode'])
const PATH_KEYS = ['file_path', 'notebook_path', 'path']
const stepInput = (tool: string, input: any) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return deepRedact(input ?? null)
  const allow = ownGet(TOOL_INPUT_KEYS, tool)
  const out = deepRedact(Object.fromEntries(Object.entries(input).filter(([k]) => allow ? allow.includes(k) : !EVENT_KEYS.has(k))))
  for (const k of PATH_KEYS) if (typeof input[k] === 'string' && out && typeof out === 'object' && k in out) out[k] = cleanName(input[k])  // C744: the same cleaned path as the action
  return out
}
// What the model saw: the result's text when there is one, else the structured result (resultView: named fields only); a denial is its message.
const hasText = (text?: string) => typeof text === 'string' && !!text
const stepOutput = (res: any, text?: string) => hasText(text) ? redactSafe(text!) : deepRedact(res ?? null)  // a denied call never gets here (toolRec)

// A result OBJECT: only these fields of it go into the step's tool_response (without text) and its result line, per tool, from Claude Code's
// result types. Left out on purpose: paths of temporary or persisted output files, ids of background work, diffs, the whole old file, the input
// repeated, internal flags and anything the host marks @internal (hiddenRunFailure among them). 'a.b' = field b of the object under a. A value passes
// when it is a string, number or boolean; REDUCE names the structured ones and the lists (file lists keep their strings / numbers / booleans). Connected tools (mcp__)
// and every tool without an entry: the fixed word NO_TEXT_RESULT, nothing of the object; an ARRAY result without text: the fixed word for every tool.
export const RESULT_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Bash: ['stdout', 'stderr', 'interrupted', 'returnCodeInterpretation', 'exit_code', 'exitCode', 'error'],
  ToolSearch: ['query', 'matches'],
  Read: ['type', 'file.filePath', 'file.content', 'file.numLines', 'file.startLine', 'file.totalLines'],
  Edit: ['filePath', 'replaceAll', 'userModified', 'staged', 'message'],
  Write: ['type', 'filePath', 'userModified', 'staged'],
  NotebookEdit: ['notebook_path', 'cell_id', 'cell_type', 'edit_mode', 'error'],
  Grep: ['mode', 'filenames', 'files', 'numFiles', 'content', 'numLines'],
  Glob: ['filenames', 'files', 'numFiles', 'truncated'],
  WebFetch: ['url', 'code', 'codeText', 'result'],
  WebSearch: ['query', 'results'],
  Agent: ['status', 'content'],
  Task: ['status', 'content'],
}
export const NO_TEXT_RESULT = '[no text result]'
const own = (o: any, k: string) => !!o && typeof o === 'object' && !Array.isArray(o) && Object.prototype.hasOwnProperty.call(o, k)
const scalar = (v: any) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
const plain = (v: any) => scalar(v) ? v : undefined
const scalarList = (v: any) => scalar(v) ? v : Array.isArray(v) ? v.filter(scalar) : undefined  // a field the host types as a list
const strs = (o: any, ks: string[]) => Object.fromEntries(ks.filter(k => own(o, k) && typeof o[k] === 'string').map(k => [k, o[k]]))
const textBlocks = (v: any) => typeof v === 'string' ? v : Array.isArray(v) ? v.filter(b => own(b, 'type') && b.type === 'text' && typeof b.text === 'string').map(b => b.text) : undefined
const REDUCE: Readonly<Record<string, (v: any) => any>> = {
  'Agent.content': textBlocks, 'Task.content': textBlocks,  // the report's text blocks' texts (no image, no other key)
  'WebSearch.results': v => Array.isArray(v) ? v.flatMap((r: any): any[] => typeof r === 'string' ? [r] : own(r, 'content') && Array.isArray(r.content) ? [{ content: r.content.filter((h: any) => own(h, 'title') || own(h, 'url')).map((h: any) => strs(h, ['title', 'url'])) }] : []) : undefined,
  'ToolSearch.matches': v => Array.isArray(v) ? v.filter(m => typeof m === 'string') : undefined,
  'Grep.filenames': scalarList, 'Grep.files': scalarList, 'Glob.filenames': scalarList, 'Glob.files': scalarList,
}
// both views walk the ORIGINAL object's own keys in their order and keep the allowed ones, so a view written out is the released text minus the
// dropped keys
function tableView(tool: string, res: any, allow: readonly string[]): any {
  const out: any = {}
  for (const k of Object.keys(res)) {
    const subs = allow.filter(f => f.startsWith(k + '.')).map(f => f.slice(k.length + 1))
    if (subs.length) {
      const o = res[k]
      if (!o || typeof o !== 'object' || Array.isArray(o)) continue
      const n: any = {}
      for (const sk of Object.keys(o)) if (subs.includes(sk) && scalar(o[sk])) n[sk] = o[sk]
      if (Object.keys(n).length) out[k] = n
    } else if (allow.includes(k)) {
      const v = (ownGet(REDUCE, `${tool}.${k}`) ?? plain)(res[k])
      if (v !== undefined) out[k] = v
    }
  }
  return out
}
// tool_response without text: a tool in the table = its named fields; outside the table, and any array = the fixed word; strings and null as released
export function resultView(tool: string, res: any): any {
  if (Array.isArray(res)) return NO_TEXT_RESULT
  if (!res || typeof res !== 'object') return res
  const allow = ownGet(RESULT_FIELDS, tool)
  return allow ? tableView(tool, res, allow) : NO_TEXT_RESULT
}
// the line view: the table's fields plus, for EVERY tool, the fields the released line and status read (summarizeResult / exitCode), in the
// object's own order: strings and null; numbers and booleans for error, stderr, stdout, exit codes and interrupted; an error / stderr that is a
// plain object = the literal "[object Object]" (what the released line wrote, never the object), a list = the fixed word (it could carry paths)
const STATUS_FIELDS = ['error', 'stderr', 'stdout', 'content', 'exit_code', 'exitCode', 'returnCodeInterpretation', 'interrupted']
const SCALAR_STATUS = ['error', 'stderr', 'stdout', 'exit_code', 'exitCode', 'interrupted']
const DROP = Symbol('drop')
function statusValue(k: string, v: any): any {
  if (v === null || typeof v === 'string') return v
  if (SCALAR_STATUS.includes(k) && (typeof v === 'number' || typeof v === 'boolean')) return v
  if (k === 'error' || k === 'stderr') return Array.isArray(v) ? NO_TEXT_RESULT : typeof v === 'object' ? '[object Object]' : DROP
  return DROP
}
function lineView(tool: string, res: any): any {
  const allow = ownGet(RESULT_FIELDS, tool), tv = allow ? tableView(tool, res, allow) : {}, out: any = {}
  for (const k of Object.keys(res)) {
    if (STATUS_FIELDS.includes(k)) { const v = statusValue(k, res[k]); if (v !== DROP) { out[k] = v; continue } }
    if (own(tv, k)) out[k] = tv[k]
  }
  return out
}
// The step's result line. As released for strings, null, a denial and an error with text. An object: the released branches read the line view; an
// ok step's written-out-object branch gives the text's beginning, else the view written out (outside the table: the fixed
// word). An error without text, object or array: "Error: " + the view written out, or the fixed word. An array, ok: the text or the fixed word.
function stepLine(tool: string, res: any, isError: boolean, denied: string | undefined, text: string | undefined, ok: boolean): string {
  if (denied || !res || typeof res !== 'object') return summarizeResult(tool, res, isError, denied, text)
  if (isError) {
    const lv = Array.isArray(res) ? {} : lineView(tool, res)
    return summarizeResult(tool, Object.keys(lv).length ? lv : NO_TEXT_RESULT, true, undefined, text)  // with text: the text, as released
  }
  if (Array.isArray(res)) return hasText(text) ? summarizeResult(tool, text) : NO_TEXT_RESULT
  // an ok step: every own branch of the released line (Stderr, Success, Read N lines, …) on the line view, any tool; only the written-out-object
  // branch gives the text's beginning, else the view written out (a tool in the table) or the fixed word (outside it)
  const fb = !ok ? undefined : hasText(text) ? redactSafe(text!) : ownGet(RESULT_FIELDS, tool) ? undefined : NO_TEXT_RESULT
  return summarizeResult(tool, lineView(tool, res), false, undefined, undefined, fb)
}

// The host's own mark (Claude Code's Bash result object, hiddenRunFailure?: "tests" | "other"): the HOST's reading of the printed text of a test run, a
// build, a type check or a linter that reports a failure while the exit code can be another program's (after a pipe). It covers those four kinds only,
// it is internal to the host (it may vanish or change with a host update) and older hosts (2.1.311, the floor) do not have it. The plugin reads no
// words of the output itself: it passes on exactly the host's two values, on an ok Bash step only (a failed, refused or interrupted step: none), and
// the mark never changes the step's status, the failed / denied counts or the outcome. Any other value, type or shape: no mark.
const HOST_MARK = 'hiddenRunFailure'
export function hiddenFailure(tool: string, rec: ToolRec, res: any): 'tests' | 'other' | undefined {
  if (tool !== 'Bash' || rec.failed || rec.denied || rec.intr || !res || typeof res !== 'object' || Array.isArray(res)) return undefined
  const v = Object.getOwnPropertyDescriptor(res, HOST_MARK)?.value  // an own data property only: a getter, an inherited or a nested one is no mark
  return v === 'tests' || v === 'other' ? v : undefined
}
// the local log's task end rows: how many steps carried each mark, word or not; absent when none
export function hiddenCounts(recs: { hf?: string }[]): { hidden?: { tests: number; other: number } } {
  const tests = recs.filter(r => r.hf === 'tests').length, other = recs.filter(r => r.hf === 'other').length
  return tests || other ? { hidden: { tests, other } } : {}
}

// text: the tool.call result's text (a failed Bash call's "Exit code N" first line lives only there).
// by: who refused the call (lib/refused.ts), passed only while the server announces refused_by: the step is then denied (not failed) and carries
// refused_by; the text it keeps is the caller's choice (denied set: none; else the redacted command and reason, as any failed step)
export function toolRec(tool: string, input: any, res: any, isError: boolean, denied: string | undefined, t0: number, t1: number, text?: string, full = true, by?: string): ToolRec {
  const status = stepStatus(tool, input, res, isError, denied, text)  // the status reads the host's object as handed over; the step's text only its named fields
  const line = stepLine(tool, res, isError, denied, text, status === 'ok')
  // round 5 C1: a DENIED call (the user or a policy refused it) sends nothing of its input: no tool_input / tool_response, the
  // action names the tool only, no local haystack (ace_permission_denied.py: never ship the payload of a denied call)
  if (denied) return offRec({ tool, action: `Denied ${tool}`, result: line, failed: false, denied: true, seen: true, start_ms: t0, end_ms: t1, ...stepKey(tool, input), ...(by ? { refused_by: by } : {}) }, full)
  const rec: ToolRec = { tool, action: summarizeAction(tool, input), result: line, failed: status !== 'ok', seen: true,
    start_ms: t0, end_ms: t1, ...stepKey(tool, input), ...(full ? { input: stepInput(tool, input), output: stepOutput(resultView(tool, res), text) } : {}) }  // round 8 I4: off = no payload work
  if (status === 'interrupted') rec.intr = true
  if (by) { rec.denied = true; rec.failed = false; rec.refused_by = by }
  const hay = cpSlice(toolHaystack([input]), 2000)
  if (hay) rec.hay = hay
  return offRec(rec, full)
}

// ---------- ace_after_task + trace_truncate ----------

// Full steps (no per-step cut, no step-count cap; the server sets its own budgets). ONE hard safety cap against MiB monsters,
// in pyDumps bytes (ensure_ascii: chars = bytes): env ACE_TRACE_HARD_CAP_BYTES, default 4 MiB (under ace_trace_queue MAX_FILE 5 MiB).
export const TRACE_HARD_CAP_BYTES = 4 * 1024 * 1024
// opt-out: env ACE_TRACE_FULL_STEPS 0/false/off/no (any case, lib/switches.ts), or the server's full_steps:false (io/state.ts
// fullStepsEnabled); default on. Off = the 8.3.0 trace (legacyTruncate: 50 steps + failed ones, task 2000, summary 2000/4000).
export const fullStepsOn = (env: string | undefined): boolean => !switchOff(env)  // round 5 C4: 0 / false / off / no
// round 8 I3: never above the trace queue's MAX_FILE (5 MiB, ace_trace_queue.py) minus room for the entry: a queued trace is never too_large
export const TRACE_HARD_CAP_MAX = 5 * 1024 * 1024 - 256 * 1024
export const hardCapBytes = (env: string | undefined): number => {
  const n = env === undefined || env.trim() === '' ? NaN : Number(env)
  return Math.min(Number.isInteger(n) && n > 0 ? n : TRACE_HARD_CAP_BYTES, TRACE_HARD_CAP_MAX)
}
// task (user request) and result.summary (closing answer or SubagentHandback report): complete, redacted first; ONE hard cap in
// code points, env ACE_TEXT_HARD_CAP_CHARS: over it the head is kept and '<truncated: N chars>' appended (same in ace_after_task.py).
export const TEXT_HARD_CAP_CHARS = 200_000
export const textCapChars = (env: string | undefined): number => {
  const n = env === undefined || env.trim() === '' ? NaN : Number(env)
  return Number.isInteger(n) && n > 0 ? n : TEXT_HARD_CAP_CHARS
}
export type TextCapHit = { field: 'task' | 'summary'; chars_before: number; chars_after: number }
export function capText(field: 'task' | 'summary', text: string, max: number, hits: TextCapHit[]): string {
  const n = [...text].length
  if (n <= max) return text
  const out = cpSlice(text, max) + `<truncated: ${n} chars>`
  hits.push({ field, chars_before: n, chars_after: [...out].length })
  return out
}
// the stored task text in the trace. A message with a paste tag was shaped on write (lib/state.ts) and is only cut here, by lib/paste.ts (never through a
// tag); any other is redacted and cut as before
function taskText(prompt: string, fullSteps: boolean | undefined, textCap: number, hits: TextCapHit[]): string {
  const max = fullSteps === false ? 2000 : textCap
  const x = shapeTask(prompt, max, prompt)
  if (!x) return fullSteps === false ? cpSlice(redactSafe(prompt), max) : capText('task', redactSafe(prompt), max, hits)
  if (!x.truncated || fullSteps === false) return x.text
  const before = [...x.text].length + x.truncated_chars, out = x.text + `<truncated: ${before} chars>`
  hits.push({ field: 'task', chars_before: before, chars_after: [...out].length })
  return out
}
const shrink = (s: string, max: number, what: string) => s.length > max ? `<truncated: ${s.length} bytes — ${what}>` : s
// a step's action / result: the off form when full steps are off (a record built with full steps on is mapped here)
const stepLabels = (t: ToolRec, fullSteps: boolean | undefined) => { const [action, result] = fullSteps === false ? offStep(t.tool, recStatus(t), t.action, t.result) : [t.action, t.result]; return { action, result } }
// The 8.3.0 truncate_trace, word for word (ACE_TRACE_FULL_STEPS off only): last 50 steps + every failed one, then task / summary at 2 MiB.
// the status too: the off-form result of a failed or denied step is a closed word ('exit 2', 'denied') the old text test misses
const legacyStepFailed = (st: any) => st.status === 'failed' || st.status === 'denied' || (typeof st.result === 'string' && /error|failed/i.test(st.result))
function legacyTruncate(trace: any): any {
  let truncated = false
  const tr: any[] = trace.trajectory
  if (tr.length > 50) {
    const keep = tr.map((_, i) => i).filter(i => i >= tr.length - 50 || legacyStepFailed(tr[i]))
    trace.trajectory = [{ _truncation_marker: true, original_length: tr.length, kept: keep.length, kept_indices: keep }, ...keep.map(i => tr[i])]
    truncated = true
  }
  if (pyDumps(trace).length > 2_097_152) {
    trace.task = shrink(trace.task, 2048, 'task')
    if (typeof trace.result.summary === 'string') trace.result.summary = shrink(trace.result.summary, 4096, 'summary')
    truncated = true
  }
  if (truncated) trace.metadata = { ...(trace.metadata ?? {}), trace_truncated: true }
  return trace
}
export type CapHit = { bytes_before: number; bytes_after: number; steps: number }

// Over the cap: 1. the longest step payloads (tool_response / tool_input) become '<truncated: N bytes>', longest first;
// 2. then the OLDEST steps that did not fail are dropped (failed steps always stay); 3. last resort task/summary.
// A `_truncation_marker` (counters) leads the trajectory and metadata.trace_truncated is set. undefined = under the cap.
export function capTrace(trace: any, failed: boolean[], cap: number): CapHit | undefined {
  let size = pyDumps(trace).length
  if (size <= cap) return undefined
  const before = size, tr: any[] = trace.trajectory, n = tr.length
  const pay: [number, string, number][] = []
  tr.forEach((st, i) => { for (const f of ['tool_response', 'tool_input']) if (st[f] !== undefined) pay.push([i, f, pyDumps(st[f]).length]) })
  pay.sort((a, b) => b[2] - a[2] || a[0] - b[0])
  let outputs = 0
  for (const [i, f, len] of pay) {
    if (size <= cap) break
    const m = `<truncated: ${len} bytes>`
    if (pyDumps(m).length >= len) continue
    tr[i][f] = m; size -= len - pyDumps(m).length; outputs++
  }
  const keep = tr.map(() => true)
  const build = () => {
    const k = tr.map((_, i) => i).filter(i => keep[i])
    trace.trajectory = [{ _truncation_marker: true, original_length: n, kept: k.length, kept_indices: k, outputs_truncated: outputs, steps_dropped: n - k.length }, ...k.map(i => tr[i])]
    trace.metadata = { ...(trace.metadata ?? {}), trace_truncated: true }
    return pyDumps(trace).length
  }
  size = build()
  // ponytail: one exact re-measure per dropped step only near the cap; the estimate (step bytes + ', ') does the bulk
  for (let i = 0; i < n && size > cap; i++) {
    if (failed[i]) continue
    keep[i] = false
    size -= pyDumps(tr[i]).length + 2
    if (size <= cap + 64) size = build()
  }
  size = build()
  if (size > cap) {
    trace.task = shrink(trace.task, 2048, 'task')
    if (typeof trace.result.summary === 'string') trace.result.summary = shrink(trace.result.summary, 4096, 'summary')
    size = pyDumps(trace).length
  }
  // 8.4.12: still over the cap: the OLDEST shown_by_retrieval entries go (never the newest), counted in shown_by_retrieval_dropped
  const sb: any[] | undefined = trace.shown_by_retrieval
  if (size > cap && sb?.length) {
    let dropped = 0
    size += 40  // the shown_by_retrieval_dropped key
    while (sb.length && size > cap) { size -= pyDumps(sb.shift()).length + 2; dropped++ }
    if (!sb.length) delete trace.shown_by_retrieval
    trace.shown_by_retrieval_dropped = dropped
    size = pyDumps(trace).length
  }
  return { bytes_before: before, bytes_after: size, steps: n }
}

// Round 5 F8: the running in-memory budget of the tool records (io/state.ts recordTool, 2 x the hard cap). Over it, the longest
// record payloads (input / output) become '<truncated: N bytes>', longest first (capTrace's order); records are never dropped,
// so the outcome and the step count stay. Mutates recs; bytes = the JSON size of all records. Pure.
// ponytail: summaries alone are never trimmed (~200 B a step); a task needs > 40k steps to exceed 8 MiB that way.
// Round 8 W3: UTF-8 byte length without allocating (the record file is read as bytes, 4 MiB max)
export function utf8Len(s: string): number {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) { n += 4; i++ }  // a surrogate pair = one 4-byte code point
    else n += 3
  }
  return n
}
export type BudgetHit = { bytes_before: number; bytes_after: number; records: number; outputs_truncated: number; hay_dropped: number }
export function trimPayloads(recs: ToolRec[], budget: number, bytes: number): BudgetHit {
  const before = bytes, pay: [number, 'input' | 'output', number][] = []
  recs.forEach((r: any, i) => { for (const f of ['input', 'output'] as const) if (r[f] !== undefined) pay.push([i, f, utf8Len(JSON.stringify(r[f]))]) })
  pay.sort((a, b) => b[2] - a[2] || a[0] - b[0])
  let outputs = 0
  for (const [i, f, len] of pay) {
    if (bytes <= budget) break
    const m = `<truncated: ${len} bytes>`
    if (m.length + 2 >= len) continue
    ;(recs[i] as any)[f] = m; bytes -= len - (m.length + 2); outputs++
  }
  // round 9 N5: then the local hay (used check only) of the OLDEST records
  let hay = 0
  for (const r of recs as any[]) {
    if (bytes <= budget) break
    if (typeof r.hay !== 'string') continue
    bytes -= utf8Len(JSON.stringify(r.hay)) + 7  // ,"hay":
    delete r.hay; hay++
  }
  return { bytes_before: before, bytes_after: bytes, records: recs.length, outputs_truncated: outputs, hay_dropped: hay }
}

const EVIDENCE_SOURCE = { none: 'none', model: 'self_eval', tokens: 'token', both: 'both' } as const
export function buildTrace(a: {
  userPrompt: string; tools: ToolRec[]; answer: string; playbookUsed: string[]; agentType: string; tsid?: string; agentId?: string
  parentTaskId?: string; retrievalId?: string; appliedLogIds: number[]; shownSearches?: unknown; renderVariant?: string; renderControlPct?: number; git?: any
  conversationId?: string
  voteScopeOn?: boolean  // 8.4.5: the server advertised vote_scope: evidenced votes carry the marker too
  downvote?: number[]  // the previous main task's evidenced ids after a user rejection
  downvoteDetect?: { vote_scope?: unknown; detect_source?: unknown; model_conf?: unknown; unresolved?: unknown; target_retrieval_id?: unknown }  // 8.3.0: how the rejection was found (read from the pending file; validated here)
  upvote?: number[]; upvoteDetect?: { vote_scope?: unknown; detect_source?: unknown; model_conf?: unknown; unresolved?: unknown; target_retrieval_id?: unknown }  // the previous main task's evidenced ids after a user approval
  textCap?: number  // task + summary hard cap in chars (textCapChars(env ACE_TEXT_HARD_CAP_CHARS)), default TEXT_HARD_CAP_CHARS
  pluginVersion?: string  // 8.1.4: the manifest x.y.z (the version in X-ACE-Client)
  taskOrigin?: string  // 8.4.7: this task's own origin kind (peer, coordinator...) when a machine turn: a per-trace field, `interactive` stays the conversation's
  interactive?: boolean; promptOrigin?: string; humanPromptCount?: number  // 8.2.2: conversation origin, each only when known
  forkOf?: string  // a fork's parent retrieval_id (ACE_FORK_RETRIEVAL_ID=1): top-level fork_of, so the server books it once
  legacySummaryCap?: number  // fullSteps false: the 8.3.0 summary cap (2000; 4000 for a SubagentHandback report)
  fullSteps?: boolean  // false = full steps off: the closed off form of every step (offStep), no tool_input / tool_response
  hardCap?: number  // full steps: the hard byte cap (hardCapBytes(env ACE_TRACE_HARD_CAP_BYTES)), default TRACE_HARD_CAP_BYTES
  followup?: unknown  // 8.4.3: the pending follow-up taken at this main learn (io/state.ts takeFollowup)
  partialDeferred?: boolean  // 8.4.21: a deferred task learned before its notification: partial_deferred true, the outcome stays UNKNOWN (no result.success)
  doubleBookedWith?: string  // 8.4.21: this task's text already travelled in the partial trace of that task (user_messages_double_booked_with)
  userMessagesOmitted?: number  // 8.4.21: entries the bounded queue dropped before this trace (added to user_messages_omitted)
  taskAnswerEnd?: unknown  // 8.4.22: the last visible answer paragraph before the task's prompt (state task_answer_end); the gates were checked by the caller
  userMessages?: unknown  // 8.4.21: the delivered mid-turn texts of this MAIN task, chronological (io/usermsg.ts); the gates were checked by the caller
  outcomeRule?: typeof OUTCOME_RULES[number]  // the rule the verdict and the stamp follow (default: the live one)
  modHealth?: object  // io/health.ts healthMeta: counts only, present only when a counter is > 0
  staleCheck?: object  // lib/stale.ts: counts and lesson ids only, present only when lessons were injected
  evidenceSource?: 'both' | 'model' | 'tokens' | 'none'  // turn.ts dispatch: where the used ids came from (H1 Haiku / H2 tokens)
  continuationOf?: { task_session_id: string; seq: number }  // wake continuation: the original task id (tsid is then the trace's own fresh id), top-level continuation_of
}) {
  const rule = a.outcomeRule ?? OUTCOME_RULE
  const outcome = taskOutcome(a.tools, rule)
  const { failed_steps, denied_steps } = outcome
  const success = a.partialDeferred ? undefined : outcome.success  // 8.4.21: unknown stays unknown, never invented  // 8.1.3: end outcome + informational count; 8.4.6: denials apart
  const textCaps: TextCapHit[] = []
  const trace: any = {
    task: `User request: ${taskText(a.userPrompt, a.fullSteps, a.textCap ?? TEXT_HARD_CAP_CHARS, textCaps)}`,
    trajectory: a.tools.map((t, k) => ({ step: k + 1, tool: t.tool, ...stepLabels(t, a.fullSteps), status: recStatus(t), ...(t.refused_by ? { refused_by: t.refused_by } : {}), ...(t.hidden_failure ? { hidden_failure: t.hidden_failure } : {}), start_ms: t.start_ms, end_ms: t.end_ms, duration_ms: t.end_ms - t.start_ms,
      ...(a.fullSteps !== false && t.input !== undefined ? { tool_input: t.input } : {}), ...(a.fullSteps !== false && t.output !== undefined ? { tool_response: t.output } : {}) })),
    result: { ...(success === undefined ? {} : { success }), failed_steps, ...(denied_steps ? { denied_steps } : {}), output: `Executed ${a.tools.length} tool calls`, summary: null as string | null,
      plugin_version: a.pluginVersion ?? '0.0.0', outcome_rule: rule },  // 8.1.4: inside result (the server keeps result)
    playbook_used: a.playbookUsed,
    agent_type: a.agentType,
    chain: 'mod',  // round 4: which chain built the trace ('mod' | 'python', ace_after_task.py), never omitted
  }
  if (a.tsid) trace.session_id = a.tsid
  if (a.continuationOf) trace.continuation_of = { task_session_id: a.continuationOf.task_session_id, seq: a.continuationOf.seq }
  if (a.renderVariant) { trace.render_variant = a.renderVariant; trace.render_control_pct = a.renderControlPct ?? 0 } // §31: only when known; 8.2.1: which chain rendered
  if (a.conversationId) trace.conversation_id = a.conversationId.slice(0, 512) // §31: the stable CC session id
  if (a.interactive !== undefined) trace.interactive = a.interactive  // 8.2.2: session.start isInteractive, never defaulted
  if (a.promptOrigin !== undefined) trace.prompt_origin = a.promptOrigin.slice(0, 64)  // the first prompt's origin.kind
  if (a.humanPromptCount !== undefined) trace.human_prompt_count = a.humanPromptCount  // composer + bridge; a lower bound
  if (a.taskOrigin) trace.task_origin = a.taskOrigin
  if (a.modHealth) trace.metadata = { ...(trace.metadata ?? {}), mod_health: a.modHealth }
  if (a.staleCheck) trace.metadata = { ...(trace.metadata ?? {}), stale_check: a.staleCheck }
  if (a.agentId) trace.agent_id = a.agentId
  if (a.parentTaskId) trace.parent_agent_id = a.parentTaskId // §16 P3: server field name (local state keeps parent_task_id)
  if (a.retrievalId) trace.retrieval_id = a.retrievalId
  if (a.forkOf) trace.fork_of = { parent_retrieval_id: a.forkOf }
  trace.applied_log_ids = a.appliedLogIds // server contract: [] when nothing was used, never omitted
  const sbr = shownByRetrieval(a.shownSearches)  // 8.4.12: per search, what IT showed (playbook_used stays the union); omitted when nothing was shown
  if (sbr.length) trace.shown_by_retrieval = sbr
  if (a.appliedLogIds.length > APPLIED_LOG_IDS_CAP && !coveredBy(a.appliedLogIds, shownUnion(sbr))) trace.applied_log_ids = a.appliedLogIds.slice(0, APPLIED_LOG_IDS_CAP)  // the lift needs shown entries that cover every applied id
  // 8.4.1: why applied_log_ids is what it is, never omitted; the control arm (0 injected) wins over the evidence
  trace.evidence_source = a.renderVariant === 'control' ? 'control_arm' : EVIDENCE_SOURCE[a.evidenceSource ?? 'none']
  const upDetect = feedbackDetect(a.upvoteDetect)  // ui (a hand vote); an upvote by typed words no longer exists
  if (a.downvote?.length) trace.feedback = idsFeedback('downvote', a.downvote, a.downvoteDetect, feedbackDetect(a.downvoteDetect), a.voteScopeOn)  // never retrieval_id, never text
  // 8.4.3 unresolved (feedback_unresolved): no applied_log_ids and no retrieval_id in the feedback; the target only as a UUID
  else if (a.downvote && a.downvoteDetect?.unresolved === true && isUuid(a.downvoteDetect.target_retrieval_id)) trace.feedback = { kind: 'downvote', ...unresolvedPart(a.downvoteDetect), detect_label: 'reject', ...feedbackDetect(a.downvoteDetect) }
  else if (a.upvote?.length) trace.feedback = idsFeedback('upvote', a.upvote, a.upvoteDetect, upDetect, a.voteScopeOn)  // up and down exclude each other
  else if (a.upvote && a.upvoteDetect?.unresolved === true && isUuid(a.upvoteDetect.target_retrieval_id)) trace.feedback = { kind: 'upvote', ...unresolvedPart(a.upvoteDetect), ...upDetect }
  const fu = followupField(a.followup)  // 8.4.3: only a contract-valid follow-up (server-side judging)
  if (fu) trace[FOLLOWUP_KEY] = fu
  if (a.partialDeferred) trace.partial_deferred = true
  if (a.doubleBookedWith) trace.user_messages_double_booked_with = a.doubleBookedWith
  Object.assign(trace, userMessagesField(a.userMessages))
  const tae = a.taskAnswerEnd  // 8.4.22: its own field, outside the user_messages total: it never pushes out one of his texts
  if (typeof tae === 'string' && tae.trim() && [...tae].length <= ANSWER_END_MAX) trace.task_answer_end = tae
  if (a.userMessagesOmitted) trace.user_messages_omitted = (trace.user_messages_omitted ?? 0) + a.userMessagesOmitted  // 8.4.21: nothing when absent or empty
  // server "144": GitContext.commit_hash is REQUIRED (git {} / {session_commits: []} / null hash = 422, the whole trace lost): no hash, no git key
  if (typeof a.git?.commit_hash === 'string' && a.git.commit_hash) trace.git = a.git
  if (a.answer) trace.result.summary = a.fullSteps === false ? cpSlice(redactSafe(a.answer), a.legacySummaryCap ?? 2000)
    : capText('summary', redactSafe(a.answer), a.textCap ?? TEXT_HARD_CAP_CHARS, textCaps)  // the WHOLE answer / report
  // round 5 C4: off = the complete 8.3.0 behaviour (summaries, 2000 / 4000 text caps, trace_truncate's 50-step rule and 2 MiB fallback)
  if (a.fullSteps === false) return { trace: legacyTruncate(trace), success, failed_steps, cap: undefined, textCaps }
  const cap = capTrace(trace, a.tools.map(t => t.failed), a.hardCap ?? TRACE_HARD_CAP_BYTES)
  // entries dropped by the hard cap: the applied ids the remaining ones no longer cover fall back to the cap
  if (trace.shown_by_retrieval_dropped && trace.applied_log_ids.length > APPLIED_LOG_IDS_CAP && !coveredBy(trace.applied_log_ids, shownUnion(trace.shown_by_retrieval ?? []))) trace.applied_log_ids = trace.applied_log_ids.slice(0, APPLIED_LOG_IDS_CAP)
  return { trace, success, failed_steps, cap, textCaps }
}

// 8.4.3 trace.followup, locked server contract v1 (followup_judging): THE one place for its names. The server drops a followup with an
// empty or > 640 code point text, a non-UUID target; so do we (nothing is sent). ts is ISO-8601 UTC with a trailing Z.
export const FOLLOWUP_KEY = 'followup', FOLLOWUP_TEXT_MAX = 640
export type Followup = { text: string; target_retrieval_id: string; applied_log_ids: number[]; ts: string }
const unresolvedPart = (d: { target_retrieval_id?: unknown }) => ({ unresolved: true, ...(isUuid(d.target_retrieval_id) ? { target_retrieval_id: d.target_retrieval_id } : {}) })
export const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
const ISO_Z = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/
export function followupField(d: any): Followup | undefined {
  const text = d?.text, ids = d?.applied_log_ids
  if (typeof text !== 'string' || !text.trim() || [...text].length > FOLLOWUP_TEXT_MAX) return undefined
  if (!isUuid(d.target_retrieval_id) || !Array.isArray(ids) || !ids.every(Number.isInteger) || typeof d.ts !== 'string' || !ISO_Z.test(d.ts)) return undefined
  return { text, target_retrieval_id: d.target_retrieval_id, applied_log_ids: ids, ts: d.ts }
}
// 8.4.21 C515 trace.user_messages: text a human typed into the RUNNING turn, delivered into it (io/usermsg.ts has the proof of delivery).
// [{after_step: the step at DELIVERY, text: redacted, pasted blocks replaced by a marker, then cut to 8,000 code points, truncated, ts: typing time ISO-8601 UTC,
//   pasted_chars?: how many pasted characters the markers replaced, pasted_prose_chars?: pasted blocks that read as his own sentences and were KEPT, truncated_chars?: how many own characters the cut removed}], top level, main traces only.
// Limits (8,000 per text, 10 entries, 24,000 in total) replace the first draft's 2,000 / 8,000: real typed texts reach 5,662 (plugin) and 7,142 (server) chars.
// At most 10 entries and 24,000 code points in total, the NEWEST kept; what the caps (or the contract) leave out is counted in user_messages_omitted (entries)
// and user_messages_omitted_chars, never silently. Absent when empty. capTrace never touches it (at most about 100 KB).
export const USER_MESSAGES_KEY = 'user_messages', USER_MESSAGE_TEXT_MAX = 8000, USER_MESSAGES_MAX = 10, USER_MESSAGES_TOTAL_MAX = 24000
// where an entry came from; absent = typed into this task's own running turn
export const USER_MESSAGE_SOURCES = ['follow_up_that_dropped_the_deferral', 'own_turn_unlearned', 'midturn_undelivered'] as const
export const ANSWER_END_MAX = 1000, USER_MESSAGE_KINDS = ['note'] as const
export type UserMessage = { after_step?: number; position_unknown?: true; kind?: typeof USER_MESSAGE_KINDS[number]; answer_end?: string; turn_id?: string; text: string; truncated: boolean; ts: string; source?: typeof USER_MESSAGE_SOURCES[number]; pasted_chars?: number; pasted_prose_chars?: number; truncated_chars?: number }
export function userMessagesField(d: unknown): { user_messages?: UserMessage[]; user_messages_omitted?: number; user_messages_omitted_chars?: number } {
  const list = Array.isArray(d) ? d : []
  const ok: UserMessage[] = []
  const nat = (v: unknown) => v === undefined || (Number.isInteger(v) && (v as number) >= 0)
  for (const x of list) {
    const text = (x as any)?.text
    const placed = x?.position_unknown === true ? x.after_step === undefined : x?.position_unknown === undefined && Number.isInteger(x?.after_step) && x.after_step >= 0
    const end = x?.answer_end
    if (placed && typeof text === 'string' && text.trim() && [...text].length <= USER_MESSAGE_TEXT_MAX
      && typeof x.truncated === 'boolean' && typeof x.ts === 'string' && ISO_Z.test(x.ts) && (x.source === undefined || (USER_MESSAGE_SOURCES as readonly string[]).includes(x.source))
      && (x.kind === undefined || (USER_MESSAGE_KINDS as readonly string[]).includes(x.kind)) && (end === undefined || (typeof end === 'string' && end.trim() && [...end].length <= ANSWER_END_MAX))
      && (x.turn_id === undefined || (typeof x.turn_id === 'string' && x.turn_id && x.turn_id.length <= 64))
      && nat(x.pasted_chars) && nat(x.pasted_prose_chars) && nat(x.truncated_chars)) {
      const m: any = { text, truncated: x.truncated, ts: x.ts }
      for (const k of ['after_step', 'position_unknown', 'source', 'kind', 'answer_end', 'turn_id', 'pasted_chars', 'pasted_prose_chars', 'truncated_chars']) if (x[k]) m[k] = x[k]
      if (x.after_step === 0) m.after_step = 0
      ok.push(m)
    }
  }
  // 8.4.22: the texts alone decide which entries stay (newest first); over the total, answer_end goes first (oldest first), never one of his texts
  const len = (t?: string) => t ? [...t].length : 0
  const kept: UserMessage[] = []
  let total = 0
  for (let i = ok.length - 1; i >= 0; i--) {
    const n = len(ok[i]!.text)
    if (kept.length >= USER_MESSAGES_MAX || total + n > USER_MESSAGES_TOTAL_MAX) break
    kept.unshift(ok[i]!); total += n
  }
  total += kept.reduce((n, m) => n + len(m.answer_end), 0)
  let chars = ok.slice(0, ok.length - kept.length).reduce((n, m) => n + len(m.text) + len(m.answer_end), 0)
  for (const m of kept) {
    if (total <= USER_MESSAGES_TOTAL_MAX) break
    if (m.answer_end) { total -= len(m.answer_end); chars += len(m.answer_end); delete m.answer_end }
  }
  const omitted = list.length - kept.length
  return { ...(kept.length ? { [USER_MESSAGES_KEY]: kept } : {}), ...(omitted ? { user_messages_omitted: omitted } : {}), ...(chars ? { user_messages_omitted_chars: chars } : {}) }
}
// 8.4.5 the ONE place a feedback WITH ids is built. `vote_scope` ('shown' = the injected set of an explicit vote, 'evidenced') travels in the
// pending vote file to here: 'shown' always goes, 'evidenced' only when the server advertised vote_scope (scopeOn; else the wire is the 8.4.5 one).
function idsFeedback(kind: 'downvote' | 'upvote', ids: number[], d: { vote_scope?: unknown } | undefined, detect: object, scopeOn?: boolean) {
  const scope = d?.vote_scope === 'shown' ? 'shown' : 'evidenced'  // a pending file without a scope (8.4.5, the Python chain) is evidenced
  return { kind, applied_log_ids: ids, ...(scope === 'shown' || scopeOn ? { vote_scope: scope } : {}), ...detect }
}
// The detect_source values a feedback may carry: ONE constant. 8.4.5 'ui' = a vote cast from the band row or /ace-up /ace-down.
// If the server does not take 'ui', drop it HERE and a ui vote is sent as {kind, applied_log_ids} without detect_source.
export const FEEDBACK_DETECT_SOURCES = ['model', 'model_weak', 'ui'] as const
export type FeedbackDetectSource = typeof FEEDBACK_DETECT_SOURCES[number]
// feedback.detect_source (FEEDBACK_DETECT_SOURCES); feedback.model_conf (only with 'model' / 'model_weak') finite 0..1, 2 decimals; anything else is left out
// (a legacy pending file from the Python path carries neither: the feedback stays {kind, applied_log_ids}).
export function feedbackDetect(d: { detect_source?: unknown; model_conf?: unknown } | undefined): { detect_source?: FeedbackDetectSource; model_conf?: number } {
  const raw = d?.detect_source
  if (!FEEDBACK_DETECT_SOURCES.includes(raw as FeedbackDetectSource)) return {}
  const src = raw as FeedbackDetectSource
  const c = d?.model_conf
  return (src === 'model' || src === 'model_weak') && typeof c === 'number' && Number.isFinite(c) && c >= 0 && c <= 1 ? { detect_source: src, model_conf: Math.round(c * 100) / 100 } : { detect_source: src }
}

// git_utils.parse_diff_stat
export function parseDiffStat(out: string) {
  const last = out.trim().split('\n').pop() ?? ''
  return { insertions: statCount(last, 'insertion', '(+)'), deletions: statCount(last, 'deletion', '(-)') }
}
// The number before `<word>` / `<word>s` + sign (whitespace between): the first digit run so followed, as the former `(\d+)\s+<word>s?\(...\)`
// pattern found it. A match starts at the start of a digit run (a start inside it sees the same text after it), so each run is read once;
// the pattern retried from every digit of a long run that no word follows (quadratic). 0 when none.
export function statCount(line: string, word: string, sign: string): number {
  const digits = /\d+/g
  for (let m: RegExpExecArray | null; (m = digits.exec(line)); ) {
    let k = digits.lastIndex
    const w = k
    while (k < line.length && /\s/.test(line[k]!)) k++
    if (k === w || !line.startsWith(word, k)) continue
    k += word.length
    if (line.startsWith(sign, line[k] === 's' ? k + 1 : k)) return Number(m[0])
  }
  return 0
}

// ace_cli.run_learn / ace_engine.learn_command argv (never --pin-session; --no-stream so server 401/500 surface).
// head: the resolved CLI (['ace-cli'] or [node, plugin-local cli.js]) + 'learn', or [node, engine/learn.js].
export function learnArgv(traceFile: string, retrievalId?: string, appliedLogIds: number[] = [], verbosity = 'detailed',
  head: string[] = ['ace-cli', 'learn']) {
  const a = [...head, '--transcript', traceFile, '--json', '--timeout', '300000', '--verbosity', verbosity, '--no-stream']
  if (retrievalId) a.push('--retrieval-id', retrievalId)
  if (appliedLogIds.length) a.push('--applied-log-ids', appliedLogIds.join(','))
  return a
}

// ace_cli._RETRY_LINE: the SDK's retry line, bare (engine logger) or inside ace-cli --json's {"message": ...}
export const RETRY_RE = String.raw`\[ace\] trace retry attempt=(\d+)/(\d+) reason=(.*?) idempotency_key=([^\s"\\]+) at=([^\s"\\]+)`

// The launcher starts the child in its own session (setsid) and returns at once, so neither the hook's return nor
// the session group's SIGHUP/SIGKILL at `claude -p` teardown reaches the learn. The child owns the metrics row and
// all cleanup, lock last (session.end keeps the dir while the lock is fresh). Python: already a hard plugin dependency.
// Engine learn: exit 3 = nothing was sent, so ONLY then the CLI argv after the separator runs (ace_cli.run_learn).
export const FALLBACK_ON_3 = '--ace-fallback-on-3--'
// v8.0.1: every '[ace] trace retry ...' line the learn printed (core >= 3.7.0, engine and ace-cli alike) becomes a
// learn_retry row (retry = the base row JSON), appended with the execution row through APPEND_SH when cwd is known.
// 8.1.4: the child first CLAIMS the trace (rename to .owned); a launcher parent that gave up on the launcher claims it
// with its own rename (.parent) instead, so exactly one side owns the file and the reader never loses it. After a
// failed learn the child hands the trace to ace_trace_queue.settle (queue job = argv[9]); after a good one it starts
// the detached replay. An engine send (keyed) is held in the queue first (Q.hold): a child killed mid-send loses nothing.
const LEARN_CHILD = `import json,os,re,subprocess,sys,time
trace,lock,log,ok,fail,errlog,retry,cwd,queue=sys.argv[1:10]
cmds=sys.argv[10:]
own=trace+'.owned'
try:
    os.rename(trace,own)
except OSError:
    sys.exit(0)
cmds=[own if a==trace else a for a in cmds]
fb=[]
if '${FALLBACK_ON_3}' in cmds:
    k=cmds.index('${FALLBACK_ON_3}')
    cmds,fb=cmds[:k],cmds[k+1:]
Q=q=held=None
if queue:
    try:
        q=json.loads(queue)
        sys.path.insert(0,q['utils'])
        import ace_trace_queue as Q
        qdir=os.path.join(q['root'],'trace-queue')
        if '--idempotency-key' in cmds:  # keyed: the sender's argv says so, not the fallback behind it
            with open(own) as f:
                held=Q.hold(qdir,q['id'],json.load(f),q['meta'],on=q.get('on',True),clean=True)
    except Exception:
        pass
res=trace+'.result'
code=1
cut=None
try:
    with open(res,'ab') as f:
        code=subprocess.run(cmds,stdin=subprocess.DEVNULL,stdout=f,stderr=subprocess.STDOUT,timeout=310).returncode
        if code==3 and fb and (held is None or Q.drop(held)):  # claim gone: the queue owns the trace, no unkeyed send
            held=None
            cut=f.tell()
            code=1  # the fallback's own end counts: left at 3, its timeout would read as "not logged in, never stored"
            code=subprocess.run(fb,stdin=subprocess.DEVNULL,stdout=f,stderr=subprocess.STDOUT,timeout=310).returncode
except Exception as e:
    try:
        with open(res,'a') as f:  # a sender that could not be started sent nothing: it stays queued
            f.write(('nothing sent: ' if isinstance(e,FileNotFoundError) else '')+str(e))
    except OSError:
        pass
rows=[]
if retry:
    try:
        with open(res,'rb') as f:
            out=f.read()
        parts=[('lib' if fb else 'cli',out)] if cut is None else [('lib',out[:cut]),('cli',out[cut:])]
        at=time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime())
        for eng,text in parts:
            for m in re.finditer(${JSON.stringify(RETRY_RE)},text.decode('utf-8','replace')):
                rows.append(json.dumps(dict(json.loads(retry),timestamp=at,attempt=int(m.group(1)),max_attempts=int(m.group(2)),
                    reason=m.group(3),idempotency_key=m.group(4),at=m.group(5),engine=eng,learning_sent=code==0)))
    except (OSError,ValueError):
        pass
if queue:
    try:
        if code!=0:
            with open(own) as f:
                body=json.load(f)
            with open(res,'rb') as f:
                f.seek(cut or 0)  # judge only the sender that made the last attempt (ace-cli after the engine's exit 3)
                out=f.read().decode('utf-8','replace')
            at=time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime())
            for r in Q.settle(qdir,q['id'],body,q['meta'],code,out,on=q.get('on',True),keyed='--idempotency-key' in (cmds if cut is None else fb),held=held,clean=True):
                rows.append(json.dumps(dict(timestamp=at,**r,session_id=q['meta'].get('session_id'),source='mod')))
        else:
            Q.release(qdir,q['id'],held)
    except Exception:
        if code!=0 and not held and q:
            rows.append(json.dumps(dict(timestamp=time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime()),event='learn_lost',
                reason='enqueue_failed',trace_id=q.get('id'),session_id=(q.get('meta') or {}).get('session_id'),source='mod')))
rows.append(ok if code==0 else fail)
text=chr(10).join(rows)+chr(10)
try:
    if cwd:
        subprocess.run(['/bin/sh','-c',${JSON.stringify(APPEND_SH)},'sh',log,cwd],input=text.encode(),timeout=10)
    else:
        os.makedirs(os.path.dirname(log),exist_ok=True)
        with open(log,'a') as f:
            f.write(text)
except Exception:
    pass
if code!=0 and errlog:
    try:
        os.makedirs(os.path.dirname(errlog),exist_ok=True)
        if os.path.exists(errlog) and os.path.getsize(errlog)>5242880:
            os.replace(errlog,errlog+'.1')
        with open(res,errors='replace') as f, os.fdopen(os.open(errlog,os.O_WRONLY|os.O_CREAT|os.O_APPEND,0o600),'a') as g:
            os.chmod(errlog,0o600)
            g.write('ace-cli learn (mod) exit %d: %s'%(code,f.read()[-500:])+chr(10))
    except OSError:
        pass
for p in (res,own,lock):
    try:
        os.unlink(p)
    except OSError:
        pass
if Q is not None and code==0:
    Q.spawn_replay(cwd=cwd or None,data_root=q['root'])
`
const LEARN_LAUNCHER = `import subprocess,sys
subprocess.Popen([sys.executable,'-I','-c',${JSON.stringify(LEARN_CHILD)}]+sys.argv[1:],stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,close_fds=True,start_new_session=True)
`
// 8.1.4: the launcher parent gave up on the launcher (LAUNCHER_MS or a non-zero exit) but the child may already own the
// trace. Claim it by rename(2): the parked path when the parent won (no child read it: nothing was sent), null when the
// child had it (it writes the rows and releases the lock). Never rm the trace here (the 8.1.3 ENOENT).
export async function reclaimTrace(run: (argv: string[]) => Promise<{ exitCode: number | null } | null>, traceFile: string): Promise<string | null> {
  const parked = `${traceFile}.parent`
  const r = await run(['mv', '-n', traceFile, parked])
  return r && r.exitCode === 0 ? parked : null
}
// ponytail: POSIX-shaped; on Windows the bare `ace-cli` (a .cmd shim) would need a shell. The Python chain covers
// Windows until the mod is proven there (§13.1 m2: Windows untested).
export function detachedLearnArgv(j: { learnArgv: string[]; trace: string; lock: string; log: string; rowOk: string; rowFail: string; errLog?: string; python?: string
  retryRow?: string; cwd?: string; queue?: string }): string[] | null {
  // never an argv with an empty argv[0]: no interpreter (missing, empty or blank) = no launcher, the caller logs learn_lost `no_python`
  if (typeof j.python !== 'string' || !j.python.trim()) return null
  return [j.python.trim(), '-I', '-c', LEARN_LAUNCHER, j.trace, j.lock, j.log, j.rowOk, j.rowFail, j.errLog ?? '', j.retryRow ?? '', j.cwd ?? '', j.queue ?? '', ...j.learnArgv]
}

// ace_after_task._delegated_running (§16 P2): a running subagent/workflow of this task defers the main learn.
// Monitors, shells, teammates, crons are long-lived and never defer.
export const deferringEntry = (b: any): boolean => !!b && typeof b === 'object' && (b.type === 'subagent' || b.type === 'workflow') && b.status === 'running'
