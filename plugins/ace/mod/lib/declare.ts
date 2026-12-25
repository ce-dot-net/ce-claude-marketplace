// Declaration intake: THE one place for the ask (HINT_LINE), the parse of the agent's "Patterns used:" declaration and the class of each
// declared id (DECLARED_CLASSES). Pure: no `$`, no I/O, no clock, no state. The agent's words never leave this module except as lengths.
import { afterOf, toolHaystack, usedPatternIds } from './evidence'
import { isValidPatternId } from './render'
import { cpSlice, cps, normWs } from './text'

// 8.4.5: the last line of every injected block (main, SubagentStart, re-inject copy; not the domain shift), after FRAMING_LINE (lib/evidence.ts)
export const HINT_LINE = 'Each pattern has an id. If you applied patterns, end with "Patterns used:" and one line per pattern: "<id>: <what you took from it, in a few words>"; list none if you applied none.'

// the ONLY spelling of the three classes (trace.applied_evidence values); records written before them say LEGACY_DECLARED
export const DECLARED_CLASSES = { own: 'declared_own', bare: 'declared_bare', task: 'declared_task' } as const
export type DeclaredClass = typeof DECLARED_CLASSES[keyof typeof DECLARED_CLASSES]
export const LEGACY_DECLARED = 'declared'
// applied_evidence per log id; two lessons on one log id keep the stronger label (declared_own > self_eval > mentioned > declared_bare > token > declared_task)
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

export type Declaration = { found: boolean; form: 'single_line' | 'per_line' | 'mixed'; items: { id: string; words: string }[]; not_shown: number }

const lineAt = (l: string) => l.endsWith('\r') ? l.slice(0, -1) : l
const cleanId = (x: string) => x.replace(/^[`'"<\[(*_]+/, '').replace(/[`'">\]).*_:!]+$/, '')
const LEAD = new Set(Array.from(' :-–—(,;=>')), TRAIL = new Set(Array.from(' ,;).!:'))
function trimWords(w: string): string {
  let i = 0, j = w.length
  while (i < j && LEAD.has(w[i]!)) i++
  while (j > i && TRAIL.has(w[j - 1]!)) j--
  const t = w.slice(i, j).trim()
  return /[\p{L}\p{N}]/u.test(t) ? cpSlice(t, DECLARE_WORDS_MAX) : ''
}
// the ids in one (collapsed) text, each with the words up to the next id; atStart: the text begins with an id
function segments(text: string, shown: Set<string>): { marks: { id: string; words: string }[]; atStart: boolean } {
  const pos: { id: string; s: number; e: number }[] = []
  for (const m of text.matchAll(/[^\s,;]+/g)) {
    const id = cleanId(m[0])
    if (shown.has(id) || isValidPatternId(id)) pos.push({ id, s: m.index!, e: m.index! + m[0].length })
  }
  const marks = pos.map((p, k) => ({ id: p.id, words: trimWords(text.slice(p.e, k + 1 < pos.length ? pos[k + 1]!.s : text.length)) }))
  return { marks, atStart: pos.length > 0 && pos[0]!.s === 0 }
}
// a list item's prefix: "- ", "* ", "+ ", "• ", "> ", "1. ", "2) " (repeated)
function unprefix(c: string): string {
  for (;;) {
    const n = /^(?:[-*+>•]|\d{1,3}[.)]) /.exec(c)
    if (!n) return c
    c = c.slice(n[0].length)
  }
}

// The LAST declaration of the final message: a "Patterns used:" line (found from the last line backwards; only a line <= 2000 chars
// with a colon is collapsed and matched, the first match ends the scan), its ids on the same line ("id1, id2", "id1 (words), id2: words")
// and the list items right after it, at most 60 lines ("<id>: words", "- <id>: words", "<id> - words", "<id> (words)"; blank lines and
// lines over 2000 chars are passed over; the first other line ends the list). Only ids shown to this agent count; other id-shaped names
// are counted in not_shown. "none" or nothing = no ids. Words per id: up to 300 code points, '' when none. Items in shown order.
export function parseDeclaration(message: string | undefined, shown: string[]): Declaration {
  const lines = String(message ?? '').split('\n'), set = new Set(shown)
  let h = -1, rest = ''
  for (let i = lines.length - 1; i >= 0 && h < 0; i--) {
    const l = lineAt(lines[i]!)
    if (l.length > DECLARE_LINE_MAX || !l.includes(':')) continue  // cheap native tests first (a header has a colon)
    const c = l.replace(/\s+/g, ' ').trim()
    if (!c.toLowerCase().includes('patterns used')) continue
    const m = PATTERNS_USED_LINE.exec(c)
    if (m) { h = i; rest = m[1]! }
  }
  if (h < 0) return { found: false, form: 'single_line', items: [], not_shown: 0 }
  const head = segments(rest, set).marks, list: { id: string; words: string }[] = []
  for (let i = h + 1; i < Math.min(lines.length, h + 1 + DECLARE_FOLLOW_LINES); i++) {
    const l = lineAt(lines[i]!)
    if (l.length > DECLARE_LINE_MAX) continue
    const c = unprefix(l.replace(/\s+/g, ' ').trim())
    if (!c) continue
    const sg = segments(c, set)
    if (!sg.atStart) break
    list.push(...sg.marks)
  }
  const words = new Map<string, string>(), unknown = new Set<string>()
  for (const x of [...head, ...list]) {
    if (!set.has(x.id)) { unknown.add(x.id); continue }
    if (!words.get(x.id)) words.set(x.id, x.words)
  }
  return { found: true, form: head.length && list.length ? 'mixed' : list.length ? 'per_line' : 'single_line',
    items: shown.filter(id => words.has(id)).map(id => ({ id, words: words.get(id)! })), not_shown: unknown.size }
}
export const declaredIds = (message: string | undefined, shown: string[]): string[] => parseDeclaration(message, shown).items.map(x => x.id)

export type DeclareInput = {
  task_text: string                         // the task's own text (trace.task without its "User request: " prefix)
  steps: { step?: number; tool_input?: unknown }[]  // the task's steps as the trace sends them (trace.trajectory)
  final_message: string                     // the agent's final message (trace.result.summary)
  shown: { id: string; content: string }[]  // every lesson shown to this agent in the task, with its content (trace.playbook_used)
  delivered_after?: Record<string, number>  // per id: the step count at its delivery (0 / absent = the task start)
}
export type DeclaredVerdict = { id: string; class: DeclaredClass; has_words: boolean; words_len: number; token_any: boolean; token_own: boolean }
export type DeclareResult = { found: boolean; form: Declaration['form']; not_shown: number; ids: DeclaredVerdict[]; token_any: string[]; token_own: string[] }

// The class of each declared id, reproducible from the trace alone:
// - haystack per step: toolHaystack([step.tool_input]) (lib/evidence.ts: the string values of command, file_path, path, pattern, glob,
//   notebook_path, url joined by '\n', cut to 4000 chars, redacted, lower-cased), then cut to 2000 code points; the haystack of a lesson
//   is the steps whose position (step.step when a positive integer, else index + 1) is > ceil(delivered_after[id]), joined by '\n'.
// - lesson tokens: evidenceTokens(content) (content cut to 600 code points, backticked spans, paths, identifiers, flags; lower-cased;
//   universal shell words dropped). Generic: a token in more than one AND more than 30 % of the shown lessons does not count.
// - token_any: the weak test (usedPatternIds touch: the id itself in the haystack, or one non-generic lesson token as a whole token);
//   token_own: the same with the task text (whitespace-collapsed, lower-cased) as exclusion: a token also in it does not count.
// - class: token_any && !token_own -> task; words given && token_own -> own; else bare. No redaction here beyond toolHaystack's.
// token_any / token_own (the lists) cover every shown id, declared or not.
export function classifyDeclaration(a: DeclareInput): DeclareResult {
  const shown = (a.shown ?? []).filter(x => x && typeof x.id === 'string' && x.id), ids = shown.map(x => x.id)
  const contents = Object.fromEntries(shown.map(x => [x.id, String(x.content ?? '')]))
  const steps = (a.steps ?? []).map((s, k) => ({ at: Number.isInteger(s?.step) && s.step! > 0 ? s.step! : k + 1, hay: cpSlice(toolHaystack([s?.tool_input]), STEP_HAY_MAX) }))
  const hays = new Map<number, string>()
  const hayOf = (id: string) => { const n = Math.ceil(afterOf(a.delivered_after, id)); if (!hays.has(n)) hays.set(n, steps.filter(s => s.at > n).map(s => s.hay).filter(Boolean).join('\n')); return hays.get(n)! }
  const any = usedPatternIds(ids, contents, undefined, hayOf, { touch: true })
  const own = usedPatternIds(ids, contents, undefined, hayOf, { touch: true, exclude: normWs(a.task_text).toLowerCase() })
  const d = parseDeclaration(a.final_message, ids), A = new Set(any), O = new Set(own)
  const verdicts = d.items.map(({ id, words }) => {
    const token_any = A.has(id), token_own = O.has(id), has_words = !!words
    const cls = token_any && !token_own ? DECLARED_CLASSES.task : has_words && token_own ? DECLARED_CLASSES.own : DECLARED_CLASSES.bare
    return { id, class: cls, has_words, words_len: cps(words).length, token_any, token_own }
  })
  return { found: d.found, form: d.form, not_shown: d.not_shown, ids: verdicts, token_any: any, token_own: own }
}

// the `declaration` log row's fields (ids, counts, booleans, fixed words; never the words, a lesson or the task): ids of valid shape, at most 50
export const DECLARATION_ROW_IDS = 50
export function declarationFields(r: DeclareResult, shown: string[]) {
  const n = (c: DeclaredClass) => r.ids.filter(v => v.class === c).length, decl = new Set(r.ids.map(v => v.id))
  const und = (l: string[]) => l.filter(id => !decl.has(id)).length
  return { ...(r.found ? { form: r.form } : { no_line: true }), ...(r.found && !r.ids.length ? { empty: true } : {}),
    declared: r.ids.length, own: n(DECLARED_CLASSES.own), bare: n(DECLARED_CLASSES.bare), task: n(DECLARED_CLASSES.task),
    with_words: r.ids.filter(v => v.has_words).length, words_len_total: r.ids.reduce((a, v) => a + v.words_len, 0), not_shown: r.not_shown,
    shown: shown.length, undeclared_token_any: und(r.token_any), undeclared_token_own: und(r.token_own),
    ids: r.ids.filter(v => isValidPatternId(v.id)).slice(0, DECLARATION_ROW_IDS).map(v => ({ id: v.id, class: v.class, has_words: v.has_words, words_len: v.words_len, token_any: v.token_any, token_own: v.token_own })) }
}
