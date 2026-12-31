// Declaration intake: THE one place for the ask (HINT_LINE), the parse of the agent's "Patterns used:" declaration and the class of each
// declared id (DECLARED_CLASSES). Pure: no `$`, no I/O, no clock, no state. The agent's words never leave this module except as lengths.
import { afterOf, toolHaystack, usedPatternIds } from './evidence'
import { isValidPatternId } from './render'
import { cpSlice, cps, normWs } from './text'
import { readMarks } from './marks'

// 8.4.5: the last line of every injected block (main, SubagentStart, re-inject copy; not the action block), after FRAMING_LINE (lib/evidence.ts)
export const HINT_LINE = 'Each pattern has an id. If you applied patterns, end with "Patterns used:" and one line per pattern: "<id>: <what you took from it, in a few words>"; list none if you applied none.'

// the ONLY spelling of the three classes (local only: the vote record's declared_ids, the declaration row); an 8.4.26/27 label says LEGACY_DECLARED
export const DECLARED_CLASSES = { own: 'declared_own', bare: 'declared_bare', task: 'declared_task' } as const
export type DeclaredClass = typeof DECLARED_CLASSES[keyof typeof DECLARED_CLASSES]
export const LEGACY_DECLARED = 'declared'
// the local evidence label per log id; two lessons on one log id keep the stronger label (declared_own > self_eval > mentioned > declared_bare > token > declared_task)
const EVIDENCE_RANK: string[] = [DECLARED_CLASSES.own, 'self_eval', 'mentioned', DECLARED_CLASSES.bare, 'token', DECLARED_CLASSES.task]
export function evidenceByLogId(used: string[], rlog: Record<string, number>, srcOf: (id: string) => string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const id of used) {
    if (!(id in rlog)) continue
    const k = String(rlog[id]), src = srcOf(id)
    if (!(k in out) || EVIDENCE_RANK.indexOf(src) < EVIDENCE_RANK.indexOf(out[k]!)) out[k] = src
  }
  return out
}
// the weak rejection downvotes only ids the answer declared on its own account: own and bare, and an old record's 'declared' (= bare); never task
export const weakRejectable = (label: unknown): boolean => label === DECLARED_CLASSES.own || label === DECLARED_CLASSES.bare || label === LEGACY_DECLARED

// the header line, run on a whitespace-collapsed line (no adjacent \s* runs): bold / bullet / quote prefix tolerated
export const PATTERNS_USED_LINE = /^(?:[-*>] ?)?\** ?patterns used ?\** ?: ?(.*)$/i
export const DECLARE_LINE_MAX = 2000, DECLARE_FOLLOW_LINES = 60, DECLARE_WORDS_MAX = 300, STEP_HAY_MAX = 2000

export type Declaration = { found: boolean; form: 'single_line' | 'per_line' | 'mixed'; items: { id: string; words: string }[]; not_shown: number; none: boolean; items_truncated: boolean }

const lineAt = (l: string) => l.endsWith('\r') ? l.slice(0, -1) : l
// a line as the parser reads it (lib/marks.ts: full-width forms, CJK / Arabic separators, invisible marks); null when over 2000 code units as written
const readLine = (l: string): string | null => { const r = lineAt(l); return r.length > DECLARE_LINE_MAX ? null : readMarks(r) }
// an id's opening / closing punctuation (bold, backticks, quotes, brackets, a trailing period, colon or bang), stripped with loops (a
// backtracking `[...]+$` is quadratic on a long run of these followed by another character)
const OPEN = new Set(Array.from('`\'"<[(*_')), CLOSE = new Set(Array.from('`\'">]).*_:!'))
function cleanId(x: string): string {
  let i = 0, j = x.length
  while (i < j && OPEN.has(x[i]!)) i++
  while (j > i && CLOSE.has(x[j - 1]!)) j--
  return x.slice(i, j)
}
const LEAD = new Set(Array.from(' :-–—(,;=>*`')), TRAIL = new Set(Array.from(' ,;).!:'))  // LEAD: * and ` close a bold / code id ("**<id>:** words")
function trimWords(w: string): string {
  let i = 0, j = w.length
  while (i < j && LEAD.has(w[i]!)) i++
  while (j > i && TRAIL.has(w[j - 1]!)) j--
  const t = w.slice(i, j).trim()
  return /[\p{L}\p{N}]/u.test(t) ? cpSlice(t, DECLARE_WORDS_MAX) : ''
}
const isId = (id: string, shown: Set<string>) => shown.has(id) || isValidPatternId(id)
// the header line's ids, each with the words up to the next id
function segments(text: string, shown: Set<string>): { id: string; words: string }[] {
  const pos: { id: string; s: number; e: number }[] = []
  for (const m of text.matchAll(/[^\s,;]+/g)) {
    const id = cleanId(m[0])
    if (isId(id, shown)) pos.push({ id, s: m.index!, e: m.index! + m[0].length })
  }
  return pos.map((p, k) => ({ id: p.id, words: trimWords(text.slice(p.e, k + 1 < pos.length ? pos[k + 1]!.s : text.length)) }))
}
// a list item: <id> (after optional opening / closing punctuation) then end of line or ':', ' - ', ' – ', ' — ', '('; the rest of the
// line is its words (other ids in it are words). Anything else (an id followed by a sentence) is no item.
function listItem(c: string, shown: Set<string>): { id: string; words: string } | null {
  const tok = /^[^\s:(]+/.exec(c)?.[0]
  if (!tok) return null
  const id = cleanId(tok), rest = c.slice(tok.length)
  if (!isId(id, shown)) return null
  if (!(rest === '' || /^ ?[:(]/.test(rest) || /^ [-–—](?: |$)/.test(rest))) return null
  return { id, words: trimWords(rest) }
}
// a list item's prefix: "- ", "* ", "+ ", "• ", "> ", "1. ", "2) " (repeated)
function unprefix(c: string): string {
  for (;;) {
    const n = /^(?:[-*+>•]|\d{1,3}[.)]) /.exec(c)
    if (!n) return c
    c = c.slice(n[0].length)
  }
}
const NONE_WORDS = new Set(['none', 'keine', 'n/a', '-'])

// The LAST declaration of the final message: a "Patterns used:" line (found from the last line backwards; only a line <= 2000 chars
// with a colon is collapsed and matched, the first match ends the scan).
// - the header's rest, cleaned, is none / keine / n/a / -: no ids, nothing after it is read (none: true);
// - its first word (with a letter or digit) a none-word: the same ("None. <id> wasn't relevant"); any other non-id: prose, the header
//   line declares nothing (ids mentioned in it do not count), the list lines after it are read;
// - else its ids on the same line ("id1, id2", "id1 (words), id2: words"), and the list items right after it, at most 60 lines
//   ("<id>: words", "- <id>: words", "<id> - words", "<id> (words)", "<id>"): only the FIRST id of a list line is declared. Blank lines
//   right after an id-less header are passed over; once the header had ids or the list started, a blank line ends it. Lines over
//   2000 chars are passed over; any other line ends the list. items_truncated: the 60-line cap stopped a list that still went on.
// Only ids shown to this agent count; other id-shaped names are counted in not_shown. Words per id: up to 300 code points, '' when
// none. Items in shown order.
export function parseDeclaration(message: string | undefined, shown: string[]): Declaration {
  const lines = String(message ?? '').split('\n'), set = new Set(shown)
  const { h, rest } = headerOf(lines)
  const out = (o: Partial<Declaration>): Declaration => ({ found: true, form: 'single_line', items: [], not_shown: 0, none: false, items_truncated: false, ...o })
  if (h < 0) return out({ found: false })
  if (NONE_WORDS.has(cleanId(rest.trim()).toLowerCase())) return out({ none: true })
  // the header line's first word (a token with a letter or digit): a none-word = none ("None. <id> wasn't relevant"); any other non-id = prose,
  // the header line declares nothing (an id mentioned in it is no declaration); the list lines after it are read as for an empty header
  let first: string | undefined
  for (const m of rest.matchAll(/[^\s,;]+/g)) if (/[\p{L}\p{N}]/u.test(m[0])) { first = m[0]; break }
  if (first !== undefined && NONE_WORDS.has(cleanId(first).toLowerCase())) return out({ none: true })
  const head = first === undefined || isId(cleanId(first), set) ? segments(rest, set) : [], list: { id: string; words: string }[] = []
  const end = Math.min(lines.length, h + 1 + DECLARE_FOLLOW_LINES)
  let started = head.length > 0, i = h + 1
  for (; i < end; i++) {
    const l = readLine(lines[i]!)
    if (l === null) continue
    const c = unprefix(l.replace(/\s+/g, ' ').trim())
    if (!c) { if (started) break; continue }
    const it = listItem(c, set)
    if (!it) break
    list.push(it); started = true
  }
  const next = i === end && end < lines.length && list.length > 0 ? readLine(lines[end]!) : null
  const truncated = next !== null && !!listItem(unprefix(next.replace(/\s+/g, ' ').trim()), set)
  const words = new Map<string, string>(), unknown = new Set<string>()
  for (const x of [...head, ...list]) {
    if (!set.has(x.id)) { unknown.add(x.id); continue }
    if (!words.get(x.id)) words.set(x.id, x.words)
  }
  return out({ form: head.length && list.length ? 'mixed' : list.length ? 'per_line' : 'single_line',
    items: shown.filter(id => words.has(id)).map(id => ({ id, words: words.get(id)! })), not_shown: unknown.size, items_truncated: truncated })
}
export const declaredIds = (message: string | undefined, shown: string[]): string[] => parseDeclaration(message, shown).items.map(x => x.id)
// the last "Patterns used:" header line: its index (-1 = none) and its rest
function headerOf(lines: string[]): { h: number; rest: string } {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = readLine(lines[i]!)
    if (l === null || !l.includes(':')) continue  // cheap native tests first (a header has a colon)
    const c = l.replace(/\s+/g, ' ').trim()
    if (!c.toLowerCase().includes('patterns used')) continue
    const m = PATTERNS_USED_LINE.exec(c)
    if (m) return { h: i, rest: m[1]! }
  }
  return { h: -1, rest: '' }
}
// the final message without its header line when the declaration is none ("Patterns used: None. <id> wasn't relevant"): an id only
// there is no message evidence (handlers/turn.ts); the lines after it, and ids anywhere else, stay
export function withoutNoneHeader(message: string | undefined, shown: string[]): string {
  const msg = String(message ?? '')
  if (!parseDeclaration(msg, shown).none) return msg
  const lines = msg.split('\n')
  lines.splice(headerOf(lines).h, 1)
  return lines.join('\n')
}

export type DeclareInput = {
  task_text: string                         // the task's own text (trace.task without its "User request: " prefix)
  steps: { step?: number; hay?: string; tool_input?: unknown }[]  // the task's steps: {step, hay} (the learn) or trace.trajectory entries {step, tool_input}
  final_message: string                     // the agent's final message (trace.result.summary)
  shown: { id: string; content: string }[]  // every lesson shown to this agent in the task, with its content (trace.playbook_used)
  delivered_after?: Record<string, number>  // per id: the step count at its delivery (0 / absent = the task start)
  // optional, cost only (each must equal what this function computes itself): the weak touch pass without exclusion over `shown`, and
  // the per-lesson haystack; given, the function runs ONE token pass (with the exclusion) and builds no haystack of its own
  touch_any?: string[]
  hayOf?: (id: string) => string
}
export type DeclaredVerdict = { id: string; class: DeclaredClass; has_words: boolean; words_len: number; token_any: boolean; token_own: boolean; no_hay: boolean }  // no_hay: the lesson's own haystack is empty (nothing to look at)
export type DeclareResult = { found: boolean; form: Declaration['form']; not_shown: number; none: boolean; items_truncated: boolean; steps_hay: number
  ids: DeclaredVerdict[]; token_any: string[]; token_own: string[] }
export const NO_DECLARATION: DeclareResult = { found: false, form: 'single_line', not_shown: 0, none: false, items_truncated: false, steps_hay: 0, ids: [], token_any: [], token_own: [] }

// The class of each declared id. Reproducible from a trace that carries tool_input (full steps); without full steps the trace has no
// step input and the server cannot rerun it (the learn still classifies from its own per-step haystack):
// - haystack per step: step.hay when it is a string, else toolHaystack([step.tool_input]) (lib/evidence.ts: the string values of command,
//   file_path, path, pattern, glob, notebook_path, url joined by '\n', cut to 4000 chars, redacted, lower-cased; the learn's own hay is
//   this formula over the raw input, lib/trace.ts toolRec); either cut to 2000 code points. The haystack of a lesson is the steps whose
//   position (step.step when a positive integer, else index + 1) is > ceil(delivered_after[id]), joined by '\n'. steps_hay: the steps
//   with a non-empty haystack (0 = the class had no step evidence to look at).
// - lesson tokens: evidenceTokens(content) (content cut to 600 code points, backticked spans, paths, identifiers, flags; lower-cased;
//   universal shell words dropped). Generic: a token in more than one AND more than 30 % of the shown lessons does not count.
// - token_any: the weak test (usedPatternIds touch: the id itself in the haystack, or one non-generic lesson token as a whole token);
//   token_own: the same with the task text (whitespace-collapsed, lower-cased) as exclusion: a token also in it does not count.
// - class: token_any && !token_own -> task; words given && token_own -> own; else bare. No redaction here beyond toolHaystack's.
// token_any / token_own (the lists) cover every shown id, declared or not.
export function classifyDeclaration(a: DeclareInput): DeclareResult {
  const shown = (a.shown ?? []).filter(x => x && typeof x.id === 'string' && x.id), ids = shown.map(x => x.id)
  const contents = Object.fromEntries(shown.map(x => [x.id, String(x.content ?? '')]))
  const cut = (h: string) => h.length > STEP_HAY_MAX ? cpSlice(h, STEP_HAY_MAX) : h  // code points <= code units: a short string needs no cut
  const steps = (a.steps ?? []).map((s, k) => ({ at: Number.isInteger(s?.step) && s.step! > 0 ? s.step! : k + 1, hay: cut(typeof s?.hay === 'string' ? s.hay : toolHaystack([s?.tool_input])) }))
  let hayOf = a.hayOf
  if (!hayOf) {
    const hays = new Map<number, string>()
    hayOf = (id: string) => { const n = Math.ceil(afterOf(a.delivered_after, id)); if (!hays.has(n)) hays.set(n, steps.filter(s => s.at > n).map(s => s.hay).filter(Boolean).join('\n')); return hays.get(n)! }
  }
  const any = a.touch_any ?? usedPatternIds(ids, contents, undefined, hayOf, { touch: true })
  const own = usedPatternIds(ids, contents, undefined, hayOf, { touch: true, exclude: normWs(a.task_text).toLowerCase() })
  const d = parseDeclaration(a.final_message, ids), A = new Set(any), O = new Set(own)
  const verdicts = d.items.map(({ id, words }) => {
    const token_any = A.has(id), token_own = O.has(id), has_words = !!words
    const cls = token_any && !token_own ? DECLARED_CLASSES.task : has_words && token_own ? DECLARED_CLASSES.own : DECLARED_CLASSES.bare
    return { id, class: cls, has_words, words_len: cps(words).length, token_any, token_own, no_hay: !hayOf!(id) }
  })
  return { found: d.found, form: d.form, not_shown: d.not_shown, none: d.none, items_truncated: d.items_truncated, steps_hay: steps.filter(s => s.hay).length,
    ids: verdicts, token_any: any, token_own: own }
}

// the `declaration` log row's fields (ids, counts, booleans, fixed words; never the words, a lesson or the task): ids of valid shape, at most 50
export const DECLARATION_ROW_IDS = 50
export function declarationFields(r: DeclareResult, shown: string[]) {
  const n = (c: DeclaredClass) => r.ids.filter(v => v.class === c).length, decl = new Set(r.ids.map(v => v.id))
  const und = (l: string[]) => l.filter(id => !decl.has(id)).length
  return { ...(r.found ? { form: r.form } : { no_line: true }), ...(r.found && !r.ids.length ? { empty: true } : {}), ...(r.none ? { none: true } : {}),
    ...(r.items_truncated ? { items_truncated: true } : {}), steps_hay: r.steps_hay,
    declared: r.ids.length, own: n(DECLARED_CLASSES.own), bare: n(DECLARED_CLASSES.bare), task: n(DECLARED_CLASSES.task),
    with_words: r.ids.filter(v => v.has_words).length, words_len_total: r.ids.reduce((a, v) => a + v.words_len, 0), not_shown: r.not_shown,
    shown: shown.length, undeclared_token_any: und(r.token_any), undeclared_token_own: und(r.token_own),
    ids: r.ids.filter(v => isValidPatternId(v.id)).slice(0, DECLARATION_ROW_IDS).map(v => ({ id: v.id, class: v.class, has_words: v.has_words, words_len: v.words_len, token_any: v.token_any, token_own: v.token_own, ...(v.no_hay ? { no_hay: true } : {}) })) }
}
// the learn's ONE call (handlers/turn.ts): a throw in the classifier or the row fields yields no declaration, no row and the error text
// (cut to 300) for one error row; the learn then goes on as if nothing had been declared. fns: the two steps (a test passes throwing ones)
export function runIntake(input: DeclareInput, shown: string[], fns = { classify: classifyDeclaration, fields: declarationFields }): { dc: DeclareResult; row?: ReturnType<typeof declarationFields>; error?: string } {
  try { const dc = fns.classify(input); return { dc, row: fns.fields(dc, shown) } } catch (e) { return { dc: NO_DECLARATION, error: String(e).slice(0, 300) } }
}
